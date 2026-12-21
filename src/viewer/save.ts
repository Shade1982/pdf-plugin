/**
 * Desktop-style saving on top of the File System Access API (Chrome/Edge 86+).
 * "Save as" shows the operating system's own dialog and yields a file handle;
 * later saves write straight back to that handle. Files opened through the
 * picker or dropped onto the viewer carry a handle too, so Save overwrites the
 * original like a desktop app would.
 *
 * Every entry point degrades gracefully: where the API is missing or refused
 * (viewer embedded in a web page's frame, no user activation) callers fall
 * back to a plain browser download.
 */

/** Browser remembers the last directory per picker id. */
const PICKER_ID = 'pdf-studio';
const PDF_TYPE: FilePickerAcceptType = { description: 'PDF', accept: { 'application/pdf': ['.pdf'] } };

export type PickerFailure = 'cancelled' | 'unavailable';

function failure(e: unknown): PickerFailure {
  return (e as Partial<DOMException> | null)?.name === 'AbortError' ? 'cancelled' : 'unavailable';
}

export function hasFilePickers(): boolean {
  return typeof window.showSaveFilePicker === 'function' && typeof window.showOpenFilePicker === 'function';
}

/** Shows the OS "Save as" dialog. Must be called during a user gesture. */
export async function pickSaveFile(suggestedName: string, startIn?: FileSystemFileHandle): Promise<FileSystemFileHandle | PickerFailure> {
  if (!window.showSaveFilePicker) return 'unavailable';
  try {
    return await window.showSaveFilePicker({ suggestedName, id: PICKER_ID, types: [PDF_TYPE], ...(startIn ? { startIn } : {}) });
  } catch (e) {
    return failure(e);
  }
}

/** Shows the OS "Open" dialog for a single PDF. Must be called during a user gesture. */
export async function pickOpenFile(): Promise<FileSystemFileHandle | PickerFailure> {
  if (!window.showOpenFilePicker) return 'unavailable';
  try {
    const [handle] = await window.showOpenFilePicker({ id: PICKER_ID, types: [PDF_TYPE], multiple: false });
    return handle ?? 'cancelled';
  } catch (e) {
    return failure(e);
  }
}

/** File handle behind a dropped item, when the browser exposes one. */
export async function handleFromDrop(item: DataTransferItem): Promise<FileSystemFileHandle | null> {
  try {
    const h = await item.getAsFileSystemHandle?.();
    return h?.kind === 'file' ? (h as FileSystemFileHandle) : null;
  } catch {
    return null;
  }
}

/**
 * Handles from the Open dialog or a drop are read-only until the user grants
 * write access (a browser prompt, which needs a user gesture – call this first
 * thing in the click handler, before any slow work).
 */
export async function ensureWritable(handle: FileSystemFileHandle): Promise<boolean> {
  const descriptor = { mode: 'readwrite' as const };
  if (!handle.queryPermission || !handle.requestPermission) return true;
  if ((await handle.queryPermission(descriptor)) === 'granted') return true;
  return (await handle.requestPermission(descriptor)) === 'granted';
}

export async function writeFile(handle: FileSystemFileHandle, bytes: Uint8Array): Promise<void> {
  const writable = await handle.createWritable();
  try {
    await writable.write(bytes as unknown as BufferSource);
    await writable.close();
  } catch (e) {
    await writable.abort().catch(() => undefined);
    throw e;
  }
}
