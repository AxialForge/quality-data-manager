'use strict';
/**
 * Rule engine. Consumes a normalized row + parse confidences and returns:
 *   { status: 'ok' | 'warn' | 'reject', issues: [{level, field, message}] }
 *
 * reject / ambiguous -> quarantine (Review tab)
 * warn               -> committed but flagged
 * ok                 -> committed clean
 *
 * All thresholds come from rules (config/defaultRules.json), never hard-coded.
 */

function validateRow(row, rules) {
  const issues = [];
  const add = (level, field, message) => issues.push({ level, field, message });

  const P = rules.patterns || {};
  const D = rules.domains || {};
  const req = rules.required || [];

  // Required fields present
  for (const f of req) {
    const v = row[f];
    if (v === null || v === undefined || String(v).trim() === '') {
      add('reject', f, `${f} is required but missing`);
    }
  }

  // Date / time parse confidence (set by the parser upstream)
  if (row._dateConfidence === 'none') add('reject', 'Date', row._dateNote || 'date could not be parsed');
  else if (row._dateConfidence === 'ambiguous') add('ambiguous', 'Date', row._dateNote || 'date is ambiguous');

  if (row._timeConfidence === 'none') add('reject', 'Time', row._timeNote || 'time could not be parsed');
  else if (row._timeConfidence === 'ambiguous') add('ambiguous', 'Time', row._timeNote || 'time is ambiguous');

  // Domain checks
  if (D.shift && row.Shift !== null && row.Shift !== undefined && String(row.Shift) !== '') {
    if (!D.shift.map(String).includes(String(row.Shift).trim())) {
      add('reject', 'Shift', `shift "${row.Shift}" not in ${JSON.stringify(D.shift)}`);
    }
  }
  if (D.pressLine && row['Press Line'] !== null && row['Press Line'] !== undefined && String(row['Press Line']) !== '') {
    if (!D.pressLine.map(String).includes(String(row['Press Line']).trim())) {
      add('reject', 'Press Line', `press line "${row['Press Line']}" not in ${JSON.stringify(D.pressLine)}`);
    }
  }

  // Pattern checks -> warnings (real data has rare valid variants)
  const patCheck = (field, key) => {
    const v = row[field];
    if (v === null || v === undefined || String(v).trim() === '') return;
    if (P[key] && !new RegExp(P[key]).test(String(v).trim())) {
      add('warn', field, `${field} "${v}" does not match expected format`);
    }
  };
  patCheck('Part Number', 'partNumber');
  patCheck('Heat Code', 'heatCode');
  patCheck('Forge Order', 'forgeOrder');

  // Initials optional; warn only if present and malformed
  if (row.Initials && P.initials && !new RegExp(P.initials).test(String(row.Initials).trim())) {
    add('warn', 'Initials', `initials "${row.Initials}" look unusual`);
  }

  const status = issues.some((i) => i.level === 'reject' || i.level === 'ambiguous')
    ? 'reject'
    : issues.some((i) => i.level === 'warn') ? 'warn' : 'ok';

  return { status, issues };
}

module.exports = { validateRow };
