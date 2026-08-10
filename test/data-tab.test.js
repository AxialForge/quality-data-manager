'use strict';
// Data-tab store behaviour: whole-store duplicate detection, the "issues only"
// filter, "select all matching" ids, configurable dedup fields, and culling.
// Runs headless in plain node (better-sqlite3 prebuild) — no Electron needed.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Store } = require('../src/main/db');

let pass = 0, fail = 0;
function check(label, cond) { if (cond) pass++; else { fail++; console.log(`  FAIL ${label}`); } }

const dbPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'qdm-')), 'test.db');
const store = new Store(dbPath, { journalMode: 'truncate' });

// Build a committed staged row; override any field.
function row(o = {}) {
  return {
    Date: '2026-01-05', Time: '08:00', Shift: 1, 'Forge Order': 'FO12345',
    'Press Line': 1, 'Part Number': '12-345-67', 'Heat Code': 'ABC', Initials: 'JC', Notes: '',
    rowKey: 'k', _sourceHash: 'h1', _sourceFile: 'f.xlsx', status: 'commit', issues: [], reviewNote: '',
    ...o
  };
}

// Two identical rows (duplicate under the default key), one unique clean row,
// one flagged-but-committed row, one auto-allowed row.
const batch = store.newBatch({ files: 1, committed: 5, quarantined: 0 });
store.insertRows([
  row(),                                                     // dup A
  row(),                                                     // dup B (same key as A)
  row({ 'Part Number': '99-999-99' }),                      // unique/clean
  row({ 'Part Number': '55-555-55', issues: [{ level: 'warn', message: 'odd part' }] }), // flagged
  row({ 'Part Number': '77-777-77', reviewNote: 'allowed: duplicate' })                  // auto-allowed
], batch);

// ---- whole-store duplicate detection ----
const all = store.listCommitted({});
check('lists all committed rows', all.total === 5 && all.rows.length === 5);
const dupCount = all.rows.filter((r) => r.is_dup).length;
check('exactly the two identical rows flag as duplicates', dupCount === 2);
check('unique rows are not flagged', all.rows.filter((r) => r.part_number === '99-999-99')[0].is_dup === 0);

// ---- issues-only filter ----
const issues = store.listCommitted({ issuesOnly: true });
check('issues-only keeps dup + flagged + allowed (2+1+1)', issues.total === 4);
check('issues-only drops the clean unique row',
  !issues.rows.some((r) => r.part_number === '99-999-99'));

// ---- paging spans the whole store (no fixed cap) ----
const p1 = store.listCommitted({ limit: 2, offset: 0 });
const p2 = store.listCommitted({ limit: 2, offset: 2 });
const p3 = store.listCommitted({ limit: 2, offset: 4 });
check('paging returns 2 + 2 + 1', p1.rows.length === 2 && p2.rows.length === 2 && p3.rows.length === 1);
const paged = new Set([...p1.rows, ...p2.rows, ...p3.rows].map((r) => r.id));
check('paging covers every row exactly once', paged.size === 5);
check('total is reported alongside each page', p1.total === 5 && p3.total === 5);

// ---- select-all-matching ids ----
const issueIds = store.committedIds({ issuesOnly: true });
check('committedIds(issuesOnly) returns all 4 issue-row ids', issueIds.length === 4);
check('committedIds respects search', store.committedIds({ search: '99-999-99' }).length === 1);

// ---- configurable dedup fields ----
// Rows sharing everything but Part Number: duplicates only when the key omits it.
const b2 = store.newBatch({ files: 1, committed: 2, quarantined: 0 });
store.deleteRows(all.rows.map((r) => r.id)); // clear the first set
store.insertRows([
  row({ 'Part Number': 'AAA-1' }),
  row({ 'Part Number': 'AAA-2' })
], b2);
const withPart = store.listCommitted({ dedupFields: ['date', 'time', 'forge_order', 'part_number', 'press_line'] });
check('different part numbers are NOT duplicates (part# in key)', withPart.rows.every((r) => r.is_dup === 0));
const withoutPart = store.listCommitted({ dedupFields: ['date', 'time', 'forge_order', 'press_line'] });
check('same rows ARE duplicates when part# is dropped from the key', withoutPart.rows.every((r) => r.is_dup === 1));

// ---- cull (recoverable) then purge (permanent) ----
const before = store.stats().committed;
const cullIds = withoutPart.rows.map((r) => r.id);
const culled = store.cullRows(cullIds);
check('cullRows moves the selected rows out of committed', culled === 2);
check('culled rows leave the committed set', store.stats().committed === before - 2);
check('culled rows are recoverable in the rejected list', store.getRejected().length === 2);
check('cullRows([]) is a safe no-op', store.cullRows([]) === 0);

// A culled row can be restored to the store, or purged for good.
store.setRowStatus(cullIds[0], 'committed');
check('a culled row can be restored', store.stats().committed === before - 1);

const removed = store.deleteRows(store.getRejected().map((r) => r.id));
check('deleteRows permanently removes rejected rows', removed === 1);
check('purged rows are gone from the store', store.getRejected().length === 0);
check('deleteRows([]) is a safe no-op', store.deleteRows([]) === 0);
check('deleteRows ignores bad ids', store.deleteRows(['x', null, NaN]) === 0);

store.close();
try { fs.rmSync(path.dirname(dbPath), { recursive: true, force: true }); } catch { /* best effort */ }

console.log(`\ndata-tab: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
