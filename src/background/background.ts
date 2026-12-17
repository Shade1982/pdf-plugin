import { viewerUrl, type BackgroundMessage, type BackgroundResponse } from '../shared/messages';
import { initI18n, t } from '../shared/i18n';
import { getSettings } from '../shared/storage';
import { looksLikePdfUrl } from '../shared/url';

const REDIRECT_RULE_ID = 1;
const BYPASS_RULE_BASE = 1000;
const VIEWER_PATH = chrome.runtime.getURL('viewer.html');

/** URLs the user asked to open with the browser's own viewer (consumed once). */
const bypassUrls = new Set<string>();

async function applyInterceptRules(enabled: boolean): Promise<void> {
  const existing = await chrome.declarativeNetRequest.getDynamicRules();
  const removeRuleIds = existing.map((r) => r.id);
  const addRules: chrome.declarativeNetRequest.Rule[] = enabled
    ? [
        {
          id: REDIRECT_RULE_ID,
          priority: 1,
          action: {
            type: 'redirect',
            redirect: { regexSubstitution: `${VIEWER_PATH}?file=\\0` },
          },
          condition: {
            regexFilter: '^https?://.+\\.pdf([?#].*)?$',
            isUrlFilterCaseSensitive: false,
            resourceTypes: ['main_frame', 'sub_frame'],
            excludedInitiatorDomains: [chrome.runtime.id],
          },
        },
      ]
    : [];
  await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds, addRules });
}

async function syncRulesFromSettings(): Promise<void> {
  const { interceptPdfs } = await getSettings();
  await applyInterceptRules(interceptPdfs);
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
        priority: 10,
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

function isPdfResponse(headers: chrome.webRequest.HttpHeader[] | undefined): boolean {
  if (!headers) return false;
  let isPdf = false;
  let attachment = false;
  for (const h of headers) {
    const name = h.name.toLowerCase();
    const value = (h.value ?? '').toLowerCase();
    if (name === 'content-type' && (value.includes('application/pdf') || value.includes('application/x-pdf'))) isPdf = true;
    if (name === 'content-disposition' && value.startsWith('attachment')) attachment = true;
  }
  return isPdf && !attachment;
}

// Fallback for PDFs served from URLs without a .pdf extension: MV3 can't block
// here, so we observe the response and re-navigate the tab to the viewer.
chrome.webRequest.onHeadersReceived.addListener(
  (details) => {
    if (details.tabId < 0 || details.statusCode >= 300) return;
    if (details.url.startsWith(VIEWER_PATH) || looksLikePdfUrl(details.url)) return;
    if (bypassUrls.has(details.url)) return;
    if (!isPdfResponse(details.responseHeaders)) return;
    void getSettings().then(({ interceptPdfs }) => {
      if (!interceptPdfs) return;
      void chrome.tabs.update(details.tabId, { url: viewerUrl({ url: details.url }) });
    });
  },
  { urls: ['http://*/*', 'https://*/*'], types: ['main_frame'] },
  ['responseHeaders'],
);

// file:// PDFs (requires "Allow access to file URLs" in the extension settings).
chrome.webNavigation.onBeforeNavigate.addListener((details) => {
  if (details.frameId !== 0 || !details.url.startsWith('file:') || !/\.pdf([?#].*)?$/i.test(details.url)) return;
  if (bypassUrls.has(details.url)) return;
  void getSettings().then(({ interceptPdfs }) => {
    if (!interceptPdfs) return;
    void chrome.tabs.update(details.tabId, { url: viewerUrl({ url: details.url }) });
  });
});

chrome.runtime.onMessage.addListener((msg: BackgroundMessage, _sender, sendResponse: (r: BackgroundResponse) => void) => {
  (async () => {
    switch (msg.type) {
      case 'open-viewer':
        await chrome.tabs.create({ url: viewerUrl({ url: msg.url, docId: msg.docId }) });
        return { ok: true } as const;
      case 'bypass-once':
        await bypassOnce(msg.url);
        return { ok: true } as const;
      case 'set-intercept':
        await applyInterceptRules(msg.enabled);
        return { ok: true } as const;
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
  void syncRulesFromSettings();
  void createContextMenus();
});
chrome.runtime.onStartup.addListener(() => {
  void syncRulesFromSettings();
  void createContextMenus();
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes['settings']) return;
  void syncRulesFromSettings();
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
