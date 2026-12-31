import { beforeEach, describe, expect, it, vi } from 'vitest';

/** In-memory chrome.storage with the same get/set/remove shapes the code uses. */
function fakeArea(opts: { maxItemBytes?: number } = {}) {
  const data = new Map<string, unknown>();
  const area = {
    data,
    async get(keys: string | string[]) {
      const list = Array.isArray(keys) ? keys : [keys];
      const out: Record<string, unknown> = {};
      for (const k of list) if (data.has(k)) out[k] = structuredClone(data.get(k));
      return out;
    },
    async set(items: Record<string, unknown>) {
      for (const [k, v] of Object.entries(items)) {
        if (opts.maxItemBytes && JSON.stringify(v).length > opts.maxItemBytes) throw new Error('QUOTA_BYTES_PER_ITEM quota exceeded');
        data.set(k, structuredClone(v));
      }
    },
    async remove(keys: string | string[]) {
      for (const k of Array.isArray(keys) ? keys : [keys]) data.delete(k);
    },
  };
  return area;
}

type Fake = ReturnType<typeof fakeArea>;
let local: Fake, sync: Fake;

async function freshStorage() {
  // The module memoises its migration; re-import it for every scenario.
  vi.resetModules();
  return import('../src/shared/storage');
}

function installChrome(syncArea: Fake | undefined) {
  (globalThis as { chrome?: unknown }).chrome = {
    storage: { local, sync: syncArea, onChanged: { addListener() {}, removeListener() {} } },
  };
}

beforeEach(() => {
  local = fakeArea();
  sync = fakeArea({ maxItemBytes: 8192 });
  installChrome(sync);
});

describe('settings follow the browser profile', () => {
  it('writes settings, stamps and hidden stamps to sync, signatures to local', async () => {
    const s = await freshStorage();
    await s.saveSettings({ userName: 'Ada' });
    await s.saveCustomStamps([{ id: 'x', label: 'X', color: '#000', shape: 'rect', showName: true, showDateTime: false, askComment: false }]);
    await s.saveHiddenBuiltinStamps(['approved']);
    await s.addSignature({ id: 's', kind: 'signature', name: 'me', dataUrl: 'data:image/png;base64,AAAA', width: 1, height: 1, createdAt: 1 });
    expect([...sync.data.keys()].sort()).toEqual(['customStamps', 'hiddenBuiltinStamps', 'settings']);
    expect([...local.data.keys()].sort()).toEqual(['signatures', 'syncMigrated']);
    expect((await s.getSettings()).userName).toBe('Ada');
    expect(await s.getSignatures()).toHaveLength(1);
  });

  it('migrates data that an older version kept locally, and lets existing profile data win', async () => {
    local.data.set('settings', { userName: 'Local Lucy', dateFormat: 'iso' });
    local.data.set('customStamps', [{ id: 'old' }]);
    sync.data.set('customStamps', [{ id: 'from-other-pc' }]);
    const s = await freshStorage();
    expect((await s.getSettings()).userName).toBe('Local Lucy');
    expect(sync.data.get('settings')).toMatchObject({ userName: 'Local Lucy' });
    expect(local.data.has('settings')).toBe(false);
    expect((await s.getCustomStamps()).map((x) => x.id)).toEqual(['from-other-pc']);
    expect(local.data.get('syncMigrated')).toBe(true);
    // A later version start does not redo the migration even if local data reappears.
    local.data.set('settings', { userName: 'stale' });
    const again = await freshStorage();
    expect((await again.getSettings()).userName).toBe('Local Lucy');
  });

  it('falls back to this device when the profile refuses the item, without being shadowed by a stale copy', async () => {
    const s = await freshStorage();
    await s.saveSettings({ userName: 'Ada' });
    const huge = Array.from({ length: 400 }, (_, i) => ({ host: `site-${i}.example.com`, includeSubdomains: false }));
    await s.saveSettings({ excludedSites: huge });
    expect(sync.data.has('settings')).toBe(false);
    expect((local.data.get('settings') as { excludedSites: unknown[] }).excludedSites).toHaveLength(400);
    const read = await s.getSettings();
    expect(read.userName).toBe('Ada');
    expect(read.excludedSites).toHaveLength(400);
  });

  it('works without a sync area at all', async () => {
    installChrome(undefined);
    const s = await freshStorage();
    await s.saveSettings({ userName: 'Solo' });
    expect(local.data.get('settings')).toMatchObject({ userName: 'Solo' });
    expect((await s.getSettings()).userName).toBe('Solo');
  });
});
