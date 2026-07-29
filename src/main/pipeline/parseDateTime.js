'use strict';
/**
 * Tolerant date/time normalization for QC Pull data.
 *
 * Different operators type dates/times differently. Each value is run through a
 * cascade of known patterns and normalized to a single internal form:
 *   - date -> "YYYY-MM-DD"
 *   - time -> "HH:MM" (24-hour)
 *
 * Every result carries a confidence:
 *   'high'      -> accept
 *   'ambiguous' -> route to Review with the interpretation(s) shown
 *   'none'      -> route to Review with the raw value for manual fix
 */

const MONTHS = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4,
  may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9,
  september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12
};

const pad = (n) => String(n).padStart(2, '0');
const isNum = (v) => typeof v === 'number' && !Number.isNaN(v);

function result(value, confidence, note, alternatives) {
  const r = { value, confidence };
  if (note) r.note = note;
  if (alternatives && alternatives.length) r.alternatives = alternatives;
  return r;
}

// ---------------------------------------------------------------------------
// TIME
// ---------------------------------------------------------------------------
function parseTime(raw) {
  if (raw === null || raw === undefined || raw === '') {
    return result(null, 'none', 'empty');
  }

  // Real JS Date (exceljs may hand back Date objects for time cells)
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    return result(`${pad(raw.getUTCHours())}:${pad(raw.getUTCMinutes())}`, 'high');
  }

  // Excel time serials: a fraction of a day in [0,1)
  if (isNum(raw) && raw >= 0 && raw < 1) {
    const totalMin = Math.round(raw * 24 * 60);
    const h = Math.floor(totalMin / 60) % 24;
    const m = totalMin % 60;
    return result(`${pad(h)}:${pad(m)}`, 'high');
  }

  // Military integer like 830, 0830, 1345, 2300, 0
  if (isNum(raw) && Number.isInteger(raw) && raw >= 0 && raw <= 2359) {
    const h = Math.floor(raw / 100);
    const m = raw % 100;
    if (h <= 23 && m <= 59) return result(`${pad(h)}:${pad(m)}`, 'high');
  }

  let s = String(raw).trim().toLowerCase();
  if (!s) return result(null, 'none', 'empty');

  // am/pm detection
  let isPM = false, isAM = false;
  if (/\b(p\.?m\.?|pm|p)\b/.test(s) || /\d\s*p/.test(s)) isPM = /p/.test(s);
  if (/\b(a\.?m\.?|am|a)\b/.test(s) || /\d\s*a/.test(s)) isAM = /a/.test(s.replace(/[^0-9a-z:. ]/g, ''));
  const hasMeridiem = /[ap]\.?m?\.?\b/.test(s) || /\d[ap]\b/.test(s.replace(/\s/g, ''));

  // strip am/pm markers and stray chars, keep digits/colon/dot
  s = s.replace(/[ap]\.?m\.?/g, '').replace(/[ap]\b/g, '').replace(/[^\d:.]/g, '').trim();

  let h = null, m = 0;
  if (s.includes(':') || s.includes('.')) {
    const parts = s.split(/[:.]/);
    h = parseInt(parts[0], 10);
    m = parts[1] !== undefined && parts[1] !== '' ? parseInt(parts[1].slice(0, 2), 10) : 0;
  } else if (s.length === 3 || s.length === 4) {
    // 830 / 0830 / 1345
    h = parseInt(s.slice(0, s.length - 2), 10);
    m = parseInt(s.slice(-2), 10);
  } else if (s.length === 1 || s.length === 2) {
    h = parseInt(s, 10);
    m = 0;
  } else {
    return result(null, 'none', `unparseable time: "${raw}"`);
  }

  if (Number.isNaN(h) || Number.isNaN(m)) return result(null, 'none', `unparseable time: "${raw}"`);

  // apply meridiem
  if (hasMeridiem) {
    if (isPM && h !== 12) h += 12;
    if (isAM && h === 12) h = 0;
  }

  if (h < 0 || h > 23 || m < 0 || m > 59) {
    return result(null, 'none', `time out of range: "${raw}"`);
  }
  return result(`${pad(h)}:${pad(m)}`, 'high');
}

// ---------------------------------------------------------------------------
// DATE
// ---------------------------------------------------------------------------
function normYear(y) {
  if (y < 100) return y >= 70 ? 1900 + y : 2000 + y;
  return y;
}

function withinSanity(year, opts) {
  const ay = opts.activeYear;
  if (!ay) return true;
  const lo = ay + (opts.minYearOffset ?? -1);
  const hi = ay + (opts.maxYearOffset ?? 1);
  return year >= lo && year <= hi;
}

function parseDate(raw, opts = {}) {
  if (raw === null || raw === undefined || raw === '') {
    return result(null, 'none', 'empty');
  }

  // Real JS Date object
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    const y = raw.getUTCFullYear(), mo = raw.getUTCMonth() + 1, d = raw.getUTCDate();
    const iso = `${y}-${pad(mo)}-${pad(d)}`;
    return withinSanity(y, opts)
      ? result(iso, 'high')
      : result(iso, 'ambiguous', `date year ${y} is outside the active window`);
  }

  const s = String(raw).trim();
  if (!s) return result(null, 'none', 'empty');

  // Named-month forms: "May 1", "May 1 2026", "1 May 2026", "1 May 26"
  const lower = s.toLowerCase();
  const monTok = (lower.match(/[a-z]+/g) || []).find((w) => MONTHS[w] !== undefined);
  if (monTok) {
    const mo = MONTHS[monTok];
    const nums = (s.match(/\d+/g) || []);
    // day = first token that is a plausible day; year = the remaining token, if any
    let day = null, year = null;
    for (const n of nums) {
      if (day === null && n.length <= 2 && +n >= 1 && +n <= 31) { day = +n; }
      else if (year === null) { year = normYear(+n); }
    }
    if (year === null) year = opts.activeYear;
    if (mo && day !== null && year) {
      const iso = `${year}-${pad(mo)}-${pad(day)}`;
      return withinSanity(year, opts) ? result(iso, 'high')
        : result(iso, 'ambiguous', `date year ${year} is outside the active window`);
    }
  }

  // Numeric with separators: m/d/y, m-d-yy, m.d.yyyy, m/d (no year), or ISO y-m-d
  const nums = s.split(/[\/\-.]/).map((x) => x.trim()).filter((x) => x !== '');

  // Year-first (ISO-ish): "2026-05-01", "2026/5/1". A 4-digit or >31 first field
  // can only be a year, so this is unambiguous — decide it before the m/d logic.
  if (nums.length >= 3 && nums.every((n) => /^\d+$/.test(n)) &&
      (nums[0].length === 4 || +nums[0] > 31)) {
    const year = normYear(+nums[0]), mo = +nums[1], d = +nums[2];
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return result(null, 'none', `date out of range: "${raw}"`);
    const iso = `${year}-${pad(mo)}-${pad(d)}`;
    return withinSanity(year, opts) ? result(iso, 'high')
      : result(iso, 'ambiguous', `date year ${year} is outside the active window`);
  }

  if (nums.length >= 2 && nums.every((n) => /^\d+$/.test(n))) {
    let a = +nums[0], b = +nums[1];
    let year = nums.length >= 3 ? normYear(+nums[2]) : opts.activeYear;
    if (!year) return result(null, 'none', `no year and no active year set: "${raw}"`);

    let mo, d, note, conf = 'high';
    if (a > 12 && b <= 12) { mo = b; d = a; note = `interpreted D/M (first field ${a} > 12)`; }
    else if (a <= 12 && b > 12) { mo = a; d = b; }
    else if (a <= 12 && b <= 12) { mo = a; d = b; } // US assumption, month-first
    else return result(null, 'none', `both fields > 12: "${raw}"`);

    if (mo < 1 || mo > 12 || d < 1 || d > 31) return result(null, 'none', `date out of range: "${raw}"`);
    const iso = `${year}-${pad(mo)}-${pad(d)}`;
    if (!withinSanity(year, opts)) { conf = 'ambiguous'; note = `date year ${year} is outside the active window`; }
    return result(iso, conf, note);
  }

  return result(null, 'none', `unparseable date: "${raw}"`);
}

// ---------------------------------------------------------------------------
// FILENAME FALLBACK  e.g. "05-01-2026 0800.xlsx" / "5-1-2026 800 (2).xlsx"
// ---------------------------------------------------------------------------
function parseFromFilename(name) {
  if (!name) return null;
  const base = String(name).replace(/\.[a-z0-9]+$/i, '');
  // Real filenames vary the separators: "05-01-2026 0800", "05-01-2026-0800"
  // (dash before time), "03-05 2026 0000" (space between fields), and some use a
  // non-breaking space. Accept any run of -, /, ., or whitespace between fields.
  const m = base.match(/(\d{1,2})[-\/.\s]+(\d{1,2})[-\/.\s]+(\d{2,4})[-\/.\s]+(\d{3,4})/);
  if (!m) return null;
  const year = normYear(+m[3]);
  const mo = +m[1], d = +m[2];
  const t = m[4].padStart(4, '0');
  const h = +t.slice(0, 2), min = +t.slice(2);
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || min > 59) return null;
  return { date: `${year}-${pad(mo)}-${pad(d)}`, time: `${pad(h)}:${pad(min)}` };
}

module.exports = { parseDate, parseTime, parseFromFilename };
