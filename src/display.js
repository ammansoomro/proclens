// Turns rows + segments into "cards" (one per SQL object) for the viewer. Pure, unit-tested.

export const MODES = ['objects', 'whole', 'diff'];

function contextMask(rows, from, to, ctx, mask) {
  let last = -Infinity;
  for (let i = from; i <= to; i++) {
    const k = rows[i].k;
    if (k !== 'ctx') last = i;
    if (i - last <= ctx) mask[i] = 1;
  }
  last = Infinity;
  for (let i = to; i >= from; i--) {
    const k = rows[i].k;
    if (k !== 'ctx') last = i;
    if (last - i <= ctx) mask[i] = 1;
  }
}

/** Visible rows inside one open segment, as rows and folds (folds never cross segments). */
function segmentBody(rows, seg, mode, forcedOpen, openFolds) {
  const mask = new Uint8Array(seg.end - seg.start + 1);
  const view = rows; // indices are absolute; mask is offset by seg.start
  const local = new Uint8Array(rows.length);
  let full = mode === 'whole' || (forcedOpen && !seg.changed);
  if (!full && mode === 'objects') full = seg.kind === 'object' || seg.end - seg.start < 120;
  if (full) mask.fill(1);
  else {
    contextMask(view, seg.start, seg.end, mode === 'diff' ? 3 : 20, local);
    for (let i = seg.start; i <= seg.end; i++) mask[i - seg.start] = local[i];
  }
  const body = [];
  let fs = -1;
  const flush = (end) => {
    if (fs < 0) return;
    const key = `${fs}-${end}`;
    if (openFolds.has(key)) for (let i = fs; i <= end; i++) body.push({ t: 'row', i });
    else body.push({ t: 'fold', a: fs, b: end, key });
    fs = -1;
  };
  for (let i = seg.start; i <= seg.end; i++) {
    if (mask[i - seg.start]) { flush(i - 1); body.push({ t: 'row', i }); }
    else if (fs < 0) fs = i;
  }
  flush(seg.end);
  return body;
}

/**
 * @returns items:
 *   {t:'card', seg, open, body?}   one SQL object (or script block)
 *   {t:'group', key, segs}         several unchanged objects collapsed into one line
 *   {t:'loose', body}              blank separator lines (whole-file mode only)
 */
export function buildCards(rows, segments, mode, { openSegs = new Set(), openGroups = new Set(), openFolds = new Set() } = {}) {
  const items = [];
  let pending = [];
  const flushGroup = () => {
    if (!pending.length) return;
    const key = `g${pending[0]}`;
    if (pending.length === 1 || openGroups.has(key)) {
      for (const s of pending) items.push({ t: 'card', seg: s, open: false });
    } else {
      items.push({ t: 'group', key, segs: pending });
    }
    pending = [];
  };

  segments.forEach((seg, idx) => {
    if (seg.blank && !seg.changed) {
      if (mode === 'whole') {
        flushGroup();
        const body = [];
        for (let i = seg.start; i <= seg.end; i++) body.push({ t: 'row', i });
        items.push({ t: 'loose', body });
      }
      return;
    }
    const forced = openSegs.has(idx);
    const open = mode === 'whole' || seg.changed || forced;
    if (!open) { pending.push(idx); return; }
    flushGroup();
    items.push({ t: 'card', seg: idx, open: true, body: segmentBody(rows, seg, mode, forced, openFolds) });
  });
  flushGroup();
  return items;
}

/** Index of the first row of each contiguous change block. */
export function changeBlocks(rows) {
  const out = [];
  for (let i = 0; i < rows.length; i++) {
    const c = rows[i].k === 'add' || rows[i].k === 'del';
    const p = i > 0 && (rows[i - 1].k === 'add' || rows[i - 1].k === 'del');
    if (c && !p) out.push(i);
  }
  return out;
}

/** new = every non-blank line of the object was added; dropped is handled separately. */
export function segmentStatus(rows, seg) {
  if (!seg.changed) return 'unchanged';
  let ctx = 0, add = 0;
  for (let i = seg.start; i <= seg.end; i++) {
    const r = rows[i];
    if (!r.s || !r.s.trim()) continue;
    if (r.k === 'ctx') ctx++;
    else if (r.k === 'add') add++;
  }
  if (ctx === 0 && add > 0) return 'new';
  if (ctx === 0 && add === 0) return 'dropped';
  return 'modified';
}
