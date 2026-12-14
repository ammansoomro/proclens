// Runs on github.com. Adds "Full context" entry points to PR pages and relays same-origin
// fetches for the viewer when needed. Does not touch GitHub's own diff rendering.
(() => {
  if (window.__fcxLoaded) return;
  window.__fcxLoaded = true;

  const PR_RE = /^\/([^/]+)\/([^/]+)\/pull\/(\d+)/;
  const SQL_RE = /\.(sql|prc|proc|fnc|pks|pkb|trg|vw|tab|ddl|dml|psql|pgsql)$/i;
  const MARK = 'data-fcx';
  // ProcLens mark (inline, so no web_accessible_resources are needed).
  const LENS_SVG = '<svg class="fcx-fab-icon" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">'
    + '<rect x="1.5" y="3" width="5" height="2" rx="1" fill="#7ee787"/><rect x="1.5" y="7" width="3" height="2" rx="1" fill="#ffa198"/>'
    + '<circle cx="9.5" cy="8" r="3.2" fill="none" stroke="#fff" stroke-width="1.7"/>'
    + '<path d="M11.8 10.3 L14 12.5" stroke="#fff" stroke-width="1.9" stroke-linecap="round"/></svg>';

  const prFromLocation = () => {
    const m = PR_RE.exec(location.pathname);
    return m ? { owner: m[1], repo: m[2], pr: m[3] } : null;
  };

  function shasFromPage() {
    // Read from embedded JSON when present (saves the viewer a request and matches what you see).
    let head = null, base = null;
    for (const s of document.querySelectorAll('script[type="application/json"]')) {
      const t = s.textContent;
      if (!t || t.length > 20e6) continue;
      head = head || /"headSha"\s*:\s*"([0-9a-f]{40})"/.exec(t)?.[1] || null;
      base = base || /"baseSha"\s*:\s*"([0-9a-f]{40})"/.exec(t)?.[1] || null;
      if (head && base) break;
    }
    return { head, base };
  }

  function open(file) {
    const pr = prFromLocation();
    if (!pr) return;
    const { head, base } = shasFromPage();
    chrome.runtime.sendMessage({ type: 'fcx-open', origin: location.origin, ...pr, file, head, base });
  }

  // ---- floating button -------------------------------------------------------------------
  let fab = null;
  function ensureFab() {
    const isPr = !!prFromLocation();
    if (!isPr) { fab?.remove(); fab = null; return; }
    if (fab && document.body.contains(fab)) return;
    fab = document.createElement('button');
    fab.className = 'fcx-fab';
    fab.type = 'button';
    fab.title = 'ProcLens: open every changed file in full, grouped by stored procedure / object';
    fab.innerHTML = LENS_SVG + '<span>Full context</span>';
    fab.addEventListener('click', () => open(null));
    document.body.appendChild(fab);
  }

  // ---- per-file buttons (best effort; GitHub's DOM changes, so match loosely) -------------
  const clean = (s) => (s || '').replace(/[‎‏‪-‮]/g, '').trim();

  // Exactly one button per file: anchored on the file *header* only, and de-duplicated by path.
  // (Diff lines carry data-path too, on their comment buttons, so attributes alone are not enough.)
  const buttons = new Map(); // path -> button

  function addFileButton(afterEl, path) {
    const existing = buttons.get(path);
    if (existing && existing.isConnected) return;
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'fcx-file-btn';
    b.innerHTML = '<span aria-hidden="true">&#x2922;</span> Full context';
    b.title = `ProcLens: open ${path} in full, grouped by procedure, with changes highlighted`;
    b.setAttribute(MARK, path);
    b.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); open(path); }, true);
    afterEl.insertAdjacentElement('afterend', b);
    buttons.set(path, b);
  }

  function scanFileHeaders() {
    if (!prFromLocation()) return;
    if (!/\/(files|changes)(\/|$)/.test(location.pathname)) return;

    // New React "changes" view: div[class*=diff-file-header] > ... > h3[class*=file-name] > a > code
    for (const h3 of document.querySelectorAll('[class*="diff-file-header"] h3, [class*="DiffFileHeader"] h3')) {
      const path = clean(h3.textContent);
      if (SQL_RE.test(path)) addFileButton(h3, path);
    }
    // Classic view: div.file-header[data-path] > .file-info > a.Link--primary
    for (const hdr of document.querySelectorAll('.file-header[data-path], .file-header[data-tagsearch-path]')) {
      const path = clean(hdr.getAttribute('data-path') || hdr.getAttribute('data-tagsearch-path'));
      if (!SQL_RE.test(path)) continue;
      const link = hdr.querySelector('.file-info a.Link--primary, .file-info a[title], .file-info .Truncate') || hdr.querySelector('.file-info');
      if (link) addFileButton(link, path);
    }
  }

  // ---- SPA navigation awareness ----------------------------------------------------------
  let lastHref = '';
  let scanTimer = null;
  function onChange() {
    ensureFab();
    clearTimeout(scanTimer);
    scanTimer = setTimeout(scanFileHeaders, 400);
  }
  setInterval(() => { if (location.href !== lastHref) { lastHref = location.href; onChange(); } }, 700);
  document.addEventListener('turbo:load', onChange);
  window.addEventListener('popstate', onChange);
  new MutationObserver(() => {
    clearTimeout(scanTimer);
    scanTimer = setTimeout(() => { ensureFab(); scanFileHeaders(); }, 600);
  }).observe(document.documentElement, { childList: true, subtree: true });
  onChange();

  // ---- fetch relay (fallback for the viewer: same-origin request with your GitHub session) --
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type !== 'fcx-fetch') return false;
    const u = new URL(msg.url, location.origin);
    if (u.origin !== location.origin) { sendResponse({ ok: false, error: 'cross-origin refused' }); return false; }
    // 'same-origin': cookies go on the github.com hop; the redirect target (raw.githubusercontent.com
    // with a token in the URL) needs none, and its wildcard CORS header is only accepted without credentials.
    fetch(u.href, { credentials: 'same-origin', headers: msg.accept ? { Accept: msg.accept } : {}, cache: 'no-store' })
      .then(async (res) => {
        const bytes = new Uint8Array(await res.arrayBuffer());
        let bin = '';
        for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
        sendResponse({ ok: res.ok, status: res.status, url: res.url, b64: btoa(bin) });
      })
      .catch((e) => sendResponse({ ok: false, error: String(e) }));
    return true;
  });
})();
