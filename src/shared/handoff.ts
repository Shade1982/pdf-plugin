/**
 * Transfers PDF bytes between extension pages (e.g. merge result → new viewer
 * tab) via IndexedDB, since blob URLs die with their creating document.
 */
const DB = 'pdf-studio-handoff';
const STORE = 'docs';

export interface HandoffDoc {
  id: string;
  name: string;
  bytes: Uint8Array;
  createdAt: number;
}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function tx<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return open().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const t = db.transaction(STORE, mode);
        const req = fn(t.objectStore(STORE));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
        t.oncomplete = () => db.close();
      }),
  );
}

export async function putHandoff(name: string, bytes: Uint8Array): Promise<string> {
  const id = crypto.randomUUID();
  await tx('readwrite', (s) => s.put({ id, name, bytes, createdAt: Date.now() } satisfies HandoffDoc));
  return id;
}

export async function takeHandoff(id: string): Promise<HandoffDoc | undefined> {
  const doc = await tx<HandoffDoc | undefined>('readonly', (s) => s.get(id));
  if (doc) await tx('readwrite', (s) => s.delete(id));
  return doc;
}

/** Removes stale entries (older than an hour). */
export async function pruneHandoffs(): Promise<void> {
  const all = await tx<HandoffDoc[]>('readonly', (s) => s.getAll());
  const cutoff = Date.now() - 3_600_000;
  for (const d of all) if (d.createdAt < cutoff) await tx('readwrite', (s) => s.delete(d.id));
}
