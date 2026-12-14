# Chrome Web Store listing: ProcLens

Copy and paste into the Developer Dashboard.

## Store listing tab
**Name** (from manifest): ProcLens: Full-Context SQL Review for GitHub

**Summary** (from manifest, 109 chars): Review GitHub pull requests with the whole stored procedure in view. Uses your GitHub login: no token needed.

**Category:** Developer Tools · **Language:** English

**Description:**
```
ProcLens shows GitHub pull requests the way database reviewers need them: the whole stored procedure, not three lines of context.

Click "Full context" on any pull request and ProcLens opens every changed file in full, with the changes highlighted and grouped by stored procedure, function, view, trigger and table.

WHAT YOU GET
• Every changed object in full, from CREATE to GO, with NEW / MODIFIED / DROPPED badges
• Unified or side-by-side view, with word-level highlights inside changed lines
• Review checklist: tick each object as reviewed; ticks reset automatically if it changes in a later push
• Find in file: select any name (@CustomerID, a table, a column) to highlight every occurrence, F3 to step through
• Jump to any procedure or file with Ctrl+K
• Minimap of changes and matches, keyboard shortcuts for everything (j/k, x, [ ])
• Reads UTF-16 scripts saved by SSMS that GitHub shows as "binary"
• Works on any file type, with extra smarts for SQL

PRIVATE BY DESIGN
• No token, no account: uses the GitHub login already in your browser
• Talks only to GitHub. No analytics, no tracking, no remote code
• Review progress is stored only in your browser

HOW TO USE
1. Open a pull request on github.com
2. Click the "Full context" button (bottom right) or the ProcLens toolbar icon
3. Review each object and press x to mark it reviewed and move to the next

Made with ♥ by Amman Soomro.
```

**Graphics** (folder `store/`):
- Store icon: `store/store-icon-128.png`
- Screenshots (1280x800): `screenshot-1-changed-objects.png`, `screenshot-2-split-view.png`, `screenshot-3-light-theme.png`, `screenshot-4-about.png`
- Small promo tile (440x280): `promo-small-440x280.png`
- Marquee (1400x560, optional): `promo-marquee-1400x560.png`

## Privacy practices tab
**Single purpose:**
```
ProcLens helps people review GitHub pull requests by showing each changed file in full, with changes highlighted and grouped by SQL object (procedure, function, view, trigger, table).
```

**Permission justifications:**
- `storage`: Uses chrome.storage.session to remember which viewer tab belongs to which pull request, so opening the same pull request again refocuses that tab instead of opening duplicates. Nothing is synced or sent anywhere.
- Host `https://github.com/*`: Adds the "Full context" button to pull request pages and loads the pull request's diff and full files from github.com with the user's existing GitHub session.
- Host `https://raw.githubusercontent.com/*`: GitHub redirects full-file downloads (github.com/.../raw/...) to this host; needed to read the full file contents.
- Host `https://patch-diff.githubusercontent.com/*`: GitHub redirects pull request .diff downloads to this host; needed to read the changes.
- Remote code: **No, I am not using remote code.** All JavaScript is in the package.

**Data usage:** tick **Website content** only (it reads GitHub pull request pages and files to display them). Leave all others unticked.
Then tick all three certifications (not sold to third parties; not used for unrelated purposes; not used for creditworthiness or lending).

**Privacy policy URL:** a public link to `PRIVACY.md`.

## Distribution tab
Visibility: Public (or Unlisted for internal use) · Regions: all.

## Test instructions (for the reviewer)
```
No login or credentials are needed for public repositories.
1. Open this public pull request (it changes 11 .sql files): https://github.com/microsoft/sql-server-samples/pull/1000/files
2. Click the "Full context" button at the bottom right of the page, or click the ProcLens toolbar icon and press "Open full context".
   On the Files changed tab, each .sql file also has its own "Full context" button.
3. A viewer tab opens showing each changed file in full, grouped by SQL object. Click the ProcLens logo (top left) for the About card.
```
