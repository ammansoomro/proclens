// Toolbar popup: product info card + one-click launcher for the current PR.
import { BRAND, appVersion, creditLine } from './src/brand.js';

const $ = (id) => document.getElementById(id);
const PR_RE = /^\/([^/]+)\/([^/]+)\/pull\/(\d+)/;

function parsePr(url) {
  try {
    const u = new URL(url);
    const m = PR_RE.exec(u.pathname);
    return m ? { origin: u.origin, owner: m[1], repo: m[2], pr: m[3] } : null;
  } catch { return null; }
}

async function launch(pr, tabId) {
  try { await chrome.runtime.sendMessage({ type: 'fcx-open', ...pr, tabId }); } catch { /* ignore */ }
  window.close();
}

async function init() {
  $('name').textContent = BRAND.name;
  $('tagline').textContent = BRAND.tagline;
  const v = appVersion();
  $('version').textContent = v ? `v${v}` : '';
  $('credit').append(creditLine());

  let tab = null;
  try { [tab] = await chrome.tabs.query({ active: true, currentWindow: true }); } catch { /* not in extension */ }
  const pr = tab && parsePr(tab.url || '');

  if (pr) {
    $('onPr').hidden = false;
    $('prName').textContent = `${pr.owner}/${pr.repo} #${pr.pr}`;
    $('prName').title = $('prName').textContent;
    $('openBtn').addEventListener('click', () => launch(pr, tab.id));
    $('openBtn').focus();
  } else {
    $('offPr').hidden = false;
    $('urlForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const p = parsePr($('url').value.trim());
      $('urlErr').hidden = !!p;
      if (p) launch(p, undefined);
    });
  }
}

init();
