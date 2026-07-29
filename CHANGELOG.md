# Changelog

All notable changes to this project are documented here. Versions follow the
`vX.Y.Z` tag-to-release flow; the version of record lives in `package.json`.

## [1.2.0] — 2026-07-29

### Added
- **Review acceptance policy.** New Settings → *Review acceptance* toggles let you
  **auto-allow** flagged inputs so they commit straight to the store instead of
  waiting in Review: *Auto-allow duplicate rows* and *Auto-allow ambiguous
  date/time*. `reject`-level problems (missing/invalid required data) are never
  auto-allowed. An auto-allowed row is tagged so nothing enters silently.
- **Review disposition on every row (`review_note`).** Each row now records how it
  was cleared — `allowed: duplicate` / `allowed: ambiguous` (auto-allowed),
  `no corrections` (approved unchanged) or `corrected` (approved after edits) —
  shown in a new **Review** column in the Data browser. (Added via an automatic,
  backward-compatible database migration.)
- **Export include/exclude for allowed rows.** The export panel has a new
  **Include allowed duplicates** checkbox and the in-range count updates live, so
  a report can leave out auto-allowed duplicate rows without deleting them from
  the store.
- **Sortable, filterable Review queue.** A control bar lets you filter the
  needs-review rows by text and by issue type (Invalid / Ambiguous / Duplicate /
  Warning) and sort by issue severity, date, time, part number, forge order,
  press line, heat code, source file, or import order (ascending/descending) —
  all instant, no reload.
- **Duplicate highlighting.** Rows that share a duplicate key are visually
  grouped — a purple marker on Review cards (with the matching fields emphasised)
  and highlighted rows/cells in the Data browser — so you can see exactly *what*
  is duplicated.

### Changed / Fixed
- **Configurable duplicate-match fields (`behavior.dedupKeyFields`).** Two rows
  count as duplicates only when **all** of the configured columns match; the set
  is editable in Settings. Part Number is in the default set, so rows with
  different part numbers are never treated as duplicates — and you can add
  *Heat Code* so different heats of the same part aren't flagged either.

## [1.1.0] — 2026-07-29

### Added
- **Streaming import with a live progress bar.** Large multi-folder drops
  (thousands of files) are now read and parsed **one file at a time** instead of
  loading every workbook into memory up front, and the UI shows real per-file
  progress. Fixes big imports appearing to hang or "never finish".
- **Searchable data browser** in the Data tab: a scrollable table of committed
  rows with a live search across every column (part #, forge order, initials,
  notes, …), so you can actually see what's in the store — not just export it.
- **Automatic store integrity check on every launch** (`PRAGMA quick_check`),
  surfaced as a "Store health" line in Settings and a prominent warning banner if
  the database is damaged; re-runnable on demand from Settings.
- **Auto-commit clean rows** (new default): valid rows enter the store
  immediately and persist; only genuinely flagged rows (invalid / ambiguous /
  duplicate) wait in Review. Toggle under Settings → Import behavior restores the
  old "hold the whole batch" gate.
- Import accepts **folders** (drag-drop or "Choose folder…") and walks them
  recursively — drop a whole month/week tree at once.
- **Date-range export** for reports: Last/This week (Mon–Sun), Last/This month,
  Year-to-date, This year, All time, or a custom From–To range, with a live
  in-range row count and a descriptive filename. Replaces year-only export.
- Settings reorganized into labeled groups (General / Validation / Store & sync)
  with inline help; journal mode is now a dropdown.

### Changed
- **Review tab redesigned.** Each flagged row is now a card that shows the full,
  readable issue messages (colour-coded by severity) above a fluid grid of
  labeled inputs that reflows with the window — replacing the cramped
  fixed-width table whose tiny pills hid the reason in a tooltip and whose inputs
  never scaled.
- **Settings polished** to match the jdot-utilities look: a store-health card,
  responsive field grid, and On/Off toggles for behavior settings.

### Fixed
- **Review "Reject" button did nothing on invalid rows — real root cause.** Each
  issue chip carries its severity *level* as a CSS class, and one level is
  literally `reject`; the action button used the same bare class, so
  `querySelector('.reject')` matched the issue chip (rendered before the button)
  instead of the button, wiring the click handler to the wrong element. Approve
  was never affected (no level is named `approve`). Buttons now use
  collision-proof classes (`rev-approve` / `rev-reject`) and the handlers query
  within `.rev-grid` / by those classes. Locked by `test/reject-button.test.js`.
  (The earlier HTML-escaping change was correct hardening but was not what broke
  Reject.)

### Added (earlier)
- Initial Electron app: drag-drop import of daily QC "Quality Part Pull" `.xlsx`
  files, tolerant date/time parsing with confidence tiers and filename fallback,
  rule-based validation seeded from real data, duplicate detection (file SHA-256
  + row key), quarantine/Review workflow, per-year SQLite store, and xlsx/csv
  export.
- Light / grey / black theme switcher matching the jdot-utilities design family.
- ISO-style (`YYYY-MM-DD`, `YYYY/MM/DD`) date parsing plus more operator
  date/time variations; test battery grown from 40 to 57 cases.
- `scripts/audit-data.js`: offline audit that runs the pipeline over a year of
  real files and reports deviations.
- Validation rules updated against a full year of real data (11,513 rows):
  forge orders now accept the `FO#####` prefix, and part numbers accept the
  `40-####-01` (3-segment) and `1238.02` (dot) variants. This cut spurious
  warnings from ~2,800 to ~37 (the remainder are genuinely incomplete entries).
- Filename date/time fallback now handles dash-before-time (`01-05-2026-0600`),
  space separators (`03-05 2026 0000`), and non-breaking spaces.
- `electron-updater` wiring pointed at the public `quality-data-manager-releases`
  feed (offline unless the user checks).
- Held-rows batch gate: when auto-commit is off and an import has flagged rows,
  the clean rows are held and committed only from Review — nothing enters silently.
- Rejected rows can be viewed, restored, or permanently deleted from Review.
- Settings "Danger zone": a guarded 3-step Clear-database action (click → type
  `CLEAR` → confirm) that wipes all rows/files/batches — handy for test runs.
- App icon (royal-blue check mark); installer, app, and shortcuts now branded.
- CI release workflow (`.github/workflows/build.yml`): tag `v*` → build on
  Windows → publish to the releases feed.

### Fixed
- SQLite store no longer forces WAL on a network/shared drive (WAL is unsupported
  over SMB/UNC); journal mode is auto-selected and configurable, with a
  `busy_timeout` for concurrent access.

### Changed
- Renamed from "QC Pull Consolidator" to **Quality Data Manager**.
- Pinned `better-sqlite3` to `^13.0.1` for Electron 42 / V8 compatibility.
- Packaging: bundle + `asarUnpack` the native module so the installed app loads
  `better-sqlite3`.
