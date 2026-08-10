'use strict';
const $ = (s) => document.querySelector(s);
const $$ = (s) => Array.from(document.querySelectorAll(s));
// Escape text before putting it in HTML attributes/markup. Quarantined rows carry
// issue messages with embedded quotes (e.g. unparseable time: "lunch"); without
// this the quote closed the attribute early and mangled the row (the Reject button
// after it stopped working).
const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

// ---- theme (light | grey | black) — persisted in settings, applied at boot ----
function applyTheme(name) {
  const theme = ['light', 'grey', 'black'].includes(name) ? name : 'grey';
  document.documentElement.dataset.theme = theme;
  $$('#themebar button').forEach((b) => b.classList.toggle('active', b.dataset.themeSet === theme));
}
$$('#themebar button').forEach((b) => b.addEventListener('click', () => {
  applyTheme(b.dataset.themeSet);
  window.qc.settings.save({ theme: b.dataset.themeSet });
}));
(async () => { try { const s = await window.qc.settings.get(); applyTheme(s.theme); } catch { applyTheme('grey'); } })();

// ---- tabs ----
$$('.tab').forEach((t) => t.addEventListener('click', () => {
  $$('.tab').forEach((x) => x.classList.remove('active'));
  $$('.panel').forEach((x) => x.classList.remove('active'));
  t.classList.add('active');
  $('#' + t.dataset.tab).classList.add('active');
  if (t.dataset.tab === 'review') loadReview();
  if (t.dataset.tab === 'data') loadData();
  if (t.dataset.tab === 'export') loadExport();
  if (t.dataset.tab === 'about') loadAbout();
  if (t.dataset.tab === 'settings') loadSettings();
}));

// ---- import (drag-drop) ----
const dz = $('#dropzone');
['dragenter', 'dragover'].forEach((e) => dz.addEventListener(e, (ev) => { ev.preventDefault(); dz.classList.add('drag'); }));
['dragleave', 'drop'].forEach((e) => dz.addEventListener(e, () => dz.classList.remove('drag')));
dz.addEventListener('drop', (ev) => {
  ev.preventDefault();
  const paths = Array.from(ev.dataTransfer.files).map((f) => window.qc.pathForFile(f));
  runImport(paths);
});
$('#browseBtn').addEventListener('click', () => $('#fileInput').click());
$('#fileInput').addEventListener('change', (ev) => {
  const paths = Array.from(ev.target.files).map((f) => window.qc.pathForFile(f));
  runImport(paths);
});
$('#browseFolderBtn').addEventListener('click', async () => {
  const dirs = await window.qc.pickFolder();     // folders are walked recursively in main
  if (dirs && dirs.length) runImport(dirs);
});

// ---- live import progress (large drops stream file-by-file) ----
const prog = { el: $('#importProgress'), bar: $('#ipBar'), label: $('#ipLabel'), count: $('#ipCount'), file: $('#ipFile') };
function showProgress(on) { prog.el.classList.toggle('hidden', !on); }
window.qc.onImportProgress((p) => {
  showProgress(true);
  const total = p.total || 0;
  const pct = total ? Math.round((p.done / total) * 100) : 0;
  prog.bar.style.width = pct + '%';
  prog.label.textContent = p.done >= total && total ? 'Finishing…' : 'Importing…';
  prog.count.textContent = total ? `${p.done} / ${total} files (${pct}%)` : '';
  prog.file.textContent = p.file ? `Reading ${p.file}` : '';
});

async function runImport(paths) {
  if (!paths.length) return;
  const box = $('#importResult');
  box.classList.add('hidden');
  showProgress(true);
  prog.bar.style.width = '0%';
  prog.count.textContent = '';
  prog.label.textContent = 'Preparing…';
  prog.file.textContent = '';
  try {
    const r = await window.qc.import(paths);
    showProgress(false);
    box.classList.remove('hidden');
    const s = r.summary;
    box.innerHTML = `
      <div class="row">
        <div class="stat"><b>${s.files}</b>files</div>
        ${s.committed ? `<div class="stat ok"><b>${s.committed}</b>committed</div>` : ''}
        ${s.held ? `<div class="stat q"><b>${s.held}</b>held</div>` : ''}
        <div class="stat q"><b>${s.quarantined}</b>to review</div>
        <div class="stat"><b>${s.rows}</b>rows total</div>
      </div>
      ${r.skippedFiles.length ? `<p class="muted">Skipped ${r.skippedFiles.length} already-imported file(s).</p>` : ''}
      ${s.held ? `<p class="muted">${s.held} clean row(s) are <b>held</b> — open <b>Review</b> to commit them once you've checked the flagged rows.</p>` : ''}
      ${r.quarantined ? `<p class="muted">Head to the <b>Review</b> tab to clear ${r.quarantined} flagged row(s).</p>` : ''}`;
    setBadge((r.quarantined || 0) + (r.held || 0));
  } catch (e) {
    showProgress(false);
    box.classList.remove('hidden');
    box.innerHTML = `<p style="color:var(--err)">Import failed: ${esc(e.message)}</p>`;
  }
}

function setBadge(n) {
  const b = $('#reviewBadge');
  if (n > 0) { b.textContent = n; b.classList.remove('hidden'); }
  else b.classList.add('hidden');
}

// ---- review ----
// Field key → short label, shown above each editable input in the row card.
const FIELDS = [
  ['date', 'Date'], ['time', 'Time'], ['shift', 'Shift'], ['forge_order', 'Forge Order'],
  ['press_line', 'Press Line'], ['part_number', 'Part Number'], ['heat_code', 'Heat Code'],
  ['initials', 'Initials'], ['notes', 'Notes']
];
const LEVEL_LABEL = { reject: 'Invalid', ambiguous: 'Ambiguous', duplicate: 'Duplicate', warn: 'Warning' };

// Which row columns define a duplicate — mirrors behavior.dedupKeyFields, mapped
// from the settings' display names to the DB/renderer column keys. Used to
// highlight duplicated data in the Review queue.
const DISPLAY_TO_COL = {
  'Date': 'date', 'Time': 'time', 'Shift': 'shift', 'Forge Order': 'forge_order',
  'Press Line': 'press_line', 'Part Number': 'part_number', 'Heat Code': 'heat_code',
  'Initials': 'initials', 'Notes': 'notes'
};
let DEDUP_FIELDS = ['date', 'time', 'forge_order', 'part_number', 'press_line'];
(async () => {
  try {
    const s = await window.qc.settings.get();
    const f = s.behavior?.dedupKeyFields;
    if (Array.isArray(f) && f.length) {
      DEDUP_FIELDS = f.map((n) => DISPLAY_TO_COL[n] || String(n).trim().toLowerCase().replace(/\s+/g, '_')).filter(Boolean);
    }
  } catch { /* keep default */ }
})();

// Review queue state. Rows are fetched once (the queue is bounded), then sorted
// and filtered entirely in the renderer so the controls feel instant.
let reviewRows = [];
const reviewView = { sort: 'issue', dir: 'asc', issue: '', text: '' };
// Severity order for the "Issue type" sort: most severe first.
const SEVERITY = { reject: 0, ambiguous: 1, duplicate: 2, warn: 3 };
const rowSeverity = (issues) => issues.reduce((m, i) => Math.min(m, SEVERITY[i.level] ?? 4), 5);

async function loadReview() {
  reviewRows = await window.qc.review.list();
  const heldN = await loadHeld();
  await loadRejected();
  setBadge(reviewRows.length + heldN);
  $('#reviewEmpty').classList.toggle('hidden', !!(reviewRows.length || heldN));
  $('#reviewControls').classList.toggle('hidden', !reviewRows.length);
  renderReviewList();
}

// Apply the current sort + filters and rebuild the cards. Called by loadReview
// and by every control change (no refetch needed).
function renderReviewList() {
  const list = $('#reviewList');
  if (!reviewRows.length) { list.classList.add('hidden'); list.innerHTML = ''; $('#reviewShown').textContent = ''; return; }

  const withIssues = reviewRows.map((r) => ({ r, issues: JSON.parse(r.issues_json || '[]') }));

  // Highlight actual duplicate collisions: rows that share their dedup key with
  // another row currently in the queue (so you can see *what* is duplicated).
  const keyOf = (r) => DEDUP_FIELDS.map((k) => String(r[k] ?? '').trim().toLowerCase()).join('|');
  const keyCount = {};
  for (const { r } of withIssues) { const k = keyOf(r); keyCount[k] = (keyCount[k] || 0) + 1; }

  const text = reviewView.text.trim().toLowerCase();
  let view = withIssues.filter(({ r, issues }) => {
    if (reviewView.issue && !issues.some((i) => i.level === reviewView.issue)) return false;
    if (text) {
      const hay = (FIELDS.map(([k]) => r[k]).join(' ') + ' ' + issues.map((i) => i.message).join(' ')).toLowerCase();
      if (!hay.includes(text)) return false;
    }
    return true;
  });

  const dir = reviewView.dir === 'desc' ? -1 : 1;
  view.sort((a, b) => {
    let av, bv;
    if (reviewView.sort === 'issue') { av = rowSeverity(a.issues); bv = rowSeverity(b.issues); }
    else if (reviewView.sort === 'id') { av = a.r.id; bv = b.r.id; }
    else { av = String(a.r[reviewView.sort] ?? ''); bv = String(b.r[reviewView.sort] ?? ''); }
    if (av < bv) return -1 * dir;
    if (av > bv) return 1 * dir;
    return a.r.id - b.r.id; // stable tiebreak
  });

  list.classList.remove('hidden');
  list.innerHTML = '';
  for (const { r, issues } of view) list.appendChild(buildReviewCard(r, issues, keyCount[keyOf(r)] > 1));

  $('#reviewShown').textContent = view.length === reviewRows.length
    ? `${reviewRows.length} row(s) to review`
    : `Showing ${view.length} of ${reviewRows.length}`;
}

// Build one editable review card. `isDupCollision` marks rows that share their
// key with another queued row (visually grouped so the duplication is obvious).
function buildReviewCard(r, issues, isDupCollision) {
  const card = document.createElement('div');
  card.className = 'rev-card';
  if (issues.some((i) => i.level === 'duplicate') || isDupCollision) card.classList.add('is-dup');

  const dupFieldSet = new Set(DEDUP_FIELDS); // the dedup columns, for cell emphasis
  const issueHtml = issues.map((i) => {
    const level = LEVEL_LABEL[i.level] ? i.level : 'warn';
    const where = i.field && i.field !== '*' ? `<b>${esc(i.field)}</b> — ` : '';
    return `<div class="issue ${esc(level)}"><span class="issue-tag">${esc(LEVEL_LABEL[level] || level)}</span>` +
      `<span class="issue-msg">${where}${esc(i.message)}</span></div>`;
  }).join('');

  const fieldsHtml = FIELDS.map(([k, label]) =>
    `<label class="rev-field${isDupCollision && dupFieldSet.has(k) ? ' dup-field' : ''}"><span>${esc(label)}</span>` +
    `<input data-k="${k}" value="${esc(r[k])}" ${k === 'notes' ? 'class="wide"' : ''}></label>`
  ).join('');

  // NB: buttons use `rev-approve` / `rev-reject`, NOT bare `approve`/`reject` —
  // an issue chip's severity class is literally `reject`, so a bare selector
  // matched the chip instead of the button (the old "Reject does nothing" bug).
  card.innerHTML =
    `<div class="rev-issues">${issueHtml || '<div class="issue warn"><span class="issue-msg">Flagged for review</span></div>'}</div>` +
    `<div class="rev-grid">${fieldsHtml}</div>` +
    `<div class="rev-actions"><button class="primary rev-approve">Approve &amp; commit</button>` +
    `<button class="ghost rev-reject">Reject</button></div>`;

  card.querySelector('.rev-approve').addEventListener('click', async () => {
    const fields = {};
    let changed = false;
    card.querySelectorAll('.rev-grid input').forEach((inp) => {
      fields[inp.dataset.k] = inp.value;
      if (String(r[inp.dataset.k] ?? '') !== inp.value) changed = true;
    });
    await window.qc.review.update(r.id, fields);
    await window.qc.review.approve(r.id, changed ? 'corrected' : 'no corrections');
    loadReview();
  });
  card.querySelector('.rev-reject').addEventListener('click', async () => { await window.qc.review.reject(r.id); loadReview(); });
  return card;
}

// Review sort/filter controls (rebuild without refetching).
$('#reviewSort').addEventListener('change', (e) => { reviewView.sort = e.target.value; renderReviewList(); });
$('#reviewIssueFilter').addEventListener('change', (e) => { reviewView.issue = e.target.value; renderReviewList(); });
$('#reviewFilter').addEventListener('input', (e) => { reviewView.text = e.target.value; renderReviewList(); });
$('#reviewSortDir').addEventListener('click', () => {
  reviewView.dir = reviewView.dir === 'asc' ? 'desc' : 'asc';
  $('#reviewSortDir').textContent = reviewView.dir === 'asc' ? '↑ Asc' : '↓ Desc';
  renderReviewList();
});

// Clean rows held pending batch review — offer a one-click commit.
async function loadHeld() {
  const held = await window.qc.review.held();
  const banner = $('#heldBanner');
  if (!held.length) { banner.classList.add('hidden'); banner.innerHTML = ''; return 0; }
  banner.classList.remove('hidden');
  banner.innerHTML = `<span>${held.length} clean row(s) are <b>held</b> pending your review of this batch — nothing commits until you say so.</span>` +
    `<button id="commitHeldBtn" class="primary">Commit clean rows</button>`;
  $('#commitHeldBtn').addEventListener('click', async () => { await window.qc.review.commitHeld(); loadReview(); loadData(); });
  return held.length;
}

// Rejected rows: kept, not deleted — restore or purge (with confirm).
async function loadRejected() {
  const rej = await window.qc.review.rejected();
  const wrap = $('#rejectedWrap'), toggle = $('#rejectedToggle'), box = $('#rejectedBox'), purgeAll = $('#purgeAllRejected');
  if (!rej.length) { wrap.classList.add('hidden'); return 0; }
  wrap.classList.remove('hidden');
  const setLabel = () => toggle.textContent = `${box.classList.contains('hidden') ? 'Show' : 'Hide'} rejected (${rej.length})`;
  // The bulk purge only shows while the list is open, so it can't be hit blind.
  const syncPurge = () => purgeAll.classList.toggle('hidden', box.classList.contains('hidden'));
  setLabel(); syncPurge();
  toggle.onclick = () => { box.classList.toggle('hidden'); setLabel(); syncPurge(); };
  purgeAll.onclick = async () => {
    if (!confirm(`Permanently delete all ${rej.length} rejected row(s)? This cannot be undone.`)) return;
    await window.qc.data.purge(rej.map((r) => r.id));
    loadReview();
  };
  box.innerHTML = rej.map((r) => {
    const cells = [r.date, r.time, r.shift && 'Sh' + r.shift, r.forge_order, r.press_line && 'PL' + r.press_line, r.part_number].filter(Boolean).map(esc).join(' · ');
    return `<div class="rej-row" data-id="${r.id}"><span class="rej-cells">${cells || '(empty row)'}</span>` +
      `<button class="ghost restore">Restore</button><button class="ghost del">Delete</button></div>`;
  }).join('');
  box.querySelectorAll('.rej-row').forEach((el) => {
    const id = Number(el.dataset.id);
    el.querySelector('.restore').addEventListener('click', async () => { await window.qc.review.restore(id); loadReview(); });
    el.querySelector('.del').addEventListener('click', async () => {
      if (!confirm('Permanently delete this rejected row? This cannot be undone.')) return;
      await window.qc.review.purge(id); loadReview();
    });
  });
  return rej.length;
}

// ---- data tab: browse the whole store, flag issues, cull bad rows ----
// Rows load a page at a time on scroll (no fixed cap), duplicate/flag detection
// runs in SQLite over the WHOLE store, and selected rows can be permanently
// culled. Columns rendered per row, in table order after the checkbox cell.
const DATA_COLS = ['date', 'time', 'shift', 'forge_order', 'press_line', 'part_number', 'heat_code', 'initials', 'notes'];
const PAGE = 200;
const dataState = { offset: 0, total: 0, loading: false, done: false, issuesOnly: false, search: '', selected: new Set() };
let browseTimer = null;

async function loadData() {
  const st = await window.qc.data.stats();
  $('#stats').innerHTML = `
    <div class="stat ok"><b>${st.committed}</b>committed rows</div>
    <div class="stat q"><b>${st.quarantined}</b>in review</div>
    <div class="stat"><b>${st.files}</b>files imported</div>`;
  resetBrowse();
}

// Reset paging + selection and load the first page. Called on tab open and on
// any filter change (search / issues-only).
function resetBrowse() {
  dataState.offset = 0; dataState.total = 0; dataState.done = false; dataState.loading = false;
  dataState.selected.clear();
  dataState.search = $('#dataSearch').value;
  dataState.issuesOnly = $('#issuesOnly').checked;
  $('#dataTable tbody').innerHTML = '';
  $('#selectAllHeader').checked = false;
  updateCullBar();
  loadNextPage();
}

// Fetch + append the next page. `is_dup` comes from the store (whole-store
// duplicate detection), so highlighting is correct even while paging.
async function loadNextPage() {
  if (dataState.loading || dataState.done) return;
  dataState.loading = true;
  $('#dataLoading').classList.toggle('hidden', dataState.offset === 0);
  const { rows, total } = await window.qc.data.list({
    search: dataState.search, issuesOnly: dataState.issuesOnly, limit: PAGE, offset: dataState.offset
  });
  dataState.total = total;
  dataState.offset += rows.length;
  if (!rows.length || dataState.offset >= total) dataState.done = true;

  const tbl = $('#dataTable'), empty = $('#dataEmpty');
  if (dataState.offset === rows.length && !rows.length) {
    tbl.classList.add('hidden'); empty.classList.remove('hidden');
    empty.textContent = dataState.search
      ? `No ${dataState.issuesOnly ? 'issue rows ' : ''}match “${dataState.search}”.`
      : dataState.issuesOnly ? 'No duplicate or flagged rows. 🎉' : 'No committed rows yet.';
  } else {
    empty.classList.add('hidden'); tbl.classList.remove('hidden');
    appendRows(rows);
  }
  dataState.loading = false;
  $('#dataLoading').classList.add('hidden');
  updateCount();
  syncSelectAllHeader();
  // If the first page didn't fill the scroll area, keep loading so the scroll
  // handler has room to trigger.
  const sc = $('#browseScroll');
  if (!dataState.done && sc.scrollHeight <= sc.clientHeight + 40) setTimeout(loadNextPage, 0);
}

function appendRows(rows) {
  const dupCols = new Set(DEDUP_FIELDS);
  const frag = document.createDocumentFragment();
  for (const r of rows) {
    const isDup = !!r.is_dup;
    const isIssue = !isDup && (r.review_note || (r.issues_json && r.issues_json !== '[]'));
    const tr = document.createElement('tr');
    tr.className = isDup ? 'dup-row' : (isIssue ? 'issue-row' : '');
    tr.dataset.id = r.id;
    const check = `<td class="chk-col"><input type="checkbox" class="row-check" data-id="${r.id}"${dataState.selected.has(r.id) ? ' checked' : ''}></td>`;
    const cells = DATA_COLS.map((c) =>
      `<td${isDup && dupCols.has(c) ? ' class="dup-cell"' : ''}>${esc(r[c])}</td>`).join('');
    const note = `<td>${r.review_note ? `<span class="rev-badge">${esc(r.review_note)}</span>` : ''}</td>`;
    tr.innerHTML = check + cells + note;
    frag.appendChild(tr);
  }
  $('#dataTable tbody').appendChild(frag);
}

function updateCount() {
  const shownWord = dataState.issuesOnly ? 'issue row(s)' : 'row(s)';
  const loaded = $('#dataTable tbody').children.length;
  $('#dataCount').textContent = dataState.total
    ? (loaded < dataState.total ? `Showing ${loaded} of ${dataState.total} ${shownWord} — scroll for more.` : `${dataState.total} ${shownWord}.`)
    : '';
}

// ---- selection + cull ----
function updateCullBar() {
  const n = dataState.selected.size;
  $('#cullBar').classList.toggle('hidden', n === 0);
  $('#cullCount').textContent = `${n} selected`;
  $('#cullMsg').textContent = '';
}
function syncSelectAllHeader() {
  const checks = $$('#dataTable .row-check');
  $('#selectAllHeader').checked = checks.length > 0 && checks.every((c) => c.checked);
}
// Delegate row-checkbox clicks (rows are appended incrementally).
$('#dataTable').addEventListener('change', (e) => {
  const cb = e.target.closest('.row-check');
  if (!cb) return;
  const id = Number(cb.dataset.id);
  if (cb.checked) dataState.selected.add(id); else dataState.selected.delete(id);
  updateCullBar(); syncSelectAllHeader();
});
// Header checkbox: select/deselect all currently-loaded rows.
$('#selectAllHeader').addEventListener('change', (e) => {
  const on = e.target.checked;
  $$('#dataTable .row-check').forEach((cb) => {
    cb.checked = on;
    const id = Number(cb.dataset.id);
    if (on) dataState.selected.add(id); else dataState.selected.delete(id);
  });
  updateCullBar();
});
// Select ALL matching rows (across pages), not just the loaded ones.
$('#cullSelectAll').addEventListener('click', async () => {
  const ids = await window.qc.data.ids({ search: dataState.search, issuesOnly: dataState.issuesOnly });
  ids.forEach((id) => dataState.selected.add(id));
  $$('#dataTable .row-check').forEach((cb) => { cb.checked = dataState.selected.has(Number(cb.dataset.id)); });
  updateCullBar(); syncSelectAllHeader();
});
$('#cullClear').addEventListener('click', () => {
  dataState.selected.clear();
  $$('#dataTable .row-check').forEach((cb) => { cb.checked = false; });
  $('#selectAllHeader').checked = false;
  updateCullBar();
});
$('#cullBtn').addEventListener('click', async () => {
  const ids = [...dataState.selected];
  if (!ids.length) return;
  if (!confirm(`Cull ${ids.length} selected row(s)? They move to the rejected list in Review, where you can restore them or delete them for good. (Exported .xlsx/.csv files are not affected.)`)) return;
  $('#cullMsg').textContent = 'Culling…';
  const removed = await window.qc.data.cull(ids);
  await loadData();               // refresh stats + reload from the top
  $('#cullMsg').textContent = `Culled ${removed} row(s) → Review · rejected.`;
  setTimeout(() => { $('#cullMsg').textContent = ''; }, 5000);
});

// Filter controls (debounced search; issues-only toggle) — reset paging.
$('#dataSearch').addEventListener('input', () => { clearTimeout(browseTimer); browseTimer = setTimeout(resetBrowse, 180); });
$('#dataSearchClear').addEventListener('click', () => { $('#dataSearch').value = ''; resetBrowse(); });
$('#issuesOnly').addEventListener('change', resetBrowse);
// Infinite scroll: load the next page as the user nears the bottom.
$('#browseScroll').addEventListener('scroll', (e) => {
  const el = e.target;
  if (el.scrollTop + el.clientHeight >= el.scrollHeight - 140) loadNextPage();
});

// ---- export tab (date-range aware) ----
async function loadExport() {
  const st = await window.qc.data.stats();
  $('#exportStats').innerHTML = `
    <div class="stat ok"><b>${st.committed}</b>committed rows</div>
    <div class="stat"><b>${st.files}</b>files imported</div>`;
  updateRange();
}

// ---- about tab ----
async function loadAbout() {
  try {
    const info = await window.qc.app.info();
    $('#aboutVersion').textContent = `Version ${info.version}`;
  } catch { $('#aboutVersion').textContent = 'Version —'; }
}
$('#aboutCheckUpdate').addEventListener('click', async () => {
  $('#aboutUpdateMsg').textContent = 'Checking…';
  await window.qc.updates.check();
});

const isoLocal = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const addDays = (d, n) => { const x = new Date(d); x.setDate(d.getDate() + n); return x; };

// Resolve the selected preset to [from, to] ISO dates (null = open end).
// Weeks are Monday–Sunday.
function computeRange(preset) {
  const now = new Date();
  const monday = addDays(now, -((now.getDay() + 6) % 7));
  const y = now.getFullYear(), m = now.getMonth();
  switch (preset) {
    case 'thisWeek': return [isoLocal(monday), isoLocal(addDays(monday, 6))];
    case 'lastWeek': { const mo = addDays(monday, -7); return [isoLocal(mo), isoLocal(addDays(mo, 6))]; }
    case 'thisMonth': return [isoLocal(new Date(y, m, 1)), isoLocal(new Date(y, m + 1, 0))];
    case 'lastMonth': return [isoLocal(new Date(y, m - 1, 1)), isoLocal(new Date(y, m, 0))];
    case 'ytd': return [`${y}-01-01`, isoLocal(now)];
    case 'thisYear': return [`${y}-01-01`, `${y}-12-31`];
    case 'all': return [null, null];
    case 'custom': return [$('#fromDate').value || null, $('#toDate').value || null];
    default: return [null, null];
  }
}
function baseNameFor(from, to) {
  if (from && to) return `QC_Pull_${from}_to_${to}`;
  if (from) return `QC_Pull_from_${from}`;
  if (to) return `QC_Pull_through_${to}`;
  return 'QC_Pull_all';
}
async function updateRange() {
  const preset = $('#rangeSelect').value;
  const custom = preset === 'custom';
  $('#fromWrap').hidden = !custom;
  $('#toWrap').hidden = !custom;
  const [from, to] = computeRange(preset);
  if (custom && !from && !to) { $('#rangeInfo').textContent = 'Pick a From and/or To date.'; return; }
  const includeAllowed = $('#fmtIncludeAllowed').checked;
  const n = await window.qc.data.countRange(from, to, includeAllowed);
  const label = (from || to) ? `${from || 'start'} → ${to || 'end'}` : 'entire store';
  const suffix = includeAllowed ? '' : ' · excluding allowed duplicates';
  $('#rangeInfo').textContent = `${n} committed row(s) in range · ${label}${suffix}`;
}
$('#rangeSelect').addEventListener('change', updateRange);
$('#fromDate').addEventListener('change', updateRange);
$('#toDate').addEventListener('change', updateRange);
$('#fmtIncludeAllowed').addEventListener('change', updateRange);

$('#exportBtn').addEventListener('click', async () => {
  const [from, to] = computeRange($('#rangeSelect').value);
  const formats = [];
  if ($('#fmtXlsx').checked) formats.push('xlsx');
  if ($('#fmtCsv').checked) formats.push('csv');
  if (!formats.length) { $('#exportMsg').textContent = 'Pick at least one format.'; return; }
  const includeAllowed = $('#fmtIncludeAllowed').checked;
  $('#exportMsg').textContent = 'Exporting…';
  const r = await window.qc.data.exportRange({ from, to, baseName: baseNameFor(from, to), formats, includeAllowed });
  $('#exportMsg').textContent = r.empty ? 'No rows in that range.'
    : r.canceled ? 'Cancelled.'
    : `Wrote ${r.count} rows → ${r.written.map((p) => p.split(/[\\/]/).pop()).join(', ')}`;
});

// ---- settings ----
async function loadSettings() {
  const s = await window.qc.settings.get();
  // [path, label, help, value, type, choices?]
  const groups = [
    ['General', [
      ['activeYear', 'Active year', 'Dates must fall within this year ± 1.', s.activeYear, 'number'],
      ['sourceSheetName', 'Source sheet name', 'The worksheet read from each file.', s.sourceSheetName, 'text']
    ]],
    ['Validation rules', [
      ['domains.pressLine', 'Valid press lines', 'Comma-separated; a value outside this list is rejected.', s.domains.pressLine.join(', '), 'text'],
      ['domains.shift', 'Valid shifts', 'Comma-separated.', s.domains.shift.join(', '), 'text'],
      ['patterns.partNumber', 'Part number pattern', 'Regex — off-pattern values are flagged (warned), not rejected.', s.patterns.partNumber, 'text'],
      ['patterns.forgeOrder', 'Forge order pattern', 'Regex. Accepts the FO##### prefix by default.', s.patterns.forgeOrder, 'text'],
      ['patterns.heatCode', 'Heat code pattern', 'Regex.', s.patterns.heatCode, 'text']
    ]],
    ['Import behavior', [
      ['behavior.autoCommitCleanBatch', 'Auto-commit clean rows', 'On: valid rows go straight into the store; only flagged rows wait in Review. Off: an entire batch is held until you approve it.', s.behavior?.autoCommitCleanBatch !== false, 'boolean'],
      ['behavior.useFilenameAsDateTimeFallback', 'Use filename for missing date/time', 'When an operator leaves the date or time unusable, fall back to the date/time in the filename.', s.behavior?.useFilenameAsDateTimeFallback !== false, 'boolean']
    ]],
    ['Review acceptance', [
      ['behavior.autoAllow.duplicate', 'Auto-allow duplicate rows', 'On: duplicate rows go straight into the store (tagged “allowed: duplicate”) instead of waiting in Review. Off: they wait for you to approve.', s.behavior?.autoAllow?.duplicate === true, 'boolean'],
      ['behavior.autoAllow.ambiguous', 'Auto-allow ambiguous date/time', 'On: rows whose only problem is an ambiguous (best-guess) date or time commit automatically, tagged “allowed: ambiguous”.', s.behavior?.autoAllow?.ambiguous === true, 'boolean'],
      ['behavior.dedupKeyFields', 'Duplicate-match fields', 'Two rows are duplicates only when ALL of these columns match (comma-separated). Add “Heat Code” so different heats of the same part aren’t treated as duplicates.', (s.behavior?.dedupKeyFields || ['Date', 'Time', 'Forge Order', 'Part Number', 'Press Line']).join(', '), 'text']
    ]],
    ['Store & sync', [
      ['behavior.storeDir', 'Store folder', 'Blank = local app data. A network path makes it a shared store.', s.behavior?.storeDir || '', 'text'],
      ['behavior.journalMode', 'Database journal mode', 'auto = fast WAL locally, safe rollback journal on a network share.', s.behavior?.journalMode || 'auto', 'select', ['auto', 'wal', 'truncate', 'delete']]
    ]]
  ];
  $('#settingsForm').innerHTML = groups.map(([title, fields]) =>
    `<div class="set-group"><div class="set-group-head">${title}</div><div class="set-fields">` +
    fields.map(([k, label, help, v, type, choices]) => {
      let control;
      if (type === 'select') {
        control = `<select data-path="${k}">${choices.map((c) => `<option${String(v) === c ? ' selected' : ''}>${c}</option>`).join('')}</select>`;
      } else if (type === 'boolean') {
        control = `<label class="toggle"><input type="checkbox" data-path="${k}" data-type="boolean"${v ? ' checked' : ''}><span>${v ? 'On' : 'Off'}</span></label>`;
      } else {
        control = `<input type="${type === 'number' ? 'number' : 'text'}" data-path="${k}" value="${esc(v)}">`;
      }
      return `<div class="field"><label>${esc(label)}</label>${control}<div class="field-help">${esc(help)}</div></div>`;
    }).join('') + `</div></div>`
  ).join('');
  // keep the toggle's On/Off label in sync
  $$('#settingsForm input[data-type="boolean"]').forEach((cb) => cb.addEventListener('change', () => {
    const span = cb.parentElement.querySelector('span');
    if (span) span.textContent = cb.checked ? 'On' : 'Off';
  }));
}
$('#saveSettings').addEventListener('click', async () => {
  const partial = {};
  $$('#settingsForm [data-path]').forEach((inp) => {
    const path = inp.dataset.path.split('.');
    let v;
    if (inp.dataset.type === 'boolean') v = inp.checked;
    else {
      v = inp.value.trim();
      if (inp.dataset.path.startsWith('domains.')) v = v.split(',').map((x) => Number(x.trim())).filter((x) => !Number.isNaN(x));
      else if (inp.dataset.path === 'activeYear') v = Number(v);
      else if (inp.dataset.path === 'behavior.dedupKeyFields') v = v.split(',').map((x) => x.trim()).filter(Boolean);
    }
    let node = partial;
    path.forEach((p, i) => { if (i === path.length - 1) node[p] = v; else node = node[p] = node[p] || {}; });
  });
  await window.qc.settings.save(partial);
  $('#settingsMsg').textContent = 'Saved.';
  setTimeout(() => $('#settingsMsg').textContent = '', 1500);
});
$('#resetSettings').addEventListener('click', async () => { await window.qc.settings.reset(); loadSettings(); $('#settingsMsg').textContent = 'Reset to defaults.'; });

// ---- danger zone: guarded 3-step database clear ----
(() => {
  const step1 = $('#clearStep1'), step2 = $('#clearStep2'), step3wrap = $('#clearStep3wrap');
  const step3 = $('#clearStep3'), cancel = $('#clearCancel'), input = $('#clearConfirm'), msg = $('#clearMsg');
  const reset = () => {
    step2.classList.add('hidden'); step3wrap.classList.add('hidden'); step1.classList.remove('hidden');
    input.value = ''; step3.disabled = true;
  };
  step1.addEventListener('click', () => {
    step1.classList.add('hidden'); step2.classList.remove('hidden'); step3wrap.classList.remove('hidden');
    msg.textContent = ''; input.focus();
  });
  input.addEventListener('input', () => { step3.disabled = input.value.trim().toUpperCase() !== 'CLEAR'; });
  cancel.addEventListener('click', () => { reset(); msg.textContent = ''; });
  step3.addEventListener('click', async () => {
    if (input.value.trim().toUpperCase() !== 'CLEAR') return;
    step3.disabled = true; msg.textContent = 'Clearing…';
    const removed = await window.qc.data.clear();
    reset();
    msg.textContent = `Cleared ${removed} row(s). The store is now empty.`;
    setBadge(0); loadData();
    setTimeout(() => { msg.textContent = ''; }, 5000);
  });
})();
// ---- store integrity (auto-checked on launch, re-runnable from Settings) ----
function renderIntegrity(r) {
  const banner = $('#integrityBanner');
  const health = $('#healthStatus');
  if (!r) { if (health) health.textContent = 'Not checked yet.'; return; }
  const when = r.checkedAt ? new Date(r.checkedAt).toLocaleString() : '';
  if (r.ok) {
    banner.classList.add('hidden'); banner.textContent = '';
    if (health) { health.className = 'health-status ok'; health.textContent = `Healthy — ${r.rows ?? 0} row(s) verified · ${when}`; }
  } else {
    banner.classList.remove('hidden');
    banner.innerHTML = `<b>⚠ Store integrity problem:</b> ${esc(r.detail || 'unknown')}. ` +
      `Your data file may be damaged — avoid importing and back up the store folder.`;
    if (health) { health.className = 'health-status bad'; health.textContent = `Problem: ${r.detail || 'unknown'} · ${when}`; }
  }
}
window.qc.integrity.on(renderIntegrity);
(async () => { try { renderIntegrity(await window.qc.integrity.get()); } catch {} })();
$('#runIntegrity').addEventListener('click', async () => {
  $('#healthStatus').textContent = 'Checking…';
  renderIntegrity(await window.qc.integrity.run());
});

$('#checkUpdate').addEventListener('click', async () => { $('#settingsMsg').textContent = 'Checking…'; await window.qc.updates.check(); });

// Update status is surfaced on both the Settings and About tabs (either can
// trigger a check), so route each event to both status lines.
function updateStatus(msg) {
  const s = $('#settingsMsg'), a = $('#aboutUpdateMsg');
  if (s) s.textContent = msg;
  if (a) a.textContent = msg;
}
window.qc.updates.on('update:available', (v) => updateStatus(`Update ${v} available — downloading…`));
window.qc.updates.on('update:none', () => updateStatus('You are up to date.'));
window.qc.updates.on('update:downloaded', () => updateStatus('Update ready — restart to install.'));
window.qc.updates.on('update:error', () => updateStatus('Update check failed (offline?).'));
