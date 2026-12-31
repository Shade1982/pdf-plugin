import { isPdfHandlingMode, normalizeExclusion, type SiteExclusion } from './pdf-handling';
import { DEFAULT_SETTINGS, type SavedSignature, type Settings, type StampTemplate } from './types';

const KEYS = {
  settings: 'settings',
  signatures: 'signatures',
  customStamps: 'customStamps',
  hiddenBuiltinStamps: 'hiddenBuiltinStamps',
} as const;

/**
 * Small, text-only data follows the browser profile (chrome.storage.sync, the
 * same mechanism as bookmarks), so a name or stamp set up on one computer is
 * there on the next. Signatures are images far over the per-item sync quota
 * and stay on the device. Sync behaves like local storage when the user is not
 * signed in, and anything the sync area refuses (quota) falls back to local.
 */
const SYNCED = new Set<string>([KEYS.settings, KEYS.customStamps, KEYS.hiddenBuiltinStamps]);
const MIGRATED_FLAG = 'syncMigrated';

function local(): chrome.storage.StorageArea {
  return chrome.storage.local;
}

function sync(): chrome.storage.StorageArea | null {
  return chrome.storage.sync ?? null;
}

let migration: Promise<void> | null = null;

/** One-time copy of previously local-only data into the profile; data already in sync wins. */
function ensureMigrated(): Promise<void> {
  migration ??= (async () => {
    const s = sync();
    if (!s) return;
    const flag = await local().get(MIGRATED_FLAG);
    if (flag[MIGRATED_FLAG]) return;
    const keys = [...SYNCED];
    const [inSync, inLocal] = await Promise.all([s.get(keys), local().get(keys)]);
    for (const key of keys) {
      if (inSync[key] !== undefined || inLocal[key] === undefined) continue;
      try {
        await s.set({ [key]: inLocal[key] });
        await local().remove(key);
      } catch {
        // Over quota or sync unavailable: this key simply stays local.
      }
    }
    await local().set({ [MIGRATED_FLAG]: true });
  })().catch(() => undefined);
  return migration;
}

async function getItem<T>(key: string): Promise<T | undefined> {
  if (!SYNCED.has(key)) return (await local().get(key))[key] as T | undefined;
  await ensureMigrated();
  const s = sync();
  if (s) {
    const data = await s.get(key);
    if (data[key] !== undefined) return data[key] as T;
  }
  return (await local().get(key))[key] as T | undefined;
}

async function setItem(key: string, value: unknown): Promise<void> {
  const s = SYNCED.has(key) ? sync() : null;
  if (!s) {
    await local().set({ [key]: value });
    return;
  }
  await ensureMigrated();
  try {
    await s.set({ [key]: value });
    await local().remove(key);
  } catch {
    // Too large for the profile (e.g. a very long exclusion list): keep it on this device and
    // make sure the stale synced copy cannot shadow it.
    await local().set({ [key]: value });
    try {
      await s.remove(key);
    } catch {
      // ignore
    }
  }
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
  return migrateSettings(await getItem(KEYS.settings));
}

export async function saveSettings(patch: Partial<Settings>): Promise<Settings> {
  const next = { ...(await getSettings()), ...patch };
  await setItem(KEYS.settings, next);
  return next;
}

export async function getSignatures(): Promise<SavedSignature[]> {
  return (await getItem<SavedSignature[]>(KEYS.signatures)) ?? [];
}

export async function addSignature(sig: SavedSignature): Promise<void> {
  const list = await getSignatures();
  list.push(sig);
  await setItem(KEYS.signatures, list);
}

export async function removeSignature(id: string): Promise<void> {
  const list = (await getSignatures()).filter((s) => s.id !== id);
  await setItem(KEYS.signatures, list);
}

/** Patches a saved signature; returns false when it no longer exists. */
export async function updateSignature(id: string, patch: Partial<Omit<SavedSignature, 'id'>>): Promise<boolean> {
  const list = await getSignatures();
  const sig = list.find((s) => s.id === id);
  if (!sig) return false;
  Object.assign(sig, patch);
  await setItem(KEYS.signatures, list);
  return true;
}

export async function getCustomStamps(): Promise<StampTemplate[]> {
  return (await getItem<StampTemplate[]>(KEYS.customStamps)) ?? [];
}

export async function saveCustomStamps(stamps: StampTemplate[]): Promise<void> {
  await setItem(KEYS.customStamps, stamps);
}

export async function getHiddenBuiltinStamps(): Promise<string[]> {
  return (await getItem<string[]>(KEYS.hiddenBuiltinStamps)) ?? [];
}

export async function saveHiddenBuiltinStamps(ids: string[]): Promise<void> {
  await setItem(KEYS.hiddenBuiltinStamps, ids);
}

export function onStorageChanged(cb: () => void): () => void {
  const listener = (_changes: unknown, areaName: string) => {
    if (areaName === 'local' || areaName === 'sync') cb();
  };
  chrome.storage.onChanged.addListener(listener);
  return () => chrome.storage.onChanged.removeListener(listener);
}

export function uid(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
