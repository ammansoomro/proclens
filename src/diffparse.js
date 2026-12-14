// Parses a GitHub `pull/N.diff` (git unified diff) and merges hunks into a full file.

function unquoteGitPath(p) {
  // git quotes paths with special chars: "a/f\303\251 x.sql" (C-style escapes, octal UTF-8 bytes)
  if (!p.startsWith('"')) return p;
  const body = p.slice(1, -1);
  const bytes = [];
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch !== '\\') {
      for (const b of new TextEncoder().encode(ch)) bytes.push(b);
      continue;
    }
    const nx = body[++i];
    if (/[0-7]/.test(nx)) {
      const oct = body.substr(i, 3);
      bytes.push(parseInt(oct, 8));
      i += 2;
    } else {
      const map = { n: 10, t: 9, r: 13, '"': 34, '\\': 92, a: 7, b: 8, f: 12, v: 11 };
      bytes.push(map[nx] ?? nx.charCodeAt(0));
    }
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

function stripPrefix(p) {
  p = unquoteGitPath(p.trim());
  if (p === '/dev/null') return null;
  return p.replace(/^[ab]\//, '');
}

export function parseUnifiedDiff(text) {
  const lines = text.split('\n');
  const files = [];
  let f = null;
  let i = 0;
  const strip = (s) => (s.endsWith('\r') ? s.slice(0, -1) : s);

  while (i < lines.length) {
    const line = lines[i];
    if (line.startsWith('diff --git ')) {
      f = {
        oldPath: null, newPath: null, status: 'modified', binary: false,
        hunks: [], additions: 0, deletions: 0,
      };
      files.push(f);
      const m = /^diff --git (".*?"|a\/.*?) (".*"|b\/.*)$/.exec(line);
      if (m) { f.oldPath = stripPrefix(m[1]); f.newPath = stripPrefix(m[2]); }
      i++;
      continue;
    }
    if (!f) { i++; continue; }

    if (line.startsWith('new file mode')) f.status = 'added';
    else if (line.startsWith('deleted file mode')) f.status = 'deleted';
    else if (line.startsWith('rename from ')) { f.oldPath = unquoteGitPath(line.slice(12)); f.status = 'renamed'; }
    else if (line.startsWith('rename to ')) { f.newPath = unquoteGitPath(line.slice(10)); f.status = 'renamed'; }
    else if (line.startsWith('Binary files ') || line.startsWith('GIT binary patch')) f.binary = true;
    else if (line.startsWith('--- ')) f.oldPath = stripPrefix(strip(line.slice(4))) ?? f.oldPath;
    else if (line.startsWith('+++ ')) f.newPath = stripPrefix(strip(line.slice(4))) ?? f.newPath;
    else if (line.startsWith('@@')) {
      const h = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/.exec(line);
      if (h) {
        const hunk = {
          oldStart: +h[1], oldLines: h[2] === undefined ? 1 : +h[2],
          newStart: +h[3], newLines: h[4] === undefined ? 1 : +h[4],
          section: strip(h[5]).trim(), lines: [],
        };
        f.hunks.push(hunk);
        let o = hunk.oldLines, n = hunk.newLines;
        i++;
        while (i < lines.length && (o > 0 || n > 0)) {
          const l = lines[i];
          const c = l[0];
          if (c === '\\') { i++; continue; } // "\ No newline at end of file"
          if (l.startsWith('diff --git ')) break;
          const s = strip(l.slice(1));
          if (c === '+') { hunk.lines.push({ t: '+', s }); n--; f.additions++; }
          else if (c === '-') { hunk.lines.push({ t: '-', s }); o--; f.deletions++; }
          else { hunk.lines.push({ t: ' ', s: c === undefined ? '' : s }); o--; n--; }
          i++;
        }
        while (i < lines.length && lines[i].startsWith('\\')) i++;
        continue;
      }
    }
    i++;
  }
  for (const file of files) {
    if (file.status === 'added') file.oldPath = null;
    if (file.status === 'deleted') file.newPath = null;
    file.path = file.newPath ?? file.oldPath;
  }
  return files;
}

/**
 * Merge the full head file with the diff hunks into display rows.
 * row = { k: 'ctx'|'add'|'del'|'gap', o: oldLineNo|null, n: newLineNo|null, s: text }
 * If headLines is null (deleted file, or head could not be fetched), only hunk rows are produced,
 * with 'gap' rows marking unknown content between hunks.
 */
export function buildRows(headLines, file) {
  const rows = [];
  let mismatches = 0;
  let newPos = 1;
  let delta = 0;
  const haveHead = Array.isArray(headLines);
  const same = (a, b) => a === b || a.replace(/^﻿/, '') === b.replace(/^﻿/, '');

  for (const h of file.hunks) {
    const firstNew = h.newLines === 0 ? h.newStart + 1 : h.newStart;
    let oCur = h.oldLines === 0 ? h.oldStart + 1 : h.oldStart;
    let nCur = firstNew;
    if (haveHead) {
      while (newPos < firstNew && newPos <= headLines.length) {
        rows.push({ k: 'ctx', o: newPos + delta, n: newPos, s: headLines[newPos - 1] });
        newPos++;
      }
    } else if (firstNew > newPos || rows.length) {
      rows.push({ k: 'gap', o: null, n: null, s: '' });
    }
    for (const l of h.lines) {
      if (l.t === ' ') {
        let s = l.s;
        if (haveHead && headLines[nCur - 1] !== undefined) {
          if (!same(headLines[nCur - 1], l.s)) mismatches++;
          s = headLines[nCur - 1];
        }
        rows.push({ k: 'ctx', o: oCur++, n: nCur++, s });
      } else if (l.t === '+') {
        let s = l.s;
        if (haveHead && headLines[nCur - 1] !== undefined) {
          if (!same(headLines[nCur - 1], l.s)) mismatches++;
          s = headLines[nCur - 1];
        }
        rows.push({ k: 'add', o: null, n: nCur++, s });
      } else {
        rows.push({ k: 'del', o: oCur++, n: null, s: l.s });
      }
    }
    newPos = nCur;
    delta = oCur - nCur;
  }
  if (haveHead) {
    while (newPos <= headLines.length) {
      rows.push({ k: 'ctx', o: newPos + delta, n: newPos, s: headLines[newPos - 1] });
      newPos++;
    }
  } else if (file.hunks.length) {
    rows.push({ k: 'gap', o: null, n: null, s: '' });
  }
  return { rows, mismatches };
}

/** Rows from a locally computed diff (see myers.js ops). */
export function rowsFromOps(ops) {
  let o = 1, n = 1;
  return ops.map((op) => {
    if (op.k === 'ctx') return { k: 'ctx', o: o++, n: n++, s: op.s };
    if (op.k === 'add') return { k: 'add', o: null, n: n++, s: op.s };
    return { k: 'del', o: o++, n: null, s: op.s };
  });
}
