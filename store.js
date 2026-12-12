// Local storage: everything stays on this device.
// IndexedDB stores:
//   notebooks  notebook records (title, colour, page list with page sizes and paper)
//   ink        the strokes of one page, keyed by page id
//   files      imported PDF files, keyed by file id
//   thumbs     small page pictures for the library and the page overview
//   meta       small values
//   folders    library folders
//   stickers   saved stickers (reusable bits of writing)
//   study      flashcard study sets
//   search     text for searching (typed text per page, PDF text per file)
// Falls back to memory when IndexedDB is unavailable (private modes, sandboxes).

const DB_NAME = 'pencil-notes';
const STORES = ['notebooks', 'ink', 'files', 'thumbs', 'meta', 'folders', 'stickers', 'study', 'search'];
const mem = Object.fromEntries(STORES.map((s) => [s, new Map()]));
let dbPromise = null;
let usingMemory = false;

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      if (!v) usingMemory = true;
      resolve(v);
    };
    try {
      const req = indexedDB.open(DB_NAME, 2);
      req.onupgradeneeded = () => {
        const db = req.result;
        for (const s of STORES) if (!db.objectStoreNames.contains(s)) db.createObjectStore(s);
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => db.close();
        finish(db);
      };
      req.onerror = () => finish(null);
      req.onblocked = () => finish(null);
      setTimeout(() => finish(null), 5000);
    } catch (e) {
      finish(null);
    }
  });
  return dbPromise;
}

function wrap(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function txDone(tx) {
  return new Promise((res, rej) => {
    tx.oncomplete = () => res();
    tx.onerror = () => rej(tx.error);
    tx.onabort = () => rej(tx.error || new Error('Transaction aborted'));
  });
}

async function run(store, mode, fn, memFn) {
  const idb = await openDB();
  if (!idb) return memFn(mem[store]);
  const tx = idb.transaction(store, mode);
  const result = await fn(tx.objectStore(store));
  if (mode === 'readwrite') await txDone(tx);
  return result;
}

export const db = {
  get: (store, key) => run(store, 'readonly', (os) => wrap(os.get(key)), (m) => m.get(key)),
  put: (store, key, val) => run(store, 'readwrite', (os) => { os.put(val, key); }, (m) => { m.set(key, val); }),
  del: (store, key) => run(store, 'readwrite', (os) => { os.delete(key); }, (m) => { m.delete(key); }),
  all: (store) => run(store, 'readonly', (os) => wrap(os.getAll()), (m) => [...m.values()]),
  keys: (store) => run(store, 'readonly', (os) => wrap(os.getAllKeys()), (m) => [...m.keys()]),
  // Several writes to one store in one transaction: all or nothing.
  putMany: (store, entries) => run(store, 'readwrite', (os) => { for (const [k, v] of entries) os.put(v, k); },
    (m) => { for (const [k, v] of entries) m.set(k, v); }),
  delMany: (store, keys) => run(store, 'readwrite', (os) => { for (const k of keys) os.delete(k); },
    (m) => { for (const k of keys) m.delete(k); }),
  get memoryOnly() { return usingMemory; },
  ready: () => openDB().then((d) => !!d),
};

// PDF files: stored as { name, password?, blob } where blob is a Blob, or plain
// bytes where Blobs cannot be stored (some older Safari versions).
export async function putFile(id, rec) {
  try {
    await db.put('files', id, rec);
  } catch (e) {
    const buf = await rec.blob.arrayBuffer();
    await db.put('files', id, { ...rec, blob: undefined, bytes: buf, type: rec.blob.type || 'application/pdf' });
  }
}
export async function getFile(id) {
  const rec = await db.get('files', id);
  if (!rec) return null;
  if (!rec.blob && rec.bytes) rec.blob = new Blob([rec.bytes], { type: rec.type || 'application/pdf' });
  return rec;
}

// Thumbnails are small JPEG pictures, stored as bytes (always storable).
export async function putThumb(pageId, blob) {
  const buf = await blob.arrayBuffer();
  await db.put('thumbs', pageId, { type: blob.type, buf, t: Date.now() });
}
export async function getThumb(pageId) {
  const rec = await db.get('thumbs', pageId);
  return rec ? new Blob([rec.buf], { type: rec.type }) : null;
}

// Asks the browser not to clear the notes when space runs low.
export async function requestPersist() {
  try {
    if (!navigator.storage?.persist) return false;
    if (await navigator.storage.persisted()) return true;
    return await navigator.storage.persist();
  } catch (e) {
    return false;
  }
}
export async function storageInfo() {
  const info = { usage: 0, quota: 0, persisted: false };
  try {
    if (navigator.storage?.estimate) Object.assign(info, await navigator.storage.estimate());
    if (navigator.storage?.persisted) info.persisted = await navigator.storage.persisted();
  } catch (e) { /* not supported */ }
  return info;
}

// Settings live in localStorage (small, synchronous).
const SKEY = 'pencil-notes-settings-v1';
export const defaults = {
  tool: 'pen',
  pen: { color: '#1c1c1e', size: 1.6, style: 'fountain' },
  hl: { color: '#ffe14d', size: 14 },
  eraser: { size: 14, mode: 'partial', hlOnly: false },
  text: { font: 'sans', size: 16, color: '#1c1c1e', bold: false },
  tape: { color: '#f6c453', size: 22 },
  tapeSizes: [14, 22, 34],
  textSizes: [12, 16, 24],
  scroll: 'vertical',
  scribbleErase: true,
  holdShapes: true,
  libView: 'grid',
  libSort: 'date',
  penColors: ['#1c1c1e', '#1f4fd8', '#e03131', '#2f9e44'],
  hlColors: ['#ffe14d', '#b5f096', '#ffb3d9', '#9fd4ff'],
  penSizes: [1, 1.6, 2.8],
  hlSizes: [8, 14, 22],
  eraserSizes: [8, 14, 30],
  openNb: null,
  fingerDraw: false,
  tapUndo: true,
  theme: 'auto',
  dimPages: false,
  newPaper: 'lined',
  newSize: 'a4',
  newOrient: 'portrait',
};
export function loadSettings() {
  try {
    const raw = localStorage.getItem(SKEY);
    if (!raw) return structuredClone(defaults);
    const s = JSON.parse(raw);
    return {
      ...structuredClone(defaults), ...s,
      pen: { ...defaults.pen, ...(s.pen || {}) },
      hl: { ...defaults.hl, ...(s.hl || {}) },
      eraser: { ...defaults.eraser, ...(s.eraser || {}) },
      text: { ...defaults.text, ...(s.text || {}) },
      tape: { ...defaults.tape, ...(s.tape || {}) },
    };
  } catch (e) {
    return structuredClone(defaults);
  }
}
export function saveSettings(s) {
  try { localStorage.setItem(SKEY, JSON.stringify(s)); } catch (e) { /* storage full or blocked */ }
}
