// Page objects other than ink strokes. Like strokes they are never changed in
// place: edits make new objects. All coordinates are page points.
//   text  { id, t: 'text', x, y, w, h, text, font, fs, c, b?, bg?, rot? }   (bg: sticky note colour)
//   img   { id, t: 'img', x, y, w, h, src: fileId, rot? }
//   tape  { id, t: 'tape', x0, y0, x1, y1, s, c, open? }
//   link  { id, t: 'link', x, y, w, h, url? , page? }                      (page: page id)
// Strokes ('pen', 'hl') are described in ink.js.
import { geo, drawStroke, mapStroke } from './ink.js';
import { getFile } from './store.js';

export const FONTS = {
  sans: '-apple-system, "Helvetica Neue", Helvetica, Arial, sans-serif',
  serif: 'Georgia, "Times New Roman", serif',
  mono: 'Menlo, "SF Mono", Consolas, monospace',
  hand: '"Marker Felt", "Chalkboard SE", "Comic Sans MS", "Bradley Hand", cursive',
};
export const FONT_NAMES = { sans: 'Sans', serif: 'Serif', mono: 'Mono', hand: 'Marker' };
export const STICKY_COLORS = ['#fff1a8', '#ffd6e8', '#cdeefe', '#d9f7cf', '#ffe1bd'];
export const TAPE_COLORS = ['#f6c453', '#8ecae6', '#f4a3b4', '#a7d99b', '#c8b6ff', '#b0b6c3'];
export const PAD = 9; // inner padding of sticky notes
const LINE_H = 1.32;

export const isInk = (it) => it.t === 'pen' || it.t === 'hl';

// ------------------------------------------------------------------ text

let measureCtx = null;
function mctx() {
  if (!measureCtx) measureCtx = document.createElement('canvas').getContext('2d');
  return measureCtx;
}
export function fontOf(it) {
  return `${it.b ? '700' : '400'} ${it.fs}px ${FONTS[it.font] || FONTS.sans}`;
}
// Wraps the text to the box width. Returns { lines, lineH, h }.
export function textLayout(it) {
  const ctx = mctx();
  ctx.font = fontOf(it);
  const pad = it.bg ? PAD : 0;
  const maxW = Math.max(10, it.w - pad * 2);
  const lines = [];
  for (const para of String(it.text || '').split('\n')) {
    let line = '';
    for (const word of para.split(/(\s+)/)) {
      if (!word) continue;
      const tryLine = line + word;
      if (ctx.measureText(tryLine).width <= maxW || !line.trim()) {
        if (ctx.measureText(tryLine).width > maxW && !line) {
          // A single word longer than the line: break it.
          let part = '';
          for (const ch of word) {
            if (ctx.measureText(part + ch).width > maxW && part) { lines.push(part); part = ''; }
            part += ch;
          }
          line = part;
        } else line = tryLine;
      } else {
        lines.push(line.replace(/\s+$/, ''));
        line = word.trim() ? word : '';
      }
    }
    lines.push(line);
  }
  const lineH = it.fs * LINE_H;
  return { lines, lineH, h: Math.max(lineH, lines.length * lineH) + pad * 2 };
}
export function withLayout(it) {
  const { h } = textLayout(it);
  const minH = it.bg ? Math.max(h, it.minH || 0) : h;
  return { ...it, h: minH };
}

function drawText(ctx, it) {
  const { lines, lineH } = textLayout(it);
  ctx.save();
  rotateAbout(ctx, it);
  if (it.bg) {
    ctx.save();
    ctx.shadowColor = 'rgba(30,30,40,0.18)';
    ctx.shadowBlur = 6;
    ctx.shadowOffsetY = 2;
    ctx.fillStyle = it.bg;
    ctx.fillRect(it.x, it.y, it.w, it.h);
    ctx.restore();
  }
  ctx.fillStyle = it.c || '#1c1c1e';
  ctx.font = fontOf(it);
  ctx.textBaseline = 'alphabetic';
  const pad = it.bg ? PAD : 0;
  for (let i = 0; i < lines.length; i++) {
    ctx.fillText(lines[i], it.x + pad, it.y + pad + i * lineH + it.fs * 1.02);
  }
  ctx.restore();
}

function rotateAbout(ctx, it) {
  if (!it.rot) return;
  const cx = it.x + it.w / 2, cy = it.y + it.h / 2;
  ctx.translate(cx, cy);
  ctx.rotate(it.rot);
  ctx.translate(-cx, -cy);
}

// ------------------------------------------------------------------ pictures

const bitmaps = new Map(); // file id -> { bmp, used } or { pending }
const BITMAP_LIMIT = 40;
export function peekBitmap(id) {
  const e = bitmaps.get(id);
  if (e && e.bmp) { e.used = performance.now(); return e.bmp; }
  return null;
}
export function loadBitmap(id) {
  const e = bitmaps.get(id);
  if (e) return e.bmp ? Promise.resolve(e.bmp) : e.pending;
  const pending = (async () => {
    const rec = await getFile(id);
    if (!rec || !rec.blob) throw new Error('missing picture');
    let bmp;
    try {
      bmp = await createImageBitmap(rec.blob);
    } catch (err) {
      bmp = await new Promise((res, rej) => {
        const img = new Image();
        img.onload = () => res(img);
        img.onerror = () => rej(new Error('picture'));
        img.src = URL.createObjectURL(rec.blob);
      });
    }
    bitmaps.set(id, { bmp, used: performance.now() });
    if (bitmaps.size > BITMAP_LIMIT) {
      const old = [...bitmaps.entries()].filter(([, v]) => v.bmp).sort((a, b) => a[1].used - b[1].used)[0];
      if (old && old[0] !== id) { old[1].bmp.close?.(); bitmaps.delete(old[0]); }
    }
    return bmp;
  })();
  bitmaps.set(id, { pending });
  pending.catch(() => bitmaps.delete(id));
  return pending;
}

function drawImg(ctx, it, env) {
  const bmp = peekBitmap(it.src);
  ctx.save();
  rotateAbout(ctx, it);
  if (bmp) {
    ctx.drawImage(bmp, it.x, it.y, it.w, it.h);
  } else {
    ctx.fillStyle = 'rgba(120,130,150,0.18)';
    ctx.fillRect(it.x, it.y, it.w, it.h);
    if (env && env.request) env.request(it.src);
  }
  ctx.restore();
}

// ------------------------------------------------------------------ tape

let stripeCache = new Map();
function tapePattern(ctx, color) {
  let c = stripeCache.get(color);
  if (!c) {
    c = document.createElement('canvas');
    c.width = c.height = 16;
    const g = c.getContext('2d');
    g.fillStyle = color;
    g.fillRect(0, 0, 16, 16);
    g.strokeStyle = 'rgba(255,255,255,0.28)';
    g.lineWidth = 4;
    g.beginPath();
    g.moveTo(-4, 20); g.lineTo(20, -4);
    g.moveTo(-12, 12); g.lineTo(12, -12);
    g.moveTo(4, 28); g.lineTo(28, 4);
    g.stroke();
    stripeCache.set(color, c);
  }
  return ctx.createPattern(c, 'repeat');
}
function tapeGeom(it) {
  const dx = it.x1 - it.x0, dy = it.y1 - it.y0;
  return { len: Math.hypot(dx, dy), ang: Math.atan2(dy, dx) };
}
function drawTape(ctx, it, env) {
  const { len, ang } = tapeGeom(it);
  ctx.save();
  ctx.translate(it.x0, it.y0);
  ctx.rotate(ang);
  if (it.open) {
    if (!env || !env.noOpenTape) {
      ctx.setLineDash([4, 3]);
      ctx.lineWidth = 0.8;
      ctx.strokeStyle = it.c;
      ctx.globalAlpha = 0.8;
      ctx.strokeRect(0, -it.s / 2, len, it.s);
    }
  } else {
    ctx.fillStyle = env && env.plain ? it.c : tapePattern(ctx, it.c);
    ctx.fillRect(0, -it.s / 2, len, it.s);
  }
  ctx.restore();
}

// ------------------------------------------------------------------ links

function drawLink(ctx, it, env) {
  if (env && env.noLinks) return;
  ctx.save();
  ctx.fillStyle = 'rgba(49,89,232,0.07)';
  ctx.fillRect(it.x, it.y, it.w, it.h);
  ctx.strokeStyle = 'rgba(49,89,232,0.55)';
  ctx.lineWidth = 0.9;
  ctx.setLineDash([3, 2]);
  ctx.strokeRect(it.x, it.y, it.w, it.h);
  // A small chain mark at the top right corner.
  ctx.setLineDash([]);
  ctx.lineWidth = 1.2;
  const r = 3.2, x = it.x + it.w - 9, y = it.y + 7;
  ctx.beginPath();
  ctx.ellipse(x - 2, y + 2, r, r * 0.62, -Math.PI / 4, 0, Math.PI * 2);
  ctx.moveTo(x + 2 + r, y - 2);
  ctx.ellipse(x + 2, y - 2, r, r * 0.62, -Math.PI / 4, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}

// ------------------------------------------------------------------ all items

// env: { request(fileId), faded(item) -> bool, noLinks, noOpenTape, plain }
export function drawItem(ctx, it, env) {
  const fade = env && env.faded && env.faded(it);
  if (fade) { ctx.save(); ctx.globalAlpha = 0.22; }
  switch (it.t) {
    case 'pen': case 'hl': drawStroke(ctx, it); break;
    case 'text': drawText(ctx, it); break;
    case 'img': drawImg(ctx, it, env); break;
    case 'tape': drawTape(ctx, it, env); break;
    case 'link': drawLink(ctx, it, env); break;
    default: break;
  }
  if (fade) ctx.restore();
}

export function drawItems(ctx, items, view, skip, env) {
  for (const it of items) {
    if (skip && skip.has(it.id)) continue;
    if (view) {
      const b = itemBBox(it);
      if (b[2] < view[0] || b[0] > view[2] || b[3] < view[1] || b[1] > view[3]) continue;
    }
    drawItem(ctx, it, env);
  }
}

function rectCorners(it) {
  const pts = [[it.x, it.y], [it.x + it.w, it.y], [it.x + it.w, it.y + it.h], [it.x, it.y + it.h]];
  if (!it.rot) return pts;
  const cx = it.x + it.w / 2, cy = it.y + it.h / 2, c = Math.cos(it.rot), s = Math.sin(it.rot);
  return pts.map(([x, y]) => [cx + (x - cx) * c - (y - cy) * s, cy + (x - cx) * s + (y - cy) * c]);
}
function cornersBBox(pts) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of pts) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  return [x0, y0, x1, y1];
}
export function itemBBox(it) {
  if (isInk(it)) return geo(it).bbox;
  if (it.t === 'tape') {
    const r = it.s / 2;
    return [Math.min(it.x0, it.x1) - r, Math.min(it.y0, it.y1) - r, Math.max(it.x0, it.x1) + r, Math.max(it.y0, it.y1) + r];
  }
  return cornersBBox(rectCorners(it));
}
export function itemsBBox(items) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const it of items) {
    const b = itemBBox(it);
    x0 = Math.min(x0, b[0]); y0 = Math.min(y0, b[1]); x1 = Math.max(x1, b[2]); y1 = Math.max(y1, b[3]);
  }
  return [x0, y0, x1, y1];
}

function segDist(px, py, ax, ay, bx, by) {
  const vx = bx - ax, vy = by - ay, l2 = vx * vx + vy * vy;
  let t = l2 ? ((px - ax) * vx + (py - ay) * vy) / l2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return Math.hypot(ax + vx * t - px, ay + vy * t - py);
}
// Is (x, y) on a text box, picture, tape or link?
export function hitItem(it, x, y, slop = 0) {
  if (it.t === 'tape') return segDist(x, y, it.x0, it.y0, it.x1, it.y1) <= it.s / 2 + slop;
  if (isInk(it)) return false;
  let px = x, py = y;
  if (it.rot) {
    const cx = it.x + it.w / 2, cy = it.y + it.h / 2, c = Math.cos(-it.rot), s = Math.sin(-it.rot);
    px = cx + (x - cx) * c - (y - cy) * s;
    py = cy + (x - cx) * s + (y - cy) * c;
  }
  return px >= it.x - slop && px <= it.x + it.w + slop && py >= it.y - slop && py <= it.y + it.h + slop;
}
export function itemCenter(it) {
  if (it.t === 'tape') return [(it.x0 + it.x1) / 2, (it.y0 + it.y1) / 2];
  if (isInk(it)) { const b = geo(it).bbox; return [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2]; }
  return [it.x + it.w / 2, it.y + it.h / 2];
}

// A selection transform: scale k and rotation a about (cx, cy), then move (dx, dy).
export function makeTransform(k, a, cx, cy, dx, dy) {
  const c = Math.cos(a) * k, s = Math.sin(a) * k;
  return {
    k, a,
    m: [c, s, -s, c, cx - (c * cx - s * cy) + dx, cy - (s * cx + c * cy) + dy],
    f: (x, y) => [cx + c * (x - cx) - s * (y - cy) + dx, cy + s * (x - cx) + c * (y - cy) + dy],
  };
}
export function transformItem(it, T, extra) {
  const r2 = (v) => Math.round(v * 100) / 100;
  if (isInk(it)) return { ...mapStroke(it, T.f, T.k), ...extra };
  if (it.t === 'tape') {
    const [x0, y0] = T.f(it.x0, it.y0), [x1, y1] = T.f(it.x1, it.y1);
    return { ...it, x0: r2(x0), y0: r2(y0), x1: r2(x1), y1: r2(y1), s: r2(it.s * T.k), ...extra };
  }
  const [cx, cy] = T.f(it.x + it.w / 2, it.y + it.h / 2);
  const w = it.w * T.k, h = it.h * T.k;
  const out = { ...it, x: r2(cx - w / 2), y: r2(cy - h / 2), w: r2(w), h: r2(h), ...extra };
  if (it.t === 'text') { out.fs = r2(it.fs * T.k); if (it.minH) out.minH = r2(it.minH * T.k); }
  const rot = (it.rot || 0) + T.a;
  if (Math.abs(rot) > 1e-4) out.rot = +rot.toFixed(4); else delete out.rot;
  return out;
}

// Plain text of a page's text boxes (for search).
export function pageText(items) {
  return items.filter((it) => it.t === 'text' && it.text).map((it) => it.text).join('\n');
}

// File ids (pictures) that items refer to.
export function itemFiles(items) {
  const out = [];
  for (const it of items) if (it.t === 'img' && it.src) out.push(it.src);
  return out;
}
