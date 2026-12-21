export type BackgroundMessage =
  | { type: 'open-viewer'; url?: string; docId?: string }
  | { type: 'bypass-once'; url: string }
  | { type: 'open-native'; url: string }
  | { type: 'ping' };

export type BackgroundResponse = { ok: true; navigated?: boolean } | { ok: false; error: string };

export function sendToBackground(msg: BackgroundMessage): Promise<BackgroundResponse> {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage(msg, (res: BackgroundResponse | undefined) => {
        if (chrome.runtime.lastError) resolve({ ok: false, error: chrome.runtime.lastError.message ?? 'error' });
        else resolve(res ?? { ok: true });
      });
    } catch (e) {
      resolve({ ok: false, error: String(e) });
    }
  });
}

export function viewerUrl(params: { url?: string; docId?: string } = {}): string {
  const base = chrome.runtime.getURL('viewer.html');
  if (params.docId) return `${base}?doc=${encodeURIComponent(params.docId)}`;
  if (params.url) return `${base}?file=${params.url}`;
  return base;
}
