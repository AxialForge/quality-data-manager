'use strict';
const assert = require('assert');
const { parseDate, parseTime, parseFromFilename } = require('../src/main/pipeline/parseDateTime');
const { validateRow } = require('../src/main/pipeline/validate');
const { rowKey, isDuplicateRow } = require('../src/main/pipeline/dedup');
const rules = require('../config/defaultRules.json');
const opts = { activeYear: 2026, minYearOffset: -1, maxYearOffset: 1 };

let pass = 0, fail = 0;
function check(label, got, want) {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) { pass++; }
  else { fail++; console.log(`  FAIL ${label}\n       got  ${g}\n       want ${w}`); }
}
function conf(label, r, value, confidence) {
  check(label, { value: r.value, confidence: r.confidence }, { value, confidence });
}

console.log('TIME — operator variations');
conf('8:30 am',        parseTime('8:30 am'),  '08:30', 'high');
conf('8:30am',         parseTime('8:30am'),   '08:30', 'high');
conf('1:45 PM',        parseTime('1:45 PM'),  '13:45', 'high');
conf('830',            parseTime('830'),      '08:30', 'high');
conf('0830',           parseTime('0830'),     '08:30', 'high');
conf('1345',           parseTime('1345'),     '13:45', 'high');
conf('8',              parseTime('8'),        '08:00', 'high');
conf('12:00 am',       parseTime('12:00 am'), '00:00', 'high');
conf('12 pm',          parseTime('12 pm'),    '12:00', 'high');
conf('8.30',           parseTime('8.30'),     '08:30', 'high');
conf('excel .5 serial',parseTime(0.5),        '12:00', 'high');
conf('excel 2300 int', parseTime(2300),       '23:00', 'high');
conf('Date obj 13:05', parseTime(new Date(Date.UTC(2026,0,1,13,5))), '13:05', 'high');
conf('8:30p no space', parseTime('8:30p'),    '20:30', 'high');
conf('1230pm',         parseTime('1230pm'),   '12:30', 'high');
conf('0000 midnight',  parseTime('0000'),     '00:00', 'high');
conf('23:59',          parseTime('23:59'),    '23:59', 'high');
conf('8 AM caps',      parseTime('8 AM'),     '08:00', 'high');
conf('garbage',        parseTime('lunch'),    null,    'none');
conf('empty',          parseTime(''),         null,    'none');

console.log('DATE — operator variations');
conf('5/1/2026',   parseDate('5/1/2026', opts),   '2026-05-01', 'high');
conf('05-01-26',   parseDate('05-01-26', opts),   '2026-05-01', 'high');
conf('5.1.26',     parseDate('5.1.26', opts),     '2026-05-01', 'high');
conf('5/1 no year',parseDate('5/1', opts),        '2026-05-01', 'high');
conf('May 1',      parseDate('May 1', opts),      '2026-05-01', 'high');
conf('May 1 2026', parseDate('May 1 2026', opts), '2026-05-01', 'high');
conf('1 May 2026', parseDate('1 May 2026', opts), '2026-05-01', 'high');
conf('13/5 -> D/M',parseDate('13/5/2026', opts),  '2026-05-13', 'high'); // first field >12
conf('1900 anomaly', parseDate(new Date(Date.UTC(1900,0,9)), opts), '1900-01-09', 'ambiguous');
conf('ISO 2026-05-01', parseDate('2026-05-01', opts), '2026-05-01', 'high');
conf('ISO slash 2026/5/1', parseDate('2026/5/1', opts), '2026-05-01', 'high');
conf('ISO bad month', parseDate('2026-13-01', opts), null,        'none');
conf('May 1st ordinal', parseDate('May 1st', opts),  '2026-05-01', 'high');
conf('1-May-26',     parseDate('1-May-26', opts),    '2026-05-01', 'high');
conf('out-of-window year', parseDate('5/1/2030', opts), '2030-05-01', 'ambiguous');
conf('bad both>12', parseDate('13/14/26', opts),  null,         'none');
conf('garbage date',parseDate('sometime', opts),  null,         'none');

console.log('FILENAME fallback');
check('mm-dd-yyyy HHMM', parseFromFilename('05-01-2026 0800.xlsx'), { date: '2026-05-01', time: '08:00' });
check('single digit + (2)', parseFromFilename('5-1-2026 800 (2).xlsx'), { date: '2026-05-01', time: '08:00' });
check('dash before time', parseFromFilename('01-05-2026-0600.xlsx'), { date: '2026-01-05', time: '06:00' });
check('space as separator', parseFromFilename('03-05 2026 0000.xlsx'), { date: '2026-03-05', time: '00:00' });
check('no match', parseFromFilename('random.xlsx'), null);

console.log('VALIDATE — status routing');
function mkrow(over) {
  return Object.assign({
    Date: '2026-05-01', Time: '08:00', Shift: 3, 'Forge Order': '19372',
    'Press Line': 4, 'Part Number': '1303-03', 'Heat Code': 'PKS', Initials: 'YM', Notes: '',
    _dateConfidence: 'high', _timeConfidence: 'high'
  }, over || {});
}
check('clean -> ok',        validateRow(mkrow(), rules).status, 'ok');
check('bad press -> reject',validateRow(mkrow({ 'Press Line': 2 }), rules).status, 'reject');
check('bad shift -> reject',validateRow(mkrow({ Shift: 4 }), rules).status, 'reject');
check('missing part -> reject', validateRow(mkrow({ 'Part Number': '' }), rules).status, 'reject');
check('odd part -> warn',   validateRow(mkrow({ 'Part Number': 'ABC123' }), rules).status, 'warn');
check('FO-prefixed forge ok', validateRow(mkrow({ 'Forge Order': 'FO19489' }), rules).status, 'ok');
check('3-segment part ok',  validateRow(mkrow({ 'Part Number': '40-1347-01' }), rules).status, 'ok');
check('dot-separator part ok', validateRow(mkrow({ 'Part Number': '1238.02' }), rules).status, 'ok');
check('bare part -> warn',  validateRow(mkrow({ 'Part Number': '1444' }), rules).status, 'warn');
check('ambig date -> reject(quarantine)', validateRow(mkrow({ _dateConfidence: 'ambiguous' }), rules).status, 'reject');
check('none time -> reject',validateRow(mkrow({ _timeConfidence: 'none' }), rules).status, 'reject');
check('blank initials ok',  validateRow(mkrow({ Initials: '' }), rules).status, 'ok');

console.log('DEDUP');
const committed = new Set(); const batch = new Set();
const r1 = mkrow(); committed.add(rowKey(r1));
check('same row dup', isDuplicateRow(mkrow(), committed, batch), true);
check('diff row ok',  isDuplicateRow(mkrow({ Time: '09:00' }), committed, batch), false);
check('repeat within batch dup', isDuplicateRow(mkrow({ Time: '09:00' }), committed, batch), true);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
