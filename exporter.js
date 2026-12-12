// Export: pages and notebooks as PDF (with pdf-lib, kept in lib/pdf-lib) or as pictures.
// Imported PDF pages are copied as they are (text stays sharp and selectable);
// ink is drawn on top as vector shapes, typed text and pictures as images.
import { walkOutline } from './ink.js';
import { paperFill, hexToRgb01, paperOpsInfo, bgRect, extRect } from './paper.js';
import { textLayout, fontOf, PAD } from './items.js';
import { getFile } from './store.js';
import { renderPageCanvas, canvasBlob } from './pagerender.js';
import { renderPage } from './pdfdocs.js';

let libPromise = null;
function loadPdfLib() {
  if (!libPromise) {
    libPromise = import(new URL('lib/pdf-lib/pdf-lib.esm.min.js', import.meta.url).href);
    libPromise.catch(() => { libPromise = null; });
  }
  return libPromise;
}

const r2 = (v) => Math.round(v * 100) / 100;
// Affine maps [a, b, c, d, e, f]: x' = a x + c y + e, y' = b x + d y + f.
// mul(m1, m2) applies m2 first, then m1.
const mul = (m1, m2) => [
  m1[0] * m2[0] + m1[2] * m2[1], m1[1] * m2[0] + m1[3] * m2[1],
  m1[0] * m2[2] + m1[2] * m2[3], m1[1] * m2[2] + m1[3] * m2[3],
  m1[0] * m2[4] + m1[2] * m2[5] + m1[4], m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
];
function invert([a, b, c, d, e, f]) {
  const det = a * d - b * c || 1;
  return [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det];
}

function patternOps(L, info) {
  const ops = [];
  for (const g of info.groups) {
    ops.push(L.pushGraphicsState(), L.setStrokingRgbColor(...g.color), L.setLineWidth(g.width));
    for (const [x0, y0, x1, y1] of g.list) ops.push(L.moveTo(r2(x0), r2(y0)), L.lineTo(r2(x1), r2(y1)));
    ops.push(L.stroke(), L.popGraphicsState());
  }
  if (info.dots.length) {
    ops.push(L.pushGraphicsState(), L.setStrokingRgbColor(...info.dotColor), L.setLineWidth(info.dotWidth), L.setLineCap(L.LineCapStyle.Round));
    for (const [x, y] of info.dots) ops.push(L.moveTo(r2(x), r2(y)), L.lineTo(r2(x) + 0.01, r2(y)));
    ops.push(L.stroke(), L.popGraphicsState());
  }
  return ops;
}

function paperOps(L, m) {
  const ops = [];
  const fill = paperFill(m);
  if (!m.bg && !m.bgImg && fill !== '#ffffff') ops.push(L.setFillingRgbColor(...hexToRgb01(fill)), L.rectangle(0, 0, m.w, m.h), L.fill());
  if (!m.bg) ops.push(...patternOps(L, paperOpsInfo(m)));
  else if (m.paper && m.paper !== 'blank') {
    const r = bgRect(m);
    ops.push(...patternOps(L, paperOpsInfo({ w: r.w, h: r.h, paper: m.paper }, r.x)));
  }
  const e = extRect(m);
  if (e) {
    if (fill !== '#ffffff') ops.push(L.setFillingRgbColor(...hexToRgb01(fill)), L.rectangle(e.x, 0, e.w, e.h), L.fill());
    ops.push(...patternOps(L, paperOpsInfo({ w: e.w, h: e.h, paper: e.paper }, e.x)));
    const edge = m.ext.side === 'left' ? e.w - 0.8 : e.x;
    ops.push(L.setFillingRgbColor(0.85, 0.86, 0.88), L.rectangle(edge, 0, 0.8, e.h), L.fill());
  }
  return ops;
}

// Embeds a picture and returns the operators that draw it into the box
// (x, y, w, h) of the page, turned by `rot` about its centre.
async function imageOps(L, out, page, blob, box, rot = 0) {
  let bytes = new Uint8Array(await blob.arrayBuffer());
  let img;
  if (/jpe?g/i.test(blob.type)) img = await out.embedJpg(bytes);
  else if (/png/i.test(blob.type)) img = await out.embedPng(bytes);
  else {
    const bmp = await createImageBitmap(blob);
    const c = document.createElement('canvas');
    c.width = bmp.width; c.height = bmp.height;
    c.getContext('2d').drawImage(bmp, 0, 0);
    bytes = new Uint8Array(await (await canvasBlob(c, 'image/png')).arrayBuffer());
    c.width = c.height = 0;
    img = await out.embedPng(bytes);
  }
  const name = page.node.newXObject('Image', img.ref);
  const { x, y, w, h } = box, cx = x + w / 2, cy = y + h / 2, c = Math.cos(rot), s = Math.sin(rot);
  const place = [w * c, w * s, h * s, -h * c, cx - 0.5 * w * c - 0.5 * h * s, cy - 0.5 * w * s + 0.5 * h * c];
  return [L.pushGraphicsState(), L.concatTransformationMatrix(...place.map((v) => +v.toFixed(4))), L.drawObject(name), L.popGraphicsState()];
}

async function textBlob(it) {
  const k = Math.min(4, 2400 / Math.max(it.w, it.h, 1));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.ceil(it.w * k)); c.height = Math.max(1, Math.ceil(it.h * k));
  const g = c.getContext('2d');
  g.setTransform(k, 0, 0, k, 0, 0);
  const { lines, lineH } = textLayout(it);
  if (it.bg) { g.fillStyle = it.bg; g.fillRect(0, 0, it.w, it.h); }
  g.fillStyle = it.c || '#1c1c1e';
  g.font = fontOf(it);
  const pad = it.bg ? PAD : 0;
  lines.forEach((ln, i) => g.fillText(ln, pad, pad + i * lineH + it.fs * 1.02));
  try { return await canvasBlob(c, 'image/png'); } finally { c.width = c.height = 0; }
}

async function itemOps(L, out, page, items) {
  const ops = [];
  const gs = {};
  const state = (key, opts) => (gs[key] ||= page.maybeEmbedGraphicsState(opts));
  for (const it of items) {
    if (it.t === 'pen' || it.t === 'hl') {
      const hl = it.t === 'hl', pencil = it.st === 'pencil';
      if (hl || pencil) ops.push(L.pushGraphicsState(), L.setGraphicsState(hl ? state('hl', { blendMode: L.BlendMode.Multiply }) : state('pencil', { opacity: 0.82 })));
      ops.push(L.setFillingRgbColor(...hexToRgb01(it.c)));
      // Quadratic curves become the cubic curves PDF knows.
      let cx = 0, cy = 0;
      const drawn = walkOutline(it, (op, a, b, c, d) => {
        if (op === 'M') { cx = a; cy = b; ops.push(L.moveTo(r2(a), r2(b))); return; }
        ops.push(L.appendBezierCurve(
          r2(cx + (2 / 3) * (a - cx)), r2(cy + (2 / 3) * (b - cy)),
          r2(c + (2 / 3) * (a - c)), r2(d + (2 / 3) * (b - d)),
          r2(c), r2(d)));
        cx = c; cy = d;
      });
      if (drawn) ops.push(L.closePath(), L.fill());
      if (hl || pencil) ops.push(L.popGraphicsState());
    } else if (it.t === 'tape' && !it.open) {
      const dx = it.x1 - it.x0, dy = it.y1 - it.y0, len = Math.hypot(dx, dy) || 1;
      const nx = (-dy / len) * it.s / 2, ny = (dx / len) * it.s / 2;
      ops.push(L.setFillingRgbColor(...hexToRgb01(it.c)),
        L.moveTo(r2(it.x0 + nx), r2(it.y0 + ny)), L.lineTo(r2(it.x1 + nx), r2(it.y1 + ny)),
        L.lineTo(r2(it.x1 - nx), r2(it.y1 - ny)), L.lineTo(r2(it.x0 - nx), r2(it.y0 - ny)), L.closePath(), L.fill());
    } else if (it.t === 'text' && it.text) {
      ops.push(...(await imageOps(L, out, page, await textBlob(it), it, it.rot || 0)));
    } else if (it.t === 'img') {
      const rec = await getFile(it.src);
      if (rec && rec.blob) ops.push(...(await imageOps(L, out, page, rec.blob, it, it.rot || 0)));
    }
  }
  return ops;
}

async function loadSource(L, fileId) {
  try {
    const rec = await getFile(fileId);
    if (!rec || rec.password) return null; // locked PDFs are exported as pictures
    const doc = await L.PDFDocument.load(await rec.blob.arrayBuffer(), { ignoreEncryption: true, updateMetadata: false });
    return doc.isEncrypted ? null : doc;
  } catch (e) {
    console.warn('pdf-lib could not read the PDF; using pictures', e);
    return null;
  }
}

// Makes a PDF of the given pages. `getStrokes(meta)` returns a page's items.
// opts.flatten: every page becomes one picture (looks the same everywhere).
export async function exportPdf(title, metas, getStrokes, onProgress, opts = {}) {
  const L = await loadPdfLib();
  const out = await L.PDFDocument.create();
  out.setTitle(title || 'Notes');
  out.setCreator('Pencil Notes');
  out.setProducer('Pencil Notes with pdf-lib');
  out.setCreationDate(new Date());
  const sources = new Map();
  for (let i = 0; i < metas.length; i++) {
    const m = metas[i];
    const items = await getStrokes(m);
    if (opts.flatten) {
      const page = out.addPage([m.w, m.h]);
      const c = await renderPageCanvas(m, items, Math.min(3, 2600 / Math.max(m.w, m.h)));
      const blob = await canvasBlob(c, 'image/jpeg', 0.92);
      c.width = c.height = 0;
      // imageOps draws in page coordinates (y down): flip into PDF space.
      page.pushOperators(
        L.pushGraphicsState(),
        L.concatTransformationMatrix(1, 0, 0, -1, 0, m.h),
        ...(await imageOps(L, out, page, blob, { x: 0, y: 0, w: m.w, h: m.h })),
        L.popGraphicsState(),
      );
      onProgress?.(i + 1, metas.length);
      continue;
    }
    let page = null;
    let M = [1, 0, 0, -1, 0, m.h]; // page points (y down) to PDF space
    const pre = [];
    if (m.bg) {
      if (!sources.has(m.bg.file)) sources.set(m.bg.file, await loadSource(L, m.bg.file));
      const src = sources.get(m.bg.file);
      const r = bgRect(m);
      if (src && m.bg.i < src.getPageCount() && !m.ext) {
        const [copy] = await out.copyPages(src, [m.bg.i]);
        page = out.addPage(copy);
        M = m.bg.vt ? invert(m.bg.vt) : M;
      } else if (src && m.bg.i < src.getPageCount() && m.bg.vt) {
        // A page with a note margin: a wider page with the PDF page set into it.
        page = out.addPage([m.w, m.h]);
        const sp = src.getPage(m.bg.i), cb = sp.getCropBox();
        const emb = await out.embedPage(sp, { left: cb.x, bottom: cb.y, right: cb.x + cb.width, top: cb.y + cb.height }, [1, 0, 0, 1, 0, 0]);
        const name = page.node.newXObject('EmbeddedPdfPage', emb.ref);
        const place = mul([1, 0, 0, 1, r.x, r.y], m.bg.vt);
        pre.push(L.pushGraphicsState(), L.concatTransformationMatrix(...place.map((v) => +v.toFixed(5))), L.drawObject(name), L.popGraphicsState());
      } else {
        page = out.addPage([m.w, m.h]);
        try {
          const c = await renderPage(m.bg.file, m.bg.i, Math.min(2.5, 2400 / Math.max(r.w, r.h)), null, null, 'print').promise;
          const jpg = await canvasBlob(c, 'image/jpeg', 0.9);
          c.width = c.height = 0;
          pre.push(...(await imageOps(L, out, page, jpg, r)));
        } catch (e) { console.warn('page picture', e); }
      }
    } else {
      page = out.addPage([m.w, m.h]);
    }
    if (m.bgImg) {
      const rec = await getFile(m.bgImg);
      if (rec && rec.blob) pre.push(...(await imageOps(L, out, page, rec.blob, { x: 0, y: 0, w: m.w, h: m.h })));
    }
    page.pushOperators(
      L.pushGraphicsState(),
      L.concatTransformationMatrix(...M.map((v) => +v.toFixed(6))),
      ...pre,
      ...paperOps(L, m),
      ...(await itemOps(L, out, page, items)),
      L.popGraphicsState(),
    );
    onProgress?.(i + 1, metas.length);
    await new Promise((res) => setTimeout(res, 0));
  }
  const bytes = await out.save({ useObjectStreams: true });
  return new Blob([bytes], { type: 'application/pdf' });
}

// A page as a PNG picture, about 2400 pixels on its long side.
export async function exportPng(meta, items) {
  const scale = Math.min(3, 2400 / Math.max(meta.w, meta.h));
  const c = await renderPageCanvas(meta, items, scale);
  try { return await canvasBlob(c, 'image/png'); } finally { c.width = c.height = 0; }
}

export function safeName(s) {
  return (s || 'Notes').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Notes';
}
