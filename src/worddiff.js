// Word-level highlights inside changed lines, so `WHERE a = 1` -> `WHERE a = 2` shows exactly what changed.

const TOK = /\w+|\s+|[^\w\s]/g;

export function lineMarks(a, b) {
  const ta = a.match(TOK) || [];
  const tb = b.match(TOK) || [];
  if (!ta.length || !tb.length || ta.length * tb.length > 60000) return null;
  const n = ta.length, m = tb.length, W = m + 1;
  const dp = new Uint16Array((n + 1) * W);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i * W + j] = ta[i] === tb[j] ? dp[(i + 1) * W + j + 1] + 1 : Math.max(dp[(i + 1) * W + j], dp[i * W + j + 1]);
    }
  }
  const keepA = new Uint8Array(n), keepB = new Uint8Array(m);
  let i = 0, j = 0, common = 0;
  while (i < n && j < m) {
    if (ta[i] === tb[j]) { keepA[i] = keepB[j] = 1; common += ta[i].length; i++; j++; }
    else if (dp[(i + 1) * W + j] >= dp[i * W + j + 1]) i++;
    else j++;
  }
  const sim = (2 * common) / (a.length + b.length || 1);
  if (sim < 0.35) return null; // lines are too different: word marks would be noise
  const ranges = (toks, keep) => {
    const out = [];
    let pos = 0;
    toks.forEach((t, k) => {
      if (!keep[k]) {
        const last = out[out.length - 1];
        if (last && last[1] === pos) last[1] = pos + t.length;
        else out.push([pos, pos + t.length]);
      }
      pos += t.length;
    });
    return out;
  };
  const ra = ranges(ta, keepA), rb = ranges(tb, keepB);
  if (!ra.length && !rb.length) return null;
  return { a: ra, b: rb };
}

/** Map rowIndex -> [[start,end],...] for paired deleted/added lines in each change block. */
export function intraline(rows) {
  const marks = new Map();
  for (let i = 0; i < rows.length;) {
    if (rows[i].k !== 'add' && rows[i].k !== 'del') { i++; continue; }
    const dels = [], adds = [];
    while (i < rows.length && (rows[i].k === 'add' || rows[i].k === 'del')) {
      (rows[i].k === 'del' ? dels : adds).push(i);
      i++;
    }
    const n = Math.min(dels.length, adds.length);
    for (let p = 0; p < n; p++) {
      const r = lineMarks(rows[dels[p]].s, rows[adds[p]].s);
      if (!r) continue;
      if (r.a.length) marks.set(dels[p], r.a);
      if (r.b.length) marks.set(adds[p], r.b);
    }
  }
  return marks;
}

/** Wraps text ranges of already-highlighted HTML in <mark>, re-opening around tags. */
export function applyMarks(html, ranges) {
  if (!ranges || !ranges.length) return html;
  let out = '', pos = 0, ri = 0, open = false;
  for (let i = 0; i < html.length;) {
    const c = html[i];
    if (c === '<') {
      const j = html.indexOf('>', i);
      const tag = html.slice(i, j + 1);
      out += open ? `</mark>${tag}<mark>` : tag;
      i = j + 1;
      continue;
    }
    while (ri < ranges.length && ranges[ri][1] <= pos) ri++;
    if (!open && ri < ranges.length && pos >= ranges[ri][0]) { out += '<mark>'; open = true; }
    let ch = c;
    if (c === '&') { const j = html.indexOf(';', i); if (j > i && j - i < 10) ch = html.slice(i, j + 1); }
    out += ch;
    i += ch.length;
    pos++;
    if (open && pos >= ranges[ri][1]) { out += '</mark>'; open = false; ri++; }
  }
  if (open) out += '</mark>';
  return out.replace(/<mark><\/mark>/g, '');
}
