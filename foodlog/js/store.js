// IndexedDB persistence: entries (one row per food item), photos (blobs), settings.
// Everything stays on the device; nothing is uploaded except the photo you estimate.

const DB_NAME = 'foodlog';
const DB_VERSION = 1;

export const DEFAULT_SETTINGS = {
  calorieGoal: 2200,
  proteinGoal: 160,
  apiKey: '',
  effort: 'medium',
};

let dbPromise = null;

function open() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('entries')) {
        const s = db.createObjectStore('entries', { keyPath: 'id' });
        s.createIndex('date', 'date');
      }
      if (!db.objectStoreNames.contains('photos')) db.createObjectStore('photos');
      if (!db.objectStoreNames.contains('settings')) db.createObjectStore('settings');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx(store, mode, fn) {
  return open().then(db => new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const req = fn(t.objectStore(store));
    t.oncomplete = () => resolve(req ? req.result : undefined);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  }));
}

/* ---------------- ids & dates ---------------- */

export function newId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  return 'x' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
}

/** Local (not UTC) YYYY-MM-DD — a 9pm dinner must not land on tomorrow. */
export function localDate(d = new Date()) {
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function localTime(d = new Date()) {
  const p = n => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function shiftDate(dateStr, days) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() + days);
  return localDate(dt);
}

/* ---------------- entries ---------------- */

/** Coerce anything (CSV strings, model output, form input) into a valid entry. */
export function normalizeEntry(raw) {
  const num = (v, max) => {
    const n = Math.round(Number(v));
    if (!Number.isFinite(n) || n < 0) return 0;
    return Math.min(n, max);
  };
  const str = (v, max = 200) => String(v ?? '').trim().slice(0, max);
  const date = /^\d{4}-\d{2}-\d{2}$/.test(raw.date) ? raw.date : localDate();
  const time = /^\d{2}:\d{2}$/.test(raw.time) ? raw.time : localTime();
  return {
    id: str(raw.id) || newId(),
    date,
    time,
    name: str(raw.name) || 'Food',
    serving: str(raw.serving),
    calories: num(raw.calories, 20000),
    protein_g: num(raw.protein_g, 2000),
    carbs_g: num(raw.carbs_g, 2000),
    fat_g: num(raw.fat_g, 2000),
    source: raw.source === 'photo' ? 'photo' : 'manual',
    confidence: ['low', 'medium', 'high'].includes(raw.confidence) ? raw.confidence : '',
    notes: str(raw.notes, 500),
    photo_id: str(raw.photo_id),
    created_at: str(raw.created_at) || new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
}

export async function putEntries(entries) {
  const clean = entries.map(normalizeEntry);
  await tx('entries', 'readwrite', s => { clean.forEach(e => s.put(e)); });
  return clean;
}

export const putEntry = e => putEntries([e]).then(r => r[0]);

export function getEntry(id) {
  return tx('entries', 'readonly', s => s.get(id));
}

export async function deleteEntry(id) {
  const e = await getEntry(id);
  await tx('entries', 'readwrite', s => { s.delete(id); });
  // Drop the photo once no entry references it any more.
  if (e && e.photo_id) {
    const rest = await entriesByPhoto(e.photo_id);
    if (rest.length === 0) await deletePhoto(e.photo_id);
  }
}

export async function entriesForDate(date) {
  const all = await tx('entries', 'readonly', s => s.index('date').getAll(IDBKeyRange.only(date)));
  return (all || []).sort((a, b) => (a.time + a.created_at).localeCompare(b.time + b.created_at));
}

export function allEntries() {
  return tx('entries', 'readonly', s => s.getAll()).then(r => r || []);
}

async function entriesByPhoto(photoId) {
  const all = await allEntries();
  return all.filter(e => e.photo_id === photoId);
}

/** Map of date -> {calories, protein_g, carbs_g, fat_g, count}. */
export async function dailyTotals() {
  const all = await allEntries();
  const out = new Map();
  for (const e of all) {
    const t = out.get(e.date) || { calories: 0, protein_g: 0, carbs_g: 0, fat_g: 0, count: 0 };
    t.calories += e.calories;
    t.protein_g += e.protein_g;
    t.carbs_g += e.carbs_g;
    t.fat_g += e.fat_g;
    t.count++;
    out.set(e.date, t);
  }
  return out;
}

/* ---------------- photos ---------------- */

export const putPhoto = (id, blob) => tx('photos', 'readwrite', s => { s.put(blob, id); });
export const getPhoto = id => tx('photos', 'readonly', s => s.get(id));
export const deletePhoto = id => tx('photos', 'readwrite', s => { s.delete(id); });

/* ---------------- settings ---------------- */

export async function getSettings() {
  const saved = await tx('settings', 'readonly', s => s.get('v1'));
  return { ...DEFAULT_SETTINGS, ...(saved || {}) };
}

export async function saveSettings(patch) {
  const next = { ...(await getSettings()), ...patch };
  await tx('settings', 'readwrite', s => { s.put(next, 'v1'); });
  return next;
}

/* ---------------- housekeeping ---------------- */

export async function wipe() {
  const db = await open();
  await new Promise((resolve, reject) => {
    const t = db.transaction(['entries', 'photos', 'settings'], 'readwrite');
    t.objectStore('entries').clear();
    t.objectStore('photos').clear();
    t.objectStore('settings').clear();
    t.oncomplete = resolve;
    t.onerror = () => reject(t.error);
  });
}

/**
 * Ask the browser not to evict this data. Safari clears IndexedDB for ordinary
 * sites after ~7 idle days; home-screen web apps are exempt, but asking is free.
 */
export async function requestPersistence() {
  try {
    if (navigator.storage?.persist) return await navigator.storage.persist();
  } catch { /* not supported */ }
  return false;
}

export async function storageEstimate() {
  try {
    if (navigator.storage?.estimate) return await navigator.storage.estimate();
  } catch { /* not supported */ }
  return null;
}
