"""Build the Chrome Web Store upload zip: only the files the extension needs, forward-slash paths.
Usage: python scripts/package.py   ->  dist/proclens-<version>.zip
"""
import json, pathlib, zipfile

ROOT = pathlib.Path(__file__).resolve().parent.parent
INCLUDE = [
    'manifest.json', 'background.js', 'content.js', 'content.css',
    'popup.html', 'popup.css', 'popup.js',
    'viewer.html', 'viewer.css', 'viewer.js',
    'icons/icon-16.png', 'icons/icon-32.png', 'icons/icon-48.png', 'icons/icon-128.png', 'icons/logo.svg',
]
INCLUDE += sorted(p.relative_to(ROOT).as_posix() for p in (ROOT / 'src').glob('*.js'))

version = json.loads((ROOT / 'manifest.json').read_text(encoding='utf-8'))['version']
out = ROOT / 'dist' / f'proclens-{version}.zip'
out.parent.mkdir(exist_ok=True)
with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as z:
    for rel in INCLUDE:
        z.write(ROOT / rel, rel)
print(f'{out}  ({out.stat().st_size // 1024} KB, {len(INCLUDE)} files)')
