// PDF backgrounds: loads the app's own copy of PDF.js, opens imported PDFs and
// draws their pages (or a part of a page) to canvases.
import { getFile } from './store.js';

const LIB = new URL('lib/pdfjs/', import.meta.url).href;
let pdfjs = null;
let libPromise = null;

export function loadPdfJs() {
  if (!libPromise) {
    libPromise = (async () => {
      pdfjs = await import(LIB + 'pdf.min.js');
      pdfjs.GlobalWorkerOptions.workerSrc = LIB + 'pdf.worker.min.js';
      return pdfjs;
    })();
    libPromise.catch(() => { libPromise = null; });
  }
  return libPromise;
}

// Character maps (for many Chinese, Japanese and Korean PDFs) come from one packed file.
let packPromise = null;
function cmapPack() {
  if (!packPromise) {
    packPromise = fetch(new URL('cmaps.pack', LIB))
      .then((r) => { if (!r.ok) throw new Error('cmaps ' + r.status); return r.arrayBuffer(); })
      .then((buf) => {
        const bytes = new Uint8Array(buf);
        const n = new DataView(buf).getUint32(0, true);
        const idx = JSON.parse(new TextDecoder().decode(bytes.subarray(4, 4 + n)));
        for (const k in idx) idx[k][0] += 4 + n;
        return { idx, bytes };
      });
    packPromise.catch(() => { packPromise = null; });
  }
  return packPromise;
}
class AppDataFactory {
  constructor(urls) { this.urls = urls; }
  async fetch({ kind, filename }) {
    if (kind === 'cMapUrl') {
      const pack = await cmapPack();
      const e = pack.idx[filename];
      if (!e) throw new Error('Unknown CMap ' + filename);
      return pack.bytes.slice(e[0], e[0] + e[1]);
    }
    const base = this.urls[kind];
    if (!base) throw new Error('No URL for ' + kind);
    const res = await fetch(base + filename);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return new Uint8Array(await res.arrayBuffer());
  }
}

// Opens PDF bytes. `askPassword(wrong)` is called for locked files and returns
// the password, or null to give up. Resolves to { doc, password }.
export async function openPdfBytes(data, askPassword, knownPassword) {
  const lib = await loadPdfJs();
  let usedPassword = knownPassword || null;
  const task = lib.getDocument({
    data,
    password: knownPassword || undefined,
    BinaryDataFactory: AppDataFactory,
    cMapUrl: LIB + 'cmaps/',
    cMapPacked: true,
    standardFontDataUrl: LIB + 'standard_fonts/',
    wasmUrl: LIB + 'wasm/',
    useSystemFonts: true,
    enableXfa: false,
    isEvalSupported: false,
  });
  let cancelled = false;
  task.onPassword = (update, reason) => {
    if (!askPassword) { cancelled = true; task.destroy(); return; }
    Promise.resolve(askPassword(reason === lib.PasswordResponses.INCORRECT_PASSWORD)).then((pw) => {
      if (pw == null) { cancelled = true; task.destroy(); } else { usedPassword = pw; update(pw); }
    });
  };
  try {
    const doc = await task.promise;
    return { doc, password: usedPassword };
  } catch (e) {
    if (cancelled) { const err = new Error('cancelled'); err.cancelled = true; throw err; }
    throw e;
  }
}

// Closes a document (PDF.js 6 closes it through its loading task).
export function closeDoc(doc) {
  try { (doc.destroy ? doc.destroy() : doc.loadingTask?.destroy())?.catch?.(() => {}); } catch (e) { /* already closed */ }
}

// Open documents, kept by file id (a few at a time).
const docs = new Map();
export function getDoc(fileId) {
  let entry = docs.get(fileId);
  if (!entry) {
    entry = { used: 0, promise: null };
    entry.promise = (async () => {
      const rec = await getFile(fileId);
      if (!rec) throw new Error('The PDF for this page is missing.');
      const data = new Uint8Array(await rec.blob.arrayBuffer());
      const { doc } = await openPdfBytes(data, null, rec.password);
      return doc;
    })();
    entry.promise.catch(() => docs.delete(fileId));
    docs.set(fileId, entry);
    if (docs.size > 3) {
      const old = [...docs.entries()].filter(([k]) => k !== fileId).sort((a, b) => a[1].used - b[1].used)[0];
      if (old) { docs.delete(old[0]); old[1].promise.then(closeDoc).catch(() => {}); }
    }
  }
  entry.used = performance.now();
  return entry.promise;
}
export function closeAllDocs() {
  for (const [, e] of docs) e.promise.then(closeDoc).catch(() => {});
  docs.clear();
}

// Page sizes of a document as shown (points, rotation applied), with the
// transform from PDF space to that view, for drawing ink on export.
export async function pageInfos(doc, onProgress) {
  const out = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const vp = page.getViewport({ scale: 1 });
    out.push({ w: +vp.width.toFixed(3), h: +vp.height.toFixed(3), vt: vp.transform.map((v) => +v.toFixed(5)) });
    page.cleanup();
    if (onProgress) onProgress(i, doc.numPages);
  }
  return out;
}

// Draws page `index` (0-based) of a file at `scale` pixels per point. With a
// region { x, y, w, h } (points), only that part is drawn. Returns a canvas
// and a cancel function: { promise, cancel }. `onContinue(next)` may delay
// each next slice of drawing work (used to pause while the pen is writing).
// intent 'print' draws without waiting for screen frames (for pictures made
// in the background: thumbnails, exports).
export function renderPage(fileId, index, scale, region, onContinue, intent = 'display') {
  let task = null;
  let cancelled = false;
  const promise = (async () => {
    const doc = await getDoc(fileId);
    if (cancelled) throw cancelError();
    const page = await doc.getPage(index + 1);
    if (cancelled) throw cancelError();
    const vp = page.getViewport({ scale });
    const r = region || { x: 0, y: 0, w: vp.width / scale, h: vp.height / scale };
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(r.w * scale));
    canvas.height = Math.max(1, Math.round(r.h * scale));
    const ctx = canvas.getContext('2d', { alpha: false });
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    task = page.render({
      canvasContext: ctx, canvas, viewport: vp,
      transform: region ? [1, 0, 0, 1, -r.x * scale, -r.y * scale] : undefined,
      intent,
    });
    if (onContinue) task.onContinue = onContinue;
    try {
      await task.promise;
    } catch (e) {
      canvas.width = canvas.height = 0;
      if (cancelled || (e && e.name === 'RenderingCancelledException')) throw cancelError();
      throw e;
    }
    if (cancelled) { canvas.width = canvas.height = 0; throw cancelError(); }
    return canvas;
  })();
  return {
    promise,
    cancel() { cancelled = true; try { task?.cancel(); } catch (e) { /* finished */ } },
  };
}
function cancelError() { const e = new Error('cancelled'); e.cancelled = true; return e; }
