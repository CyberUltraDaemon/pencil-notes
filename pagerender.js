// Draws a whole page (paper, PDF or picture background, note margin, ink,
// text, pictures, tape) into a new canvas: used for thumbnails, exporting pages
// as pictures, and stickers.
import { drawPagePaper, paperFill, bgRect } from './paper.js';
import { drawItems, loadBitmap, peekBitmap } from './items.js';
import { renderPage } from './pdfdocs.js';
import { db, putThumb } from './store.js';

export const THUMB_W = 360;

export async function loadStrokes(pageId) {
  const rec = await db.get('ink', pageId);
  return (rec && rec.strokes) || [];
}

async function loadPictures(meta, items) {
  const ids = new Set();
  if (meta && meta.bgImg) ids.add(meta.bgImg);
  for (const it of items || []) if (it.t === 'img' && it.src) ids.add(it.src);
  await Promise.all([...ids].map((id) => loadBitmap(id).catch(() => null)));
}

// `scale` is pixels per point. `bgCanvas` may supply an already drawn PDF background.
export async function renderPageCanvas(meta, items, scale, bgCanvas, opts = {}) {
  const w = Math.max(1, Math.round(meta.w * scale)), h = Math.max(1, Math.round(meta.h * scale));
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.fillStyle = paperFill(meta);
  ctx.fillRect(0, 0, w, h);
  await loadPictures(meta, items);
  if (meta.bg) {
    const r = bgRect(meta);
    let bg = bgCanvas && bgCanvas.width >= r.w * scale * 0.9 ? bgCanvas : null;
    let own = false;
    if (!bg) {
      try {
        bg = await renderPage(meta.bg.file, meta.bg.i, scale, null, null, 'print').promise;
        own = true;
      } catch (e) { bg = null; }
    }
    if (bg) {
      ctx.drawImage(bg, r.x * scale, r.y * scale, r.w * scale, r.h * scale);
      if (own) bg.width = bg.height = 0;
    }
  }
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  if (meta.bgImg) {
    const bmp = peekBitmap(meta.bgImg);
    if (bmp) ctx.drawImage(bmp, 0, 0, meta.w, meta.h);
  }
  drawPagePaper(ctx, meta, scale, null);
  drawItems(ctx, items || [], null, null, { noLinks: !opts.links, noOpenTape: true });
  return c;
}

export function canvasBlob(c, type = 'image/png', quality) {
  return new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('Could not make the picture'))), type, quality));
}

export async function makeThumb(meta, items, bgCanvas) {
  const c = await renderPageCanvas(meta, items, THUMB_W / meta.w, bgCanvas);
  try {
    const blob = await canvasBlob(c, 'image/jpeg', 0.82);
    await putThumb(meta.id, blob);
    return blob;
  } finally {
    c.width = c.height = 0;
  }
}

// Draws loose items (a sticker) on a transparent picture `size` pixels wide at most.
export async function renderItemsPicture(items, bbox, size) {
  const bw = Math.max(1, bbox[2] - bbox[0]), bh = Math.max(1, bbox[3] - bbox[1]);
  const k = Math.min(size / bw, size / bh, 4);
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(bw * k)); c.height = Math.max(1, Math.round(bh * k));
  const ctx = c.getContext('2d');
  await loadPictures(null, items);
  ctx.setTransform(k, 0, 0, k, -bbox[0] * k, -bbox[1] * k);
  drawItems(ctx, items, null, null, { noLinks: true });
  return c;
}
