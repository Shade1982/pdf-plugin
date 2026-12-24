/**
 * Lets the merge panel pull PDFs straight out of other open tabs.
 *
 * Other PDF Studio viewer tabs keep their document in memory, so they are
 * asked over extension messaging and hand the bytes over via the IndexedDB
 * handoff store (messages are JSON-serialised, which is far too slow for
 * megabytes of PDF). Tabs showing a PDF in the browser's own viewer are only
 * known by URL and are fetched again when added.
 */
import { putHandoff, takeHandoff } from '../shared/handoff';
import { hasPdfHeader } from '../shared/pdf-sniff';
import { fileNameFromUrl } from '../shared/url';

/** Distinguishes this viewer from the others so it never lists itself. */
export const INSTANCE_ID = crypto.randomUUID();

export type TabDocumentMessage = { type: 'describe-document' } | { type: 'provide-document' };

export type TabDocumentResponse =
  | { type: 'document-description'; instance: string; doc: { name: string; pages: number; host: string | null } | null }
  | { type: 'document-handoff'; docId: string; name: string }
  | { type: 'document-error'; error: string };

export type TabPdf =
  | { kind: 'viewer'; tabId: number; frameId: number; name: string; pages: number; host: string | null }
  | { kind: 'native'; tabId: number; url: string; name: string; host: string | null };

export interface ServedDocument {
  name: string;
  pages: number;
  sourceUrl: string | null;
  bytes: () => Promise<Uint8Array>;
}

function hostOf(url: string | null): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === 'file:' ? 'file' : u.hostname || null;
  } catch {
    return null;
  }
}

/** Answers document requests from other viewers; call once per viewer page. */
export function serveDocumentRequests(current: () => ServedDocument | null): void {
  if (typeof chrome === 'undefined' || !chrome.runtime?.onMessage) return;
  chrome.runtime.onMessage.addListener((msg: { type?: string }, sender, sendResponse: (r: TabDocumentResponse) => void) => {
    // Other messages (e.g. 'open-viewer' broadcasts) are for the background
    // worker; returning nothing leaves the reply to it.
    if (sender.id !== chrome.runtime.id) return;
    if (msg?.type !== 'describe-document' && msg?.type !== 'provide-document') return;
    const doc = current();
    if (msg.type === 'describe-document') {
      sendResponse({
        type: 'document-description',
        instance: INSTANCE_ID,
        doc: doc ? { name: doc.name, pages: doc.pages, host: hostOf(doc.sourceUrl) } : null,
      });
      return;
    }
    if (!doc) {
      sendResponse({ type: 'document-error', error: 'no document' });
      return;
    }
    doc
      .bytes()
      .then((bytes) => putHandoff(doc.name, bytes))
      .then(
        (docId) => sendResponse({ type: 'document-handoff', docId, name: doc.name }),
        (e: unknown) => sendResponse({ type: 'document-error', error: String((e as Error)?.message ?? e) }),
      );
    return true;
  });
}

async function ask(tabId: number, frameId: number, msg: TabDocumentMessage): Promise<TabDocumentResponse | undefined> {
  try {
    return await chrome.tabs.sendMessage<TabDocumentMessage, TabDocumentResponse | undefined>(tabId, msg, { frameId });
  } catch {
    // No listener in that frame (page still loading, or not a viewer after all).
    return undefined;
  }
}

async function viewerTabs(): Promise<TabPdf[]> {
  const viewerBase = chrome.runtime.getURL('viewer.html');
  let contexts: chrome.runtime.ExtensionContext[];
  try {
    contexts = await chrome.runtime.getContexts({ contextTypes: ['TAB'] });
  } catch {
    return [];
  }
  const candidates = contexts.filter((c) => c.tabId >= 0 && c.documentUrl?.startsWith(viewerBase));
  const found = await Promise.all(
    candidates.map(async (c): Promise<TabPdf | null> => {
      const res = await ask(c.tabId, c.frameId, { type: 'describe-document' });
      if (res?.type !== 'document-description' || res.instance === INSTANCE_ID || !res.doc) return null;
      return { kind: 'viewer', tabId: c.tabId, frameId: c.frameId, ...res.doc };
    }),
  );
  return found.filter((f): f is TabPdf => f !== null);
}

async function nativeTabs(): Promise<TabPdf[]> {
  const viewerBase = chrome.runtime.getURL('viewer.html');
  let tabs: chrome.tabs.Tab[];
  try {
    tabs = await chrome.tabs.query({ url: ['http://*/*.pdf', 'https://*/*.pdf', 'http://*/*.PDF', 'https://*/*.PDF', 'file:///*.pdf', 'file:///*.PDF'] });
  } catch {
    return [];
  }
  return tabs.flatMap((tab): TabPdf[] => {
    const url = tab.url;
    if (tab.id === undefined || !url || url.startsWith(viewerBase)) return [];
    return [{ kind: 'native', tabId: tab.id, url, name: fileNameFromUrl(url), host: hostOf(url) }];
  });
}

/** PDFs open in other tabs, viewer tabs first, in tab order. */
export async function findOpenPdfTabs(): Promise<TabPdf[]> {
  if (typeof chrome === 'undefined' || !chrome.tabs) return [];
  const [viewer, native] = await Promise.all([viewerTabs(), nativeTabs()]);
  const seen = new Set(viewer.map((v) => v.tabId));
  return [...viewer, ...native.filter((n) => !seen.has(n.tabId))];
}

/** Retrieves the PDF behind a listed tab. */
export async function fetchTabPdf(src: TabPdf): Promise<{ name: string; bytes: Uint8Array }> {
  if (src.kind === 'viewer') {
    const res = await ask(src.tabId, src.frameId, { type: 'provide-document' });
    if (!res) throw new Error('tab closed');
    if (res.type !== 'document-handoff') throw new Error(res.type === 'document-error' ? res.error : 'unexpected reply');
    const doc = await takeHandoff(res.docId);
    if (!doc) throw new Error('handoff missing');
    return { name: res.name, bytes: doc.bytes };
  }
  const res = await fetch(src.url, { credentials: 'include' });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (!hasPdfHeader(bytes)) throw new Error('not a PDF');
  return { name: src.name, bytes };
}
