// Single source of truth for product branding. Change the name here and in manifest.json.
export const BRAND = {
  name: 'ProcLens',
  fullName: 'ProcLens for GitHub',
  tagline: 'Full-context code review for SQL pull requests',
  author: 'Amman Soomro',
  year: 2026,
};

// Version always comes from manifest.json, so it can never drift.
export function appVersion() {
  try { return globalThis.chrome?.runtime?.getManifest?.().version || ''; } catch { return ''; }
}

// "with <3 by Amman Soomro" as safe DOM nodes (a real red heart, not a literal "<3").
export function creditLine(doc = document) {
  const p = doc.createElement('p');
  p.className = 'credit';
  const heart = doc.createElement('span');
  heart.className = 'heart';
  heart.setAttribute('role', 'img');
  heart.setAttribute('aria-label', 'love');
  heart.textContent = '♥';
  p.append('with ', heart, ` by ${BRAND.author}`);
  return p;
}
