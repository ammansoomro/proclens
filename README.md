<p align="center"><img src="store/promo-marquee-1400x560.png" alt="ProcLens: see the whole stored procedure behind every PR change" width="100%"></p>

<h1 align="center">ProcLens for GitHub</h1>

<p align="center">
  <b>Full-context code review for SQL pull requests.</b><br>
  <img alt="version" src="https://img.shields.io/badge/version-1.1.0-2f81f7">
  <img alt="Chrome MV3" src="https://img.shields.io/badge/Chrome-Manifest%20V3-6e40c9">
  <img alt="no token" src="https://img.shields.io/badge/token-not%20needed-1f883d">
  <img alt="privacy" src="https://img.shields.io/badge/tracking-none-1f883d">
  <a href="https://chromewebstore.google.com/detail/fdjkmigdgdabljjgmiecofcidefoohgb"><img alt="Chrome Web Store" src="https://img.shields.io/badge/Chrome%20Web%20Store-ProcLens-2f81f7?logo=googlechrome&logoColor=white"></a>
</p>

<p align="center">with ♥ by Amman Soomro</p>

ProcLens is a Chrome extension for reviewing database script PRs on GitHub. You don't have to click "expand" over and over:
it opens the **whole file**, highlights the PR's changes, and groups them by stored procedure, function, view, trigger and table.

**No token.** It uses the GitHub login you already have in Chrome (the same cookies that let you see the PR).
Nothing expires every 7 days, and nothing is stored or sent anywhere except github.com. See the [privacy policy](PRIVACY.md).

## Screenshots

| Every changed procedure in full | Old and new side by side |
|---|---|
| ![Changed objects view](store/screenshot-1-changed-objects.png) | ![Split view](store/screenshot-2-split-view.png) |
| **Light theme follows your system** | **Toolbar info card and About** |
| ![Light theme](store/screenshot-3-light-theme.png) | ![About card](store/screenshot-4-about.png) |

## Features

- **Whole objects, not fragments**: each changed procedure, function, view, trigger or table from `CREATE` to `GO`, badged NEW / MODIFIED / DROPPED.
- **Unified or split view** with word-level highlights inside changed lines.
- **Review checklist**: tick objects as reviewed; ticks reset automatically if that object changes in a later push.
- **Find in file**: select any name to highlight every occurrence, `F3` to step through them.
- **Jump palette** (`Ctrl+K`), minimap, and keyboard shortcuts for everything.
- **UTF-16 scripts** saved by SSMS, which GitHub shows as "binary", are decoded and diffed.
- **Private by design**: no account, no token, no analytics, no remote code.

## Install

**Chrome Web Store:** [ProcLens on the Chrome Web Store](https://chromewebstore.google.com/detail/fdjkmigdgdabljjgmiecofcidefoohgb) (in review; the link goes live once Google approves it).

**From source** (one time, about 1 minute):

1. Download this repository (Code → Download ZIP) and unzip it, or clone it.
2. Open `chrome://extensions`.
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and pick the folder that contains `manifest.json`.
5. Optional: pin the ProcLens icon.

## Use

1. Open a pull request on GitHub.
2. Click the **Full context** button (bottom right of the page), or click the ProcLens toolbar icon and press **Open full context**.
   On *Files changed*, each `.sql` file also gets its own **Full context** button.
3. Review each changed object, then press `x` to mark it reviewed and move on.

The **toolbar icon** opens the ProcLens info card: logo, version, credits, and a one-click **Open full context** button for the PR in the current tab.
On any other page it shows a box where you can paste a PR link.
In the viewer, click the **ProcLens logo** (top left) or press `i` to open the About card.

The viewer tab has:

- **Summary bar**: title, author, base ← head branch, files, objects new / modified / dropped, +/−, and review progress.
- **Review checklist (left)**: every file with each changed proc / function / view / table under it. Tick objects as
  reviewed; ticks are saved per PR and reset automatically if that object changes in a later push.
  Filter box, *SQL files only*, *Hide reviewed*.
- **Object cards (middle)**: each changed object in full, from `CREATE` to `GO`, with a sticky header showing type,
  name, NEW / MODIFIED / DROPPED, +/−, line range, Copy / Copy old, and Mark reviewed. Unchanged objects collapse to one line.
- **Unified or Split** (old | new side by side) with **word-level highlights** of what changed inside a line.
- **Minimap** on the right edge: green/red/amber = changes, yellow = search matches. Click to jump.
- **Find in file (Notepad++ style)**: select or double-click any text (`@CustomerID`, a table, a column) and every
  occurrence *in the current file* is highlighted. The bar shows the count (including matches in folded code);
  `F3` / `Shift+F3` step through them, opening folded code as needed. `Aa` toggles match case, `Esc` clears.
- **Jump palette**: `Ctrl+K` or `/` to jump to any proc/table/file in the PR.

| Keys | |
|---|---|
| `j` / `k` | next / previous change |
| `Shift+J` / `Shift+K` | next / previous changed object |
| `x` | mark current object reviewed and go to the next unreviewed one (moves to the next file when done) |
| `u` / `c` | un-mark / copy current object |
| `]` / `[` | next / previous file |
| `F3` / `Shift+F3` / `Esc` | next / previous occurrence of the selected text, clear |
| `1` `2` `3` | changed objects / whole file / diff only |
| `s` `w` `e` `r` `?` `i` | split, wrap, expand all, refresh, help, about |

Large files stay smooth: code is rendered in chunks the browser skips while off-screen, and the sidebar never does work during a scroll.

### Extra: UTF-16 scripts
SSMS often saves `.sql` as UTF-16, which GitHub shows as "Binary file not shown" with no diff at all.
The viewer decodes these and computes the diff itself (against the base branch commit, so it is marked approximate).

## How it gets data (no API, no PAT)

| Data | URL (with your session) |
|---|---|
| head/base commit | the PR page itself (`"headSha"` / `"baseSha"` in the embedded JSON); fallback: last commit in `pull/N.patch` |
| all hunks | `github.com/{owner}/{repo}/pull/{N}.diff` |
| full file | `github.com/{owner}/{repo}/raw/{sha}/{path}`; fallback: the blob page's embedded `rawLines` |

Requests are made from the extension page (host permissions, so your cookies go along). If that ever comes back
unauthenticated, the viewer relays the request through the content script in your open PR tab (same-origin).
The relay works for the PR page and full files. It cannot fetch the `.diff`, because GitHub's diff host sends no CORS header,
so the `.diff` always has to come through the extension itself.
The header shows `via extension session` or `via page session` so you can tell which path worked.

## GitHub Enterprise

Add your host to `host_permissions` and `content_scripts.matches` in `manifest.json`
(e.g. `https://github.mycompany.com/*`), then reload the extension.

## Development

```
npm test          # node --test: diff parsing, row merge, Myers diff, SQL object detection, folding
npm run package   # builds dist/proclens-<version>.zip for the Chrome Web Store
```

Layout: `src/` holds the pure logic (tested). `viewer.*` is the UI, `content.js` adds the buttons and fetch relay, `popup.*` is the toolbar info card, `background.js` opens or refocuses the viewer tab.

### Branding

- Name, tagline and author: `src/brand.js` (plus `name` / `short_name` / `author` in `manifest.json`).
- Version: `manifest.json` only. Every screen reads it with `chrome.runtime.getManifest()`. Keep `package.json` in step.
- Logo: `icons/logo.svg` (16 px variant: `icons/logo-16.svg`). The PNGs in `icons/` are rendered from those.

---

## License

© 2026 Amman Soomro. All rights reserved. See [LICENSE](LICENSE).

<p align="center"><img src="icons/icon-48.png" width="32" alt=""><br>ProcLens · with ♥ by Amman Soomro</p>
