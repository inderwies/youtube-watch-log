// Getting the CSV in and out of the device's own file storage.
//
// Two tiers, because browsers differ:
//   1. File System Access API (desktop Chrome/Edge): link a real .csv once, then read
//      and overwrite that exact file in place forever after.
//   2. Everywhere else, iOS Safari included: share-sheet / download to write (the iOS
//      sheet offers "Save to Files" and Mail/Messages), file picker to read back.
// iOS Safari has no API that silently writes to a fixed path, so tier 2 is the ceiling
// there — one tap per save, but the file genuinely lands in Files/iCloud Drive.

const HANDLE_KEY = 'csvFileHandle';
const DB_NAME = 'foodlog-files';

export const supportsFileSystem = typeof window.showSaveFilePicker === 'function';

function handleStore(mode) {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore('handles');
    req.onsuccess = () => {
      const db = req.result;
      const t = db.transaction('handles', mode);
      resolve({ store: t.objectStore('handles'), done: new Promise(r => { t.oncomplete = r; }) });
    };
    req.onerror = () => reject(req.error);
  });
}

async function readHandle() {
  const { store } = await handleStore('readonly');
  return new Promise(resolve => {
    const r = store.get(HANDLE_KEY);
    r.onsuccess = () => resolve(r.result || null);
    r.onerror = () => resolve(null);
  });
}

async function writeHandle(handle) {
  const { store, done } = await handleStore('readwrite');
  handle ? store.put(handle, HANDLE_KEY) : store.delete(HANDLE_KEY);
  await done;
}

/* ---------------- tier 1: linked file ---------------- */

async function ensurePermission(handle, mode) {
  const opts = { mode };
  if ((await handle.queryPermission(opts)) === 'granted') return true;
  return (await handle.requestPermission(opts)) === 'granted';
}

/** Returns the linked handle if we still hold write permission, else null. */
export async function linkedFile() {
  if (!supportsFileSystem) return null;
  const handle = await readHandle();
  if (!handle) return null;
  try {
    if ((await handle.queryPermission({ mode: 'readwrite' })) === 'granted') return handle;
  } catch { /* handle went stale */ }
  return handle; // kept, but a save will re-prompt for permission
}

/** Ask the user to pick (or create) the CSV this app should own. */
export async function linkFile(suggestedName) {
  const handle = await window.showSaveFilePicker({
    suggestedName,
    types: [{ description: 'CSV', accept: { 'text/csv': ['.csv'] } }],
  });
  await writeHandle(handle);
  return handle;
}

export async function unlinkFile() { await writeHandle(null); }

export async function writeLinked(handle, text) {
  if (!(await ensurePermission(handle, 'readwrite'))) throw new Error('Permission to write that file was declined.');
  const w = await handle.createWritable();
  await w.write(text);
  await w.close();
}

export async function readLinked(handle) {
  if (!(await ensurePermission(handle, 'read'))) throw new Error('Permission to read that file was declined.');
  return (await handle.getFile()).text();
}

/* ---------------- tier 2: share sheet / download ---------------- */

/**
 * Hand the CSV to the OS. On iPhone this opens the share sheet — "Save to Files"
 * writes it into Files/iCloud Drive, or send it straight to your coach.
 * Falls back to a normal download. Returns how it was delivered.
 */
export async function shareOrDownload(text, name) {
  const file = new File([text], name, { type: 'text/csv' });

  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: name });
      return 'shared';
    } catch (err) {
      if (err?.name === 'AbortError') return 'cancelled';
      // Share unavailable in this context — fall through to download.
    }
  }

  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
  return 'downloaded';
}
