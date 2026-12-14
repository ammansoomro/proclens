// "Smart highlighting" like Notepad++: find every occurrence of the selected text in one file.

const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Whole-word on the sides that start/end with a word character, so selecting `Id`
 * matches `Id` and `@Id` but not `CustomerId`; selecting `@Id` does not match `@IdList`.
 * Case-insensitive by default (SQL identifiers usually are).
 */
export function buildMatcher(term, caseSensitive = false) {
  if (!term) return null;
  const pre = /^\w/.test(term) ? '(?<![\\w$])' : '';
  const post = /\w$/.test(term) ? '(?![\\w$])' : '';
  return new RegExp(pre + reEsc(term) + post, caseSensitive ? 'g' : 'gi');
}

/** Selection text worth highlighting, or null. */
export function cleanTerm(text) {
  if (!text) return null;
  const t = text.replace(/^[\s​]+|[\s​]+$/g, '');
  if (t.length < 2 || t.length > 120 || /[\r\n]/.test(t)) return null;
  return t;
}

/** [{ i: rowIndex, n: matchesInRow }] over all rows of the file (folded ones included). */
export function rowHits(rows, re) {
  const out = [];
  for (let i = 0; i < rows.length; i++) {
    const s = rows[i].s;
    if (!s) continue;
    re.lastIndex = 0;
    let n = 0;
    while (re.exec(s)) n++;
    if (n) out.push({ i, n });
  }
  re.lastIndex = 0;
  return out;
}

/** Match [start, end) offsets inside one string. */
export function matchSpans(text, re) {
  const out = [];
  re.lastIndex = 0;
  let m;
  while ((m = re.exec(text))) {
    out.push([m.index, m.index + m[0].length]);
    if (m[0].length === 0) re.lastIndex++;
  }
  re.lastIndex = 0;
  return out;
}
