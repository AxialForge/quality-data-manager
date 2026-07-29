'use strict';
// Tests for the review-acceptance policy (classifyDisposition) and the
// configurable duplicate key (dedup). Both are pure — no DB, no Electron.
const assert = require('assert');
const { classifyDisposition } = require('../src/main/pipeline/classify');
const { rowKey, isDuplicateRow } = require('../src/main/pipeline/dedup');

let pass = 0, fail = 0;
function check(label, got, want) {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) pass++; else { fail++; console.log(`  FAIL ${label}\n       got  ${g}\n       want ${w}`); }
}

console.log('ACCEPTANCE — classifyDisposition');
// reject can never be auto-allowed, even if duplicate/ambiguous are
check('reject always quarantines',
  classifyDisposition({ hasReject: true, isDup: true }, { duplicate: true, ambiguous: true }),
  { status: 'quarantine', reviewNote: '' });

// duplicate: quarantine by default, commit-with-note when allowed
check('duplicate quarantines when not allowed',
  classifyDisposition({ isDup: true }, {}),
  { status: 'quarantine', reviewNote: '' });
check('duplicate auto-allowed commits with note',
  classifyDisposition({ isDup: true }, { duplicate: true }),
  { status: 'commit', reviewNote: 'allowed: duplicate' });

// ambiguous: same shape
check('ambiguous quarantines when not allowed',
  classifyDisposition({ hasAmbiguous: true }, {}),
  { status: 'quarantine', reviewNote: '' });
check('ambiguous auto-allowed commits with note',
  classifyDisposition({ hasAmbiguous: true }, { ambiguous: true }),
  { status: 'commit', reviewNote: 'allowed: ambiguous' });

// both allowed → both listed in the note
check('duplicate + ambiguous both allowed',
  classifyDisposition({ isDup: true, hasAmbiguous: true }, { duplicate: true, ambiguous: true }),
  { status: 'commit', reviewNote: 'allowed: duplicate, ambiguous' });

// a clean/warn-only row commits with no note
check('clean row commits, no note',
  classifyDisposition({ hasWarn: true }, {}),
  { status: 'commit', reviewNote: '' });

// mixed: dup allowed but an ambiguous date is NOT → still quarantine
check('one allowed, one not → quarantine',
  classifyDisposition({ isDup: true, hasAmbiguous: true }, { duplicate: true }),
  { status: 'quarantine', reviewNote: '' });

console.log('DEDUP — configurable key');
const base = { Date: '2026-01-05', Time: '08:30', 'Forge Order': 'FO12345', 'Part Number': '12-345-01', 'Press Line': '3', 'Heat Code': 'ABCD' };
const diffPart = { ...base, 'Part Number': '99-999-99' };
const diffHeat = { ...base, 'Heat Code': 'ZZZZ' };

// A different Part Number always makes rows distinct (it's in the default key).
check('different part number → different key',
  rowKey(base) === rowKey(diffPart), false);

// With the default key, two heats of the same part collide (a false duplicate);
// adding Heat Code to the key separates them.
const withHeat = ['Date', 'Time', 'Forge Order', 'Part Number', 'Press Line', 'Heat Code'];
check('default key: same part, diff heat → collide', rowKey(base) === rowKey(diffHeat), true);
check('heat in key: same part, diff heat → distinct', rowKey(base, withHeat) === rowKey(diffHeat, withHeat), false);

// isDuplicateRow honours the field list end-to-end
(() => {
  const committed = new Set();
  const batch = new Set();
  check('first row not a dup', isDuplicateRow(base, committed, batch, withHeat), false);
  check('same-part diff-heat not a dup (heat in key)', isDuplicateRow(diffHeat, committed, batch, withHeat), false);
  check('exact repeat is a dup', isDuplicateRow(base, committed, batch, withHeat), true);
})();

console.log(`\nacceptance: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
