'use strict';
const { readQcForm } = require('./readXlsx');
const { parseDate, parseTime, parseFromFilename } = require('./parseDateTime');
const { validateRow } = require('./validate');
const { fileHash, rowKey, isDuplicateRow } = require('./dedup');
const { classifyDisposition } = require('./classify');

/**
 * Process a drop of files into classified, staged rows — without touching the DB.
 * The caller (main process) then commits clean rows and holds quarantined ones
 * for the Review tab.
 *
 * Files are processed **one at a time**. Each file's buffer is either supplied
 * directly (`file.buffer`) or read lazily on demand via `deps.readBuffer(file)`
 * — the lazy path keeps only a single file's bytes in memory at once, so a drop
 * of thousands of files (a whole month/week tree) no longer loads every
 * workbook into RAM before parsing (which is what made big imports "never
 * finish" or run the process out of memory). `deps.onProgress` is invoked after
 * each file so the UI can show a live progress bar instead of a frozen spinner.
 *
 * @param {Array<{name:string, buffer?:Buffer}>} files
 * @param {object} deps { rules, committedRowKeys:Set, importedFileHashes:Set,
 *                        readBuffer?:(file)=>Buffer|Promise<Buffer>,
 *                        onProgress?:(p)=>void, signal?:AbortSignal }
 * @returns {Promise<{summary, staged, skippedFiles}>}
 */
async function importBatch(files, deps) {
  const { rules } = deps;
  const committedRowKeys = deps.committedRowKeys || new Set();
  const importedFileHashes = deps.importedFileHashes || new Set();
  const readBuffer = deps.readBuffer;
  const onProgress = typeof deps.onProgress === 'function' ? deps.onProgress : null;
  const signal = deps.signal;
  const batchKeys = new Set();

  const staged = [];
  const skippedFiles = [];
  let committed = 0, quarantined = 0;

  const opts = {
    activeYear: rules.activeYear,
    minYearOffset: rules.dateSanity?.minYearOffset,
    maxYearOffset: rules.dateSanity?.maxYearOffset
  };
  const useFilename = rules.behavior?.useFilenameAsDateTimeFallback !== false;
  const autoAllow = rules.behavior?.autoAllow || {};
  const dedupFields = rules.behavior?.dedupKeyFields; // undefined → dedup default

  const total = files.length;
  let done = 0;
  const report = (name) => {
    done++;
    if (onProgress) onProgress({ done, total, file: name, committed, quarantined, skipped: skippedFiles.length });
  };

  for (const f of files) {
    if (signal?.aborted) break;

    // Pull the bytes for just this file. When a reader is supplied we never hold
    // more than one workbook's buffer at a time.
    let buffer = f.buffer;
    if (!buffer && readBuffer) {
      try { buffer = await readBuffer(f); }
      catch (e) { skippedFiles.push({ name: f.name, reason: `could not read file: ${e.message}` }); report(f.name); continue; }
    }
    if (!buffer) { skippedFiles.push({ name: f.name, reason: 'no file contents' }); report(f.name); continue; }

    const hash = fileHash(buffer);
    if (importedFileHashes.has(hash)) {
      skippedFiles.push({ name: f.name, reason: 'file already imported (same contents)' });
      report(f.name);
      continue;
    }

    let read;
    try {
      read = await readQcForm(buffer, rules);
    } catch (e) {
      skippedFiles.push({ name: f.name, reason: `could not read: ${e.message}` });
      report(f.name);
      continue;
    }

    const fnGuess = useFilename ? parseFromFilename(f.name) : null;

    for (const raw of read.rows) {
      const d = parseDate(raw.Date, opts);
      const t = parseTime(raw.Time);

      // filename fallback when the operator entry is unusable
      let dateVal = d.value, dateConf = d.confidence, dateNote = d.note;
      let timeVal = t.value, timeConf = t.confidence, timeNote = t.note;
      if (fnGuess) {
        if ((dateConf === 'none' || dateConf === 'ambiguous') && fnGuess.date) {
          dateVal = fnGuess.date; dateConf = 'ambiguous';
          dateNote = `used filename date ${fnGuess.date} (operator entry: "${raw.Date}")`;
        }
        if ((timeConf === 'none' || timeConf === 'ambiguous') && fnGuess.time) {
          timeVal = fnGuess.time; timeConf = 'ambiguous';
          timeNote = `used filename time ${fnGuess.time} (operator entry: "${raw.Time}")`;
        }
      }

      const row = {
        Date: dateVal, Time: timeVal,
        Shift: raw.Shift, 'Forge Order': raw['Forge Order'], 'Press Line': raw['Press Line'],
        'Part Number': raw['Part Number'], 'Heat Code': raw['Heat Code'],
        Initials: raw.Initials, Notes: raw.Notes,
        _dateConfidence: dateConf, _dateNote: dateNote,
        _timeConfidence: timeConf, _timeNote: timeNote,
        _sourceFile: f.name, _sourceHash: hash, _sourceRow: raw._sourceRow
      };

      const v = validateRow(row, rules);
      const dup = isDuplicateRow(row, committedRowKeys, batchKeys, dedupFields);

      const issues = [...v.issues];
      if (dup) issues.push({ level: 'duplicate', field: '*', message: 'row already present' });

      // Disposition honours the review-acceptance policy: reject always
      // quarantines, duplicate/ambiguous quarantine unless auto-allowed. An
      // auto-allowed row commits with a note recording why it was let through.
      const disp = classifyDisposition({
        hasReject: issues.some((i) => i.level === 'reject'),
        hasAmbiguous: issues.some((i) => i.level === 'ambiguous'),
        hasWarn: issues.some((i) => i.level === 'warn'),
        isDup: dup
      }, autoAllow);

      row.status = disp.status;         // 'commit' | 'quarantine'
      row.reviewNote = disp.reviewNote; // '' unless auto-allowed
      row.issues = issues;
      row.rowKey = rowKey(row, dedupFields);
      staged.push(row);
      if (disp.status === 'commit') committed++; else quarantined++;
    }

    report(f.name);
    // Yield to the event loop between files so the main process can flush the
    // progress event to the renderer and stay responsive on a large drop.
    await new Promise((r) => setImmediate(r));
  }

  return {
    summary: { files: files.length, skippedFiles: skippedFiles.length, rows: staged.length, committed, quarantined },
    staged,
    skippedFiles
  };
}

module.exports = { importBatch };
