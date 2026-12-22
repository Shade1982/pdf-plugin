import { isPdfHandlingMode, normalizeExclusion, type SiteExclusion } from './pdf-handling';
import { DEFAULT_SETTINGS, type SavedSignature, type Settings, type StampTemplate } from './types';

const KEYS = {
  settings: 'settings',
  signatures: 'signatures',
  customStamps: 'customStamps',
  hiddenBuiltinStamps: 'hiddenBuiltinStamps',
} as const;

function area(): chrome.storage.StorageArea {
  return chrome.storage.local;
}

/**
 * Merges stored settings with defaults and upgrades older shapes:
 * - `interceptPdfs: false` (the former on/off switch) becomes `pdfMode: 'download'`;
 *   `true` becomes the new default `'smart'`.
 * - Exclusion entries are re-validated so corrupt data cannot break rule building.
 */
export function migrateSettings(raw: unknown): Settings {
  const stored = (raw && typeof raw === 'object' ? { ...(raw as Record<string, unknown>) } : {}) as Record<string, unknown>;
  const legacyIntercept = stored['interceptPdfs'];
  delete stored['interceptPdfs'];
  const settings = { ...DEFAULT_SETTINGS, ...stored } as Settings;
  if (!isPdfHandlingMode(stored['pdfMode'])) {
    settings.pdfMode = legacyIntercept === false ? 'download' : DEFAULT_SETTINGS.pdfMode;
  }
  const exclusions: SiteExclusion[] = [];
  if (Array.isArray(stored['excludedSites'])) {
    for (const e of stored['excludedSites'] as unknown[]) {
      const host = typeof e === 'string' ? e : (e as Partial<SiteExclusion> | null)?.host;
      if (typeof host !== 'string') continue;
      const norm = normalizeExclusion(host, Boolean((e as Partial<SiteExclusion>)?.includeSubdomains));
      if (norm && !exclusions.some((x) => x.host === norm.host && x.includeSubdomains === norm.includeSubdomains)) exclusions.push(norm);
    }
  }
  settings.excludedSites = exclusions;
  settings.interceptFrames = stored['interceptFrames'] === true;
  return settings;
}

export async function getSettings(): Promise<Settings> {
  const data = await area().get(KEYS.settings);
  return migrateSettings(data[KEYS.settings]);
}

export async function saveSettings(patch: Partial<Settings>): Promise<Settings> {
  const next = { ...(await getSettings()), ...patch };
  await area().set({ [KEYS.settings]: next });
  return next;
}

export async function getSignatures(): Promise<SavedSignature[]> {
  const data = await area().get(KEYS.signatures);
  return (data[KEYS.signatures] as SavedSignature[] | undefined) ?? [];
}

export async function addSignature(sig: SavedSignature): Promise<void> {
  const list = await getSignatures();
  list.push(sig);
  await area().set({ [KEYS.signatures]: list });
}

export async function removeSignature(id: string): Promise<void> {
  const list = (await getSignatures()).filter((s) => s.id !== id);
  await area().set({ [KEYS.signatures]: list });
}

/** Patches a saved signature; returns false when it no longer exists. */
export async function updateSignature(id: string, patch: Partial<Omit<SavedSignature, 'id'>>): Promise<boolean> {
  const list = await getSignatures();
  const sig = list.find((s) => s.id === id);
  if (!sig) return false;
  Object.assign(sig, patch);
  await area().set({ [KEYS.signatures]: list });
  return true;
}

export async function getCustomStamps(): Promise<StampTemplate[]> {
  const data = await area().get(KEYS.customStamps);
  return (data[KEYS.customStamps] as StampTemplate[] | undefined) ?? [];
}

export async function saveCustomStamps(stamps: StampTemplate[]): Promise<void> {
  await area().set({ [KEYS.customStamps]: stamps });
}

export async function getHiddenBuiltinStamps(): Promise<string[]> {
  const data = await area().get(KEYS.hiddenBuiltinStamps);
  return (data[KEYS.hiddenBuiltinStamps] as string[] | undefined) ?? [];
}

export async function saveHiddenBuiltinStamps(ids: string[]): Promise<void> {
  await area().set({ [KEYS.hiddenBuiltinStamps]: ids });
}

export function onStorageChanged(cb: () => void): () => void {
  const listener = (_changes: unknown, areaName: string) => {
    if (areaName === 'local') cb();
  };
  chrome.storage.onChanged.addListener(listener);
  return () => chrome.storage.onChanged.removeListener(listener);
}

export function uid(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
