'use strict';
const Database = require('better-sqlite3');

/**
 * Canonical store. The .db is the source of truth; xlsx/csv are exports.
 * Same database/UI split pattern as PrintHub.
 */
class Store {
  constructor(dbPath, opts = {}) {
    this.dbPath = dbPath;
    this.db = new Database(dbPath);
    this._setJournalMode(opts.journalMode);
    // Tolerate brief lock contention when several people hit a shared store.
    this.db.pragma('busy_timeout = 5000');
    this._migrate();
  }

  /**
   * WAL is fastest for a local, single-user store — but SQLite's WAL needs real
   * shared memory and does NOT work over a network share (SMB/UNC), which is
   * exactly where the shared year store lives. Fall back to a rollback journal
   * there. `mode` comes from settings: 'auto' (default) | 'wal' | 'truncate' | 'delete'.
   */
  _setJournalMode(mode) {
    const isNetwork = /^\\\\/.test(this.dbPath) || /^\/\//.test(this.dbPath);
    let want = String(mode || 'auto').toLowerCase();
    if (want === 'auto') want = isNetwork ? 'truncate' : 'wal';
    try {
      const got = String(this.db.pragma(`journal_mode = ${want}`, { simple: true })).toLowerCase();
      // If WAL was requested but the filesystem refused it, use a safe rollback journal.
      if (want === 'wal' && got !== 'wal') this.db.pragma('journal_mode = TRUNCATE');
    } catch {
      try { this.db.pragma('journal_mode = TRUNCATE'); } catch { /* leave default */ }
    }
  }

  _migrate() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS files (
        hash TEXT PRIMARY KEY,
        name TEXT,
        imported_at TEXT,
        row_count INTEGER
      );
      CREATE TABLE IF NOT EXISTS batches (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        created_at TEXT,
        source_count INTEGER,
        committed INTEGER,
        quarantined INTEGER
      );
      CREATE TABLE IF NOT EXISTS rows (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        date TEXT, time TEXT, shift TEXT,
        forge_order TEXT, press_line TEXT, part_number TEXT,
        heat_code TEXT, initials TEXT, notes TEXT,
        row_key TEXT, source_hash TEXT, source_file TEXT,
        batch_id INTEGER, status TEXT, issues_json TEXT,
        created_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_rows_key    ON rows(row_key);
      CREATE INDEX IF NOT EXISTS idx_rows_status ON rows(status);
      CREATE INDEX IF NOT EXISTS idx_rows_date   ON rows(date);
      -- The browse/export queries all filter status='committed' then ORDER BY
      -- date, time; this composite lets SQLite serve that filter+sort (and the
      -- paged OFFSET scan) from the index instead of sorting the whole set.
      CREATE INDEX IF NOT EXISTS idx_rows_status_date ON rows(status, date, time);
    `);
    // Additive migration for stores created before review_note existed. A row's
    // review disposition ('allowed: duplicate', 'no corrections', 'corrected',
    // or '' for clean) — recorded so an auto-allowed or reviewed row is visible.
    if (!this._hasColumn('rows', 'review_note')) {
      this.db.exec(`ALTER TABLE rows ADD COLUMN review_note TEXT DEFAULT ''`);
    }
  }

  _hasColumn(table, col) {
    return this.db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col);
  }

  getCommittedRowKeys() {
    const set = new Set();
    for (const r of this.db.prepare(`SELECT row_key FROM rows WHERE status='committed'`).iterate()) {
      set.add(r.row_key);
    }
    return set;
  }

  getImportedFileHashes() {
    const set = new Set();
    for (const r of this.db.prepare(`SELECT hash FROM files`).iterate()) set.add(r.hash);
    return set;
  }

  newBatch(summary) {
    const info = this.db.prepare(
      `INSERT INTO batches (created_at, source_count, committed, quarantined) VALUES (?,?,?,?)`
    ).run(new Date().toISOString(), summary.files, summary.committed, summary.quarantined);
    return info.lastInsertRowid;
  }

  recordFiles(files) {
    const stmt = this.db.prepare(
      `INSERT OR IGNORE INTO files (hash, name, imported_at, row_count) VALUES (?,?,?,?)`
    );
    const now = new Date().toISOString();
    const tx = this.db.transaction((list) => {
      for (const f of list) stmt.run(f.hash, f.name, now, f.rowCount || 0);
    });
    tx(files);
  }

  insertRows(rows, batchId) {
    const stmt = this.db.prepare(`
      INSERT INTO rows (date,time,shift,forge_order,press_line,part_number,heat_code,initials,notes,
        row_key,source_hash,source_file,batch_id,status,issues_json,review_note,created_at)
      VALUES (@date,@time,@shift,@forge_order,@press_line,@part_number,@heat_code,@initials,@notes,
        @row_key,@source_hash,@source_file,@batch_id,@status,@issues_json,@review_note,@created_at)
    `);
    const now = new Date().toISOString();
    const tx = this.db.transaction((list) => {
      for (const r of list) {
        stmt.run({
          date: r.Date ?? '', time: r.Time ?? '', shift: String(r.Shift ?? ''),
          forge_order: String(r['Forge Order'] ?? ''), press_line: String(r['Press Line'] ?? ''),
          part_number: String(r['Part Number'] ?? ''), heat_code: String(r['Heat Code'] ?? ''),
          initials: String(r.Initials ?? ''), notes: String(r.Notes ?? ''),
          row_key: r.rowKey, source_hash: r._sourceHash, source_file: r._sourceFile,
          batch_id: batchId,
          status: r.status === 'commit' ? 'committed' : r.status === 'hold' ? 'held' : 'quarantined',
          issues_json: JSON.stringify(r.issues || []), review_note: r.reviewNote || '', created_at: now
        });
      }
    });
    tx(rows);
  }

  getQuarantined() {
    return this.db.prepare(`SELECT * FROM rows WHERE status='quarantined' ORDER BY id`).all();
  }

  // Clean rows held pending batch review (autoCommitCleanBatch = false).
  getHeld() {
    return this.db.prepare(`SELECT * FROM rows WHERE status='held' ORDER BY id`).all();
  }
  commitHeld() {
    return this.db.prepare(`UPDATE rows SET status='committed' WHERE status='held'`).run().changes;
  }

  // Rows the user explicitly rejected — kept (not deleted) so they can be restored.
  getRejected() {
    return this.db.prepare(`SELECT * FROM rows WHERE status='rejected' ORDER BY id`).all();
  }
  purgeRow(id) {
    return this.db.prepare(`DELETE FROM rows WHERE id=?`).run(id).changes;
  }

  setRowStatus(id, status) {
    this.db.prepare(`UPDATE rows SET status=? WHERE id=?`).run(status, id);
  }

  // Approve a quarantined row into the store, recording how it was cleared
  // ('no corrections' / 'corrected' / 'allowed: …') so the disposition is kept.
  approveRow(id, note) {
    this.db.prepare(`UPDATE rows SET status='committed', review_note=? WHERE id=?`).run(note || '', id);
  }

  updateRow(id, fields) {
    const allowed = ['date', 'time', 'shift', 'forge_order', 'press_line', 'part_number', 'heat_code', 'initials', 'notes', 'row_key', 'status', 'review_note'];
    const keys = Object.keys(fields).filter((k) => allowed.includes(k));
    if (!keys.length) return;
    const set = keys.map((k) => `${k}=@${k}`).join(', ');
    this.db.prepare(`UPDATE rows SET ${set} WHERE id=@id`).run({ ...fields, id });
  }

  // Committed rows whose date falls in [from, to] (inclusive). Either bound may
  // be null/empty for an open end. The date column is TEXT 'YYYY-MM-DD', so
  // lexical comparison is chronological. When `includeAllowed` is false,
  // auto-allowed rows (review_note 'allowed: …', e.g. permitted duplicates) are
  // left out — so a report can exclude them without deleting them from the store.
  getCommittedByRange(from, to, { includeAllowed = true } = {}) {
    const lo = from || '0000-00-00', hi = to || '9999-99-99';
    const allowedClause = includeAllowed ? '' : ` AND (review_note IS NULL OR review_note NOT LIKE 'allowed:%')`;
    const rows = this.db.prepare(
      `SELECT * FROM rows WHERE status='committed' AND date >= ? AND date <= ?${allowedClause} ORDER BY date, time`
    ).all(lo, hi);
    return rows.map((r) => ({
      Date: r.date, Time: r.time, Shift: r.shift, 'Forge Order': r.forge_order,
      'Press Line': r.press_line, 'Part Number': r.part_number, 'Heat Code': r.heat_code,
      Initials: r.initials, Notes: r.notes
    }));
  }

  countCommittedByRange(from, to, { includeAllowed = true } = {}) {
    const lo = from || '0000-00-00', hi = to || '9999-99-99';
    const allowedClause = includeAllowed ? '' : ` AND (review_note IS NULL OR review_note NOT LIKE 'allowed:%')`;
    return this.db.prepare(
      `SELECT COUNT(*) n FROM rows WHERE status='committed' AND date >= ? AND date <= ?${allowedClause}`
    ).get(lo, hi).n;
  }

  stats() {
    const g = (q) => this.db.prepare(q).get().n;
    return {
      committed: g(`SELECT COUNT(*) n FROM rows WHERE status='committed'`),
      quarantined: g(`SELECT COUNT(*) n FROM rows WHERE status='quarantined'`),
      files: g(`SELECT COUNT(*) n FROM files`)
    };
  }

  /**
   * Verify the SQLite file isn't corrupt. Run at every launch so a damaged store
   * (a bad shutdown, a flaky network share) is surfaced immediately rather than
   * discovered mid-export. Uses `quick_check` — nearly as thorough as
   * `integrity_check` but much faster on a large store. Returns
   * `{ ok, detail, rows, checkedAt }`; `detail` is 'ok' or the first problem.
   */
  integrityCheck() {
    const checkedAt = new Date().toISOString();
    try {
      const res = this.db.pragma('quick_check');
      const detail = Array.isArray(res) && res.length ? String(res[0].quick_check ?? res[0]) : 'ok';
      const ok = detail.toLowerCase() === 'ok';
      const rows = this.db.prepare(`SELECT COUNT(*) n FROM rows`).get().n;
      return { ok, detail, rows, checkedAt };
    } catch (e) {
      return { ok: false, detail: e.message, rows: null, checkedAt };
    }
  }

  // Columns a duplicate key may be built from. A whitelist because the field
  // list originates from user settings — this keeps it out of SQL injection
  // territory even though the values are interpolated into the query text.
  static get DEDUP_COLS() {
    return ['date', 'time', 'shift', 'forge_order', 'press_line', 'part_number', 'heat_code', 'initials', 'notes'];
  }

  // Build the SQL expression that yields a row's duplicate key from the given
  // columns (lower/trimmed, joined by an unlikely separator). Falls back to the
  // default dedup set when nothing valid is supplied. Mirrors the renderer's
  // keyOf(); computed in SQLite so duplicate detection spans the WHOLE store,
  // not just the rows currently on screen.
  _dedupKeyExpr(fields) {
    const cols = (Array.isArray(fields) ? fields : []).filter((c) => Store.DEDUP_COLS.includes(c));
    const use = cols.length ? cols : ['date', 'time', 'forge_order', 'part_number', 'press_line'];
    return use.map((c) => `lower(trim(coalesce(${c},'')))`).join(` || char(31) || `);
  }

  // Shared WHERE/CTE builder for the committed-row browse. Returns the dupkeys
  // CTE, the per-row `is_dup` boolean expression, the WHERE clause and its
  // params. `issuesOnly` narrows to rows worth attention: a duplicate of another
  // committed row, an auto-allowed row, or a row that carried validation issues.
  _committedQuery({ search = '', from = null, to = null, issuesOnly = false, dedupFields = null } = {}) {
    const keyExpr = this._dedupKeyExpr(dedupFields);
    const dupCte = `WITH dupkeys AS (SELECT ${keyExpr} AS dkey FROM rows WHERE status='committed' GROUP BY dkey HAVING COUNT(*) > 1)`;
    const isDupExpr = `((${keyExpr}) IN (SELECT dkey FROM dupkeys))`;
    const hasIssuesExpr = `(issues_json IS NOT NULL AND issues_json <> '' AND issues_json <> '[]')`;
    const allowedExpr = `(review_note LIKE 'allowed:%')`;

    const where = [`status='committed'`];
    const params = {};
    if (from) { where.push(`date >= @from`); params.from = from; }
    if (to) { where.push(`date <= @to`); params.to = to; }
    const term = String(search || '').trim();
    if (term) {
      params.q = `%${term}%`;
      where.push(`(date LIKE @q OR time LIKE @q OR shift LIKE @q OR forge_order LIKE @q
        OR press_line LIKE @q OR part_number LIKE @q OR heat_code LIKE @q
        OR initials LIKE @q OR notes LIKE @q OR review_note LIKE @q)`);
    }
    if (issuesOnly) where.push(`(${isDupExpr} OR ${hasIssuesExpr} OR ${allowedExpr})`);
    return { dupCte, isDupExpr, clause: where.join(' AND '), params };
  }

  /**
   * Browse committed rows for the Data tab. Optional case-insensitive `search`
   * matches any text column; optional `from`/`to` bound the date. `issuesOnly`
   * restricts to duplicate/auto-allowed/flagged rows. Each row carries an
   * `is_dup` flag (computed over the whole store) so the UI can highlight
   * duplicated data even while paging. Returns a `limit`/`offset` page plus the
   * full `total`, so the Data tab can page through the ENTIRE store on scroll
   * rather than stopping at a fixed cap.
   */
  listCommitted({ search = '', from = null, to = null, limit = 200, offset = 0, issuesOnly = false, dedupFields = null } = {}) {
    const { dupCte, isDupExpr, clause, params } = this._committedQuery({ search, from, to, issuesOnly, dedupFields });
    const total = this.db.prepare(`${dupCte} SELECT COUNT(*) n FROM rows WHERE ${clause}`).get(params).n;
    const rows = this.db.prepare(
      `${dupCte}
       SELECT id,date,time,shift,forge_order,press_line,part_number,heat_code,initials,notes,review_note,issues_json,
         ${isDupExpr} AS is_dup
       FROM rows WHERE ${clause} ORDER BY date DESC, time DESC, id DESC LIMIT @limit OFFSET @offset`
    ).all({ ...params, limit, offset });
    return { rows, total, limit, offset };
  }

  /**
   * Every committed row id matching the same filter as listCommitted (no paging).
   * Backs the Data tab's "select all matching" so a cull can target every issue
   * row, not just the ones scrolled into view.
   */
  committedIds({ search = '', from = null, to = null, issuesOnly = false, dedupFields = null } = {}) {
    const { dupCte, clause, params } = this._committedQuery({ search, from, to, issuesOnly, dedupFields });
    return this.db.prepare(
      `${dupCte} SELECT id FROM rows WHERE ${clause} ORDER BY date DESC, time DESC, id DESC`
    ).all(params).map((r) => r.id);
  }

  /**
   * Cull committed rows (the Data tab's "cull selected") by moving them to the
   * `rejected` state instead of deleting them, so a mistaken cull is recoverable
   * from Review (restore) and only permanently removed via an explicit purge.
   * Only committed rows are affected. Returns the count culled.
   */
  cullRows(ids) {
    const clean = (Array.isArray(ids) ? ids : []).map(Number).filter((n) => Number.isInteger(n));
    if (!clean.length) return 0;
    const stmt = this.db.prepare(`UPDATE rows SET status='rejected' WHERE id=? AND status='committed'`);
    return this.db.transaction((list) => {
      let n = 0;
      for (const id of list) n += stmt.run(id).changes;
      return n;
    })(clean);
  }

  /**
   * Permanently delete rows by id — the irreversible half of culling. Reached
   * from the rejected list's purge (single or "purge all"), always behind an
   * explicit confirmation. Returns the count removed.
   */
  deleteRows(ids) {
    const clean = (Array.isArray(ids) ? ids : []).map(Number).filter((n) => Number.isInteger(n));
    if (!clean.length) return 0;
    const stmt = this.db.prepare(`DELETE FROM rows WHERE id=?`);
    const removed = this.db.transaction((list) => {
      let n = 0;
      for (const id of list) n += stmt.run(id).changes;
      return n;
    })(clean);
    try { this.db.pragma('wal_checkpoint(TRUNCATE)'); } catch { /* non-WAL store */ }
    return removed;
  }

  /**
   * Wipe every row, file record, and batch — a full data reset (schema and
   * settings are kept). Returns the number of rows removed. Guarded in the UI
   * behind a deliberate 3-step confirmation; useful for clearing test imports.
   */
  clearAll() {
    const removed = this.db.transaction(() => {
      const n = this.db.prepare(`DELETE FROM rows`).run().changes;
      this.db.prepare(`DELETE FROM files`).run();
      this.db.prepare(`DELETE FROM batches`).run();
      // reset AUTOINCREMENT counters so a fresh test starts at id 1
      try { this.db.prepare(`DELETE FROM sqlite_sequence`).run(); } catch { /* no sequence table yet */ }
      return n;
    })();
    try { this.db.pragma('wal_checkpoint(TRUNCATE)'); } catch { /* non-WAL store */ }
    return removed;
  }

  close() { this.db.close(); }
}

module.exports = { Store };
