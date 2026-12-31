import { viewerUrl, type BackgroundMessage, type BackgroundResponse } from '../shared/messages';
import { initI18n, t } from '../shared/i18n';
import { buildInterceptRules, PRIORITY_BYPASS } from '../shared/pdf-handling';
import { getSettings } from '../shared/storage';

const BYPASS_RULE_BASE = 1000;
const VIEWER_PATH = chrome.runtime.getURL('viewer.html');

/** URLs the user asked to open with the browser's own viewer (consumed once). */
const bypassUrls = new Set<string>();

/**
 * Replaces the dynamic rule set with the one for the current settings. HTTP(S)
 * interception is entirely declarative: in "smart" mode the browser evaluates
 * the rule once response headers are known, so `Content-Disposition:
 * attachment` responses are never redirected and download normally.
 */
async function syncRulesFromSettings(): Promise<void> {
  const { pdfMode, excludedSites, interceptFrames } = await getSettings();
  const existing = await chrome.declarativeNetRequest.getDynamicRules();
  await chrome.declarativeNetRequest.updateDynamicRules({
    removeRuleIds: existing.map((r) => r.id),
    addRules: buildInterceptRules(pdfMode, excludedSites, { viewerPath: VIEWER_PATH, extensionId: chrome.runtime.id, interceptFrames }),
  });
}

// Settings changes and lifecycle events can arrive back to back; run syncs
// one at a time so two updates never race on the same rule IDs.
let pendingSync: Promise<void> = Promise.resolve();
function scheduleRuleSync(): Promise<void> {
  pendingSync = pendingSync.then(syncRulesFromSettings).catch((e: unknown) => {
    console.warn('PDF Studio: failed to update interception rules', e);
  });
  return pendingSync;
}

/**
 * Temporarily allows one URL through (higher-priority allow rule) so the user
 * can open a PDF in the browser's native viewer.
 */
async function bypassOnce(url: string): Promise<void> {
  bypassUrls.add(url);
  const id = BYPASS_RULE_BASE + (Math.floor(Math.random() * 1_000_000) % 100_000);
  await chrome.declarativeNetRequest.updateSessionRules({
    addRules: [
      {
        id,
        priority: PRIORITY_BYPASS,
        action: { type: 'allow' },
        condition: { urlFilter: url.split('#')[0], resourceTypes: ['main_frame', 'sub_frame'] },
      },
    ],
  });
  setTimeout(() => {
    bypassUrls.delete(url);
    void chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [id] });
  }, 15_000);
}

// file:// PDFs (requires "Allow access to file URLs" in the extension settings).
// Local files carry no HTTP headers, so the extension's viewer is used unless
// interception is switched off.
chrome.webNavigation.onBeforeNavigate.addListener((details) => {
  if (details.frameId !== 0 || !details.url.startsWith('file:') || !/\.pdf([?#].*)?$/i.test(details.url)) return;
  if (bypassUrls.has(details.url)) return;
  void getSettings().then(({ pdfMode }) => {
    if (pdfMode === 'download') return;
    void chrome.tabs.update(details.tabId, { url: viewerUrl({ url: details.url }) });
  });
});

chrome.runtime.onMessage.addListener((msg: BackgroundMessage, sender, sendResponse: (r: BackgroundResponse) => void) => {
  (async () => {
    switch (msg.type) {
      case 'open-viewer':
        await chrome.tabs.create({ url: viewerUrl({ url: msg.url, docId: msg.docId }) });
        return { ok: true } as const;
      case 'bypass-once':
        await bypassOnce(msg.url);
        return { ok: true } as const;
      case 'open-native': {
        // Lets the browser handle a URL the viewer could not open (e.g. the
        // site only serves the PDF to the original navigation). Top-level
        // viewers are navigated from here because an extension page cannot
        // always navigate itself to file: URLs; frames fall back to doing it
        // themselves.
        await bypassOnce(msg.url);
        const tabId = sender.tab?.id;
        if (tabId === undefined || sender.frameId !== 0) return { ok: true, navigated: false } as const;
        await chrome.tabs.update(tabId, { url: msg.url });
        return { ok: true, navigated: true } as const;
      }
      case 'ping':
        return { ok: true } as const;
      default:
        return { ok: false, error: 'unknown message' } as const;
    }
  })().then(sendResponse, (e: unknown) => sendResponse({ ok: false, error: String(e) }));
  return true;
});

async function createContextMenus(): Promise<void> {
  await initI18n();
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: 'open-link', title: t('ctxOpenLink'), contexts: ['link'] });
    chrome.contextMenus.create({ id: 'open-page', title: t('ctxOpenPage'), contexts: ['page'] });
  });
}

chrome.runtime.onInstalled.addListener(() => {
  void createContextMenus();
});
chrome.runtime.onStartup.addListener(() => {
  void createContextMenus();
});

// The rule set is derived purely from settings, so re-apply it whenever the
// worker starts. This also repairs rules left behind by an older version in
// case no install/startup event was delivered (e.g. developer reloads).
void scheduleRuleSync();

chrome.storage.onChanged.addListener((changes, area) => {
  if ((area !== 'local' && area !== 'sync') || !changes['settings']) return;
  void scheduleRuleSync();
  const before = (changes['settings'].oldValue as { language?: string } | undefined)?.language;
  const after = (changes['settings'].newValue as { language?: string } | undefined)?.language;
  if (before !== after) void createContextMenus();
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  const url = info.menuItemId === 'open-link' ? info.linkUrl : info.pageUrl;
  if (!url) return;
  if (info.menuItemId === 'open-page' && tab?.id !== undefined) {
    void chrome.tabs.update(tab.id, { url: viewerUrl({ url }) });
  } else {
    void chrome.tabs.create({ url: viewerUrl({ url }), index: tab ? tab.index + 1 : undefined });
  }
});
