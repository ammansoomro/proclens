// Opens (or re-focuses) the full-context viewer tab for a PR.

async function openViewer({ origin, owner, repo, pr, file, head, base }, sourceTab) {
  const key = `${origin}/${owner}/${repo}/${pr}`;
  const params = new URLSearchParams({ origin, owner, repo, pr });
  if (sourceTab?.id != null) params.set('tab', String(sourceTab.id));
  if (head) params.set('head', head);
  if (base) params.set('base', base);
  const url = chrome.runtime.getURL(`viewer.html?${params}`) + (file ? `#file=${encodeURIComponent(file)}` : '');

  const { viewers = {} } = await chrome.storage.session.get('viewers');
  const existing = viewers[key];
  if (existing != null) {
    try {
      const t = await chrome.tabs.get(existing);
      if (t) {
        // Same document, only the hash changes => no reload, viewer switches file.
        await chrome.tabs.update(existing, { active: true, ...(file ? { url } : {}) });
        await chrome.windows.update(t.windowId, { focused: true });
        return;
      }
    } catch { /* tab gone */ }
  }
  const tab = await chrome.tabs.create({
    url,
    index: sourceTab ? sourceTab.index + 1 : undefined,
    openerTabId: sourceTab?.id,
  });
  viewers[key] = tab.id;
  await chrome.storage.session.set({ viewers });
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === 'fcx-open') {
    // From the GitHub page, sender.tab is that page. From the toolbar popup there is no
    // sender.tab, so the popup passes the active tab id (needed for the page-session relay).
    const source = sender.tab
      ? Promise.resolve(sender.tab)
      : (msg.tabId != null ? chrome.tabs.get(msg.tabId).catch(() => undefined) : Promise.resolve(undefined));
    source
      .then((tab) => openViewer(msg, tab))
      .then(() => sendResponse({ ok: true }), (e) => sendResponse({ ok: false, error: String(e) }));
    return true;
  }
  return false;
});
// The toolbar icon opens popup.html (info card + "Open full context" button), so there is no action.onClicked.
