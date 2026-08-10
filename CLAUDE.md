# Quality Data Manager — project guide

Offline Electron desktop app that replaces the Viking Forge VBA macro
`CollectingQualityPartPullInfo`. It ingests a week's worth of daily QC "Quality
Part Pull" `.xlsx` files (150+ at a drop), reads each file's `QC Form` sheet,
normalizes messy operator dates/times, validates every row against rules seeded
from real data, quarantines bad/duplicate rows to a Review queue, and
consolidates the clean rows into a per-year **SQLite** store that exports to
`.xlsx`/`.csv`. Same window shell and standard auto-updater family as
jdot-utilities; SQLite-is-truth / xlsx-is-export split like PrintHub.

## Non-negotiables

- **Fully offline.** The only network call is the updater checking for a new
  version, and only when the user asks. Never add telemetry or a runtime fetch.
- **SQLite is the source of truth** (`qcpull.db`). xlsx/csv are exports, never
  the canonical store. Don't invert this.
- **Nothing enters the store silently.** `reject` / `ambiguous` / `duplicate`
  rows go to quarantine and only commit after a human approves them in Review.
- **No hard-coded validation.** Every threshold/domain/pattern lives in
  `config/defaultRules.json` and is overridable from Settings. The pipeline reads
  rules; it never inlines a magic number. (The old macro's hardcoded start row
  `9839` and `Integer` counter overflow are exactly what we designed out.)
- **Commit identity is AxialForge**, no Claude attribution — see the global
  `~/.claude/CLAUDE.md`.

## Commands

```bash
npm install        # installs deps; postinstall rebuilds better-sqlite3 for Electron
npm test           # 40-case parser/validator/dedup battery (no Electron needed)
npm start          # launch the app
npm run dist       # Windows NSIS installer -> dist/
```

## Architecture

The pipeline (`src/main/pipeline/`) is deliberately **DB-free and pure** so it
can be unit-tested headless; the Electron main process wires it to SQLite and IPC.
Renderer talks to main only through the `window.qc.*` contextBridge API.

| Path | Responsibility |
|---|---|
| `src/main/main.js` | Electron app, window, IPC handlers, standard updater |
| `src/main/preload.js` | contextBridge — exposes `window.qc.*` to the renderer |
| `src/main/db.js` | SQLite store: `files` / `batches` / `rows` tables + queries |
| `src/main/settings.js` | deep-merge `defaultRules.json` with user overrides |
| `src/main/pipeline/readXlsx.js` | read `QC Form` sheet → raw rows (raw cell values preserved) |
| `src/main/pipeline/parseDateTime.js` | tolerant date/time normalization + filename fallback |
| `src/main/pipeline/validate.js` | rule engine → `{status, issues}` |
| `src/main/pipeline/dedup.js` | file SHA-256 + row key + duplicate detection |
| `src/main/pipeline/importBatch.js` | orchestrates a drop → classified/staged rows (no DB) |
| `src/main/pipeline/exportYear.js` | committed rows → `QC_Pull_<year>.xlsx` / `.csv` |
| `src/renderer/` | `index.html` + `styles.css` + `renderer.js` (Import/Review/Data/Export/About/Settings) |
| `config/defaultRules.json` | seeded validation config, editable in Settings |
| `test/pipeline.test.js` | 40-case battery (parse/validate/dedup) |

**Data flow:** drop → `importBatch` (read → parse → validate → dedup) → `staged`
rows tagged `commit`/`quarantine` → `db.js` persists → Review approves quarantined
rows → `exportYear` writes per-year files.

**Core extension point:** validation and parsing are data-driven. To change a
rule, edit `config/defaultRules.json` (`domains`, `patterns`, `required`,
`dateSanity`, `behavior`) — do **not** add branches to `validate.js`. To teach the
parser a new operator format, add a pattern in `parseDateTime.js` **and** a case
in `test/pipeline.test.js`; confidence tiers (`high` / `ambiguous` / `none`) drive
whether a row commits or quarantines.

The 9-column `QC Form` schema (sheet columns A–I):
`Date, Time, Shift, Forge Order, Press Line, Part Number, Heat Code, Initials, Notes`.

**Data tab (browse/cull) vs Export tab.** The **Data** tab browses the whole
committed store — it pages on scroll (`listCommitted` `limit`/`offset`, no fixed
cap) and its duplicate/issue flagging is computed in **SQLite over the entire
store** (`_committedQuery` builds a `dupkeys` CTE from `behavior.dedupKeyFields`),
so duplicates are caught even when they're pages apart — do **not** revert to the
old renderer-side "duplicates among on-screen rows only" check. Culling is
**two-stage and recoverable**: `cullRows` moves selected committed rows to
`rejected` (restorable / purgeable from Review), and only `deleteRows`
(`data:purge`, the rejected-list "Delete" / "Purge all") removes them for good —
keep those distinct. The **Export** tab is date-range report output only; SQLite
stays the source of truth.

## Releases & auto-update

**Single public repo.** `AxialForge/quality-data-manager` is **public** and holds
both the source and the GitHub Releases the updater reads. `electron-updater`
downloads release assets anonymously (fine for a public repo), so there is **no
separate feed repo** and **no PAT**: `build.publish` in `package.json` points at
this repo, and CI publishes with the built-in `GITHUB_TOKEN` (the workflow's
`permissions: contents: write` grants it write to its own Releases). This
replaced the old two-repo setup (private source + public
`quality-data-manager-releases` feed + a `RELEASES_TOKEN` PAT). Do NOT reintroduce
a separate feed repo or a PAT unless the source goes private again.

`.github/workflows/build.yml` builds on `windows-2022` and publishes on a `v*`
tag (`--publish always`); a manual `workflow_dispatch` run builds without
publishing (`--publish never`) and uploads the installer as an artifact. The
workflow pins the Electron native build to the `v143` MSVC toolset (see the
ClangCL gotcha) so it doesn't depend on the runner having the ClangCL component.
App icon is `build/icon.ico`, regenerated by `node scripts/make-icon.js`.

**Migration note:** the pre-1.2 public feed repo `quality-data-manager-releases`
holds the historical `v1.0.0` release. Clients installed from it point their
updater there; after consolidation, releases publish here instead, so those
clients need a one-time manual install of a 1.2+ build to pick up the new feed.

Two review states beyond quarantine: **held** clean rows (committed only via the
Review banner when `autoCommitCleanBatch` is false and a batch had flagged rows)
and **rejected** rows (kept, restorable, or purged with confirmation). The store's
journal mode auto-selects WAL locally / TRUNCATE on a network share — see the
network-store gotcha.

## Gotchas

Each entry is a bug that cost real debugging time — symptom, cause, why the
obvious fix is wrong.

- **`npm install` dies with `MSB8020: ClangCL toolset cannot be found`.**
  *Cause:* Node 24 for Windows is clang-built, so `process.config.variables.clang == 1`;
  Node's shipped `common.gypi` then forces `msbuild_toolset: ClangCL` into every
  native addon's project, but this machine's VS Build Tools has the clang compiler
  without the ClangCL **MSBuild toolset** integration (only `v143` is registered).
  *Why the obvious fix fails:* a `~/.gyp/include.gypi` override does **nothing** —
  gyp always applies it at lowest precedence, below Node's `common.gypi`.
  *Real fix:* install the VS component "MSBuild support for LLVM (clang-cl)
  toolset". *Quick unblock:* change `'msbuild_toolset': 'ClangCL'` → `'v143'` in
  the cached `common.gypi` for BOTH the Node header cache
  (`%LOCALAPPDATA%\node-gyp\Cache\<ver>\include\node\`) and the Electron header
  cache (`%USERPROFILE%\.electron-gyp\<ver>\include\node\`). Reverts on header
  re-download.

- **Electron build fails `error C2660: 'v8::External::Value': function does not
  take 0 arguments`.** *Cause:* better-sqlite3 ≤ 11.x calls the old V8 signature;
  Electron 42's V8 requires an `Isolate*`. *Fix:* better-sqlite3 must be ≥ 13
  (pinned `^13.0.1`, needs Node ≥ 22). Don't "fix" it by patching the addon
  source — just use a version built for current V8.

- **`electron-builder install-app-deps` prints "Attempting to build a module with
  a space in the path" and skips the build.** *Cause:* `@electron/rebuild`
  refuses paths containing spaces; the app then ships with no / a stale
  `better-sqlite3`. *Why it's sneaky:* node-gyp itself tolerates the space, so a
  manual `node-gyp rebuild` succeeds and masks the problem. *Fix:* keep this repo
  on a **space-free path** (it lives at `D:\quality-data-manager`, deliberately
  NOT under `C:\Users\Joseph Costarella\…` which contains a space).

- **better-sqlite3 13 has no `build/Release/better_sqlite3.node`.** That's normal:
  v13 uses the prebuildify layout — the loaded binary is
  `node_modules/better-sqlite3/prebuilds/win32-x64.node`, and `install-app-deps`
  overwrites it with the Electron-ABI build. Don't chase the missing
  `build/Release` file.

- **Review action buttons must not reuse an issue *level* as a class.** Each
  issue chip renders with its severity level as a CSS class (`reject`,
  `ambiguous`, `duplicate`, `warn`) and the chips render *before* the buttons.
  When the Reject button also used the bare class `reject`,
  `card.querySelector('.reject')` matched the **issue chip** on any invalid row,
  not the button — so the click handler was wired to the wrong element and Reject
  "did nothing" (Approve was fine; no level is named `approve`). This is the real
  cause of the long-standing "approve works but reject doesn't" bug — NOT the HTML
  escaping, which was a separate, correct hardening. Buttons use collision-proof
  classes (`rev-approve` / `rev-reject`); `test/reject-button.test.js` fails if a
  button class ever collides with an issue level again.

- **Review acceptance / disposition.** `classifyDisposition` (`pipeline/classify.js`,
  pure + tested) decides a flagged row's fate from the acceptance policy
  (`behavior.autoAllow.{duplicate,ambiguous}`): `reject` **always** quarantines;
  `duplicate`/`ambiguous` quarantine unless auto-allowed, in which case the row
  commits with a `review_note` ("allowed: …"). Manual approval sets the note too
  (`no corrections` / `corrected`). `review_note` is added by an **additive
  migration** (`_hasColumn` guard in `db.js`) — don't assume older stores have it.
  Export/count take `includeAllowed`; when false they drop rows whose
  `review_note LIKE 'allowed:%'` so a report can omit permitted duplicates without
  deleting them. Duplicate identity is `behavior.dedupKeyFields` (configurable in
  Settings) — Part Number is in the default set, so different part numbers are
  never duplicates.

- **Still escape every value interpolated into renderer HTML** (`esc()` in
  `renderer.js`). The Review cards and Settings are built with template strings,
  and the data is hostile: validation issue messages embed the raw value in
  quotes (`unparseable time: "lunch"`), and cell values can contain `"`/`<`.
  Unescaped, a `"` closes the attribute early and corrupts the row. Never build
  row markup from raw DB values.

- **Import walks folders recursively** (`expandToXlsx` in `main.js`): dropped
  paths may be files OR directories, and `import:run` expands them to
  `.xlsx/.xlsm` before reading. Don't re-add a flat `.xlsx`-only filter on the
  incoming paths — it would drop folders.

- **Import streams file-by-file; never preload all buffers.** `import:run`
  passes `importBatch` a list of `{name, path}` plus a `readBuffer` reader and an
  `onProgress` callback — each workbook's bytes are read only when its turn
  comes, so a drop of thousands of files keeps just one buffer in memory. The old
  code `fs.readFileSync`'d **every** file up front, then parsed synchronously
  with no progress, which ran big month/week drops out of memory and looked
  frozen ("never finishes"). `importBatch` yields (`setImmediate`) between files
  so the progress event reaches the renderer, and honours `deps.signal`
  (AbortSignal). Its orchestration is unit-tested headless in `test/import.test.js`
  — which is why `readXlsx.js` **lazy-requires** exceljs (so the module loads in
  plain node without the workbook engine). Don't move the require back to module
  scope.

- **Auto-commit of clean rows is the default** (`behavior.autoCommitCleanBatch:
  true`). Valid rows commit and persist immediately; only `reject`/`ambiguous`/
  `duplicate` rows quarantine to Review — the "nothing bad enters silently" rule
  still holds. The old default held an **entire** batch uncommitted whenever any
  row was flagged, which made the store look empty after an import. The toggle is
  in Settings → Import behavior; setting it false restores the hold-the-batch gate.

- **Integrity is checked at every launch** (`store.integrityCheck()` →
  `PRAGMA quick_check`, in `main.js` on `whenReady`). The result is cached in
  `integrity`, pushed to the renderer on `did-finish-load` (`integrity:result`)
  and also fetchable via `integrity:get`; a failure raises a global warning
  banner and is shown in Settings → Store health, re-runnable via `integrity:run`.
  Use `quick_check`, not `integrity_check`, so a large shared store doesn't stall
  the boot.

- **Export is date-range based** (`export:range` + `getCommittedByRange`). The
  `date` column is TEXT `YYYY-MM-DD`, so range bounds compare lexically (correct
  chronologically). Weeks are Monday–Sunday, computed in the renderer with a
  local-time ISO helper (NOT `toISOString`, which is UTC and can shift a day).

- **WAL does not work over a network share.** SQLite's WAL needs real shared
  memory, which SMB/UNC filesystems don't provide — yet the shared year store is
  meant to live on a mapped/network path. `db.js` `_setJournalMode` therefore uses
  WAL only for a local path (UNC → TRUNCATE), reads back the mode and falls back to
  TRUNCATE if the FS refused WAL, and sets a `busy_timeout`. Never hard-code
  `journal_mode = WAL` again; it worked locally and would silently corrupt/return
  errors on the shared store. Overridable via the `behavior.journalMode` setting.

- **Artifact name must be space-free** (`build.artifactName` is set to
  `quality-data-manager-${version}.${ext}`). With the default (product name has
  spaces), the on-disk `.exe`, the `path:` in `latest.yml` (hyphenated), and the
  uploaded GitHub asset disagree, and the auto-updater's download 404s. Manual
  install still works, which is why this hides until someone tries to update.

- **Packaging note:** `build.files` in `package.json` lists explicit globs. Make
  sure the native module (`prebuilds/win32-x64.node`) actually lands in the packaged
  app — verify after `npm run dist`, since a custom `files` list can exclude
  `node_modules`.
