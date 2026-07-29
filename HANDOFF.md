# QC Pull Consolidator — Handoff

Context dump for continuing this project in a **Claude Code** session. Everything
needed to pick up cold is here; no prior chat required.

---

## 1. Goal

Replace a Viking Forge VBA macro (`CollectingQualityPartPullInfo`) with a proper
offline desktop app. Every week, ~150+ daily QC "Quality Part Pull" `.xlsx`
files are produced (roughly one per hour per day). Today a macro walks a network
folder, opens each file, and appends rows to a master `All` sheet. We're
replacing that with a drag-and-drop GUI app that anyone can run.

**Non-negotiables from the owner (Joe, process engineer):**
- Good GUI so a non-technical backup can run it.
- Drag-drop 150+ files at once → "run the macro" → consolidated store.
- Data stored **year by year**; exportable to csv/xlsx.
- Built-in **validation** so bad data doesn't silently enter the store.
- **Fully offline**; only network call is the updater checking for a new version.
- UI should match his existing **jdot-utilities** app (Electron).

## 2. What the old macro did (for reference)

Five phases: (1) rename daily files from single- to zero-padded date format;
(2) find next empty row on `All` via `CountA`; (3) read last date/time to resume;
(4) loop the month/day/time grid, open each file's `QC Form` sheet, copy 9 cols
into `All`; (5) fix am/pm text times. Known issues we deliberately designed out:
a possible infinite loop in the resume logic, a hardcoded start row (`9839`), an
`Integer` row counter that overflows past 32k rows, and a workbook-name mismatch.

## 3. Decisions locked in

| Decision | Choice |
|---|---|
| Form factor | **Standalone** Electron app, same UI family as jdot-utilities |
| Stack | Electron + `better-sqlite3` + `exceljs` + `electron-updater` (the jdot-utilities / PrintHub pattern) |
| Canonical store | **SQLite** (`qcpull.db`); xlsx/csv are exports, not the source of truth |
| Bad/duplicate rows | **Quarantine** to a Review queue; nothing commits until approved |
| Date/time | Tolerant parser with confidence tiers; filename used as fallback |
| Distribution | NSIS **installer**; point the store dir at a network path for a shared year store |
| Updates | Standard `electron-updater`; offline unless the user checks |

## 4. The 9-column schema (`QC Form` sheet, columns A–I)

`Date, Time, Shift, Forge Order, Press Line, Part Number, Heat Code, Initials, Notes`

## 5. Validation rules — SEEDED FROM REAL DATA

Extracted from the owner's actual master workbook (`All` sheet, 10,667 rows).
All are overridable from the Settings tab; nothing is hard-coded in the pipeline.

- **Shift** ∈ {1, 2, 3} — reject if outside.
- **Press Line** ∈ {1, 3, 4, 5, 7, 9, 11} — reject if outside.
- **Forge Order** — 5–9 digits (5-digit 76%, 7-digit 24%). Off-pattern → warn.
- **Part Number** — `^\d{3,4}-\d{2}$` (99.5%). Off-pattern → warn (real variants exist).
- **Heat Code** — 3–4 letters. Off-pattern → warn.
- **Initials** — 2–4 letters, **optional** (frequently blank). Warn only if present & odd.
- **Date** — must parse and fall within active year ±1. (Real data had 1 bad row: `1900-01-09`.)
- **Time** — must parse to 00:00–23:59.
- **Duplicate** — same `date|time|forge|part|press` row key, or same source-file SHA-256.

Status routing: `reject` or `ambiguous` or `duplicate` → **quarantine**;
`warn` → committed but flagged; `ok` → committed clean.

## 6. File map

```
src/main/
  main.js                 Electron app, IPC handlers, standard updater
  preload.js              contextBridge API (window.qc.*)
  db.js                   SQLite: files / batches / rows tables + queries
  settings.js             deep-merge default rules with user overrides
  pipeline/
    readXlsx.js           read QC Form sheet -> raw rows (preserves raw cell values)
    parseDateTime.js      tolerant date/time normalization + filename fallback
    validate.js           rule engine -> {status, issues}
    dedup.js              fileHash (sha256) + rowKey + isDuplicateRow
    importBatch.js        orchestrates a drop -> classified/staged rows (DB-free, testable)
    exportYear.js         committed rows -> QC_Pull_<year>.xlsx / .csv
src/renderer/             index.html + styles.css + renderer.js (Import/Review/Data/Settings)
config/defaultRules.json  seeded validation config (editable in Settings)
test/pipeline.test.js     40-case battery (parse/validate/dedup)
```

## 7. What's implemented and verified

Ran headless in a sandbox (pure logic, no Electron/native deps):
- **40/40** parser + validator + dedup cases pass, including the operator
  date/time variations (`8:30 am`, `830`, `0830`, `1345`, `5/1/2026`, `05-01-26`,
  `May 1`, `1 May 2026`, Excel serials, junk).
- **End-to-end** `importBatch` on a mixed daily file: clean rows commit, duplicate
  caught, blank/`"lunchtime"` row rescued by filename fallback and flagged, bad
  press line rejected, re-drop of same file skipped.
- **xlsx read + per-year export** round-trip.

## 8. NOT yet done / unproven — start here in Claude Code

1. **Launch the GUI.** Electron + `better-sqlite3` were never run/compiled in the
   sandbox. First task: `npm install` then `npm start`, fix anything that surfaces
   (native rebuild via `electron-builder install-app-deps` is wired as postinstall).
2. **Pixel-match the jdot-utilities theme.** Current `styles.css` is a clean dark
   approximation. Pull the real jdot-utilities renderer CSS and align tokens.
3. **Harden the date/time parser against real data.** Owner will supply 8–10 of
   the ugliest real operator entries; add them as cases to `test/pipeline.test.js`
   and extend `parseDateTime.js` as needed.
4. **Build + smoke-test the installer** (`npm run dist`) and confirm the updater
   feed URL (`build.publish` in package.json → GitHub owner/repo `AxialForge/qc-pull-consolidator`).
5. **Shared-store validation.** Confirm behavior when `behavior.storeDir` points
   at a mapped network drive (WAL mode over SMB, concurrent-run expectations).
6. **Rejected rows UX.** `review:reject` sets status `rejected`; decide whether
   to surface a "rejected" view or purge.

## 9. Run / build

```bash
npm install                 # compiles better-sqlite3 for Electron via postinstall
npm test                    # 40-case battery, no Electron needed
npm start                   # launch the app
npm run dist                # Windows NSIS installer -> dist/
```

## 10. Open questions for the owner

- 8–10 real messy date/time examples (see §8.3).
- The actual jdot-utilities CSS to match (see §8.2).
- Confirm the update/release host (GitHub repo vs. internal).
