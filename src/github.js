// Fetches PR data from github.com using the browser's existing login (cookies). No API token.
//
// Strategy per request:
//   1. fetch from the extension page (host_permissions => no CORS, cookies included)
//   2. if that looks unauthenticated (404 / login page / network error) and we know the PR tab,
//      ask the content script in that tab to fetch same-origin and relay the bytes back.

export class FetchError extends Error {
  constructor(msg, detail) { super(msg); this.detail = detail; }
}

const isLoginUrl = (u) => {
  try { const p = new URL(u).pathname; return p === '/login' || p.startsWith('/session') || p.startsWith('/sessions/'); }
  catch { return false; }
};

function b64ToBuf(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
}

/** Decode bytes, honouring BOMs and detecting BOM-less UTF-16 (common for SSMS-saved scripts). */
export function decodeBytes(buf) {
  const b = new Uint8Array(buf);
  let label = 'utf-8';
  if (b[0] === 0xff && b[1] === 0xfe) label = 'utf-16le';
  else if (b[0] === 0xfe && b[1] === 0xff) label = 'utf-16be';
  else if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) label = 'utf-8';
  else {
    const n = Math.min(b.length, 4000);
    let zEven = 0, zOdd = 0;
    for (let i = 0; i < n; i++) if (b[i] === 0) (i % 2 ? zOdd++ : zEven++);
    if (n > 8 && zOdd > n * 0.3) label = 'utf-16le';
    else if (n > 8 && zEven > n * 0.3) label = 'utf-16be';
  }
  return { text: new TextDecoder(label).decode(b), encoding: label };
}

export function toLines(text) {
  const lines = text.split(/\r\n|\n|\r/);
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

const encPath = (p) => p.split('/').map(encodeURIComponent).join('/');

export function createClient({ origin = 'https://github.com', owner, repo, pr, relayTabId = null }) {
  const base = `${origin}/${owner}/${repo}`;
  const via = new Set();

  async function viaRelay(url, accept) {
    if (relayTabId == null || typeof chrome === 'undefined' || !chrome.tabs) return null;
    try {
      const r = await chrome.tabs.sendMessage(relayTabId, { type: 'fcx-fetch', url, accept });
      return r || null;
    } catch { return null; }
  }

  async function fetchBuf(url, { accept } = {}) {
    let firstProblem = '';
    try {
      const res = await fetch(url, {
        credentials: 'include',
        headers: accept ? { Accept: accept } : {},
        cache: 'no-store',
      });
      if (res.ok && !isLoginUrl(res.url)) {
        via.add('extension');
        return { buf: await res.arrayBuffer(), url: res.url, status: res.status };
      }
      firstProblem = isLoginUrl(res.url) ? 'redirected to GitHub login' : `HTTP ${res.status}`;
      if (res.status !== 404 && res.status !== 401 && res.status !== 403 && !isLoginUrl(res.url)) {
        throw new FetchError(`${firstProblem} for ${url}`, { status: res.status });
      }
    } catch (e) {
      if (e instanceof FetchError) throw e;
      firstProblem = String(e.message || e);
    }
    const r = await viaRelay(url, accept);
    if (r && r.ok && !isLoginUrl(r.url)) {
      via.add('page');
      return { buf: b64ToBuf(r.b64), url: r.url, status: r.status };
    }
    const second = r ? (r.error || `HTTP ${r.status}`) : 'no PR tab to relay through';
    throw new FetchError(
      `Could not load ${url} (${firstProblem}; relay: ${second}). ` +
      'Make sure you are signed in to GitHub in this Chrome profile and can open the PR.',
      { url },
    );
  }

  async function fetchText(url, opts) {
    const { buf } = await fetchBuf(url, opts);
    return decodeBytes(buf).text;
  }

  async function prInfo() {
    const html = await fetchText(`${base}/pull/${pr}`);
    const head = /"headSha"\s*:\s*"([0-9a-f]{40})"/.exec(html)?.[1]
      || /"headRefOid"\s*:\s*"([0-9a-f]{40})"/.exec(html)?.[1] || null;
    const baseSha = /"baseSha"\s*:\s*"([0-9a-f]{40})"/.exec(html)?.[1]
      || /"baseRefOid"\s*:\s*"([0-9a-f]{40})"/.exec(html)?.[1] || null;
    let title = /<title>([\s\S]*?)<\/title>/.exec(html)?.[1] || '';
    title = title.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
    title = title.replace(/\s*·\s*Pull Request #\d+.*$/, '').trim();
    const author = /\s+by\s+([\w-]+(?:\[bot\])?)$/.exec(title)?.[1] || null;
    if (author) title = title.slice(0, title.lastIndexOf(' by ')).trim();
    const str = (k) => new RegExp(`"${k}"\\s*:\\s*"([^"]{1,250})"`).exec(html)?.[1] || null;
    const baseRef = str('baseBranch') || str('baseRefName');
    const headRef = str('headBranch') || str('headRefName');
    let headSha = head;
    if (!headSha) {
      // Fallback: last commit in the mbox-format patch.
      try {
        const patch = await fetchText(`${base}/pull/${pr}.patch`);
        const all = [...patch.matchAll(/^From ([0-9a-f]{40}) /gm)];
        headSha = all.length ? all[all.length - 1][1] : null;
      } catch { /* ignore */ }
    }
    return { headSha, baseSha, title, author, baseRef, headRef };
  }

  const diff = async () => {
    try {
      return await fetchText(`${base}/pull/${pr}.diff`);
    } catch (e) {
      throw new FetchError(
        `Could not load the PR diff (${base}/pull/${pr}.diff). ${e.message}\n` +
        'Open that .diff URL in a normal tab: if it shows the diff there but not here, the extension is not getting ' +
        'your GitHub cookies (check chrome://extensions > this extension > Site access = on github.com). ' +
        'If GitHub says the diff is too large, this PR exceeds GitHub\'s .diff size limit.',
        e.detail,
      );
    }
  };

  /** Full file contents at a commit, as lines. */
  async function fileLines(sha, path) {
    try {
      const { buf } = await fetchBuf(`${base}/raw/${sha}/${encPath(path)}`);
      const { text, encoding } = decodeBytes(buf);
      return { lines: toLines(text), encoding };
    } catch (e) {
      // Fallback: same-origin blob page with embedded JSON (no cross-origin redirect involved).
      const html = await fetchText(`${base}/blob/${sha}/${encPath(path)}`);
      const re = /<script type="application\/json" data-target="react-app\.embeddedData">([\s\S]*?)<\/script>/g;
      for (const m of html.matchAll(re)) {
        try {
          const raw = findKey(JSON.parse(m[1]), 'rawLines');
          if (Array.isArray(raw)) return { lines: raw, encoding: 'blob-view' };
        } catch { /* keep looking */ }
      }
      throw e;
    }
  }

  return { prInfo, diff, fileLines, via, base, prUrl: `${base}/pull/${pr}` };
}

function findKey(obj, key, depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > 12) return undefined;
  if (Object.prototype.hasOwnProperty.call(obj, key) && obj[key]) return obj[key];
  for (const v of Object.values(obj)) {
    const r = findKey(v, key, depth + 1);
    if (r !== undefined) return r;
  }
  return undefined;
}
