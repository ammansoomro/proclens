// Splits display rows into "segments": one per SQL object (procedure, function, view, trigger, table...)
// plus "other" script segments, so the viewer can show changed procs in full and fold the rest.

const OBJ_RE = new RegExp(
  '^(\\s*)(?:CREATE\\s+OR\\s+(?:ALTER|REPLACE)|CREATE|ALTER)\\s+' +
  '(?:DEFINER\\s*=\\s*\\S+\\s+|(?:NON)?EDITIONABLE\\s+|TEMP(?:ORARY)?\\s+)*' +
  '(PROCEDURE|PROC|FUNCTION|VIEW|MATERIALIZED\\s+VIEW|TRIGGER|TABLE|TYPE|SEQUENCE|SYNONYM|' +
  'PACKAGE\\s+BODY|PACKAGE|SCHEMA|' +
  '(?:UNIQUE\\s+)?(?:(?:NON)?CLUSTERED\\s+)?(?:COLUMNSTORE\\s+)?INDEX)\\s+' +
  '(?:IF\\s+NOT\\s+EXISTS\\s+)?([^\\s(;]+(?:\\s*\\.\\s*[^\\s(;]+)*)',
  'i',
);
const SEP_RE = /^\s*(?:GO(?:\s+\d+)?\s*;?|\/)\s*(?:--.*)?$/i;
const ROUTINE = /^(PROCEDURE|PROC|FUNCTION|TRIGGER|PACKAGE)/i;

function normType(t) {
  t = t.toUpperCase().replace(/\s+/g, ' ');
  if (t === 'PROC') return 'PROCEDURE';
  if (/INDEX$/.test(t)) return 'INDEX';
  return t;
}

function cleanName(n) {
  return n.replace(/\s+/g, '').replace(/;$/, '');
}

/** Strips -- and /* *\/ comments and string literals from a line, tracking block comment / $$ state. */
function codeOnly(line, st) {
  let out = '';
  for (let i = 0; i < line.length; i++) {
    if (st.block) {
      const j = line.indexOf('*/', i);
      if (j < 0) return out;
      st.block = false; i = j + 1; continue;
    }
    const c = line[i], c2 = line.substr(i, 2);
    if (c2 === '--') return out;
    if (c2 === '/*') { st.block = true; i++; continue; }
    if (c2 === '$$') { st.dollar = !st.dollar; out += '$$'; i++; continue; }
    if (c === "'") {
      const j = line.indexOf("'", i + 1);
      if (j < 0) return out;
      i = j; out += "''"; continue;
    }
    out += c;
  }
  return out;
}

export function nameKey(name) {
  return name.replace(/[[\]"`]/g, '').toLowerCase();
}

/**
 * @param rows display rows (from buildRows)
 * @returns {{segments: Array, removed: Array}}
 *   segment = { kind:'object'|'other', type, name, start, end, headerRow, adds, dels }
 *   removed = objects whose CREATE line exists only in deleted rows: { type, name, row }
 */
export function segmentRows(rows) {
  const hasNew = rows.some((r) => r.k === 'ctx' || r.k === 'add');
  const isView = (r) => (hasNew ? r.k !== 'del' : true) && r.k !== 'gap';

  const starts = []; // {row, type, name}
  const seps = new Set();
  const st = { block: false, dollar: false };
  let inRoutine = false;
  let hasAnySep = false;
  for (let i = 0; i < rows.length; i++) {
    if (isView(rows[i]) && SEP_RE.test(rows[i].s)) { hasAnySep = true; break; }
  }

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (!isView(r)) continue;
    const wasBlock = st.block, wasDollar = st.dollar;
    const code = codeOnly(r.s, st);
    if (wasBlock || wasDollar) continue;
    if (SEP_RE.test(r.s)) { seps.add(i); inRoutine = false; continue; }
    const m = OBJ_RE.exec(code);
    if (!m) continue;
    const type = normType(m[2]);
    const indented = m[1].length > 0;
    if (inRoutine) {
      // Inside a proc body: CREATE TABLE #tmp etc. belong to the proc. Only an unindented
      // routine definition in a file without GO separators starts a new object.
      if (hasAnySep || indented || !ROUTINE.test(type)) continue;
    }
    starts.push({ row: i, type, name: cleanName(m[3]) });
    inRoutine = ROUTINE.test(type);
  }

  // Segment boundaries: an object runs from the start of its batch (after the previous GO /
  // previous object) to its closing GO (inclusive) or the next object.
  const segments = [];
  const sepList = [...seps].sort((a, b) => a - b);
  let cursor = 0;
  for (let s = 0; s < starts.length; s++) {
    const cur = starts[s];
    const next = starts[s + 1];
    let batchStart = cursor;
    for (const sp of sepList) if (sp < cur.row && sp + 1 > batchStart) batchStart = sp + 1;
    if (batchStart > cursor) {
      segments.push({ kind: 'other', type: '', name: '', start: cursor, end: batchStart - 1 });
    }
    let end = rows.length - 1;
    const sepAfter = sepList.find((sp) => sp > cur.row);
    if (sepAfter !== undefined) end = sepAfter;
    if (next && next.row - 1 < end) end = next.row - 1;
    // If the next object starts later in the same batch region, let it own its leading comments
    // only when separated by GO; otherwise split exactly at its CREATE line.
    segments.push({ kind: 'object', type: cur.type, name: cur.name, start: batchStart, end, headerRow: cur.row });
    cursor = end + 1;
  }
  if (cursor < rows.length) segments.push({ kind: 'other', type: '', name: '', start: cursor, end: rows.length - 1 });

  for (const seg of segments) {
    seg.adds = 0; seg.dels = 0;
    for (let i = seg.start; i <= seg.end; i++) {
      if (rows[i].k === 'add') seg.adds++;
      else if (rows[i].k === 'del') seg.dels++;
    }
    seg.changed = seg.adds + seg.dels > 0;
    seg.blank = rows.slice(seg.start, seg.end + 1).every((r) => !r.s || !r.s.trim() || SEP_RE.test(r.s));
  }

  // Objects defined only in deleted lines (dropped / renamed procs).
  const removed = [];
  if (hasNew) {
    const live = new Set(starts.map((x) => nameKey(x.name)));
    const st2 = { block: false, dollar: false };
    for (let i = 0; i < rows.length; i++) {
      if (rows[i].k !== 'del') continue;
      const code = codeOnly(rows[i].s, st2);
      const m = OBJ_RE.exec(code);
      if (m && !m[1].length && !live.has(nameKey(cleanName(m[3])))) {
        removed.push({ type: normType(m[2]), name: cleanName(m[3]), row: i });
      }
    }
  }
  return { segments, removed };
}
