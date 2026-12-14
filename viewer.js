import { createClient, FetchError } from './src/github.js';
import { parseUnifiedDiff, buildRows, rowsFromOps } from './src/diffparse.js';
import { diffLines } from './src/myers.js';
import { segmentRows } from './src/sqlobjects.js';
import { highlightRows, escapeHtml as esc } from './src/highlight.js';
import { buildCards, changeBlocks, segmentStatus, MODES } from './src/display.js';
import { intraline, applyMarks } from './src/worddiff.js';
import { buildMatcher, cleanTerm, rowHits, matchSpans } from './src/occur.js';
import { BRAND, appVersion, creditLine } from './src/brand.js';

const $ = (id) => document.getElementById(id);
const SQL_RE = /\.(sql|prc|proc|fnc|pks|pkb|trg|vw|tab|ddl|dml|psql|pgsql)$/i;
const isSql = (f) => SQL_RE.test(f.path) || SQL_RE.test(f.oldPath || '');
const LS = {
  get: (k, d) => localStorage.getItem(`fcx.${k}`) ?? d,
  set: (k, v) => localStorage.setItem(`fcx.${k}`, String(v)),
};
const ABBR = { PROCEDURE: 'PROC', FUNCTION: 'FUNC', TRIGGER: 'TRG', SEQUENCE: 'SEQ', PACKAGE: 'PKG', 'PACKAGE BODY': 'PKG', 'MATERIALIZED VIEW': 'MVIEW', SCRIPT: 'SQL' };
const abbr = (t) => ABBR[t] || t;

const S = {
  params: null, client: null, info: null, files: [], visibleFiles: [],
  cache: new Map(), pending: new Map(), cur: null, curSeg: -1, token: 0,
  ui: null, review: {}, collapsedFiles: new Set(), prefetch: { done: 0, total: 0 },
};
const freshUi = () => ({ openSegs: new Set(), openGroups: new Set(), openFolds: new Set(), closedSegs: new Set() });
S.ui = freshUi();

// =============================================================================================
// review store (per PR, in this browser)

const reviewKey = () => `review:${S.params.origin}/${S.params.owner}/${S.params.repo}#${S.params.pr}`;
function loadReview() { try { S.review = JSON.parse(LS.get(reviewKey(), '{}')); } catch { S.review = {}; } }
function saveReview() { LS.set(reviewKey(), JSON.stringify(S.review)); }
const rid = (path, obj) => `${path}::${obj.key}`;
const reviewState = (path, obj) => {
  const v = S.review[rid(path, obj)];
  return v === undefined ? 'todo' : v === obj.hash ? 'done' : 'stale';
};
function setReviewed(path, obj, on) {
  if (on) S.review[rid(path, obj)] = obj.hash; else delete S.review[rid(path, obj)];
  saveReview();
}
function fnv(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(36);
}

// =============================================================================================
// boot & PR loading

function readParams() {
  const q = new URLSearchParams(location.search);
  if (!q.get('owner') || !q.get('repo') || !q.get('pr')) return null;
  return {
    origin: q.get('origin') || 'https://github.com', owner: q.get('owner'), repo: q.get('repo'), pr: q.get('pr'),
    tab: q.get('tab') ? Number(q.get('tab')) : null, head: q.get('head'), base: q.get('base'),
  };
}
const hashFile = () => { const m = /(?:^#|&)file=([^&]*)/.exec(location.hash); return m ? decodeURIComponent(m[1]) : null; };

function showError(msg) { $('error').textContent = msg; $('error').hidden = !msg; }
let toastTimer = 0;
function toast(html, ms = 3500) {
  const t = $('toast');
  t.innerHTML = html;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, ms);
}

// Branding: version pill, credit line, About card (logo button or "i").
function wireBrand() {
  const v = appVersion();
  for (const el of document.querySelectorAll('[data-version]')) { el.textContent = v ? `v${v}` : ''; el.hidden = !v; }
  for (const el of document.querySelectorAll('[data-credit]')) el.replaceChildren(creditLine());
  $('aboutCopy').textContent = `\u00a9 ${BRAND.year} ${BRAND.author}`;
  $('brandBtn').addEventListener('click', () => $('about').showModal());
  $('helpBtn').addEventListener('click', () => $('help').showModal());
  $('aboutKeys').addEventListener('click', () => { $('about').close(); $('help').showModal(); });
}

async function boot() {
  wireBrand();
  S.params = readParams();
  if (!S.params) {
    $('start').hidden = false;
    $('summary').hidden = true;
    $('jumpBtn').hidden = true;
    $('refresh').hidden = true;
    $('prLink').textContent = BRAND.name;
    $('startForm').addEventListener('submit', (e) => {
      e.preventDefault();
      try {
        const u = new URL($('startUrl').value.trim());
        const m = /^\/([^/]+)\/([^/]+)\/pull\/(\d+)/.exec(u.pathname);
        if (!m) throw new Error();
        location.search = new URLSearchParams({ origin: u.origin, owner: m[1], repo: m[2], pr: m[3] }).toString();
      } catch { showError('That does not look like a GitHub pull request URL.'); }
    });
    return;
  }
  $('app').hidden = false;
  loadReview();
  try { S.collapsedFiles = new Set(JSON.parse(LS.get(`collapsed:${reviewKey()}`, '[]'))); } catch { /* ignore */ }
  wireUi();
  await loadPr();
}

async function loadPr() {
  const p = S.params;
  showError('');
  S.cache.clear();
  S.pending.clear();
  S.client = createClient({ origin: p.origin, owner: p.owner, repo: p.repo, pr: p.pr, relayTabId: p.tab });
  $('prLink').href = S.client.prUrl;
  $('prLink').textContent = `${p.owner}/${p.repo} #${p.pr}`;
  document.title = `#${p.pr} · ${BRAND.name}`;
  $('code').innerHTML = '<div class="loading">Loading pull request…</div>';
  $('summary').innerHTML = '<span class="analyzing">Loading diff…</span>';

  try {
    const [info, diffText] = await Promise.all([
      S.client.prInfo().catch(() => ({ headSha: p.head, baseSha: p.base, title: '' })),
      S.client.diff(),
    ]);
    S.info = { ...info, headSha: info.headSha || p.head, baseSha: info.baseSha || p.base };
    S.files = parseUnifiedDiff(diffText);
  } catch (e) {
    $('code').innerHTML = '';
    $('summary').innerHTML = '';
    showError(e instanceof FetchError ? e.message : `Failed to load PR: ${e.message || e}`);
    return;
  }

  const i = S.info;
  $('prLink').textContent = i.title || `${p.owner}/${p.repo} #${p.pr}`;
  document.title = `#${p.pr} ${i.title || ''} · ${BRAND.name}`;
  renderMeta();

  const hasSql = S.files.some(isSql);
  $('sqlOnly').checked = hasSql && LS.get('sqlOnly', '1') !== '0';
  renderTree();
  renderSummary();

  const want = hashFile();
  const first = (want && findFile(want)) || S.visibleFiles[0] || S.files[0];
  if (first) await selectFile(first, { pushHash: false });
  else $('code').innerHTML = '<div class="empty">This pull request has no file changes.</div>';
  prefetchAll();
}

function renderMeta() {
  const p = S.params, i = S.info;
  const via = [...(S.client?.via || [])];
  $('prMeta').innerHTML = [
    `<span>${esc(p.owner)}/${esc(p.repo)} <b>#${esc(p.pr)}</b></span>`,
    i.author ? `<span>by <b>${esc(i.author)}</b></span>` : '',
    i.baseRef || i.headRef ? `<span class="branch">${esc(i.baseRef || 'base')}</span> ← <span class="branch">${esc(i.headRef || 'head')}</span>` : '',
    i.headSha ? `<span>head <code>${i.headSha.slice(0, 7)}</code></span>` : '<b>head commit not found: diff hunks only</b>',
    via.length ? `<span title="extension = fetched with your GitHub cookies; page = relayed through the PR tab">· via ${via.join(' + ')} session</span>` : '',
  ].filter(Boolean).join(' ');
}

function findFile(path) {
  return S.files.find((f) => f.path === path || f.oldPath === path)
    || S.files.find((f) => f.path.endsWith('/' + path) || path.endsWith('/' + f.path));
}

// =============================================================================================
// file data

async function loadFileData(f) {
  const c = S.client;
  const { headSha, baseSha } = S.info;
  const notes = [];
  let rows;

  if (f.status === 'deleted') {
    if (f.hunks.length) rows = buildRows([], f).rows;
    else {
      // binary (e.g. UTF-16) deleted file: GitHub gives no lines, so read the old version
      if (!baseSha) throw new Error('GitHub shows no text for this deleted file and the base commit is unknown.');
      const old = await c.fileLines(baseSha, f.oldPath);
      rows = rowsFromOps(old.lines.map((s) => ({ k: 'del', s })));
    }
    notes.push('This file is deleted by the PR: every line shown is removed.');
  } else if (f.binary || (f.hunks.length === 0 && f.status === 'modified')) {
    if (!headSha || !baseSha) throw new Error('GitHub shows no text diff for this file and the commit SHAs are unknown.');
    const [nw, old] = await Promise.all([
      c.fileLines(headSha, f.newPath),
      f.status === 'added' ? Promise.resolve({ lines: [] }) : c.fileLines(baseSha, f.oldPath || f.newPath),
    ]);
    rows = rowsFromOps(diffLines(old.lines, nw.lines));
    notes.push(`GitHub shows this file as binary (it is ${nw.encoding}); the diff was computed here against the base branch commit. ` +
      'If the base branch moved since the PR was opened, unrelated changes may appear.');
  } else if (!headSha) {
    rows = buildRows(null, f).rows;
    notes.push('Head commit unknown: showing diff hunks only.');
  } else {
    try {
      const head = await c.fileLines(headSha, f.newPath);
      const built = buildRows(head.lines, f);
      rows = built.rows;
      if (built.mismatches) notes.push(`${built.mismatches} lines differ between the diff and the file: the PR was probably updated while loading. Press Refresh (r).`);
    } catch (e) {
      rows = buildRows(null, f).rows;
      notes.push(`Could not load the full file (${e.message || e}). Showing diff hunks only.`);
    }
  }
  if (f.status === 'renamed') notes.unshift(`Renamed from ${f.oldPath}.`);

  const { segments, removed } = segmentRows(rows);
  const marks = intraline(rows);
  const plain = highlightRows(rows, rows.length < 80000);
  const html = plain.map((h, i) => (marks.has(i) ? applyMarks(h, marks.get(i)) : h));

  // Reviewable units: every changed object (or script block) plus objects dropped by the PR.
  const objs = [];
  let scriptN = 0;
  segments.forEach((seg, idx) => {
    seg.status = segmentStatus(rows, seg);
    if (seg.kind !== 'object') seg.name = scriptLabel(rows, seg);
    if (!seg.changed) return;
    const text = rows.slice(seg.start, seg.end + 1).map((r) => r.k[0] + r.s).join('\n');
    const isObj = seg.kind === 'object';
    objs.push({
      key: isObj ? `${seg.type} ${seg.name}` : `script#${scriptN++}`,
      seg: idx, type: isObj ? seg.type : 'SCRIPT', name: seg.name,
      status: seg.status, adds: seg.adds, dels: seg.dels, hash: fnv(text),
    });
  });
  for (const r of removed) {
    objs.push({ key: `dropped ${r.type} ${r.name}`, seg: null, row: r.row, type: r.type, name: r.name, status: 'dropped', adds: 0, dels: 0, hash: 'd' });
  }
  return { rows, segments, removed, notes, html, blocks: changeBlocks(rows), objs };
}

/** A readable name for a script block: its first real statement (prefers changed lines). */
function scriptLabel(rows, seg) {
  const useful = (r) => r.s && r.s.trim() && !/^\s*(--|\/\*|\*|GO\b|\/\s*$|SET\s+(ANSI_NULLS|QUOTED_IDENTIFIER|NOCOUNT)\b|USE\s)/i.test(r.s);
  const slice = rows.slice(seg.start, seg.end + 1);
  const pick = slice.find((r) => r.k === 'add' && useful(r)) || slice.find((r) => r.k === 'del' && useful(r))
    || slice.find((r) => r.k !== 'del' && useful(r)) || slice.find(useful);
  const t = (pick?.s || 'script').trim().replace(/\s+/g, ' ');
  return t.length > 60 ? `${t.slice(0, 57)}…` : t;
}

function ensureData(f) {
  if (S.cache.has(f.path)) return Promise.resolve(S.cache.get(f.path));
  if (S.pending.has(f.path)) return S.pending.get(f.path);
  const p = loadFileData(f)
    .catch((e) => ({ error: e.message || String(e), objs: [] }))
    .then((d) => { S.cache.set(f.path, d); S.pending.delete(f.path); scheduleSideRender(); return d; });
  S.pending.set(f.path, p);
  return p;
}

async function prefetchAll() {
  const list = S.files.filter(isSql);
  S.prefetch = { done: 0, total: list.length };
  let i = 0;
  const worker = async () => {
    while (i < list.length) {
      const f = list[i++];
      await ensureData(f);
      S.prefetch.done++;
      scheduleSideRender();
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
}

// Background analysis can finish dozens of files a second: redraw the sidebar at most ~4x/s.
let sideTimer = 0;
function scheduleSideRender() {
  if (sideTimer) return;
  sideTimer = setTimeout(() => {
    sideTimer = 0;
    requestAnimationFrame(() => { renderTree(); renderSummary(); renderMeta(); updatePosition(true); });
  }, 250);
}

// =============================================================================================
// summary + review checklist

function fileProgress(f) {
  const d = S.cache.get(f.path);
  if (!d || d.error) return null;
  const total = d.objs.length;
  const done = d.objs.filter((o) => reviewState(f.path, o) === 'done').length;
  return { total, done };
}

function renderSummary() {
  if (!S.files.length) { $('summary').innerHTML = ''; return; }
  let adds = 0, dels = 0;
  for (const f of S.files) { adds += f.additions; dels += f.deletions; }
  const sqlCount = S.files.filter(isSql).length;
  let total = 0, done = 0, nNew = 0, nMod = 0, nDrop = 0, procs = 0;
  for (const f of S.files) {
    const d = S.cache.get(f.path);
    if (!d || d.error) continue;
    for (const o of d.objs) {
      total++;
      if (reviewState(f.path, o) === 'done') done++;
      if (o.status === 'new') nNew++; else if (o.status === 'dropped') nDrop++; else nMod++;
      if (o.type !== 'SCRIPT') procs++;
    }
  }
  const pct = total ? Math.round((done / total) * 100) : 0;
  const analyzing = S.prefetch.done < S.prefetch.total ? `<span class="analyzing">analyzing ${S.prefetch.done}/${S.prefetch.total} SQL files…</span>` : '';
  $('summary').innerHTML = `
    <span class="stat"><b>${S.files.length}</b> files${sqlCount && sqlCount !== S.files.length ? ` (${sqlCount} SQL)` : ''}</span>
    <span class="stat"><b>${procs}</b> objects changed</span>
    <span class="stat new" title="Objects created by this PR"><b>${nNew}</b> new</span>
    <span class="stat mod" title="Existing objects modified"><b>${nMod}</b> modified</span>
    <span class="stat drop" title="Objects whose definition was removed"><b>${nDrop}</b> dropped</span>
    <span class="stat"><b class="plus">+${adds}</b> <b class="minus">−${dels}</b></span>
    ${analyzing}
    <span class="progress" title="Reviewed objects (saved in this browser)">${done}/${total} reviewed
      <span class="bar"><i style="width:${pct}%"></i></span><b>${pct}%</b></span>`;
}

function splitName(name) {
  const i = name.lastIndexOf('.');
  return i > 0 ? `<span class="sch">${esc(name.slice(0, i + 1))}</span>${esc(name.slice(i + 1))}` : esc(name);
}

function renderTree() {
  const q = $('fileFilter').value.trim().toLowerCase();
  const sqlOnly = $('sqlOnly').checked;
  const hideRev = $('hideReviewed').checked;
  const letter = { added: 'A', deleted: 'D', renamed: 'R', modified: 'M' };
  S.visibleFiles = [];
  const out = [];
  for (const f of S.files) {
    if (sqlOnly && !isSql(f)) continue;
    const d = S.cache.get(f.path);
    const objs = d?.objs || [];
    const fileHit = !q || f.path.toLowerCase().includes(q);
    const objHits = q ? objs.filter((o) => o.name.toLowerCase().includes(q)) : objs;
    if (!fileHit && !objHits.length) continue;
    const prog = fileProgress(f);
    const fileDone = prog && prog.total > 0 && prog.done === prog.total;
    if (hideRev && fileDone && f !== S.cur) continue;
    S.visibleFiles.push(f);
    const slash = f.path.lastIndexOf('/');
    const collapsed = S.collapsedFiles.has(f.path) && !q;
    const cls = ['tf', f === S.cur ? 'current' : '', collapsed ? 'collapsed' : '', fileDone ? 'reviewed' : ''].join(' ');
    let items = '';
    if (!d) items = S.pending.has(f.path) || isSql(f) ? '<li class="to loading">analyzing…</li>' : '<li class="to none">open to analyze</li>';
    else if (d.error) items = `<li class="to none" title="${esc(d.error)}">could not load</li>`;
    else {
      const shown = (fileHit ? objs : objHits).filter((o) => !(hideRev && reviewState(f.path, o) === 'done'));
      items = shown.map((o) => {
        const st = reviewState(f.path, o);
        const cur = f === S.cur && o.seg != null && o.seg === S.curSeg;
        return `<li class="to ${st === 'done' ? 'reviewed' : ''} ${st === 'stale' ? 'stale' : ''} ${cur ? 'current' : ''}" data-path="${esc(f.path)}" data-key="${esc(o.key)}" title="${esc(o.type)} ${esc(o.name)} · ${o.status}">
          <input type="checkbox" data-rv ${st === 'done' ? 'checked' : ''} aria-label="Reviewed">
          <span class="tbadge ${esc(o.type.split(' ')[0])}">${esc(abbr(o.type))}</span>
          <span class="oname">${o.type === 'SCRIPT' ? esc(o.name) : splitName(o.name)}</span>
          <span class="cnt">${o.status === 'dropped' ? '<span class="minus">dropped</span>' : o.status === 'new' ? `<span class="plus">new</span>` : `<span class="plus">+${o.adds}</span> <span class="minus">−${o.dels}</span>`}</span>
        </li>`;
      }).join('') || (objs.length ? '' : '<li class="to none">no changes</li>');
    }
    const progTxt = !prog ? (f.binary ? 'bin' : `+${f.additions} −${f.deletions}`) : fileDone ? '✓ done' : `${prog.done}/${prog.total}`;
    out.push(`<div class="${cls}" data-path="${esc(f.path)}">
      <div class="tf-row" data-file="${esc(f.path)}" title="${esc(f.path)}">
        <span class="chev" data-chev>▾</span>
        <span class="fst ${f.status}">${letter[f.status] || 'M'}</span>
        <span class="fname"><b>${esc(f.path.slice(slash + 1))}</b>${slash > 0 ? `<small>${esc(f.path.slice(0, slash))}</small>` : ''}</span>
        <span class="fprog ${fileDone ? 'done' : ''}">${progTxt}</span>
      </div>
      <ul class="tf-objs">${items}</ul>
    </div>`);
  }
  const tree = $('tree');
  const keep = tree.scrollTop;
  tree.innerHTML = out.join('') || '<div class="empty">No files match.</div>';
  S.paintedSeg = null;
  tree.scrollTop = keep;
}

// =============================================================================================
// selecting a file

async function selectFile(f, { pushHash = true, seg = null, row = null } = {}) {
  const switching = f !== S.cur;
  S.cur = f;
  if (switching) { S.ui = freshUi(); S.curSeg = -1; S.navBlock = null; clearOccurrences(); }
  const token = ++S.token;
  if (pushHash) history.replaceState(null, '', `#file=${encodeURIComponent(f.path)}`);
  renderTree();
  $('tree').querySelector('.tf.current')?.scrollIntoView({ block: 'nearest' });

  $('crumbFile').textContent = f.path;
  $('crumbFile').title = f.path;
  $('fileStatus').textContent = f.status;
  $('fileStatus').className = `pill ${f.status}`;
  const ghSha = f.status === 'deleted' ? S.info.baseSha : S.info.headSha;
  const ghPath = f.status === 'deleted' ? f.oldPath : f.newPath;
  $('fileGh').hidden = !ghSha;
  if (ghSha) $('fileGh').href = `${S.client.base}/blob/${ghSha}/${ghPath.split('/').map(encodeURIComponent).join('/')}`;
  if (switching) {
    $('notes').innerHTML = '';
    $('code').innerHTML = '<div class="loading">Loading full file…</div>';
    $('minimap').innerHTML = '';
  }

  const data = await ensureData(f);
  if (token !== S.token) return;
  if (data.error) {
    $('code').innerHTML = `<div class="empty">${esc(data.error)}</div>`;
    return;
  }
  $('notes').innerHTML = data.notes.map((n) => `<div>${esc(n)}</div>`).join('');
  renderCode();
  if (seg != null) goToSeg(seg);
  else if (row != null) revealAndFlashRow(row);
  else if (switching) {
    $('code').scrollTop = 0;
    const firstTodo = data.objs.find((o) => o.seg != null && reviewState(f.path, o) !== 'done') || data.objs.find((o) => o.seg != null);
    if (firstTodo && PREF.mode !== 'whole') goToSeg(firstTodo.seg, false);
    else if (data.blocks.length && PREF.mode === 'whole') goToChange(0, true);
  }
  updatePosition();
}

// =============================================================================================
// rendering the file

const PREF = {
  get mode() { const m = LS.get('mode', 'objects'); return MODES.includes(m) ? m : 'objects'; },
  set mode(v) { LS.set('mode', v); },
  get layout() { return LS.get('layout', 'unified'); },
  set layout(v) { LS.set('layout', v); },
  get wrap() { return LS.get('wrap', '0') === '1'; },
  set wrap(v) { LS.set('wrap', v ? '1' : '0'); },
};

// ---- one display line = one row (unified), one old|new pair (split) or one fold button ----
const LINE_H = 20;
const CHUNK = 120;

function rowUnified(data, i) {
  const r = data.rows[i];
  if (r.k === 'gap') return `<div class="r gap" id="r${i}"><span class="ln"></span><span class="ln"></span><span class="mk"></span><span class="tx">⋯ lines not loaded</span></div>`;
  const mk = r.k === 'add' ? '+' : r.k === 'del' ? '−' : '';
  return `<div class="r ${r.k}" id="r${i}"><span class="ln">${r.o ?? ''}</span><span class="ln">${r.n ?? ''}</span><span class="mk">${mk}</span><span class="tx">${data.html[i]}</span></div>`;
}

function foldHtml(it) {
  const n = it.b - it.a + 1;
  return `<button type="button" class="fold" data-fold="${it.key}">⋯ show ${n} unchanged line${n === 1 ? '' : 's'}</button>`;
}

/** @returns [{ h: html, rows: [rowIdx...] }] */
function bodyLines(data, body, split) {
  const out = [];
  if (!split) {
    for (const it of body) out.push(it.t === 'fold' ? { h: foldHtml(it), rows: [] } : { h: rowUnified(data, it.i), rows: [it.i] });
    return out;
  }
  const { rows, html } = data;
  for (let k = 0; k < body.length;) {
    const it = body[k];
    if (it.t === 'fold') { out.push({ h: foldHtml(it), rows: [] }); k++; continue; }
    const r = rows[it.i];
    if (r.k === 'ctx' || r.k === 'gap') {
      const h = r.k === 'gap' ? '⋯' : html[it.i];
      out.push({ h: `<div class="sr" id="r${it.i}"><span class="lnl">${r.o ?? ''}</span><span class="tx">${h}</span><span class="lnr">${r.n ?? ''}</span><span class="tx">${h}</span></div>`, rows: [it.i] });
      k++;
      continue;
    }
    const dels = [], adds = [];
    while (k < body.length && body[k].t === 'row' && (rows[body[k].i].k === 'del' || rows[body[k].i].k === 'add')) {
      (rows[body[k].i].k === 'del' ? dels : adds).push(body[k].i);
      k++;
    }
    const n = Math.max(dels.length, adds.length);
    for (let p = 0; p < n; p++) {
      const d = dels[p], a = adds[p];
      const id = d !== undefined ? d : a;
      const alt = d !== undefined && a !== undefined ? ` data-ra="${a}"` : '';
      out.push({
        h: `<div class="sr" id="r${id}"${alt}>` +
          (d !== undefined ? `<span class="lnl del">${rows[d].o}</span><span class="tx del">${html[d]}</span>` : '<span class="lnl blank"></span><span class="tx blank"></span>') +
          (a !== undefined ? `<span class="lnr add">${rows[a].n}</span><span class="tx add">${html[a]}</span>` : '<span class="lnr blank"></span><span class="tx blank"></span>') +
          '</div>',
        rows: [d, a].filter((x) => x !== undefined),
      });
    }
  }
  return out;
}

/** Groups lines into chunks the browser can skip while off-screen (content-visibility). */
function chunkify(lines) {
  const out = [];
  for (let s = 0; s < lines.length; s += CHUNK) {
    const part = lines.slice(s, s + CHUNK);
    const id = `k${S.chunkN++}`;
    part.forEach((ln, n) => { for (const i of ln.rows) S.rowLoc.set(i, { k: id, n }); });
    out.push(`<div class="chunk" id="${id}" style="contain-intrinsic-size:auto ${part.length * LINE_H}px">${part.map((l) => l.h).join('')}</div>`);
  }
  return out.join('');
}

function cardHtml(data, item) {
  const f = S.cur;
  const seg = data.segments[item.seg];
  const open = item.open && !S.ui.closedSegs.has(item.seg);
  const obj = data.objs.find((o) => o.seg === item.seg);
  const st = obj ? reviewState(f.path, obj) : 'none';
  const isObj = seg.kind === 'object';
  const type = isObj ? seg.type : 'SCRIPT';
  const name = seg.name;
  const nums = data.rows.slice(seg.start, seg.end + 1).filter((r) => r.n != null).map((r) => r.n);
  const range = nums.length ? `lines ${nums[0]}–${nums[nums.length - 1]}` : '';
  const counts = seg.changed ? `<span class="cnt"><span class="plus">+${seg.adds}</span> <span class="minus">−${seg.dels}</span></span>` : '';
  const rv = obj
    ? `<button type="button" class="rv ${st === 'done' ? 'on' : ''} ${st === 'stale' ? 'stale' : ''}" data-rv-seg="${item.seg}" title="Mark reviewed (x)">${st === 'done' ? '✓ Reviewed' : st === 'stale' ? '↻ Changed since review' : '☐ Mark reviewed'}</button>`
    : '';
  const copyOld = seg.changed && seg.status === 'modified' ? `<button type="button" data-copy-old="${item.seg}" title="Copy the version before this PR">Copy old</button>` : '';
  const copy = seg.status !== 'dropped' ? `<button type="button" data-copy="${item.seg}" title="Copy the new version (c)">Copy</button>` : '';
  const cls = ['card', open ? '' : 'collapsed', st === 'done' ? 'reviewed' : '', seg.status === 'dropped' ? 'dropped-card' : '', item.seg === S.curSeg ? 'current' : ''].join(' ');
  let body = '';
  if (open) {
    const b = item.body || [];
    // Split only helps when there is an old and a new side; new/dropped objects read better unified.
    const split = PREF.layout === 'split' && seg.adds > 0 && seg.dels > 0;
    body = `<div class="body">${chunkify(bodyLines(data, b, split))}</div>`;
  }
  return `<section class="${cls}" id="c${item.seg}" data-seg="${item.seg}">
    <div class="ch" data-toggle="${item.seg}">
      <span class="chev">▾</span>
      <span class="tbadge ${esc(type.split(' ')[0])}">${esc(abbr(type))}</span>
      <span class="oname">${isObj ? splitName(name) : esc(name)}</span>
      <span class="pill ${seg.status}">${seg.status}</span>
      <span class="meta">${counts}<span>${range}</span></span>
      <span class="acts">${open ? copyOld + copy : ''}${rv}</span>
    </div>${body}
  </section>`;
}

function renderCode() {
  const data = S.cache.get(S.cur?.path);
  if (!data || data.error) return;
  for (const b of document.querySelectorAll('[data-mode]')) b.classList.toggle('on', b.dataset.mode === PREF.mode);
  for (const b of document.querySelectorAll('[data-layout]')) b.classList.toggle('on', b.dataset.layout === PREF.layout);
  $('wrap').checked = PREF.wrap;
  $('code').classList.toggle('wrap', PREF.wrap);

  S.rowLoc = new Map();
  S.chunkN = 0;
  if (!data.rows.length) { $('code').innerHTML = '<div class="empty">Empty file.</div>'; return; }
  const items = buildCards(data.rows, data.segments, PREF.mode, S.ui);
  S.items = items;
  const out = [];
  for (const it of items) {
    if (it.t === 'card') out.push(cardHtml(data, it));
    else if (it.t === 'group') {
      const names = it.segs.map((s) => data.segments[s]).filter((s) => s.kind === 'object').map((s) => s.name);
      out.push(`<button type="button" class="group" data-group="${it.key}">▸ <b>${it.segs.length} unchanged ${names.length === it.segs.length ? 'objects' : 'blocks'}</b> · ${esc(names.slice(0, 8).join(', '))}${names.length > 8 ? ` +${names.length - 8} more` : ''}</button>`);
    } else if (it.t === 'loose') {
      out.push(`<div class="loose">${chunkify(it.body.map((b) => ({ h: rowUnified(data, b.i), rows: [b.i] })))}</div>`);
    }
  }
  const keep = $('code').scrollTop;
  $('code').innerHTML = out.join('');
  $('code').scrollTop = keep;
  S.paintedSeg = null;
  if (OCC.term) refreshOccurrences();
  renderMinimap();
}

/** Estimated top of a row (px inside #code) without forcing layout of off-screen chunks. */
function estTop(i) {
  const loc = S.rowLoc?.get(i);
  if (!loc) return null;
  const ch = document.getElementById(loc.k);
  return ch ? elTop(ch) + loc.n * LINE_H : null;
}

function renderMinimap() {
  const data = S.cache.get(S.cur?.path);
  const code = $('code'), map = $('minimap');
  if (!data) { map.innerHTML = ''; return; }
  const H = map.clientHeight, total = code.scrollHeight || 1;
  const marks = [];
  for (const b of data.blocks) {
    const top = estTop(b);
    if (top == null) continue;
    let end = b, hasA = false, hasD = false;
    while (end < data.rows.length && (data.rows[end].k === 'add' || data.rows[end].k === 'del')) {
      if (data.rows[end].k === 'add') hasA = true; else hasD = true;
      end++;
    }
    const h = Math.max(3, ((end - b) * LINE_H / total) * H);
    marks.push(`<i class="${hasA && hasD ? 'm' : hasA ? 'a' : 'd'}" data-block="${b}" style="top:${(top / total) * H}px;height:${h}px"></i>`);
  }
  if (OCC.term) {
    for (const hit of OCC.hits.slice(0, 3000)) {
      const top = estTop(hit.i);
      if (top != null) marks.push(`<i class="o" data-occrow="${hit.i}" style="top:${(top / total) * H}px"></i>`);
    }
  }
  map.innerHTML = marks.join('') + '<div class="view" id="mmView"></div>';
  updateMinimapView();
}

function updateMinimapView() {
  const v = $('mmView');
  if (!v) return;
  const code = $('code'), H = $('minimap').clientHeight, total = code.scrollHeight || 1;
  v.style.top = `${(code.scrollTop / total) * H}px`;
  v.style.height = `${Math.max(8, (code.clientHeight / total) * H)}px`;
}

// =============================================================================================
// occurrence highlighting (select a word -> every occurrence in this file lights up)

const OCC = { term: null, re: null, hits: [], total: 0, idx: -1, caseSensitive: false };
const HL_OK = typeof CSS !== 'undefined' && 'highlights' in CSS && typeof Highlight !== 'undefined';

function setOccurrence(term) {
  const data = S.cache.get(S.cur?.path);
  if (!data || !term) { clearOccurrences(); return; }
  OCC.term = term;
  OCC.re = buildMatcher(term, OCC.caseSensitive);
  OCC.hits = rowHits(data.rows, OCC.re);
  OCC.total = OCC.hits.reduce((n, h) => n + h.n, 0);
  OCC.idx = -1;
  refreshOccurrences();
  renderMinimap();
}

function clearOccurrences() {
  OCC.term = null; OCC.hits = []; OCC.total = 0; OCC.idx = -1;
  if (HL_OK) { CSS.highlights.delete('fcx-occ'); CSS.highlights.delete('fcx-occ-cur'); }
  $('occBar').hidden = true;
  renderMinimap();
}

/** Ranges for every match inside one .tx element (matches may span several syntax spans). */
function rangesIn(tx, re) {
  const text = tx.textContent;
  re.lastIndex = 0;
  if (!re.test(text)) { re.lastIndex = 0; return []; }
  const spans = matchSpans(text, re);
  const nodes = [];
  const walker = document.createTreeWalker(tx, NodeFilter.SHOW_TEXT);
  let pos = 0;
  for (let n = walker.nextNode(); n; n = walker.nextNode()) { nodes.push([n, pos]); pos += n.length; }
  const at = (off) => {
    for (let k = nodes.length - 1; k >= 0; k--) if (nodes[k][1] <= off) return [nodes[k][0], off - nodes[k][1]];
    return [nodes[0][0], 0];
  };
  return spans.map(([a, b]) => {
    const r = document.createRange();
    const [sn, so] = at(a);
    const [en, eo] = at(b === a ? b : b - 1);
    r.setStart(sn, so);
    r.setEnd(en, b === a ? eo : eo + 1);
    return r;
  });
}

function refreshOccurrences() {
  if (!OCC.term) return;
  const visibleRows = new Set(S.rowLoc ? S.rowLoc.keys() : []);
  const hidden = OCC.hits.filter((h) => !visibleRows.has(h.i)).reduce((n, h) => n + h.n, 0);
  if (HL_OK) {
    const ranges = [];
    for (const tx of $('code').querySelectorAll('.tx')) ranges.push(...rangesIn(tx, OCC.re));
    CSS.highlights.set('fcx-occ', new Highlight(...ranges));
  }
  const bar = $('occBar');
  bar.hidden = false;
  bar.innerHTML = `<span class="occ-term">${esc(OCC.term)}</span>
    <span class="occ-count"><b>${OCC.total}</b> in this file${hidden ? ` · ${hidden} in folded lines` : ''}${OCC.idx >= 0 ? ` · #${OCC.idx + 1}` : ''}</span>
    <button type="button" data-occ="prev" title="Previous occurrence (Shift+F3)">↑</button>
    <button type="button" data-occ="next" title="Next occurrence (F3)">↓</button>
    <button type="button" data-occ="case" class="${OCC.caseSensitive ? 'on' : ''}" title="Match case">Aa</button>
    <button type="button" data-occ="close" title="Clear (Esc)">✕</button>`;
}

/** Flat list of individual matches: [{ i: row, k: nth match in row }]. */
function occList() {
  const out = [];
  for (const h of OCC.hits) for (let k = 0; k < h.n; k++) out.push({ i: h.i, k });
  return out;
}

function goToOccurrence(dir) {
  if (!OCC.term) return;
  const list = occList();
  if (!list.length) return;
  if (OCC.idx < 0) {
    // start from the match nearest the current scroll position
    const y = $('code').scrollTop + 90;
    let best = dir > 0 ? 0 : list.length - 1;
    for (let p = 0; p < list.length; p++) {
      const t = estTop(list[p].i);
      if (t == null) continue;
      if (dir > 0 && t > y) { best = p; break; }
      if (dir < 0 && t < y - 30) best = p;
    }
    OCC.idx = best;
  } else {
    OCC.idx = (OCC.idx + dir + list.length) % list.length;
  }
  const m = list[OCC.idx];
  const el = revealRow(m.i);
  if (!el) return;
  // the matching cell: in split view a paired row holds the deleted (left) and added (right) line
  const cells = el.querySelectorAll('.tx');
  const tx = cells.length > 1 && el.dataset.ra === String(m.i) ? cells[1] : cells[0];
  if (HL_OK && tx) {
    const r = rangesIn(tx, OCC.re)[m.k];
    if (r) CSS.highlights.set('fcx-occ-cur', new Highlight(r));
  }
  scrollToY(elTop(el) - 120);
  refreshOccurrences();
}

function onCodeMouseUp(e) {
  if (e.target.closest('button, .ch')) return;
  setTimeout(() => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed) { if (OCC.term && e.detail === 1) clearOccurrences(); return; }
    if (!$('code').contains(sel.anchorNode)) return;
    const term = cleanTerm(sel.toString());
    if (term && term !== OCC.term) setOccurrence(term);
  }, 0);
}

// =============================================================================================
// navigation

const rowEl = (i) => document.getElementById(`r${i}`) || document.querySelector(`[data-ra="${i}"]`);

function elTop(el) {
  const code = $('code');
  return el.getBoundingClientRect().top - code.getBoundingClientRect().top + code.scrollTop;
}

const REDUCED = matchMedia('(prefers-reduced-motion: reduce)').matches;
/** Smooth scroll; while it runs, position tracking keeps the target instead of flickering. */
function scrollToY(y) {
  const code = $('code');
  const top = Math.max(0, y);
  S.navLockUntil = performance.now() + (REDUCED ? 0 : 450);
  code.scrollTo({ top, behavior: REDUCED || Math.abs(code.scrollTop - top) > 40000 ? 'auto' : 'smooth' });
}

function flash(el) { el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash'); }

function segOfRow(data, i) { return data.segments.findIndex((s) => i >= s.start && i <= s.end); }

/** Make sure a row is rendered: open its card / group / fold. */
function revealRow(i) {
  let el = rowEl(i);
  if (el) return el;
  const data = S.cache.get(S.cur.path);
  const s = segOfRow(data, i);
  if (s >= 0) {
    S.ui.closedSegs.delete(s);
    if (!data.segments[s].changed) S.ui.openSegs.add(s);
    renderCode();
    el = rowEl(i);
    if (el) return el;
    const card = S.items.find((it) => it.t === 'card' && it.seg === s);
    const fold = card?.body?.find((b) => b.t === 'fold' && b.a <= i && i <= b.b);
    if (fold) { S.ui.openFolds.add(fold.key); renderCode(); }
  }
  return rowEl(i);
}

function revealAndFlashRow(i) {
  const el = revealRow(i);
  if (!el) return;
  scrollToY(elTop(el) - 90);
  flash(el);
  updatePosition(true);
}

function goToSeg(segIdx, doFlash = true) {
  const data = S.cache.get(S.cur.path);
  const seg = data.segments[segIdx];
  if (!seg) return;
  S.ui.closedSegs.delete(segIdx);
  if (!seg.changed) S.ui.openSegs.add(segIdx);
  if (!document.getElementById(`c${segIdx}`) || document.getElementById(`c${segIdx}`).classList.contains('collapsed')) renderCode();
  const card = document.getElementById(`c${segIdx}`);
  if (!card) return;
  scrollToY(elTop(card) - 6);
  S.curSeg = segIdx;
  if (doFlash) flash(card);
  updatePosition(true);
}

function changedSegs(data) { return data.objs.filter((o) => o.seg != null).map((o) => o.seg); }

function goToObject(dir) {
  const data = S.cache.get(S.cur?.path);
  if (!data) return;
  const list = changedSegs(data);
  if (!list.length) { toast('No changed objects in this file.'); return; }
  const pos = list.indexOf(S.curSeg);
  let next;
  if (pos < 0) next = dir > 0 ? list.find((s) => s > S.curSeg) ?? null : [...list].reverse().find((s) => s < S.curSeg) ?? null;
  else next = list[pos + dir] ?? null;
  if (next == null) {
    if (dir > 0) offerNextFile('Last changed object in this file.');
    else toast('First changed object in this file.');
    return;
  }
  goToSeg(next);
}

function currentBlock(data) {
  if (S.navBlock && performance.now() < S.navLockUntil) return S.navBlock;
  const y = $('code').scrollTop + 100;
  let idx = -1;
  for (let b = 0; b < data.blocks.length; b++) {
    const t = estTop(data.blocks[b]);
    if (t != null && t <= y) idx = b;
  }
  return idx;
}

function goToChange(dir, first = false) {
  const data = S.cache.get(S.cur?.path);
  if (!data || !data.blocks.length) { toast('No changes in this file.'); return; }
  const cur = currentBlock(data);
  const target = first ? 0 : cur + dir;
  if (target < 0) { toast('First change in this file.'); return; }
  if (target >= data.blocks.length) { offerNextFile('Last change in this file.'); return; }
  revealAndFlashRow(data.blocks[target]);
  S.navBlock = target;
  $('changePos').textContent = `${target + 1}/${data.blocks.length}`;
}

function nextFileWithWork(dir = 1) {
  const list = S.visibleFiles;
  const i = list.indexOf(S.cur);
  for (let k = 1; k <= list.length; k++) {
    const f = list[(i + dir * k + list.length * 2) % list.length];
    const prog = fileProgress(f);
    if (!prog || prog.done < prog.total) return f;
  }
  return null;
}

function offerNextFile(msg) {
  const nf = nextFileWithWork(1);
  if (!nf || nf === S.cur) { toast(`${esc(msg)} Everything else is reviewed. 🎉`); return; }
  toast(`${esc(msg)} <button type="button" id="toastNext">Next file: ${esc(nf.path.split('/').pop())} →</button> <kbd>]</kbd>`, 5000);
  $('toastNext')?.addEventListener('click', () => { $('toast').hidden = true; selectFile(nf); });
}

function switchFile(dir) {
  const list = S.visibleFiles;
  if (!list.length) return;
  const i = list.indexOf(S.cur);
  selectFile(list[(i + dir + list.length) % list.length]);
}

/** Track which object is at the top of the view; update breadcrumb, counters, tree, card highlight. */
function syncTreeCurrent(data) {
  if (!S.cur || S.cache.get(S.cur.path) !== data) return;
  for (const li of $('tree').querySelectorAll('.to.current')) li.classList.remove('current');
  const obj = data.objs.find((o) => o.seg === S.curSeg);
  if (!obj) return;
  const li = $('tree').querySelector(`.to[data-path="${CSS.escape(S.cur.path)}"][data-key="${CSS.escape(obj.key)}"]`);
  if (!li) return;
  li.classList.add('current');
  const tree = $('tree'), tr = tree.getBoundingClientRect(), lr = li.getBoundingClientRect();
  if (lr.top < tr.top || lr.bottom > tr.bottom) tree.scrollTop += lr.top - tr.top - tr.height / 3;
}

function setText(id, t) { const el = $(id); if (el.textContent !== t) el.textContent = t; }

function updatePosition(keepSeg = false) {
  const data = S.cache.get(S.cur?.path);
  if (!data || data.error) return;
  if (!keepSeg && performance.now() >= (S.navLockUntil || 0)) {
    const top = $('code').getBoundingClientRect().top + 60;
    let seg = -1;
    for (const c of $('code').querySelectorAll('.card')) {
      if (c.getBoundingClientRect().top <= top) seg = Number(c.dataset.seg);
      else { if (seg < 0) seg = Number(c.dataset.seg); break; }
    }
    S.curSeg = seg;
  }
  // Touch the DOM only when something changed: class/text writes on every scroll frame force
  // style recalculation of the (possibly huge) card and make scrolling stutter.
  const segKey = `${S.cur.path}#${S.curSeg}`;
  if (S.paintedSeg !== segKey || !document.querySelector('#code .card.current')) {
    for (const c of $('code').querySelectorAll('.card.current')) c.classList.remove('current');
    document.getElementById(`c${S.curSeg}`)?.classList.add('current');
    S.paintedSeg = segKey;
    // The sidebar is large: sync it after scrolling settles, never inside a scroll frame.
    clearTimeout(S.treeSyncTimer);
    S.treeSyncTimer = setTimeout(() => syncTreeCurrent(data), 150);
  }
  const seg = data.segments[S.curSeg];
  const list = changedSegs(data);
  const p = list.indexOf(S.curSeg);
  const cb = currentBlock(data);
  setText('crumbObj', seg ? (seg.kind === 'object' ? `${abbr(seg.type)} ${seg.name}` : seg.name) : '');
  setText('objPos', list.length ? `${p >= 0 ? p + 1 : '–'}/${list.length}` : '0/0');
  setText('changePos', data.blocks.length ? `${cb >= 0 ? cb + 1 : '–'}/${data.blocks.length}` : '0/0');
  updateMinimapView();
}

// =============================================================================================
// review actions

function currentObj() {
  const data = S.cache.get(S.cur?.path);
  return data?.objs.find((o) => o.seg === S.curSeg) || null;
}

function toggleReviewed(path, obj, on) {
  setReviewed(path, obj, on);
  if (path === S.cur?.path) {
    const card = document.getElementById(`c${obj.seg}`);
    if (card) {
      const data = S.cache.get(path);
      const item = S.items.find((it) => it.t === 'card' && it.seg === obj.seg);
      if (item) card.outerHTML = cardHtml(data, item);
    }
  }
  renderTree();
  renderSummary();
  updatePosition(true);
}

function reviewAndNext() {
  const data = S.cache.get(S.cur?.path);
  if (!data) return;
  let obj = currentObj();
  if (!obj) obj = data.objs.find((o) => o.seg != null && reviewState(S.cur.path, o) !== 'done');
  if (!obj) { offerNextFile('Nothing left to review in this file.'); return; }
  toggleReviewed(S.cur.path, obj, true);
  // next unreviewed object in this file, after the current one (wrapping)
  const list = data.objs.filter((o) => o.seg != null);
  const at = list.indexOf(obj);
  const rest = [...list.slice(at + 1), ...list.slice(0, at)];
  const next = rest.find((o) => reviewState(S.cur.path, o) !== 'done');
  if (next) { goToSeg(next.seg); return; }
  for (const o of data.objs) if (o.seg == null && reviewState(S.cur.path, o) !== 'done') toggleReviewed(S.cur.path, o, true);
  const nf = nextFileWithWork(1);
  if (nf && nf !== S.cur) {
    toast(`✓ <b>${esc(S.cur.path.split('/').pop())}</b> fully reviewed, moved to the next file.`);
    selectFile(nf);
  } else {
    toast('✓ All loaded objects are reviewed. 🎉', 5000);
  }
}

async function copySeg(segIdx, old = false) {
  const data = S.cache.get(S.cur.path);
  const seg = data.segments[segIdx];
  const keep = old ? (r) => r.k === 'ctx' || r.k === 'del' : (r) => r.k === 'ctx' || r.k === 'add';
  await navigator.clipboard.writeText(data.rows.slice(seg.start, seg.end + 1).filter(keep).map((r) => r.s).join('\n'));
  toast(`Copied ${old ? 'old' : 'new'} version of ${esc(seg.name || 'script')}.`, 1800);
}

// =============================================================================================
// jump palette

let palItems = [], palSel = 0;
function openPalette() {
  $('paletteInput').value = '';
  renderPalette();
  $('palette').showModal();
  $('paletteInput').focus();
}
function renderPalette() {
  const q = $('paletteInput').value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const all = [];
  for (const f of S.files) {
    const d = S.cache.get(f.path);
    all.push({ kind: 'file', f, name: f.path.split('/').pop(), hay: f.path.toLowerCase(), rank: 3 });
    if (!d || d.error) continue;
    d.segments.forEach((s, idx) => {
      if (s.kind !== 'object') return;
      all.push({ kind: 'obj', f, seg: idx, type: s.type, name: s.name, status: s.status, hay: `${s.name} ${s.type} ${f.path}`.toLowerCase(), rank: s.changed ? 0 : 2 });
    });
    for (const r of d.removed) all.push({ kind: 'obj', f, row: r.row, type: r.type, name: r.name, status: 'dropped', hay: `${r.name} ${r.type} ${f.path}`.toLowerCase(), rank: 1 });
  }
  palItems = all
    .filter((it) => q.every((w) => it.hay.includes(w)))
    .map((it) => ({ ...it, score: it.rank * 10 + (q.length && it.name.toLowerCase().replace(/[[\]"]/g, '').split('.').pop().startsWith(q[0]) ? 0 : 5) }))
    .sort((a, b) => a.score - b.score || a.name.localeCompare(b.name))
    .slice(0, 200);
  palSel = 0;
  $('paletteList').innerHTML = palItems.map((it, i) => `<li data-i="${i}" class="${i === 0 ? 'sel' : ''}">
      ${it.kind === 'file' ? '<span class="tbadge">FILE</span>' : `<span class="tbadge ${esc(it.type.split(' ')[0])}">${esc(abbr(it.type))}</span>`}
      <span class="pn">${it.kind === 'file' ? esc(it.f.path) : splitName(it.name)}</span>
      <span>${it.kind === 'obj' ? `<span class="pill ${it.status}">${it.status}</span> <span class="pf">${esc(it.f.path.split('/').pop())}</span>` : ''}</span>
    </li>`).join('') || '<li class="empty">No match. Objects appear here once their file has been analyzed.</li>';
}
function palMove(d) {
  const lis = $('paletteList').querySelectorAll('li[data-i]');
  if (!lis.length) return;
  lis[palSel]?.classList.remove('sel');
  palSel = (palSel + d + lis.length) % lis.length;
  lis[palSel].classList.add('sel');
  lis[palSel].scrollIntoView({ block: 'nearest' });
}
function palPick(i) {
  const it = palItems[i];
  if (!it) return;
  $('palette').close();
  if (!S.visibleFiles.includes(it.f)) { $('sqlOnly').checked = false; $('fileFilter').value = ''; }
  if (it.kind === 'file') selectFile(it.f);
  else if (it.seg != null) selectFile(it.f, { seg: it.seg });
  else selectFile(it.f, { row: it.row });
}

// =============================================================================================
// events

function setMode(m) {
  if (!MODES.includes(m)) return;
  PREF.mode = m;
  const seg = S.curSeg;
  S.ui = freshUi();
  renderCode();
  if (seg >= 0) goToSeg(seg, false);
}

function wireUi() {
  // tree
  $('tree').addEventListener('click', (e) => {
    const chev = e.target.closest('[data-chev]');
    const fileRow = e.target.closest('.tf-row');
    if (chev && fileRow) {
      const p = fileRow.dataset.file;
      if (S.collapsedFiles.has(p)) S.collapsedFiles.delete(p); else S.collapsedFiles.add(p);
      LS.set(`collapsed:${reviewKey()}`, JSON.stringify([...S.collapsedFiles]));
      renderTree();
      return;
    }
    if (fileRow) { const f = S.files.find((x) => x.path === fileRow.dataset.file); if (f) selectFile(f); return; }
    const li = e.target.closest('.to[data-key]');
    if (!li) return;
    const f = S.files.find((x) => x.path === li.dataset.path);
    const obj = S.cache.get(f.path)?.objs.find((o) => o.key === li.dataset.key);
    if (!obj) return;
    if (e.target.matches('[data-rv]')) { toggleReviewed(f.path, obj, e.target.checked); return; }
    if (obj.seg != null) selectFile(f, { seg: obj.seg }); else selectFile(f, { row: obj.row });
  });
  $('fileFilter').addEventListener('input', renderTree);
  $('sqlOnly').addEventListener('change', () => { LS.set('sqlOnly', $('sqlOnly').checked ? '1' : '0'); renderTree(); });
  $('hideReviewed').checked = LS.get('hideReviewed', '0') === '1';
  $('hideReviewed').addEventListener('change', () => { LS.set('hideReviewed', $('hideReviewed').checked ? '1' : '0'); renderTree(); });

  // toolbar
  for (const b of document.querySelectorAll('[data-mode]')) b.addEventListener('click', () => setMode(b.dataset.mode));
  for (const b of document.querySelectorAll('[data-layout]')) b.addEventListener('click', () => { PREF.layout = b.dataset.layout; renderCode(); });
  $('wrap').addEventListener('change', () => { PREF.wrap = $('wrap').checked; renderCode(); });
  $('prevChange').addEventListener('click', () => goToChange(-1));
  $('nextChange').addEventListener('click', () => goToChange(1));
  $('prevObj').addEventListener('click', () => goToObject(-1));
  $('nextObj').addEventListener('click', () => goToObject(1));
  $('prevFile').addEventListener('click', () => switchFile(-1));
  $('nextFile').addEventListener('click', () => switchFile(1));
  $('markReviewed').addEventListener('click', reviewAndNext);
  $('refresh').addEventListener('click', () => loadPr().then(() => {}));
  $('jumpBtn').addEventListener('click', openPalette);

  // code area
  $('code').addEventListener('click', (e) => {
    const t = e.target;
    const fold = t.closest('[data-fold]');
    if (fold) { S.ui.openFolds.add(fold.dataset.fold); renderCode(); return; }
    const group = t.closest('[data-group]');
    if (group) { S.ui.openGroups.add(group.dataset.group); renderCode(); return; }
    const rv = t.closest('[data-rv-seg]');
    if (rv) {
      const obj = S.cache.get(S.cur.path).objs.find((o) => o.seg === Number(rv.dataset.rvSeg));
      if (obj) toggleReviewed(S.cur.path, obj, reviewState(S.cur.path, obj) !== 'done');
      return;
    }
    const cp = t.closest('[data-copy]');
    if (cp) { copySeg(Number(cp.dataset.copy)); return; }
    const cpo = t.closest('[data-copy-old]');
    if (cpo) { copySeg(Number(cpo.dataset.copyOld), true); return; }
    const head = t.closest('[data-toggle]');
    if (head) {
      const s = Number(head.dataset.toggle);
      const card = head.parentElement;
      if (card.classList.contains('collapsed')) { S.ui.closedSegs.delete(s); S.ui.openSegs.add(s); renderCode(); goToSeg(s, false); }
      else { S.ui.closedSegs.add(s); S.ui.openSegs.delete(s); renderCode(); }
    }
  });
  let raf = 0;
  $('code').addEventListener('scroll', () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => updatePosition()); }, { passive: true });
  $('code').addEventListener('mouseup', onCodeMouseUp);
  $('occBar').addEventListener('click', (e) => {
    const b = e.target.closest('[data-occ]');
    if (!b) return;
    const a = b.dataset.occ;
    if (a === 'next') goToOccurrence(1);
    else if (a === 'prev') goToOccurrence(-1);
    else if (a === 'close') clearOccurrences();
    else if (a === 'case') { OCC.caseSensitive = !OCC.caseSensitive; setOccurrence(OCC.term); }
  });
  $('minimap').addEventListener('click', (e) => {
    const code = $('code');
    const mark = e.target.closest('[data-block]');
    if (mark) { revealAndFlashRow(Number(mark.dataset.block)); return; }
    const occ = e.target.closest('[data-occrow]');
    if (occ) { revealAndFlashRow(Number(occ.dataset.occrow)); return; }
    const r = e.offsetY / $('minimap').clientHeight;
    scrollToY(r * code.scrollHeight - code.clientHeight / 2);
  });
  new ResizeObserver(() => renderMinimap()).observe($('code'));

  // palette
  $('paletteInput').addEventListener('input', renderPalette);
  $('paletteInput').addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { palMove(1); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { palMove(-1); e.preventDefault(); }
    else if (e.key === 'Enter') { palPick(palSel); e.preventDefault(); }
  });
  $('paletteList').addEventListener('click', (e) => { const li = e.target.closest('li[data-i]'); if (li) palPick(Number(li.dataset.i)); });

  window.addEventListener('hashchange', () => {
    const want = hashFile();
    const f = want && findFile(want);
    if (f && f !== S.cur) {
      if (!S.visibleFiles.includes(f)) { $('sqlOnly').checked = false; $('fileFilter').value = ''; }
      selectFile(f, { pushHash: false });
    }
  });

  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openPalette(); return; }
    if (document.querySelector('dialog[open]')) return;
    if (e.key === 'F3' || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'g')) { e.preventDefault(); goToOccurrence(e.shiftKey ? -1 : 1); return; }
    if (e.key === 'Escape' && OCC.term) { clearOccurrences(); window.getSelection()?.removeAllRanges(); return; }
    if (e.key === 'h' && !e.target.closest?.('input, textarea, select')) {
      const t = cleanTerm(window.getSelection()?.toString());
      if (t) { setOccurrence(t); e.preventDefault(); return; }
    }
    if (e.target.closest?.('input, textarea, select') || e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key;
    if (k === 'j' || k === 'n') goToChange(1);
    else if (k === 'k' || k === 'p') goToChange(-1);
    else if (k === 'J') goToObject(1);
    else if (k === 'K') goToObject(-1);
    else if (k === ']') switchFile(1);
    else if (k === '[') switchFile(-1);
    else if (k === 'x') reviewAndNext();
    else if (k === 'u') { const o = currentObj(); if (o) toggleReviewed(S.cur.path, o, false); }
    else if (k === 'c') { if (S.curSeg >= 0) copySeg(S.curSeg); }
    else if (k === '/') openPalette();
    else if (k === '1' || k === '2' || k === '3') setMode(MODES[Number(k) - 1]);
    else if (k === 's') { PREF.layout = PREF.layout === 'split' ? 'unified' : 'split'; renderCode(); }
    else if (k === 'w') { PREF.wrap = !PREF.wrap; renderCode(); }
    else if (k === 'e') {
      // open every collapsed card/group and every fold in this file
      for (const it of S.items || []) {
        if (it.t === 'group') { S.ui.openGroups.add(it.key); for (const s of it.segs) S.ui.openSegs.add(s); }
        if (it.t === 'card') { S.ui.openSegs.add(it.seg); S.ui.closedSegs.delete(it.seg); for (const b of it.body || []) if (b.t === 'fold') S.ui.openFolds.add(b.key); }
      }
      renderCode();
    } else if (k === 'r') loadPr();
    else if (k === '?') $('help').showModal();
    else if (k === 'i') $('about').showModal();
    else return;
    e.preventDefault();
  });
}

boot();
