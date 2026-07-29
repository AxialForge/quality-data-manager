'use strict';
// Orchestration tests for importBatch's streaming behaviour: lazy per-file
// reading (bounded memory), progress reporting, skip accounting, and abort.
// These exercise the paths that made large multi-folder drops "never finish"
// without needing the exceljs workbook engine — every file here is resolved
// before the parse step (already-imported, unreadable, or the run is aborted).
const assert = require('assert');
const { importBatch } = require('../src/main/pipeline/importBatch');
const { fileHash } = require('../src/main/pipeline/dedup');
const rules = require('../config/defaultRules.json');

let pass = 0, fail = 0;
async function test(name, fn) {
  try { await fn(); pass++; }
  catch (e) { fail++; console.log(`  FAIL ${name}\n       ${e.message}`); }
}

(async () => {
  // Lazy read: buffer is fetched via readBuffer only when not already supplied,
  // exactly once per file, and progress fires once per file with a rising count.
  await test('reads lazily, one file at a time, with progress', async () => {
    const buf = Buffer.from('already-imported-contents');
    const seen = new Set([fileHash(buf)]);         // pretend it's already in the store
    const files = [{ name: 'a.xlsx' }, { name: 'b.xlsx' }, { name: 'c.xlsx' }];
    const reads = [];
    const progress = [];
    const res = await importBatch(files, {
      rules,
      importedFileHashes: seen,
      readBuffer: (f) => { reads.push(f.name); return buf; },
      onProgress: (p) => progress.push(p)
    });
    assert.deepStrictEqual(reads, ['a.xlsx', 'b.xlsx', 'c.xlsx'], 'each file read exactly once, in order');
    assert.strictEqual(progress.length, 3, 'progress fires once per file');
    assert.deepStrictEqual(progress.map((p) => p.done), [1, 2, 3], 'done rises monotonically');
    assert.ok(progress.every((p) => p.total === 3), 'total is the file count');
    assert.strictEqual(res.summary.files, 3);
    assert.strictEqual(res.skippedFiles.length, 3, 'all three skipped as already-imported');
    assert.strictEqual(res.staged.length, 0);
  });

  // A file whose bytes can't be read is skipped with a reason — it does not
  // abort the whole batch (one bad file used to be able to sink a drop).
  await test('unreadable file is skipped, batch continues', async () => {
    const good = Buffer.from('x');
    const files = [{ name: 'bad.xlsx' }, { name: 'ok.xlsx' }];
    const res = await importBatch(files, {
      rules,
      importedFileHashes: new Set([fileHash(good)]),
      readBuffer: (f) => { if (f.name === 'bad.xlsx') throw new Error('EACCES'); return good; }
    });
    assert.strictEqual(res.skippedFiles.length, 2);
    assert.match(res.skippedFiles[0].reason, /could not read file: EACCES/);
    assert.strictEqual(res.skippedFiles[1].reason, 'file already imported (same contents)');
  });

  // An aborted signal stops the loop early — the renderer can cancel a runaway
  // import instead of waiting for thousands of files.
  await test('aborts partway through', async () => {
    const buf = Buffer.from('y');
    const ctrl = new AbortController();
    const files = Array.from({ length: 10 }, (_, i) => ({ name: `f${i}.xlsx` }));
    let count = 0;
    const res = await importBatch(files, {
      rules,
      importedFileHashes: new Set([fileHash(buf)]),
      readBuffer: () => buf,
      onProgress: () => { if (++count === 3) ctrl.abort(); },
      signal: ctrl.signal
    });
    assert.ok(res.summary.files === 10);
    assert.ok(count >= 3 && count < 10, `stopped early (processed ${count})`);
  });

  console.log(`\nimport: ${pass} passed, ${fail} failed`);
  if (fail) process.exit(1);
})();
