'use strict';
const ExcelJS = require('exceljs');
const fs = require('fs');
const path = require('path');

const HEADERS = ['Date', 'Time', 'Shift', 'Forge Order', 'Press Line', 'Part Number', 'Heat Code', 'Initials', 'Notes'];

function toCsvValue(v) {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/**
 * Write committed rows to xlsx and/or csv under a caller-supplied base name.
 * @param {Array<object>} rows  committed rows (already filtered to the range)
 * @param {object} o            { baseName, outDir, formats:['xlsx','csv'] }
 * @returns {Promise<string[]>} paths written
 */
async function exportRows(rows, o) {
  const { outDir } = o;
  const baseName = (o.baseName || 'QC_Pull').replace(/[\\/:*?"<>|]/g, '_'); // filesystem-safe
  const formats = o.formats || ['xlsx', 'csv'];
  const written = [];

  const sorted = [...rows].sort((a, b) =>
    (a.Date + a.Time).localeCompare(b.Date + b.Time));

  if (formats.includes('xlsx')) {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('All');
    ws.addRow(HEADERS);
    ws.getRow(1).font = { bold: true, name: 'Arial' };
    for (const r of sorted) ws.addRow(HEADERS.map((h) => r[h] ?? ''));
    ws.columns.forEach((c) => { c.width = 14; });
    ws.getColumn(9).width = 50; // Notes
    const p = path.join(outDir, `${baseName}.xlsx`);
    await wb.xlsx.writeFile(p);
    written.push(p);
  }

  if (formats.includes('csv')) {
    const lines = [HEADERS.join(',')];
    for (const r of sorted) lines.push(HEADERS.map((h) => toCsvValue(r[h])).join(','));
    const p = path.join(outDir, `${baseName}.csv`);
    fs.writeFileSync(p, lines.join('\n'), 'utf8');
    written.push(p);
  }

  return written;
}

// Back-compat wrapper: export a whole year.
async function exportYear(rows, o) {
  return exportRows(rows, { baseName: `QC_Pull_${o.year}`, outDir: o.outDir, formats: o.formats });
}

module.exports = { exportRows, exportYear, HEADERS };
