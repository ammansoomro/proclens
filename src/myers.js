// Line-level Myers diff. Used only when GitHub gives no hunks for a file
// (e.g. UTF-16 .sql files saved by SSMS, which GitHub treats as binary).

export function diffLines(a, b, maxD = 6000) {
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre &&
         a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;

  const A = a.slice(pre, a.length - suf);
  const B = b.slice(pre, b.length - suf);
  const mid = myers(A, B, maxD);

  const ops = [];
  for (let i = 0; i < pre; i++) ops.push({ k: 'ctx', s: a[i] });
  ops.push(...mid);
  for (let i = a.length - suf; i < a.length; i++) ops.push({ k: 'ctx', s: a[i] });
  return ops;
}

function myers(a, b, maxD) {
  const N = a.length, M = b.length;
  if (N === 0) return b.map((s) => ({ k: 'add', s }));
  if (M === 0) return a.map((s) => ({ k: 'del', s }));

  const MAX = N + M;
  const off = MAX + 1;
  const v = new Int32Array(2 * MAX + 3);
  const trace = [];
  let found = -1;

  for (let d = 0; d <= Math.min(MAX, maxD); d++) {
    // snapshot of v[-d-1 .. d+1] as it is before this round
    trace.push(v.slice(off - d - 1, off + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x = (k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]))
        ? v[off + k + 1]
        : v[off + k - 1] + 1;
      let y = x - k;
      while (x < N && y < M && a[x] === b[y]) { x++; y++; }
      v[off + k] = x;
      if (x >= N && y >= M) { found = d; break; }
    }
    if (found >= 0) break;
  }

  if (found < 0) {
    // Too different: show as full replace.
    return [...a.map((s) => ({ k: 'del', s })), ...b.map((s) => ({ k: 'add', s }))];
  }

  const out = [];
  let x = N, y = M;
  for (let d = found; d > 0; d--) {
    const snap = trace[d];
    const get = (k) => snap[k + d + 1];
    const k = x - y;
    const prevK = (k === -d || (k !== d && get(k - 1) < get(k + 1))) ? k + 1 : k - 1;
    const prevX = get(prevK);
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) { out.push({ k: 'ctx', s: a[x - 1] }); x--; y--; }
    if (x === prevX) out.push({ k: 'add', s: b[y - 1] });
    else out.push({ k: 'del', s: a[x - 1] });
    x = prevX; y = prevY;
  }
  while (x > 0 && y > 0) { out.push({ k: 'ctx', s: a[x - 1] }); x--; y--; }
  out.reverse();

  // Present deletions before additions inside each change block (reads better).
  const res = [];
  for (let i = 0; i < out.length;) {
    if (out[i].k === 'ctx') { res.push(out[i++]); continue; }
    const dels = [], adds = [];
    while (i < out.length && out[i].k !== 'ctx') (out[i].k === 'del' ? dels : adds).push(out[i++]);
    res.push(...dels, ...adds);
  }
  return res;
}
