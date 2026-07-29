'use strict';
const crypto = require('crypto');

/** SHA-256 of a file's bytes — identifies a source file regardless of its name. */
function fileHash(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

// Which fields make two rows "the same". Two rows count as duplicates only when
// EVERY one of these fields matches — so a differing Part Number (it's in the
// default set) always makes rows distinct. Overridable per-install via
// behavior.dedupKeyFields so a site can widen the key (e.g. add "Heat Code" so
// two heats of the same part in one forge order aren't treated as duplicates)
// or narrow it.
const DEFAULT_KEY_FIELDS = ['Date', 'Time', 'Forge Order', 'Part Number', 'Press Line'];

/** Stable identity for a single consolidated row, over the given fields. */
function rowKey(row, fields = DEFAULT_KEY_FIELDS) {
  const f = Array.isArray(fields) && fields.length ? fields : DEFAULT_KEY_FIELDS;
  return f.map((name) => String(row[name] ?? '').trim()).join('|');
}

/**
 * Given the set of row keys already committed (a Set) plus keys seen earlier in
 * THIS batch, decide whether a row is a duplicate. `fields` selects which
 * columns define identity (defaults to DEFAULT_KEY_FIELDS).
 */
function isDuplicateRow(row, committedKeys, batchKeys, fields = DEFAULT_KEY_FIELDS) {
  const k = rowKey(row, fields);
  if (committedKeys.has(k) || batchKeys.has(k)) return true;
  batchKeys.add(k);
  return false;
}

module.exports = { fileHash, rowKey, isDuplicateRow, DEFAULT_KEY_FIELDS };
