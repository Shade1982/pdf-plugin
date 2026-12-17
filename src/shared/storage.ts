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

export async function getSettings(): Promise<Settings> {
  const data = await area().get(KEYS.settings);
  return { ...DEFAULT_SETTINGS, ...((data[KEYS.settings] as Partial<Settings> | undefined) ?? {}) };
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
