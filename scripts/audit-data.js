'use strict';
// Offline audit: runs the real read/parse/validate/dedup pipeline over a folder
// tree of QC .xlsx files and reports deviations (messy dates/times, off-pattern
// values, domain outliers, unreadable files). Pure JS — no Electron needed.
//   node scripts/audit-data.js "D:/Quality Data"
const fs = require('fs'), path = require('path');
const { readQcForm } = require('../src/main/pipeline/readXlsx');
const { parseDate, parseTime, parseFromFilename } = require('../src/main/pipeline/parseDateTime');
const { validateRow } = require('../src/main/pipeline/validate');
const { rowKey } = require('../src/main/pipeline/dedup');
const rules = require('../config/defaultRules.json');
const opts = { activeYear: rules.activeYear, minYearOffset: rules.dateSanity.minYearOffset, maxYearOffset: rules.dateSanity.maxYearOffset };

const ROOT = process.argv[2] || 'D:/Quality Data';
function walk(d) { let o = []; for (const e of fs.readdirSync(d, { withFileTypes: true })) {
  const p = path.join(d, e.name); if (e.isDirectory()) o = o.concat(walk(p)); else if (/\.xlsx$/i.test(e.name)) o.push(p); } return o; }

const raw = (v) => v instanceof Date ? 'DATEOBJ' : typeof v === 'number' ? `NUM:${v}` : JSON.stringify(v);
const bump = (m, k) => m.set(k, (m.get(k) || 0) + 1);
const ex = (m, k, sampleFile) => { const e = m.get(k) || { n: 0, ex: sampleFile }; e.n++; m.set(k, e); };

(async () => {
  const files = walk(ROOT);
  const A = { files: files.length, read: 0, rows: 0, ok: 0, warn: 0, reject: 0 };
  const failed = [];
  const messyDate = new Map(), messyTime = new Map();
  const shifts = new Map(), press = new Map(), partBad = new Map(), forgeBad = new Map(), heatBad = new Map(), initBad = new Map();
  const fnMiss = [];
  const seen = new Set(); let dup = 0;

  const t0 = Date.now();
  for (let i = 0; i < files.length; i++) {
    const f = files[i], base = path.basename(f);
    if (parseFromFilename(base) === null) fnMiss.push(base);
    let read;
    try { read = await readQcForm(fs.readFileSync(f), rules); } catch (e) { failed.push(`${base}: ${e.message}`); continue; }
    A.read++;
    for (const r of read.rows) {
      A.rows++;
      const d = parseDate(r.Date, opts), t = parseTime(r.Time);
      if (d.confidence !== 'high') ex(messyDate, `${d.confidence} | ${raw(r.Date)}`, base);
      if (t.confidence !== 'high') ex(messyTime, `${t.confidence} | ${raw(r.Time)}`, base);
      const row = { Date: d.value, Time: t.value, Shift: r.Shift, 'Forge Order': r['Forge Order'], 'Press Line': r['Press Line'],
        'Part Number': r['Part Number'], 'Heat Code': r['Heat Code'], Initials: r.Initials, Notes: r.Notes,
        _dateConfidence: d.confidence, _timeConfidence: t.confidence };
      const v = validateRow(row, rules);
      A[v.status]++;
      const s = (val) => String(val ?? '').trim();
      if (s(r.Shift)) bump(shifts, s(r.Shift));
      if (s(r['Press Line'])) bump(press, s(r['Press Line']));
      if (s(r['Part Number']) && !new RegExp(rules.patterns.partNumber).test(s(r['Part Number']))) ex(partBad, s(r['Part Number']), base);
      if (s(r['Forge Order']) && !new RegExp(rules.patterns.forgeOrder).test(s(r['Forge Order']))) ex(forgeBad, s(r['Forge Order']), base);
      if (s(r['Heat Code']) && !new RegExp(rules.patterns.heatCode).test(s(r['Heat Code']))) ex(heatBad, s(r['Heat Code']), base);
      if (s(r.Initials) && !new RegExp(rules.patterns.initials).test(s(r.Initials))) ex(initBad, s(r.Initials), base);
      const k = rowKey(row); if (seen.has(k)) dup++; else seen.add(k);
    }
    if (i % 400 === 0) console.error(`  ...${i}/${files.length} (${Math.round((Date.now() - t0) / 1000)}s)`);
  }

  const top = (m, n = 25) => [...m.entries()].sort((a, b) => (b[1].n || b[1]) - (a[1].n || a[1])).slice(0, n)
    .map(([k, val]) => `    ${String(val.n ?? val).padStart(5)}  ${k}${val.ex ? '   e.g. ' + val.ex : ''}`).join('\n');

  const out = [];
  out.push(`FILES ${A.files} | read ${A.read} | failed ${failed.length} | rows ${A.rows}`);
  out.push(`STATUS  ok ${A.ok} | warn ${A.warn} | reject(quarantine) ${A.reject} | duplicate rowkeys ${dup}`);
  out.push(`\nDISTINCT SHIFT values seen (domain ${JSON.stringify(rules.domains.shift)}):\n${top(shifts)}`);
  out.push(`\nDISTINCT PRESS LINE values seen (domain ${JSON.stringify(rules.domains.pressLine)}):\n${top(press)}`);
  out.push(`\nMESSY DATE (parse != high):\n${top(messyDate) || '    none'}`);
  out.push(`\nMESSY TIME (parse != high):\n${top(messyTime) || '    none'}`);
  out.push(`\nPART NUMBER off-pattern (${rules.patterns.partNumber}):\n${top(partBad) || '    none'}`);
  out.push(`\nFORGE ORDER off-pattern (${rules.patterns.forgeOrder}):\n${top(forgeBad) || '    none'}`);
  out.push(`\nHEAT CODE off-pattern (${rules.patterns.heatCode}):\n${top(heatBad) || '    none'}`);
  out.push(`\nINITIALS off-pattern (${rules.patterns.initials}):\n${top(initBad) || '    none'}`);
  out.push(`\nFILENAMES the fallback regex MISSES (${fnMiss.length}):\n${[...new Set(fnMiss)].slice(0, 20).map(x => '    ' + x).join('\n') || '    none'}`);
  out.push(`\nUNREADABLE FILES (${failed.length}):\n${failed.slice(0, 15).map(x => '    ' + x).join('\n') || '    none'}`);
  console.log(out.join('\n'));
})();
