// The notebook screen: pages laid out top to bottom (or side by side), a camera
// for scrolling and zooming, Apple Pencil ink, finger gestures, tools,
// selection, undo and autosave.
//
// Two canvases fill the screen. The lower one holds everything finished (paper,
// PDF pages, ink, text, pictures) and is redrawn when the view changes; the
// upper one holds only what is moving: the stroke being written, the lasso, a
// selection being dragged, the laser pointer. While the pen writes, only the
// upper canvas is touched, which keeps ink fast.
import {
  outline, polygonPath, polygonBBox, strokeHit, strokeInLasso, dropPath, newId, MOUSE_PRESSURE,
  eraseFromStroke, pointInPolygon, geo,
} from './ink.js';
import {
  drawItems, drawItem, itemBBox, itemsBBox, hitItem, transformItem, makeTransform, isInk, withLayout,
  loadBitmap, peekBitmap, itemCenter, PAD, FONTS, pageText,
} from './items.js';
import { drawPagePaper, paperFill, bgRect } from './paper.js';
import { renderPage, getDoc } from './pdfdocs.js';
import { db } from './store.js';
import { makeThumb, loadStrokes } from './pagerender.js';
import { recognizeShape } from './shapes.js';

const GAP = 24;          // points between pages
const ADD_H = 132;       // size of the "Add page" tile, in points
const SLOP = 9;          // pixels a finger may move before a tap becomes a scroll
const PALM_MS = 260;     // touches starting this soon after the pen lifts are ignored (palm)
const HOLD_MS = 520;     // keep the pen still this long at the end of a stroke to make a shape
const BASE_PX = 2.6e6;   // largest whole-page PDF picture, in pixels
const BG_BUDGET = 18e6;  // all whole-page PDF pictures together
const DETAIL_PX = 7e6;   // sharp picture of the visible part when zoomed in
const LEVELS = [0.5, 0.75, 1, 1.5, 2, 2.5, 3, 4];
const CM = 28.3465;      // points per centimetre
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

export class Editor {
  constructor(els, S, hooks) {
    this.els = els;
    this.S = S;
    this.hooks = hooks;
    this.vp = els.viewport;
    this.cv = els.ink;
    this.wv = els.wet;
    this.ctx = this.cv.getContext('2d');
    this.wctx = this.wv.getContext('2d', { desynchronized: true });
    this.nb = null;
    this.pages = [];
    this.ink = new Map();      // page id -> array of items (arrays are replaced, never changed)
    this.loading = new Map();
    this.pathPages = new Set();
    this.cam = { x: 0, y: 0, z: 1 };
    this.axis = 'y';
    this.fitZ = 1; this.minZ = 0.3; this.maxZ = 6;
    this.vw = 0; this.vh = 0; this.rect = { left: 0, top: 0 };
    this.insets = { top: 0, bottom: 0 }; // floating bars over the page area
    this.undoStack = []; this.redoStack = [];
    this.dirty = new Set(); this.thumbDirty = new Set(); this.nbDirty = false;
    this.bgs = new Map(); this.detail = null; this.bgJob = null; this.bgFailed = new Set();
    this.pendingConts = [];
    this.pdfLinks = new Map();
    this.bitmapWait = new Set();
    this.touches = new Map(); this.gesture = null; this.ignored = new Set();
    this.penId = null; this.penIsTouch = false; this.penUpAt = 0;
    this.live = null; this.erase = null; this.lasso = null; this.sel = null; this.drag = null;
    this.capture = null; this.flash = null; // Ask AI: the loop drawn round what to ask about
    this.tapeDraft = null; this.textTap = null; this.textEdit = null; this.laser = [];
    this.addTap = null; this.hover = null; this.clipboard = null; this.pickColor = null;
    this.ruler = null; this.rulerGesture = null; this.boxDrag = null;
    this.readOnly = false; this.recording = null; this.playback = null; this.zoomWin = null;
    this.raf = 0; this.needStatic = false; this.needWet = false;
    this.lastStaticMs = 0; this.renderedCam = null; this.moving = false;
    this.anim = 0; this.cur = -1; this.dark = false; this.wetBlend = 'normal';
    this.env = {
      request: (id) => this.requestBitmap(id),
      faded: (it) => !!(this.playback && it.ta && it.ta[0] === this.playback.id && it.ta[1] > this.playback.time),
    };
    this.bind();
  }

  // ------------------------------------------------------------- notebook

  open(nb) {
    this.close(true);
    this.nb = nb;
    this.bgFailed.clear();
    this.readOnly = false;
    this.layout();
    this.resize(true);
    this.cam.z = this.fitZ;
    this.scrollToPage(clamp(nb.last || 0, 0, nb.pages.length - 1), false);
    this.cur = -1;
    this.updatePageIndicator();
    this.hooks.onState?.();
  }

  // Saves, frees memory and leaves the notebook. Resolves when saved.
  async close(quiet) {
    if (!this.nb) return;
    this.finishTextEdit();
    this.cancelTool();
    this.clearSelection(true);
    this.stopMomentum();
    if (this.zoomWin && this.zoomWin.visible) this.zoomWin.hide();
    this.setRuler(false);
    const done = this.flush();
    const thumbs = this.makeThumbs();
    if (this.bgJob) { this.bgJob.job.cancel(); this.bgJob = null; }
    for (const b of this.bgs.values()) b.canvas.width = b.canvas.height = 0;
    this.bgs.clear();
    if (this.detail) { this.detail.canvas.width = this.detail.canvas.height = 0; this.detail = null; }
    this.nb = null;
    this.pages = [];
    this.ink.clear();
    this.pathPages.clear();
    this.pdfLinks.clear();
    this.undoStack = []; this.redoStack = [];
    this.bgFailed.clear();
    this.touches.clear(); this.gesture = null; this.ignored.clear();
    this.recording = null; this.playback = null; this.laser = [];
    this.renderStatic();
    this.renderWet();
    await done;
    if (!quiet) await thumbs;
  }

  get isBoard() { return !!(this.nb && this.nb.kind === 'board'); }

  layout() {
    const horiz = this.S.scroll === 'horizontal' && !this.isBoard;
    this.axis = horiz ? 'x' : 'y';
    let pos = 0, maxW = 0, maxH = 0;
    this.pages = this.nb.pages.map((meta) => {
      const p = horiz ? { meta, x: pos, y: -meta.h / 2 } : { meta, x: -meta.w / 2, y: pos };
      pos += (horiz ? meta.w : meta.h) + GAP;
      if (meta.w > maxW) maxW = meta.w;
      if (meta.h > maxH) maxH = meta.h;
      return p;
    });
    this.maxW = maxW || 595;
    this.maxH = maxH || 842;
    const last = this.pages[this.pages.length - 1];
    if (horiz) {
      const h = last ? last.meta.h : 842;
      this.addTile = { x: pos, y: -h / 2, w: ADD_H * 1.5, h };
      this.total = pos + this.addTile.w;
    } else {
      const w = last ? last.meta.w : 595;
      this.addTile = { x: -w / 2, y: pos, w, h: ADD_H };
      this.total = pos + ADD_H;
    }
  }

  indexOf(pageId) { return this.pages.findIndex((p) => p.meta.id === pageId); }
  get current() { return this.cur < 0 ? 0 : this.cur; }

  // ------------------------------------------------------------- events

  bind() {
    const vp = this.vp;
    vp.addEventListener('pointerdown', (e) => this.onDown(e));
    vp.addEventListener('pointermove', (e) => this.onMove(e));
    vp.addEventListener('pointerup', (e) => this.onUp(e, false));
    vp.addEventListener('pointercancel', (e) => this.onUp(e, true));
    vp.addEventListener('pointerleave', (e) => {
      if (e.pointerType === 'pen' && this.hover) { this.hover = null; this.invalidate('wet'); }
    });
    // Keep Safari from scrolling, zooming, selecting text, showing the loupe or
    // starting Scribble: this screen handles every touch itself.
    const stop = (e) => { if (e.cancelable) e.preventDefault(); };
    vp.addEventListener('touchstart', stop, { passive: false });
    vp.addEventListener('touchmove', stop, { passive: false });
    vp.addEventListener('gesturestart', stop);
    vp.addEventListener('gesturechange', stop);
    vp.addEventListener('contextmenu', stop);
    vp.addEventListener('dblclick', stop);
    vp.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    if (window.ResizeObserver) new ResizeObserver(() => this.resize()).observe(vp);
    window.addEventListener('resize', () => this.resize());
  }

  onDown(e) {
    if (!this.nb) return;
    this.rect = this.vp.getBoundingClientRect();
    if (this.textEdit) this.finishTextEdit();
    if (this.pickColor) {
      const cb = this.pickColor;
      this.pickColor = null;
      cb(this.sampleColor(e));
      this.ignored.add(e.pointerId);
      return;
    }
    if (e.pointerType === 'touch' || this.readOnly) {
      // A finger draws only when finger drawing is on and nothing else is going on.
      const w = this.toWorld(e);
      const canTool = !this.readOnly && this.penId == null && this.touches.size === 0 && !this.gesture &&
        performance.now() - this.penUpAt > PALM_MS;
      if (e.pointerType === 'touch' && canTool && (this.S.fingerDraw || (this.sel && this.selHit(w)))) {
        this.penIsTouch = true;
        this.penDown(e);
        return;
      }
      this.touchDown(e, e.pointerType !== 'touch');
      return;
    }
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (this.penId != null) return;
    this.penIsTouch = false;
    this.penDown(e);
  }

  onMove(e) {
    if (!this.nb) return;
    if (e.pointerId === this.penId) { this.penMove(e); return; }
    if (this.touches.has(e.pointerId) || (this.rulerGesture && this.rulerGesture.pts.has(e.pointerId)) ||
        (this.boxDrag && this.boxDrag.id === e.pointerId)) { this.touchMove(e); return; }
    if (e.pointerType === 'pen' && this.penId == null && !e.buttons) {
      // Apple Pencil hovering above the screen (newer iPads): show where it will write.
      const w = this.toWorld(e);
      this.hover = { x: w.x, y: w.y };
      this.invalidate('wet');
    }
  }

  onUp(e, cancelled) {
    if (!this.nb) return;
    if (this.ignored.delete(e.pointerId)) return;
    if (e.pointerId === this.penId) { this.penUp(e, cancelled); return; }
    this.touchUp(e, cancelled);
  }

  toWorld(e) {
    const r = this.rect, c = this.cam;
    return { x: (e.clientX - r.left) / c.z + c.x, y: (e.clientY - r.top) / c.z + c.y };
  }
  toScreen(pi, lx, ly) {
    const p = this.pages[pi], c = this.cam;
    return [(p.x + lx - c.x) * c.z, (p.y + ly - c.y) * c.z];
  }

  pressure(e) {
    if (e.pointerType !== 'pen') return MOUSE_PRESSURE;
    return e.pressure > 0 ? e.pressure : 0.12;
  }

  // ------------------------------------------------------------- pen tools

  penDown(e) {
    // A palm that landed just before the pen: undo the scrolling it caused.
    if (this.touches.size || this.gesture) this.cancelGesture(true);
    this.stopMomentum();
    this.penId = e.pointerId;
    try { this.vp.setPointerCapture(e.pointerId); } catch (err) { /* synthetic or finished pointer */ }
    this.hover = null;
    const w = this.toWorld(e);
    if (this.sel) {
      const hit = this.selHit(w);
      if (hit) { this.startDrag(hit, w); return; }
      this.clearSelection();
    }
    if (this.penIsTouch && !this.S.fingerDraw) return; // a finger that missed the selection
    const pi = this.pageAt(w.x, w.y, 30);
    if (pi < 0) {
      if (this.inAddTile(w)) this.addTap = { x: e.clientX, y: e.clientY };
      return;
    }
    const p = this.pages[pi];
    this.beginTool(pi, w.x - p.x, w.y - p.y, e, 'main');
  }

  // Starts the current tool at page coordinates (from the page view or the zoom window).
  beginTool(pi, lx, ly, e, src) {
    const tool = this.S.tool;
    const p = this.pages[pi];
    this.toolSrc = src;
    const sx = e.clientX, sy = e.clientY;
    if (tool === 'pen' || tool === 'hl' || tool === 'shape') {
      const o = tool === 'hl' ? this.S.hl : this.S.pen;
      const s = { t: tool === 'hl' ? 'hl' : 'pen', c: o.color, s: o.size };
      if (s.t === 'pen') s.st = o.style;
      const pr = this.pressure(e);
      const snap = src === 'main' ? this.rulerSnap(pi, sx, sy, s.s) : null;
      if (snap) [lx, ly] = this.project(snap, lx, ly);
      this.live = {
        pi, s, pts: [lx, ly, pr], sx: lx, sy: ly, sp: pr, rx: lx, ry: ly, rp: pr, extra: null,
        pen: e.pointerType === 'pen', snap, shapeTool: tool === 'shape', shaped: false, hx: sx, hy: sy,
      };
      if (s.t === 'hl') this.setWetBlend('multiply');
      this.armHold();
    } else if (tool === 'eraser') {
      const id = p.meta.id;
      this.erase = { pi, id, before: this.ink.get(id) || null, lx, ly, cur: [lx, ly] };
      this.ensureInk(id);
      this.eraseTo(lx, ly);
    } else if (tool === 'lasso') {
      this.lasso = { pi, pts: [lx, ly], sx, sy };
    } else if (tool === 'aicap') {
      this.capture = { pi, pts: [lx, ly], sx, sy };
    } else if (tool === 'tape') {
      this.tapeDraft = { pi, x0: lx, y0: ly, x1: lx, y1: ly, sx, sy };
    } else if (tool === 'laser') {
      this.laser.push({ pts: [[sx - this.rect.left, sy - this.rect.top, performance.now()]], end: 0 });
      this.animateLaser();
    } else if (tool === 'text') {
      this.textTap = { pi, lx, ly, sx, sy };
    }
    this.invalidate('wet');
  }

  penMove(e) {
    const list = (e.getCoalescedEvents && e.getCoalescedEvents()) || [];
    const evs = list.length ? list : [e];
    for (const ev of evs) {
      const w = this.toWorld(ev);
      if (this.drag) { this.dragMove(w); continue; }
      const pi = this.activePage();
      if (pi == null) {
        if (this.laser.length && this.S.tool === 'laser') this.laserMove(ev);
        continue;
      }
      const p = this.pages[pi];
      this.moveTool(w.x - p.x, w.y - p.y, ev, ev.clientX, ev.clientY);
    }
    if (this.live && this.toolSrc === 'main' && !this.live.shaped) {
      const L = this.live, p = this.pages[L.pi];
      const extra = [L.rx, L.ry, L.rp];
      const pred = (e.getPredictedEvents && e.getPredictedEvents()) || [];
      for (const ev of pred) {
        const w = this.toWorld(ev);
        let x = w.x - p.x, y = w.y - p.y;
        if (L.snap) [x, y] = this.project(L.snap, x, y);
        extra.push(x, y, L.rp);
      }
      L.extra = extra;
    }
    this.invalidate('wet');
  }

  activePage() {
    if (this.live) return this.live.pi;
    if (this.erase) return this.erase.pi;
    if (this.lasso) return this.lasso.pi;
    if (this.capture) return this.capture.pi;
    if (this.tapeDraft) return this.tapeDraft.pi;
    if (this.textTap) return this.textTap.pi;
    return null;
  }

  // Continues the current tool at page coordinates; (sx, sy) are screen
  // coordinates, used to notice when the pen rests.
  moveTool(x, y, ev, sx, sy) {
    if (this.live) {
      const L = this.live;
      if (L.shaped) return;
      if (L.snap) [x, y] = this.project(L.snap, x, y);
      const pr = this.pressure(ev);
      L.rx = x; L.ry = y; L.rp = pr;
      // Light smoothing: each sample pulls the line part of the way to the pen.
      const k = L.pen ? 0.6 : 0.45;
      L.sx += (x - L.sx) * k; L.sy += (y - L.sy) * k; L.sp += (pr - L.sp) * 0.5;
      const a = L.pts, n = a.length;
      const z = this.toolScale();
      const dx = L.sx - a[n - 3], dy = L.sy - a[n - 2], minD = 0.5 / z;
      if (dx * dx + dy * dy >= minD * minD) a.push(L.sx, L.sy, L.sp);
      if (Math.hypot(sx - L.hx, sy - L.hy) > 4) { L.hx = sx; L.hy = sy; this.armHold(); }
      return;
    }
    if (this.erase) { this.eraseTo(x, y); return; }
    if (this.lasso || this.capture) {
      const a = (this.lasso || this.capture).pts, n = a.length;
      if (Math.hypot(x - a[n - 2], y - a[n - 1]) >= 2.5 / this.toolScale()) a.push(x, y);
      return;
    }
    if (this.tapeDraft) {
      const T = this.tapeDraft;
      T.x1 = x; T.y1 = y;
      // Straighten to the nearest 45 degrees when close.
      const ang = Math.atan2(y - T.y0, x - T.x0), len = Math.hypot(x - T.x0, y - T.y0);
      const sn = Math.round(ang / (Math.PI / 4)) * (Math.PI / 4);
      if (Math.abs(sn - ang) < 0.07) { T.x1 = T.x0 + Math.cos(sn) * len; T.y1 = T.y0 + Math.sin(sn) * len; }
      return;
    }
    if (this.laser.length && this.S.tool === 'laser') this.laserMove(ev);
  }

  toolScale() {
    return this.toolSrc === 'zoom' && this.zoomWin ? this.zoomWin.scale() : this.cam.z;
  }

  penUp(e, cancelled) {
    this.endTool(e, cancelled);
    this.penId = null;
    this.penIsTouch = false;
    this.penUpAt = performance.now();
    this.resumeBackground();
    this.invalidate('wet');
  }

  endTool(e, cancelled) {
    clearTimeout(this.holdTimer);
    if (this.live) this.finishStroke();
    else if (this.erase) this.finishErase();
    else if (this.lasso) this.finishLasso(e);
    else if (this.capture) this.finishCapture(e, cancelled);
    else if (this.drag) this.endDrag();
    else if (this.tapeDraft) this.finishTape();
    else if (this.textTap) {
      const T = this.textTap;
      this.textTap = null;
      if (!cancelled && Math.hypot(e.clientX - T.sx, e.clientY - T.sy) < 12) this.textAt(T.pi, T.lx, T.ly);
    } else if (this.laser.length && this.S.tool === 'laser') {
      const t = this.laser[this.laser.length - 1];
      if (t && !t.end) t.end = performance.now();
    } else if (this.addTap) {
      const moved = Math.hypot(e.clientX - this.addTap.x, e.clientY - this.addTap.y);
      this.addTap = null;
      if (!cancelled && moved < 24) this.addPage(this.pages.length - 1);
    }
  }

  // Drops whatever the pen was doing (a second finger arrived, or the notebook closes).
  cancelTool() {
    clearTimeout(this.holdTimer);
    if (this.erase) {
      if (this.erase.before) this.ink.set(this.erase.id, this.erase.before);
      this.erase = null;
      this.invalidate('static');
    }
    if (this.drag && this.sel) {
      Object.assign(this.sel, { k: this.drag.k, a: this.drag.a, dx: this.drag.dx, dy: this.drag.dy });
      this.drag = null;
      this.updateSelUI();
    }
    this.live = null;
    this.lasso = null;
    this.capture = null;
    this.tapeDraft = null;
    this.textTap = null;
    this.addTap = null;
    if (this.penId != null) this.penUpAt = performance.now();
    this.penId = null;
    this.penIsTouch = false;
    this.resumeBackground();
    this.invalidate('wet');
  }

  // Draw and hold: keep the pen still at the end of a stroke to make a shape.
  armHold() {
    clearTimeout(this.holdTimer);
    const L = this.live;
    if (!L || L.shaped || !(this.S.holdShapes || L.shapeTool)) return;
    this.holdTimer = setTimeout(() => {
      const M = this.live;
      if (!M || M !== L || M.shaped) return;
      const sh = recognizeShape(M.pts.concat([M.rx, M.ry, M.rp]), this.toolScale());
      if (!sh) return;
      M.pts = sh.p;
      M.extra = null;
      M.shaped = true;
      this.invalidate('wet');
    }, HOLD_MS);
  }

  finishStroke() {
    const L = this.live;
    this.live = null;
    clearTimeout(this.holdTimer);
    let a = L.pts;
    if (!L.shaped) {
      const n = a.length;
      // End exactly where the pen lifted.
      const dx = L.rx - a[n - 3], dy = L.ry - a[n - 2], minD = 0.3 / this.toolScale();
      if (dx * dx + dy * dy > minD * minD) a.push(L.rx, L.ry, a[n - 1]);
      if (L.shapeTool) {
        const sh = recognizeShape(a, this.toolScale());
        if (sh) a = sh.p;
      }
    }
    const s = { id: newId(), t: L.s.t, c: L.s.c, s: L.s.s, p: Float32Array.from(a) };
    if (L.s.st) s.st = L.s.st;
    if (this.recording) s.ta = [this.recording.id, +((performance.now() - this.recording.t0) / 1000).toFixed(2)];
    const p = this.pages[L.pi];
    if (!p) return;
    const id = p.meta.id;
    const add = (arr) => {
      if (!L.shaped && !L.shapeTool && s.t === 'pen' && this.S.scribbleErase && this.scribbleErase(id, arr, a)) return;
      this.commit(id, arr.concat([s]));
      if (this.renderedCam && this.sameCam(this.renderedCam) && !this.needStatic) this.drawOnStatic(L.pi, s);
      else this.invalidate('static');
      if (this.toolSrc === 'zoom' && this.zoomWin) this.zoomWin.afterStroke(geo(s).bbox);
    };
    const arr = this.ink.get(id);
    if (arr) add(arr);
    else this.ensureInk(id).then((got) => { if (got && this.nb) add(got); });
    // Clear the live layer now, in the same frame as the stroke lands below.
    this.renderWet();
    this.zoomWin?.invalidate();
  }

  // Scribble to erase: a quick zigzag over writing rubs it out.
  scribbleErase(pageId, arr, a) {
    const n = a.length / 3;
    if (n < 14) return false;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, len = 0, turns = 0, last = null;
    const step = Math.max(1, Math.floor(n / 80));
    for (let i = 0; i < n; i++) {
      const x = a[i * 3], y = a[i * 3 + 1];
      x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
    }
    for (let i = step; i < n; i += step) {
      const dx = a[i * 3] - a[(i - step) * 3], dy = a[i * 3 + 1] - a[(i - step) * 3 + 1], l = Math.hypot(dx, dy);
      len += l;
      if (l < 0.8) continue;
      const d = [dx / l, dy / l];
      if (last && d[0] * last[0] + d[1] * last[1] < -0.55) turns++;
      last = d;
    }
    const diag = Math.hypot(x1 - x0, y1 - y0);
    if (turns < 5 || len < 3.2 * diag || diag * this.toolScale() < 24) return false;
    const pad = diag * 0.08;
    const victims = arr.filter((it) => {
      if (!isInk(it)) return false;
      const b = itemBBox(it);
      const ix = Math.max(0, Math.min(b[2], x1 + pad) - Math.max(b[0], x0 - pad));
      const iy = Math.max(0, Math.min(b[3], y1 + pad) - Math.max(b[1], y0 - pad));
      const area = Math.max(1e-3, (b[2] - b[0]) * (b[3] - b[1]));
      return (ix * iy) / area >= 0.5;
    });
    if (!victims.length) return false;
    const gone = new Set(victims.map((v) => v.id));
    this.commit(pageId, arr.filter((it) => !gone.has(it.id)));
    this.invalidate('static');
    this.hooks.toast?.(victims.length === 1 ? 'Erased by scribbling.' : `Erased ${victims.length} strokes by scribbling.`);
    return true;
  }

  drawOnStatic(pi, s) {
    const ctx = this.ctx, p = this.pages[pi], px = this.cv.width / this.vw, z = this.cam.z;
    ctx.save();
    this.pageTransform(ctx, p, px, z);
    ctx.beginPath();
    ctx.rect(0, 0, p.meta.w, p.meta.h);
    ctx.clip();
    drawItem(ctx, s, this.env);
    ctx.restore();
    this.pathPages.add(p.meta.id);
  }

  eraseTo(lx, ly) {
    const E = this.erase;
    const arr = this.ink.get(E.id);
    if (arr) {
      if (!E.before) E.before = arr;
      const o = this.S.eraser, z = this.toolScale();
      const r = Math.max(o.size / 2, 3 / z);
      let next = null;
      for (let i = 0; i < arr.length; i++) {
        const it = arr[i];
        let res;
        if (o.hlOnly && it.t !== 'hl') res = undefined;
        else if (isInk(it)) {
          if (o.mode === 'partial') { const pieces = eraseFromStroke(it, E.lx, E.ly, lx, ly, r); if (pieces) res = pieces; }
          else if (strokeHit(it, E.lx, E.ly, lx, ly, r)) res = [];
        } else if (it.t === 'tape' && (hitItem(it, lx, ly, r) || hitItem(it, (lx + E.lx) / 2, (ly + E.ly) / 2, r))) res = [];
        if (res === undefined) { if (next) next.push(it); } else { if (!next) next = arr.slice(0, i); next.push(...res); }
      }
      if (next) { this.ink.set(E.id, next); this.invalidate('static'); this.zoomWin?.invalidate(); }
    }
    E.lx = lx; E.ly = ly; E.cur = [lx, ly];
  }

  finishErase() {
    const E = this.erase;
    this.erase = null;
    const now = this.ink.get(E.id);
    if (E.before && now && now !== E.before) this.pushUndo({ changes: [{ pageId: E.id, before: E.before, after: now }] });
  }

  // Ask AI: the part of the page the pen circled or highlighted (a tap means
  // the whole visible part). The app turns it into a picture.
  finishCapture(e, cancelled) {
    const C = this.capture;
    this.capture = null;
    const p = C && this.pages[C.pi];
    if (!p || cancelled) return;
    const a = C.pts;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i + 1 < a.length; i += 2) { x0 = Math.min(x0, a[i]); y0 = Math.min(y0, a[i + 1]); x1 = Math.max(x1, a[i]); y1 = Math.max(y1, a[i + 1]); }
    const z = this.toolScale(), whole = (x1 - x0) * z < 16 && (y1 - y0) * z < 16;
    let r;
    if (whole) r = this.visibleRect(C.pi);
    else {
      // A quick highlight over one line still takes in the whole line of writing.
      const pad = 10, padY = Math.max(pad, (30 - (y1 - y0)) / 2 + pad);
      r = [x0 - pad, y0 - padY, x1 + pad, y1 + padY];
    }
    r = [clamp(r[0], 0, p.meta.w), clamp(r[1], 0, p.meta.h), clamp(r[2], 0, p.meta.w), clamp(r[3], 0, p.meta.h)];
    if (r[2] - r[0] < 4 || r[3] - r[1] < 4) return;
    this.flash = { pi: C.pi, r, t: performance.now() };
    const tick = () => { this.invalidate('wet'); if (this.flash && performance.now() - this.flash.t < 900) requestAnimationFrame(tick); else this.flash = null; };
    requestAnimationFrame(tick);
    this.hooks.onCapture?.({ pi: C.pi, rect: r, whole });
  }

  // Swaps the selection for new items in one step (one undo), and selects them.
  replaceSelection(items) {
    const s = this.sel;
    if (!s || !items.length) return;
    this.commitSelTransform();
    const arr = this.ink.get(s.pageId) || [];
    this.sel = null;
    this.commit(s.pageId, arr.filter((st) => !s.ids.has(st.id)).concat(items));
    this.setSelection(s.pi, items);
  }

  finishLasso(e) {
    const La = this.lasso;
    this.lasso = null;
    const p = this.pages[La.pi];
    const arr = this.ink.get(p.meta.id) || [];
    if (La.pts.length < 8 || (e && Math.hypot(e.clientX - La.sx, e.clientY - La.sy) < 8 && La.pts.length < 16)) {
      // A tap with the lasso picks the object under it.
      const [x, y] = [La.pts[0], La.pts[1]];
      const hit = this.itemAt(arr, x, y, 8 / this.toolScale());
      if (hit) this.setSelection(La.pi, [hit]);
      return;
    }
    const pb = polygonBBox(La.pts);
    const items = arr.filter((it) => {
      if (it.lock) return false;
      if (isInk(it)) return strokeInLasso(it, La.pts, pb);
      const [cx, cy] = itemCenter(it);
      return pointInPolygon(cx, cy, La.pts);
    });
    if (items.length) this.setSelection(La.pi, items);
  }

  itemAt(arr, x, y, slop) {
    for (let i = arr.length - 1; i >= 0; i--) {
      const it = arr[i];
      if (it.lock) continue;
      if (isInk(it) ? strokeHit(it, x, y, x, y, slop) : hitItem(it, x, y, slop)) return it;
    }
    return null;
  }

  finishTape() {
    const T = this.tapeDraft;
    this.tapeDraft = null;
    const p = this.pages[T.pi], id = p.meta.id, z = this.toolScale();
    const arr = this.ink.get(id) || [];
    if (Math.hypot(T.x1 - T.x0, T.y1 - T.y0) * z < 8) {
      // A tap: open or close the tape under the pen.
      const hit = [...arr].reverse().find((it) => it.t === 'tape' && hitItem(it, T.x0, T.y0, 4 / z));
      if (hit) this.toggleTape(id, hit);
      return;
    }
    const o = this.S.tape;
    const r2 = (v) => Math.round(v * 100) / 100;
    const tape = { id: newId(), t: 'tape', x0: r2(T.x0), y0: r2(T.y0), x1: r2(T.x1), y1: r2(T.y1), s: o.size, c: o.color };
    this.commit(id, arr.concat([tape]));
    this.invalidate('static');
  }

  toggleTape(pageId, tape) {
    const arr = this.ink.get(pageId) || [];
    const next = arr.map((it) => (it.id === tape.id ? { ...it, open: !it.open } : it));
    this.ink.set(pageId, next);
    this.markDirty(pageId);
    this.invalidate('static');
  }

  setAllTape(open) {
    const p = this.pages[this.current];
    if (!p) return;
    const id = p.meta.id, arr = this.ink.get(id) || [];
    if (!arr.some((it) => it.t === 'tape')) return;
    this.ink.set(id, arr.map((it) => (it.t === 'tape' ? { ...it, open } : it)));
    this.markDirty(id);
    this.invalidate('static');
  }

  // ------------------------------------------------------------- laser pointer

  laserMove(ev) {
    const t = this.laser[this.laser.length - 1];
    if (t && !t.end) t.pts.push([ev.clientX - this.rect.left, ev.clientY - this.rect.top, performance.now()]);
  }
  animateLaser() {
    if (this.laserRaf) return;
    const tick = () => {
      this.laserRaf = 0;
      const now = performance.now();
      this.laser = this.laser.filter((t) => !t.end || now - t.end < 1100);
      this.invalidate('wet');
      if (this.laser.length) this.laserRaf = requestAnimationFrame(tick);
    };
    this.laserRaf = requestAnimationFrame(tick);
  }
  drawLaser(ctx, px) {
    const now = performance.now();
    ctx.setTransform(px, 0, 0, px, 0, 0);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const t of this.laser) {
      const fade = t.end ? clamp(1 - (now - t.end - 350) / 750, 0, 1) : 1;
      if (fade <= 0 || !t.pts.length) continue;
      ctx.save();
      ctx.shadowColor = 'rgba(255,40,60,0.9)';
      ctx.shadowBlur = 12 * px;
      ctx.strokeStyle = `rgba(255,59,72,${0.9 * fade})`;
      ctx.lineWidth = 4;
      ctx.beginPath();
      t.pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      if (t.pts.length === 1) ctx.lineTo(t.pts[0][0] + 0.1, t.pts[0][1]);
      ctx.stroke();
      const [lx, ly] = t.pts[t.pts.length - 1];
      ctx.fillStyle = `rgba(255,255,255,${fade})`;
      ctx.beginPath();
      ctx.arc(lx, ly, 2.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  // ------------------------------------------------------------- text boxes

  textAt(pi, lx, ly) {
    const p = this.pages[pi], id = p.meta.id;
    const arr = this.ink.get(id) || [];
    const hit = [...arr].reverse().find((it) => it.t === 'text' && !it.lock && hitItem(it, lx, ly, 4));
    if (hit) { this.startTextEdit(pi, hit, false); return; }
    const o = this.S.text;
    const w = clamp(p.meta.w - lx - 16, 80, 360);
    const it = { id: newId(), t: 'text', x: +lx.toFixed(2), y: +(ly - o.size * 0.9).toFixed(2), w, h: o.size * 1.32, text: '', font: o.font, fs: o.size, c: o.color };
    if (o.bold) it.b = true;
    this.startTextEdit(pi, it, true);
  }

  addSticky(color) {
    const pi = this.current, p = this.pages[pi];
    if (!p) return;
    const v = this.visibleRect(pi);
    const w = 170;
    const it = {
      id: newId(), t: 'text', x: +((v[0] + v[2]) / 2 - w / 2).toFixed(2), y: +((v[1] + v[3]) / 2 - w / 2).toFixed(2),
      w, h: w, minH: w, text: '', font: 'hand', fs: 16, c: '#2b2b30', bg: color,
    };
    this.startTextEdit(pi, it, true);
  }

  startTextEdit(pi, item, isNew) {
    this.finishTextEdit();
    this.clearSelection(true);
    const ta = document.createElement('textarea');
    ta.className = 'text-edit';
    ta.value = item.text || '';
    ta.setAttribute('autocapitalize', 'sentences');
    ta.spellcheck = true;
    this.els.overlay.append(ta);
    this.textEdit = { pi, pageId: this.pages[pi].meta.id, item, isNew, ta };
    this.placeTextEdit();
    ta.addEventListener('input', (ev) => { this.hooks.onTextInput?.(ta, ev); this.placeTextEdit(); });
    ta.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape' || (ev.key === 'Enter' && (ev.metaKey || ev.ctrlKey))) { ev.preventDefault(); this.finishTextEdit(); }
    });
    ta.addEventListener('blur', () => setTimeout(() => { if (this.textEdit && this.textEdit.ta === ta && document.activeElement !== ta) this.finishTextEdit(); }, 150));
    this.invalidate('static');
    try { ta.focus({ preventScroll: true }); } catch (err) { ta.focus(); }
    this.hooks.onState?.();
  }

  placeTextEdit() {
    const T = this.textEdit;
    if (!T) return;
    const it = T.item, ta = T.ta, z = this.cam.z;
    const [sx, sy] = this.toScreen(T.pi, it.x, it.y);
    const pad = it.bg ? PAD * z : 0;
    Object.assign(ta.style, {
      width: it.w * z + 'px',
      font: `${it.b ? 700 : 400} ${it.fs * z}px ${FONTS[it.font] || FONTS.sans}`,
      lineHeight: String(1.32),
      color: it.c,
      padding: pad + 'px',
      background: it.bg || 'rgba(255,255,255,0.5)',
      transform: `translate(${sx}px, ${sy}px)${it.rot ? ` rotate(${it.rot}rad)` : ''}`,
    });
    ta.style.height = 'auto';
    ta.style.height = Math.max(ta.scrollHeight, (it.minH || 0) * z, it.fs * 1.32 * z + pad * 2) + 'px';
  }

  finishTextEdit() {
    const T = this.textEdit;
    if (!T) return;
    this.textEdit = null;
    const text = T.ta.value.replace(/\s+$/, '');
    T.ta.remove();
    const arr = this.ink.get(T.pageId) || [];
    if (!text.trim()) {
      if (!T.isNew) this.commit(T.pageId, arr.filter((x) => x.id !== T.item.id));
    } else if (text !== T.item.text || T.isNew) {
      const it = withLayout({ ...T.item, text });
      this.commit(T.pageId, T.isNew ? arr.concat([it]) : arr.map((x) => (x.id === it.id ? it : x)));
    }
    this.invalidate('static');
    this.hooks.onState?.();
  }

  get editingText() { return !!this.textEdit; }

  // ------------------------------------------------------------- ruler

  setRuler(on) {
    const el = this.els.ruler;
    if (!el) return;
    if (!on) { this.ruler = null; el.hidden = true; return; }
    const len = Math.min(this.vw * 0.86, 760);
    this.ruler = { x: this.vw / 2, y: this.insets.top + (this.vh - this.insets.top - this.insets.bottom) * 0.5, a: 0, len, w: 78 };
    el.hidden = false;
    this.renderRuler();
  }
  get rulerOn() { return !!this.ruler; }

  renderRuler() {
    const r = this.ruler, el = this.els.ruler;
    if (!r || !el) return;
    el.style.width = r.len + 'px';
    el.style.height = r.w + 'px';
    el.style.transform = `translate(${r.x - r.len / 2}px, ${r.y - r.w / 2}px) rotate(${r.a}rad)`;
    const deg = Math.round((((r.a * 180) / Math.PI) % 360 + 360) % 360);
    const label = el.querySelector('.ruler-angle');
    if (label) label.textContent = (deg > 180 ? deg - 360 : deg) + '°';
    const c = el.querySelector('canvas');
    if (!c) return;
    const px = Math.min(window.devicePixelRatio || 1, 3), z = this.cam.z;
    const W = Math.round(r.len * px), H = Math.round(r.w * px);
    if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
    const g = c.getContext('2d');
    g.setTransform(px, 0, 0, px, 0, 0);
    g.clearRect(0, 0, r.len, r.w);
    const mm = (CM / 10) * z; // screen pixels per millimetre
    const every = mm < 2.2 ? 5 : 1;
    g.strokeStyle = 'rgba(20,24,40,0.75)';
    g.fillStyle = 'rgba(20,24,40,0.8)';
    g.lineWidth = 1;
    g.font = '600 10px -apple-system, system-ui, sans-serif';
    g.textAlign = 'center';
    g.beginPath();
    for (let i = 0, x = 10; x < r.len - 6; i += every, x = 10 + i * mm) {
      const long = i % 10 === 0, mid = i % 5 === 0;
      const h = long ? 16 : mid ? 11 : 6;
      g.moveTo(x + 0.5, 0); g.lineTo(x + 0.5, h);
      g.moveTo(x + 0.5, r.w); g.lineTo(x + 0.5, r.w - h);
      if (long && mm * 10 > 22) g.fillText(String(i / 10), x + 0.5, 28);
    }
    g.stroke();
  }

  rulerLocal(sx, sy) {
    const r = this.ruler;
    const dx = sx - r.x, dy = sy - r.y, c = Math.cos(-r.a), s = Math.sin(-r.a);
    return [dx * c - dy * s, dx * s + dy * c];
  }
  rulerHit(e) {
    if (!this.ruler) return false;
    const [u, v] = this.rulerLocal(e.clientX - this.rect.left, e.clientY - this.rect.top);
    return Math.abs(u) <= this.ruler.len / 2 && Math.abs(v) <= this.ruler.w / 2;
  }
  // A pen near the ruler's edge draws a straight line along it.
  rulerSnap(pi, cx, cy, size) {
    const r = this.ruler;
    if (!r) return null;
    const sx = cx - this.rect.left, sy = cy - this.rect.top;
    const [u, v] = this.rulerLocal(sx, sy);
    if (Math.abs(u) > r.len / 2 + 24 || Math.abs(v) > r.w / 2 + 30) return null;
    const side = v < 0 ? -1 : 1;
    const off = side * (r.w / 2 + (size / 2) * this.cam.z + 1);
    const c = Math.cos(r.a), s = Math.sin(r.a);
    const toPage = (lu) => {
      const X = r.x + lu * c - off * s, Y = r.y + lu * s + off * c;
      const p = this.pages[pi];
      return [X / this.cam.z + this.cam.x - p.x, Y / this.cam.z + this.cam.y - p.y];
    };
    const A = toPage(0), B = toPage(100);
    const len = Math.hypot(B[0] - A[0], B[1] - A[1]) || 1;
    return { ax: A[0], ay: A[1], ux: (B[0] - A[0]) / len, uy: (B[1] - A[1]) / len };
  }
  project(sn, x, y) {
    const t = (x - sn.ax) * sn.ux + (y - sn.ay) * sn.uy;
    return [sn.ax + sn.ux * t, sn.ay + sn.uy * t];
  }

  // ------------------------------------------------------------- selection

  setSelection(pi, items) {
    const p = this.pages[pi];
    this.sel = { pi, pageId: p.meta.id, ids: new Set(items.map((s) => s.id)), items, bbox: itemsBBox(items), k: 1, a: 0, dx: 0, dy: 0 };
    this.invalidate('static');
    this.invalidate('wet');
    this.updateSelUI();
    this.hooks.onState?.();
  }

  clearSelection(silent) {
    if (!this.sel) return;
    this.commitSelTransform();
    this.sel = null;
    this.drag = null;
    this.updateSelUI();
    this.invalidate('static');
    this.invalidate('wet');
    if (!silent) this.hooks.onState?.();
  }

  selTransform() {
    const s = this.sel, b = s.bbox;
    return makeTransform(s.k, s.a, (b[0] + b[2]) / 2, (b[1] + b[3]) / 2, s.dx, s.dy);
  }

  // Handles in page coordinates: centre, scale handle, rotate handle.
  selHandles() {
    const s = this.sel, b = s.bbox, T = this.selTransform(), z = this.cam.z, pad = 12 / z;
    const cx = (b[0] + b[2]) / 2, cy = (b[1] + b[3]) / 2;
    const top = b[1] - pad - 30 / (z * s.k);
    return {
      center: T.f(cx, cy),
      scale: T.f(b[2] + pad / s.k, b[3] + pad / s.k),
      rotate: T.f(cx, top),
    };
  }

  selHit(w) {
    const s = this.sel;
    if (!s) return null;
    const p = this.pages[s.pi], z = this.cam.z;
    const x = w.x - p.x, y = w.y - p.y;
    const H = this.selHandles();
    if (Math.hypot(x - H.rotate[0], y - H.rotate[1]) * z < 26) return 'rotate';
    if (Math.hypot(x - H.scale[0], y - H.scale[1]) * z < 28) return 'scale';
    // Back to the untransformed frame.
    const b = s.bbox, cx = (b[0] + b[2]) / 2, cy = (b[1] + b[3]) / 2;
    const ux = x - cx - s.dx, uy = y - cy - s.dy, c = Math.cos(-s.a), sn = Math.sin(-s.a);
    const lx = cx + (ux * c - uy * sn) / s.k, ly = cy + (ux * sn + uy * c) / s.k;
    const pad = 12 / (z * s.k);
    if (lx >= b[0] - pad && lx <= b[2] + pad && ly >= b[1] - pad && ly <= b[3] + pad) return 'move';
    return null;
  }

  startDrag(mode, w) {
    const s = this.sel, p = this.pages[s.pi];
    const H = this.selHandles();
    this.drag = { mode, x: w.x - p.x, y: w.y - p.y, k: s.k, a: s.a, dx: s.dx, dy: s.dy, c: H.center };
    this.updateSelUI();
  }

  dragMove(w) {
    const d = this.drag, s = this.sel, p = this.pages[s.pi];
    const x = w.x - p.x, y = w.y - p.y;
    if (d.mode === 'move') {
      s.dx = d.dx + (x - d.x);
      s.dy = d.dy + (y - d.y);
    } else if (d.mode === 'scale') {
      const d0 = Math.hypot(d.x - d.c[0], d.y - d.c[1]) || 1;
      s.k = clamp((d.k * Math.hypot(x - d.c[0], y - d.c[1])) / d0, 0.05, 20);
    } else {
      let a = d.a + Math.atan2(y - d.c[1], x - d.c[0]) - Math.atan2(d.y - d.c[1], d.x - d.c[0]);
      const step = Math.PI / 12, sn = Math.round(a / step) * step;
      if (Math.abs(sn - a) < 0.05) a = sn;
      s.a = a;
    }
    this.invalidate('wet');
    this.updateSelUI();
  }

  endDrag() {
    this.drag = null;
    this.commitSelTransform();
    this.updateSelUI();
    this.invalidate('wet');
  }

  commitSelTransform() {
    const s = this.sel;
    if (!s || (s.k === 1 && !s.a && !s.dx && !s.dy)) return;
    const T = this.selTransform();
    const map = new Map();
    s.items = s.items.map((it) => { const n = transformItem(it, T); map.set(it.id, n); return n; });
    const arr = this.ink.get(s.pageId) || [];
    this.commit(s.pageId, arr.map((it) => map.get(it.id) || it));
    s.bbox = itemsBBox(s.items);
    s.k = 1; s.a = 0; s.dx = 0; s.dy = 0;
  }

  get hasSelection() { return !!this.sel; }
  get selectionItems() { if (!this.sel) return []; this.commitSelTransform(); return this.sel.items; }

  deleteSelection() {
    const s = this.sel;
    if (!s) return;
    this.commitSelTransform();
    const arr = this.ink.get(s.pageId) || [];
    this.sel = null;
    this.commit(s.pageId, arr.filter((st) => !s.ids.has(st.id)));
    this.afterSelChange();
  }

  cutSelection() {
    this.copySelection();
    this.deleteSelection();
  }

  duplicateSelection() {
    const s = this.sel;
    if (!s) return;
    this.commitSelTransform();
    const T = makeTransform(1, 0, 0, 0, 16, 16);
    const copies = s.items.map((st) => transformItem(st, T, { id: newId() }));
    const arr = this.ink.get(s.pageId) || [];
    this.commit(s.pageId, arr.concat(copies));
    this.setSelection(s.pi, copies);
  }

  recolorSelection(color) {
    const s = this.sel;
    if (!s) return;
    this.commitSelTransform();
    const map = new Map();
    s.items = s.items.map((st) => {
      const n = st.t === 'img' || st.t === 'link' ? st : { ...st, c: color };
      map.set(st.id, n);
      return n;
    });
    const arr = this.ink.get(s.pageId) || [];
    this.commit(s.pageId, arr.map((st) => map.get(st.id) || st));
    this.invalidate('wet');
  }

  // Bring the selection to the front (top) or send it to the back.
  restackSelection(front) {
    const s = this.sel;
    if (!s) return;
    this.commitSelTransform();
    const arr = this.ink.get(s.pageId) || [];
    const picked = arr.filter((it) => s.ids.has(it.id)), rest = arr.filter((it) => !s.ids.has(it.id));
    this.commit(s.pageId, front ? rest.concat(picked) : picked.concat(rest));
    this.invalidate('static');
  }

  lockSelection() {
    const s = this.sel;
    if (!s) return;
    this.commitSelTransform();
    const arr = this.ink.get(s.pageId) || [];
    this.commit(s.pageId, arr.map((it) => (s.ids.has(it.id) ? { ...it, lock: true } : it)));
    this.sel = null;
    this.afterSelChange();
    this.hooks.toast?.('Locked. Lasso tools now leave it alone. To unlock, use More › Unlock objects on this page.');
  }

  unlockPage(i) {
    const m = this.nb.pages[i];
    if (!m) return 0;
    const arr = this.ink.get(m.id) || [];
    const n = arr.filter((it) => it.lock).length;
    if (n) this.commit(m.id, arr.map((it) => { if (!it.lock) return it; const c = { ...it }; delete c.lock; return c; }));
    return n;
  }

  // Moves the selection onto another page (same place, kept inside the page).
  moveSelectionToPage(target) {
    const s = this.sel;
    if (!s || target === s.pi || !this.pages[target]) return;
    this.commitSelTransform();
    const from = s.pageId, to = this.pages[target].meta;
    const arrFrom = this.ink.get(from) || [];
    const go = (arrTo) => {
      const b = itemsBBox(s.items);
      let dx = 0, dy = 0;
      if (b[2] > to.w - 8) dx = to.w - 8 - b[2];
      if (b[0] + dx < 8) dx = 8 - b[0];
      if (b[3] > to.h - 8) dy = to.h - 8 - b[3];
      if (b[1] + dy < 8) dy = 8 - b[1];
      const T = makeTransform(1, 0, 0, 0, dx, dy);
      const moved = s.items.map((it) => transformItem(it, T));
      const nextFrom = arrFrom.filter((it) => !s.ids.has(it.id)), nextTo = arrTo.concat(moved);
      this.sel = null;
      this.ink.set(from, nextFrom);
      this.ink.set(to.id, nextTo);
      this.pushUndo({ changes: [{ pageId: from, before: arrFrom, after: nextFrom }, { pageId: to.id, before: arrTo, after: nextTo }] });
      this.afterSelChange();
      this.scrollToPage(target, true);
      setTimeout(() => this.setSelection(target, moved), 320);
    };
    const arrTo = this.ink.get(to.id);
    if (arrTo) go(arrTo); else this.ensureInk(to.id).then((a) => a && go(a));
  }

  afterSelChange() {
    this.updateSelUI();
    this.invalidate('static');
    this.invalidate('wet');
    this.hooks.onState?.();
  }

  copySelection() {
    if (!this.sel) return;
    this.commitSelTransform();
    this.clipboard = { items: this.sel.items, from: this.sel.pageId };
    this.hooks.onState?.();
  }

  get canPaste() { return !!this.clipboard; }

  // Places items (pasted, a sticker, a picture) in the middle of the visible part
  // of the current page, scaled to fit, and selects them.
  placeItems(items, from, opts = {}) {
    if (!this.nb || !items.length) return;
    const pi = this.current, p = this.pages[pi], id = p.meta.id;
    const v = this.visibleRect(pi);
    const b = itemsBBox(items);
    const bw = b[2] - b[0], bh = b[3] - b[1];
    const k = opts.fit ? Math.min(1, ((v[2] - v[0]) * 0.6) / (bw || 1), ((v[3] - v[1]) * 0.6) / (bh || 1)) : 1;
    let dx = (v[0] + v[2]) / 2 - (b[0] + b[2]) / 2, dy = (v[1] + v[3]) / 2 - (b[1] + b[3]) / 2;
    if (from === id && Math.abs(dx) < 4 && Math.abs(dy) < 4) { dx = 16; dy = 16; }
    const T = makeTransform(k, 0, (b[0] + b[2]) / 2, (b[1] + b[3]) / 2, dx, dy);
    const copies = items.map((st) => transformItem(st, T, { id: newId() }));
    const go = (arr) => {
      this.clearSelection(true);
      this.commit(id, arr.concat(copies));
      this.setSelection(pi, copies);
    };
    const arr = this.ink.get(id);
    if (arr) go(arr); else this.ensureInk(id).then((a) => a && go(a));
  }

  paste() {
    const cb = this.clipboard;
    if (cb) this.placeItems(cb.items, cb.from);
  }

  insertImage(fileId, w, h) {
    const it = { id: newId(), t: 'img', x: 0, y: 0, w, h, src: fileId };
    this.placeItems([it], null, { fit: true });
  }

  // Turns the selection into a link to a web address or a page.
  linkSelection(target) {
    const s = this.sel;
    if (!s) return;
    this.commitSelTransform();
    const b = s.bbox, pad = 3;
    const link = { id: newId(), t: 'link', x: b[0] - pad, y: b[1] - pad, w: b[2] - b[0] + pad * 2, h: b[3] - b[1] + pad * 2, ...target };
    const arr = this.ink.get(s.pageId) || [];
    this.sel = null;
    this.commit(s.pageId, arr.concat([link]));
    this.afterSelChange();
  }

  updateSelUI() {
    const box = this.els.selBox, bar = this.els.selBar;
    if (!this.sel || !this.nb) { box.hidden = true; bar.hidden = true; return; }
    const s = this.sel, b = s.bbox, z = this.cam.z, pad = 12;
    const T = this.selTransform();
    const [cx, cy] = T.f((b[0] + b[2]) / 2, (b[1] + b[3]) / 2);
    const [sx, sy] = this.toScreen(s.pi, cx, cy);
    const w = (b[2] - b[0]) * s.k * z + pad * 2, h = (b[3] - b[1]) * s.k * z + pad * 2;
    box.style.width = w + 'px';
    box.style.height = h + 'px';
    box.style.transform = `translate(${sx - w / 2}px, ${sy - h / 2}px) rotate(${s.a}rad)`;
    box.hidden = false;
    bar.hidden = !!this.drag;
    if (!bar.hidden) {
      const ext = Math.abs(Math.cos(s.a)) * h / 2 + Math.abs(Math.sin(s.a)) * w / 2;
      const bw = bar.offsetWidth || 300, bh = bar.offsetHeight || 48;
      const bx = clamp(sx - bw / 2, 8, this.vw - bw - 8);
      const top = this.insets.top + 8, bottom = this.vh - this.insets.bottom - 8;
      let by = sy - ext - bh - 44;
      if (by < top) by = sy + ext + 14;
      if (by + bh > bottom) by = clamp(sy - bh / 2, top, Math.max(top, bottom - bh));
      bar.style.transform = `translate(${bx}px, ${by}px)`;
    }
  }

  // Draws the selection on a white picture (for stickers and flashcards).
  selectionPicture(scale = 3) {
    const items = this.selectionItems;
    if (!items.length) return null;
    const b = itemsBBox(items), pad = 6;
    const w = Math.max(1, Math.ceil((b[2] - b[0] + pad * 2) * scale)), h = Math.max(1, Math.ceil((b[3] - b[1] + pad * 2) * scale));
    const c = document.createElement('canvas');
    c.width = Math.min(w, 2400); c.height = Math.min(h, 2400);
    const k = Math.min(scale, 2400 / ((b[2] - b[0] + pad * 2) || 1), 2400 / ((b[3] - b[1] + pad * 2) || 1));
    const g = c.getContext('2d');
    g.fillStyle = '#fff';
    g.fillRect(0, 0, c.width, c.height);
    g.setTransform(k, 0, 0, k, (pad - b[0]) * k, (pad - b[1]) * k);
    drawItems(g, items, null, null, { ...this.env, noLinks: true });
    return c;
  }

  // ------------------------------------------------------------- finger gestures

  touchDown(e, fromPen) {
    const now = performance.now();
    // Palm rejection: while the pen writes, and just after, touches are ignored.
    if (!fromPen && ((this.penId != null && !this.penIsTouch) || now - this.penUpAt < PALM_MS ||
        (e.width > 90 && e.height > 90))) {
      this.ignored.add(e.pointerId);
      return;
    }
    if (this.penId != null && this.penIsTouch) {
      // The finger that was drawing becomes half of a pinch.
      const id = this.penId, L = this.live || {};
      this.cancelTool();
      const p = L.pi != null ? this.pages[L.pi] : null;
      if (p) {
        const sx = (p.x + L.rx - this.cam.x) * this.cam.z + this.rect.left;
        const sy = (p.y + L.ry - this.cam.y) * this.cam.z + this.rect.top;
        this.touches.set(id, { x: sx, y: sy, x0: sx, y0: sy });
      }
    }
    this.stopMomentum();
    try { this.vp.setPointerCapture(e.pointerId); } catch (err) { /* synthetic pointer */ }
    // Fingers on the ruler move and turn it.
    if (this.ruler && (this.rulerGesture || (this.touches.size === 0 && !this.gesture && this.rulerHit(e)))) {
      if (!this.rulerGesture) this.rulerGesture = { pts: new Map(), rawA: null };
      this.rulerGesture.pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      this.rulerGesture.ref = this.rulerStats();
      return;
    }
    // A finger on the zoom window's box moves the box.
    if (this.zoomWin && this.zoomWin.visible && this.touches.size === 0 && !this.gesture && !this.boxDrag) {
      const w = this.toWorld(e);
      if (this.zoomWin.boxHit(w)) { this.boxDrag = { id: e.pointerId, x: w.x, y: w.y }; return; }
    }
    this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY });
    if (!this.gesture) this.gesture = { t0: now, cam0: { ...this.cam }, max: 0, moved: false, samples: [], ref: null };
    this.gesture.max = Math.max(this.gesture.max, this.touches.size);
    this.gesture.ref = this.touchStats();
  }

  touchStats(map = this.touches) {
    const pts = [...map.values()];
    let cx = 0, cy = 0;
    for (const t of pts) { cx += t.x; cy += t.y; }
    cx /= pts.length || 1; cy /= pts.length || 1;
    const d = pts.length >= 2 ? Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) : 0;
    const a = pts.length >= 2 ? Math.atan2(pts[1].y - pts[0].y, pts[1].x - pts[0].x) : 0;
    return { cx, cy, d, a, n: pts.length };
  }
  rulerStats() { return this.touchStats(this.rulerGesture.pts); }

  touchMove(e) {
    if (this.rulerGesture && this.rulerGesture.pts.has(e.pointerId)) {
      const G = this.rulerGesture, t = G.pts.get(e.pointerId);
      t.x = e.clientX; t.y = e.clientY;
      const s = this.rulerStats(), r = G.ref;
      if (s.n === r.n) {
        this.ruler.x += s.cx - r.cx;
        this.ruler.y += s.cy - r.cy;
        if (s.n >= 2) {
          // Turn by the change in angle between the two fingers; snap the
          // total (not each step) to multiples of 45 degrees when close.
          let da = s.a - r.a;
          if (da > Math.PI) da -= Math.PI * 2; else if (da < -Math.PI) da += Math.PI * 2;
          if (G.rawA == null) G.rawA = this.ruler.a;
          G.rawA += da;
          const step = Math.PI / 4, sn = Math.round(G.rawA / step) * step;
          this.ruler.a = Math.abs(sn - G.rawA) < 0.035 ? sn : G.rawA;
        }
        this.renderRuler();
      }
      G.ref = s;
      return;
    }
    if (this.boxDrag && this.boxDrag.id === e.pointerId) {
      const w = this.toWorld(e);
      this.zoomWin.moveBox(w.x - this.boxDrag.x, w.y - this.boxDrag.y);
      this.boxDrag.x = w.x; this.boxDrag.y = w.y;
      return;
    }
    const t = this.touches.get(e.pointerId);
    if (!t) return;
    t.x = e.clientX; t.y = e.clientY;
    const g = this.gesture;
    if (!g) return;
    if (!g.moved) {
      for (const q of this.touches.values()) {
        if (Math.hypot(q.x - q.x0, q.y - q.y0) > SLOP) { g.moved = true; break; }
      }
      if (!g.moved) return;
      g.ref = this.touchStats();
      return;
    }
    const s = this.touchStats(), r = g.ref;
    if (!r || s.n !== r.n) { g.ref = s; return; }
    const c = this.cam, L = this.rect.left, T = this.rect.top;
    const wx = (r.cx - L) / c.z + c.x, wy = (r.cy - T) / c.z + c.y;
    if (s.n >= 2 && r.d > 10 && s.d > 10) c.z = clamp(c.z * (s.d / r.d), this.minZ, this.maxZ);
    c.x = wx - (s.cx - L) / c.z;
    c.y = wy - (s.cy - T) / c.z;
    this.clampCam();
    g.ref = s;
    g.samples.push({ t: performance.now(), x: s.cx, y: s.cy, n: s.n });
    if (g.samples.length > 10) g.samples.shift();
    this.cameraChanged();
  }

  touchUp(e, cancelled) {
    if (this.rulerGesture && this.rulerGesture.pts.delete(e.pointerId)) {
      if (!this.rulerGesture.pts.size) this.rulerGesture = null;
      else { this.rulerGesture.ref = this.rulerStats(); this.rulerGesture.rawA = null; }
      return;
    }
    if (this.boxDrag && this.boxDrag.id === e.pointerId) { this.boxDrag = null; return; }
    if (!this.touches.has(e.pointerId)) return;
    this.touches.delete(e.pointerId);
    const g = this.gesture;
    if (this.touches.size) { if (g) g.ref = this.touchStats(); return; }
    this.gesture = null;
    if (!g) return;
    const now = performance.now();
    if (!g.moved) {
      if (!cancelled && now - g.t0 < 450) {
        if (g.max === 2 && this.S.tapUndo && !this.readOnly) this.undo();
        else if (g.max === 3 && this.S.tapUndo && !this.readOnly) this.redo();
        else if (g.max === 1) this.tap(e);
      }
      return;
    }
    const fit = this.cam.z <= this.fitZ * 1.08;
    if (g.max === 1 && !cancelled) {
      const sm = g.samples.filter((q) => now - q.t < 120);
      let vx = 0, vy = 0;
      if (sm.length >= 2 && now - sm[sm.length - 1].t < 60) {
        const a = sm[0], b = sm[sm.length - 1], dt = Math.max(8, b.t - a.t);
        vx = (b.x - a.x) / dt; vy = (b.y - a.y) / dt;
      }
      // Side by side at full-page size: turn to the next or previous page.
      if (this.axis === 'x' && fit) { this.snapToPage(vx); return; }
      if (vx || vy) { this.glide(vx, vy); return; }
    }
    if (g.max >= 2) {
      const ratio = this.cam.z / this.fitZ;
      if (Math.abs(ratio - 1) < 0.07) {
        this.zoomTo(this.fitZ, this.vw / 2, this.vh / 2, true);
        return;
      }
      if (this.axis === 'x' && fit) { this.snapToPage(0); return; }
    }
    this.cameraChanged();
  }

  tap(e) {
    const w = this.toWorld(e);
    if (this.inAddTile(w)) { if (!this.readOnly) this.addPage(this.pages.length - 1); return; }
    const pi = this.pageAt(w.x, w.y, 0);
    if (pi >= 0) {
      const p = this.pages[pi], lx = w.x - p.x, ly = w.y - p.y, id = p.meta.id, z = this.cam.z;
      const arr = this.ink.get(id) || [];
      if (this.playback) {
        const st = [...arr].reverse().find((it) => isInk(it) && it.ta && it.ta[0] === this.playback.id && strokeHit(it, lx, ly, lx, ly, 10 / z));
        if (st) { this.hooks.onSeek?.(st.ta[1]); return; }
      }
      const tape = [...arr].reverse().find((it) => it.t === 'tape' && hitItem(it, lx, ly, 4 / z));
      if (tape) { this.toggleTape(id, tape); return; }
      const link = [...arr].reverse().find((it) => it.t === 'link' && hitItem(it, lx, ly, 2 / z));
      if (link) { this.followLink(link); return; }
      const pl = this.pdfLinks.get(id);
      if (pl && pl.list) {
        const hit = pl.list.find((l) => lx >= l.x && lx <= l.x + l.w && ly >= l.y && ly <= l.y + l.h);
        if (hit) { this.followPdfLink(p.meta, hit); return; }
      }
      if (this.S.tool === 'text' && !this.readOnly && !this.sel) { this.textAt(pi, lx, ly); return; }
    }
    if (this.sel && !this.selHit(w)) this.clearSelection();
  }

  followLink(link) {
    if (link.page) {
      const i = this.indexOf(link.page);
      if (i >= 0) this.scrollToPage(i, true);
      else this.hooks.toast?.('That page is no longer in this notebook.');
    } else if (link.url) {
      this.hooks.onOpenUrl?.(link.url);
    }
  }

  // The pen came down while fingers were on the screen: those were a palm.
  cancelGesture(restore) {
    const g = this.gesture;
    for (const id of this.touches.keys()) this.ignored.add(id);
    this.touches.clear();
    this.gesture = null;
    if (restore && g && g.moved && performance.now() - g.t0 < 800) {
      this.cam = { ...g.cam0 };
      this.clampCam();
      this.cameraChanged();
    }
  }

  onWheel(e) {
    if (!this.nb) return;
    e.preventDefault();
    this.stopMomentum();
    this.rect = this.vp.getBoundingClientRect();
    let dx = e.deltaX, dy = e.deltaY;
    if (e.deltaMode === 1) { dx *= 16; dy *= 16; } else if (e.deltaMode === 2) { dx *= this.vw; dy *= this.vh; }
    const c = this.cam;
    if (e.ctrlKey || e.metaKey) {
      const sx = e.clientX - this.rect.left, sy = e.clientY - this.rect.top;
      this.zoomTo(c.z * Math.exp(-dy * 0.01), sx, sy, false);
      return;
    }
    if (e.shiftKey && !dx) { dx = dy; dy = 0; }
    if (this.axis === 'x' && !dx && c.z <= this.fitZ * 1.08) { dx = dy; dy = 0; }
    c.x += dx / c.z;
    c.y += dy / c.z;
    this.clampCam();
    this.cameraChanged();
  }

  // ------------------------------------------------------------- camera

  resize(force) {
    const r = this.vp.getBoundingClientRect();
    this.rect = r;
    const vw = r.width, vh = r.height;
    if (!vw || !vh) return;
    const px = Math.min(window.devicePixelRatio || 1, 3);
    const bw = Math.round(vw * px), bh = Math.round(vh * px);
    if (!force && bw === this.cv.width && bh === this.cv.height && vw === this.vw && vh === this.vh) return;
    const had = this.vw > 0 && this.nb;
    const rel = this.cam.z / this.fitZ;
    const ax = this.cam.x + this.vw / 2 / this.cam.z, ay = this.cam.y;
    this.vw = vw; this.vh = vh;
    for (const c of [this.cv, this.wv]) { c.width = bw; c.height = bh; }
    this.computeFit();
    if (had) {
      this.cam.z = clamp(rel * this.fitZ, this.minZ, this.maxZ);
      this.cam.x = ax - vw / 2 / this.cam.z;
      this.cam.y = ay;
    }
    this.clampCam();
    this.renderedCam = null;
    if (this.ruler) { this.ruler.x = clamp(this.ruler.x, 40, vw - 40); this.ruler.y = clamp(this.ruler.y, 40, vh - 40); this.renderRuler(); }
    this.zoomWin?.resize();
    this.invalidate('static');
    this.invalidate('wet');
    this.updateSelUI();
    this.placeTextEdit();
  }

  computeFit() {
    const side = this.vw >= 900 ? 28 : 14;
    const band = this.vh - this.insets.top - this.insets.bottom;
    const fitW = (this.vw - side * 2) / (this.maxW || 595);
    const fitH = (band - 32) / (this.maxH || 842);
    if (this.isBoard) {
      this.fitZ = Math.max(0.02, Math.min(fitW, fitH));
      this.minZ = this.fitZ * 0.6;
      this.maxZ = this.fitZ * 14;
      return;
    }
    this.fitZ = Math.max(0.05, this.axis === 'x' ? Math.min(fitW, fitH) : fitW);
    this.minZ = this.fitZ * (this.axis === 'x' ? 0.5 : 0.28);
    this.maxZ = this.fitZ * 6;
  }

  clampCam() {
    const c = this.cam, z = c.z;
    const vwW = this.vw / z, vhW = this.vh / z, m = 14 / z;
    if (this.axis === 'x') {
      // The first and last pages can sit in the middle of the screen.
      const first = this.pages[0], last = this.pages[this.pages.length - 1];
      const minX = Math.min(-16 / z, first ? first.x + first.meta.w / 2 - vwW / 2 : 0);
      const maxX = Math.max(this.total + 24 / z - vwW, last ? last.x + last.meta.w / 2 - vwW / 2 : 0);
      c.x = maxX < minX ? minX : clamp(c.x, minX, maxX);
      const H = this.maxH, { top, bottom } = this.insets;
      if (H * z <= this.vh - top - bottom - 20) c.y = this.midY(z);
      else c.y = clamp(c.y, -H / 2 - m - top / z, H / 2 + m + bottom / z - vhW);
      return;
    }
    const W = this.maxW;
    if (W * z <= this.vw - 20) c.x = -vwW / 2;
    else c.x = clamp(c.x, -W / 2 - m, W / 2 + m - vwW);
    const minY = -(16 + this.insets.top) / z, maxY = this.total + (24 + this.insets.bottom) / z - vhW;
    c.y = maxY < minY ? minY : clamp(c.y, minY, maxY);
  }

  // The camera y that puts the middle of the pages (y = 0) in the middle of
  // the part of the screen between the bars.
  midY(z) { return -(this.vh / 2 + (this.insets.top - this.insets.bottom) / 2) / z; }

  // Room taken by the floating bars at the top and bottom, in screen pixels.
  // Pages scroll under them but start and end clear of them.
  setInsets(top, bottom) {
    top = Math.max(0, Math.round(top)); bottom = Math.max(0, Math.round(bottom));
    const old = this.insets;
    if (top === old.top && bottom === old.bottom) return;
    this.insets = { top, bottom };
    if (!this.vw || !this.nb) return;
    const rel = this.cam.z / this.fitZ;
    this.computeFit();
    this.cam.z = clamp(rel * this.fitZ, this.minZ, this.maxZ);
    if (this.axis === 'y') this.cam.y -= (top - old.top) / this.cam.z;
    this.clampCam();
    this.cameraChanged();
    this.updateSelUI();
  }

  sameCam(a) {
    const c = this.cam;
    return a.x === c.x && a.y === c.y && a.z === c.z;
  }

  zoomTo(z, sx, sy, animate) {
    const c = this.cam;
    z = clamp(z, this.minZ, this.maxZ);
    const wx = sx / c.z + c.x, wy = sy / c.z + c.y;
    const target = { z, x: wx - sx / z, y: wy - sy / z };
    if (!animate) {
      Object.assign(c, target);
      this.clampCam();
      this.cameraChanged();
      return;
    }
    this.animateTo(target);
  }

  pageTarget(i, z = this.cam.z) {
    const p = this.pages[i];
    if (this.axis === 'x') return { z, x: p.x + p.meta.w / 2 - this.vw / 2 / z, y: this.cam.y };
    return { z, x: this.cam.x, y: p.y - (14 + this.insets.top) / z };
  }

  scrollToPage(i, animate) {
    if (!this.pages[i]) return;
    const target = this.pageTarget(i);
    if (animate) this.animateTo(target);
    else { Object.assign(this.cam, target); this.clampCam(); this.cameraChanged(); }
  }

  goToPage(i) { this.scrollToPage(i, false); }

  // Side by side: settle on a page after a swipe (vx in pixels per ms).
  snapToPage(vx) {
    const mid = this.cam.x + this.vw / 2 / this.cam.z;
    let best = 0, bd = Infinity;
    this.pages.forEach((p, i) => { const d = Math.abs(p.x + p.meta.w / 2 - mid); if (d < bd) { bd = d; best = i; } });
    if (Math.abs(vx) > 0.25) {
      const cur = this.current;
      best = clamp(cur + (vx < 0 ? 1 : -1), 0, this.pages.length - 1);
    }
    this.animateTo({ ...this.pageTarget(best, this.fitZ), y: this.midY(this.fitZ) }, 260);
  }

  animateTo(target, ms = 280) {
    this.stopMomentum();
    const from = { ...this.cam }, t0 = performance.now();
    const step = (t) => {
      const k = Math.min(1, (t - t0) / ms), e = 1 - Math.pow(1 - k, 3);
      this.cam.z = from.z + (target.z - from.z) * e;
      this.cam.x = from.x + (target.x - from.x) * e;
      this.cam.y = from.y + (target.y - from.y) * e;
      this.clampCam();
      this.cameraChanged();
      this.anim = k < 1 ? requestAnimationFrame(step) : 0;
    };
    this.anim = requestAnimationFrame(step);
  }

  glide(vx, vy) {
    let last = performance.now();
    const step = (t) => {
      const dt = Math.min(34, t - last);
      last = t;
      const decay = Math.pow(0.9965, dt);
      vx *= decay; vy *= decay;
      const c = this.cam, bx = c.x, by = c.y;
      c.x -= (vx * dt) / c.z;
      c.y -= (vy * dt) / c.z;
      this.clampCam();
      if (c.x === bx) vx = 0;
      if (c.y === by) vy = 0;
      this.cameraChanged();
      this.anim = Math.hypot(vx, vy) > 0.02 ? requestAnimationFrame(step) : 0;
    };
    this.anim = requestAnimationFrame(step);
  }

  stopMomentum() {
    if (this.anim) { cancelAnimationFrame(this.anim); this.anim = 0; }
  }

  cameraChanged() {
    this.moving = true;
    clearTimeout(this.settleTimer);
    this.settleTimer = setTimeout(() => this.cameraSettled(), 160);
    if (this.lastStaticMs > 14 && this.renderedCam) {
      // Heavy pages: slide the last picture along, redraw properly a little later.
      this.applyStaticTransform();
      if (!this.throttle) this.throttle = setTimeout(() => { this.throttle = 0; this.invalidate('static'); }, 220);
    } else {
      this.invalidate('static');
    }
    this.invalidate('wet');
    this.updateSelUI();
    this.placeTextEdit();
    this.updatePageIndicator();
    if (this.ruler && this.ruler.z !== this.cam.z) { this.ruler.z = this.cam.z; this.renderRuler(); }
  }

  cameraSettled() {
    this.moving = false;
    this.invalidate('static');
    this.scheduleBackground();
    this.trimMemory();
    for (const i of this.visible()) if (this.pages[i].meta.bg) this.ensurePdfLinks(this.pages[i].meta);
  }

  applyStaticTransform() {
    const r = this.renderedCam, c = this.cam, k = c.z / r.z;
    const tx = (r.x - c.x) * c.z, ty = (r.y - c.y) * c.z;
    this.cv.style.transform = `translate(${tx}px, ${ty}px) scale(${k})`;
  }

  visible() {
    const P = this.pages, horiz = this.axis === 'x';
    const lo0 = horiz ? this.cam.x : this.cam.y, hi0 = lo0 + (horiz ? this.vw : this.vh) / this.cam.z;
    const pos = (p) => (horiz ? p.x : p.y), size = (p) => (horiz ? p.meta.w : p.meta.h);
    let lo = 0, hi = P.length;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (pos(P[m]) + size(P[m]) < lo0) lo = m + 1; else hi = m;
    }
    const out = [];
    for (let i = lo; i < P.length && pos(P[i]) <= hi0; i++) out.push(i);
    return out;
  }

  pageAt(x, y, slack = 0) {
    const P = this.pages, horiz = this.axis === 'x';
    let lo = 0, hi = P.length - 1;
    while (lo <= hi) {
      const m = (lo + hi) >> 1, p = P[m];
      const a = horiz ? x : y, start = horiz ? p.x : p.y, len = horiz ? p.meta.w : p.meta.h;
      if (a < start - slack) hi = m - 1;
      else if (a > start + len + slack) lo = m + 1;
      else return x >= p.x - slack && x <= p.x + p.meta.w + slack && y >= p.y - slack && y <= p.y + p.meta.h + slack ? m : -1;
    }
    return -1;
  }

  inAddTile(w) {
    const t = this.addTile;
    return w.x >= t.x && w.x <= t.x + t.w && w.y >= t.y && w.y <= t.y + t.h;
  }

  // The part of page i that is on screen, in page coordinates.
  visibleRect(i) {
    const p = this.pages[i], c = this.cam, z = c.z;
    const t = this.insets.top / z, b = this.insets.bottom / z;
    const v = [Math.max(0, c.x - p.x), Math.max(0, c.y + t - p.y), Math.min(p.meta.w, c.x + this.vw / z - p.x), Math.min(p.meta.h, c.y + this.vh / z - b - p.y)];
    if (v[2] <= v[0] || v[3] <= v[1]) return [0, 0, p.meta.w, p.meta.h];
    return v;
  }

  updatePageIndicator(force) {
    if (!this.nb || !this.pages.length) return;
    const vis = this.visible(), horiz = this.axis === 'x';
    let best = vis[0] ?? this.pages.length - 1, area = -1;
    const lo = horiz ? this.cam.x : this.cam.y + this.insets.top / this.cam.z;
    const hi = horiz ? lo + this.vw / this.cam.z : this.cam.y + (this.vh - this.insets.bottom) / this.cam.z;
    for (const i of vis) {
      const p = this.pages[i], start = horiz ? p.x : p.y, len = horiz ? p.meta.w : p.meta.h;
      const a = Math.min(hi, start + len) - Math.max(lo, start);
      if (a > area + 1) { area = a; best = i; }
    }
    if (best !== this.cur || force) {
      this.cur = best;
      if (this.nb.last !== best) { this.nb.last = best; this.nbDirty = true; this.scheduleSave(); }
      this.hooks.onPage?.(best, this.pages.length);
    }
  }

  // ------------------------------------------------------------- drawing

  invalidate(what) {
    if (what === 'static') this.needStatic = true; else this.needWet = true;
    if (!this.raf) this.raf = requestAnimationFrame(() => this.frame());
  }

  frame() {
    this.raf = 0;
    if (this.needStatic) { this.needStatic = false; this.renderStatic(); this.zoomWin?.invalidate(); }
    if (this.needWet) { this.needWet = false; this.renderWet(); }
    if (this.zoomWin && this.zoomWin.visible) this.zoomWin.render();
  }

  pageTransform(ctx, p, px, z) {
    ctx.setTransform(px * z, 0, 0, px * z, px * (p.x - this.cam.x) * z, px * (p.y - this.cam.y) * z);
  }

  renderStatic() {
    const t0 = performance.now();
    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.cv.width, this.cv.height);
    this.cv.style.transform = '';
    if (!this.nb || !this.vw) { this.renderedCam = null; return; }
    const px = this.cv.width / this.vw, z = this.cam.z;
    ctx.imageSmoothingQuality = 'high';
    const vis = this.visible();
    for (const i of vis) this.drawPage(ctx, i, px, z);
    this.drawAddTile(ctx, px, z);
    this.renderedCam = { ...this.cam };
    this.lastStaticMs = performance.now() - t0;
    if (!this.moving) this.scheduleBackground();
    else if (vis.some((i) => this.pages[i].meta.bg && !this.bgs.has(this.pages[i].meta.id))) this.scheduleBackground();
  }

  drawPage(ctx, i, px, z) {
    const p = this.pages[i], m = p.meta, c = this.cam;
    const sx = (p.x - c.x) * z, sy = (p.y - c.y) * z, sw = m.w * z, sh = m.h * z;
    ctx.setTransform(px, 0, 0, px, 0, 0);
    ctx.save();
    ctx.shadowColor = this.dark ? 'rgba(0,0,0,0.55)' : 'rgba(28,34,52,0.18)';
    ctx.shadowBlur = 12 * px;
    ctx.shadowOffsetY = 2 * px;
    ctx.fillStyle = paperFill(m);
    ctx.fillRect(sx, sy, sw, sh);
    ctx.restore();
    ctx.save();
    this.pageTransform(ctx, p, px, z);
    ctx.beginPath();
    ctx.rect(0, 0, m.w, m.h);
    ctx.clip();
    const view = [Math.max(0, -sx / z), Math.max(0, -sy / z), Math.min(m.w, (this.vw - sx) / z), Math.min(m.h, (this.vh - sy) / z)];
    this.drawPageContent(ctx, i, px * z, view, this.sel && this.sel.pageId === m.id ? this.sel.ids : null);
    ctx.restore();
    if (m.bm) {
      // Bookmark ribbon at the top right.
      ctx.setTransform(px, 0, 0, px, 0, 0);
      const rx = sx + sw - 34, ry = sy;
      ctx.fillStyle = '#e8590c';
      ctx.beginPath();
      ctx.moveTo(rx, ry); ctx.lineTo(rx + 16, ry); ctx.lineTo(rx + 16, ry + 26); ctx.lineTo(rx + 8, ry + 20); ctx.lineTo(rx, ry + 26);
      ctx.closePath();
      ctx.fill();
    }
  }

  // Paper, PDF page or picture background, pattern and items; the context
  // already maps page points to pixels (`ppx` pixels per point).
  drawPageContent(ctx, i, ppx, view, skip) {
    const p = this.pages[i], m = p.meta;
    if (m.bg) this.drawBackground(ctx, p);
    if (m.bgImg) {
      const bmp = peekBitmap(m.bgImg);
      if (bmp) ctx.drawImage(bmp, 0, 0, m.w, m.h); else this.requestBitmap(m.bgImg);
    }
    drawPagePaper(ctx, m, ppx, view);
    const arr = this.ink.get(m.id);
    if (arr) {
      const hide = this.textEdit && this.textEdit.pageId === m.id ? new Set([...(skip || []), this.textEdit.item.id]) : skip;
      drawItems(ctx, arr, view, hide, this.env);
      this.pathPages.add(m.id);
    } else {
      this.ensureInk(m.id);
    }
  }

  requestBitmap(id) {
    if (this.bitmapWait.has(id)) return;
    this.bitmapWait.add(id);
    loadBitmap(id).then(() => {
      this.invalidate('static');
      this.invalidate('wet');
      this.zoomWin?.invalidate();
    }).catch(() => {}).finally(() => this.bitmapWait.delete(id));
  }

  drawAddTile(ctx, px, z) {
    if (this.readOnly) return;
    const t = this.addTile, c = this.cam;
    const sx = (t.x - c.x) * z, sy = (t.y - c.y) * z, sw = t.w * z, sh = t.h * z;
    if (sy > this.vh || sy + sh < 0 || sx > this.vw || sx + sw < 0) return;
    ctx.setTransform(px, 0, 0, px, 0, 0);
    ctx.save();
    const ink = this.dark ? '255,255,255' : '40,50,72';
    ctx.strokeStyle = `rgba(${ink},0.28)`;
    ctx.lineWidth = 2;
    ctx.setLineDash([9, 7]);
    const r = Math.min(16, sh / 4, sw / 4);
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(sx + 1, sy + 1, sw - 2, sh - 2, r); else ctx.rect(sx + 1, sy + 1, sw - 2, sh - 2);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = `rgba(${ink},0.62)`;
    const fs = clamp(17 * z, 11, 24);
    ctx.font = `600 ${fs}px -apple-system, system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    if (this.axis === 'x') {
      ctx.fillText('+', sx + sw / 2, sy + sh / 2 - fs);
      ctx.fillText('Add page', sx + sw / 2, sy + sh / 2 + fs * 0.4);
    } else ctx.fillText('+   Add page', sx + sw / 2, sy + sh / 2);
    ctx.restore();
  }

  renderWet() {
    const ctx = this.wctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.wv.width, this.wv.height);
    if (!this.nb || !this.vw) return;
    const px = this.wv.width / this.vw, z = this.cam.z;
    let multiply = false;
    const accent = this.dark ? '#7f9cff' : '#3159e8';
    if (this.sel) {
      const s = this.sel, p = this.pages[s.pi];
      this.pageTransform(ctx, p, px, z);
      ctx.transform(...this.selTransform().m);
      drawItems(ctx, s.items, null, null, this.env);
      if (s.items.some((st) => st.t === 'hl')) multiply = true;
    }
    if (this.live) {
      const L = this.live, p = this.pages[L.pi];
      this.pageTransform(ctx, p, px, z);
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, p.meta.w, p.meta.h);
      ctx.clip();
      ctx.fillStyle = L.s.c;
      ctx.fill(polygonPath(outline(L.s, L.pts, L.extra)));
      ctx.restore();
      if (L.s.t === 'hl') multiply = true;
    }
    if (this.tapeDraft) {
      const T = this.tapeDraft, p = this.pages[T.pi];
      this.pageTransform(ctx, p, px, z);
      drawItem(ctx, { t: 'tape', x0: T.x0, y0: T.y0, x1: T.x1, y1: T.y1, s: this.S.tape.size, c: this.S.tape.color }, this.env);
    }
    if (this.lasso) {
      const p = this.pages[this.lasso.pi], a = this.lasso.pts;
      this.pageTransform(ctx, p, px, z);
      ctx.beginPath();
      ctx.moveTo(a[0], a[1]);
      for (let i = 2; i < a.length; i += 2) ctx.lineTo(a[i], a[i + 1]);
      ctx.closePath();
      ctx.fillStyle = this.dark ? 'rgba(127,156,255,0.12)' : 'rgba(49,89,232,0.08)';
      ctx.fill();
      ctx.setLineDash([6 / z, 5 / z]);
      ctx.lineWidth = 1.7 / z;
      ctx.strokeStyle = accent;
      ctx.stroke();
      ctx.setLineDash([]);
    }
    if (this.capture || this.flash) {
      // The Ask AI loop glows in Apple-like rainbow colours.
      const C = this.capture, F = this.flash;
      const p = this.pages[(C || F).pi];
      this.pageTransform(ctx, p, px, z);
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      if (C) for (let i = 0; i + 1 < C.pts.length; i += 2) { x0 = Math.min(x0, C.pts[i]); y0 = Math.min(y0, C.pts[i + 1]); x1 = Math.max(x1, C.pts[i]); y1 = Math.max(y1, C.pts[i + 1]); }
      else [x0, y0, x1, y1] = F.r;
      const g = ctx.createLinearGradient(x0, y0, Math.max(x1, x0 + 1), Math.max(y1, y0 + 1));
      ['#3d8bff', '#a35cff', '#ff4f9a', '#ff9f3d', '#34c7f0'].forEach((c, i) => g.addColorStop(i / 4, c));
      ctx.save();
      ctx.lineJoin = ctx.lineCap = 'round';
      if (C) {
        const a = C.pts;
        ctx.beginPath();
        ctx.moveTo(a[0], a[1]);
        for (let i = 2; i + 1 < a.length; i += 2) ctx.lineTo(a[i], a[i + 1]);
        ctx.strokeStyle = g;
        ctx.globalAlpha = 0.28;
        ctx.lineWidth = 12 / z;
        ctx.stroke();
        ctx.globalAlpha = 1;
        ctx.lineWidth = 3.2 / z;
        ctx.stroke();
      } else {
        const k = Math.min(1, (performance.now() - F.t) / 900);
        ctx.globalAlpha = 1 - k;
        ctx.strokeStyle = g;
        ctx.lineWidth = (3 + 6 * (1 - k)) / z;
        const r = 10 / z;
        ctx.beginPath();
        ctx.roundRect ? ctx.roundRect(x0, y0, x1 - x0, y1 - y0, r) : ctx.rect(x0, y0, x1 - x0, y1 - y0);
        ctx.stroke();
      }
      ctx.restore();
    }
    if (this.erase && this.erase.cur) {
      const p = this.pages[this.erase.pi];
      this.pageTransform(ctx, p, px, z);
      const r = Math.max(this.S.eraser.size / 2, 3 / z);
      ctx.beginPath();
      ctx.arc(this.erase.cur[0], this.erase.cur[1], r, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255,255,255,0.35)';
      ctx.fill();
      ctx.lineWidth = 1.5 / z;
      ctx.strokeStyle = 'rgba(60,60,70,0.75)';
      ctx.stroke();
    }
    if (this.zoomWin && this.zoomWin.visible) this.zoomWin.drawBox(ctx, px);
    if (this.hover && this.penId == null && !this.readOnly) {
      const h = this.hover, c = this.cam, tool = this.S.tool;
      ctx.setTransform(px, 0, 0, px, 0, 0);
      const sx = (h.x - c.x) * z, sy = (h.y - c.y) * z;
      ctx.beginPath();
      if (tool === 'pen' || tool === 'hl' || tool === 'shape') {
        const o = tool === 'hl' ? this.S.hl : this.S.pen;
        ctx.arc(sx, sy, Math.max(2, (o.size / 2) * z), 0, Math.PI * 2);
        ctx.fillStyle = o.color;
        ctx.globalAlpha = 0.55;
        ctx.fill();
        ctx.globalAlpha = 1;
      } else {
        ctx.arc(sx, sy, tool === 'eraser' ? Math.max(3, (this.S.eraser.size / 2) * z) : 4, 0, Math.PI * 2);
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = 'rgba(80,80,90,0.8)';
        ctx.stroke();
      }
    }
    if (this.laser.length) this.drawLaser(ctx, px);
    this.setWetBlend(multiply ? 'multiply' : 'normal');
  }

  setWetBlend(mode) {
    if (this.wetBlend !== mode) {
      this.wetBlend = mode;
      this.wv.style.mixBlendMode = mode;
    }
  }

  setAppearance({ dark }) {
    this.dark = !!dark;
    this.invalidate('static');
  }

  sampleColor(e) {
    try {
      this.rect = this.vp.getBoundingClientRect();
      const px = this.cv.width / this.vw;
      const x = Math.round((e.clientX - this.rect.left) * px), y = Math.round((e.clientY - this.rect.top) * px);
      const d = this.ctx.getImageData(x, y, 1, 1).data;
      return '#' + [d[0], d[1], d[2]].map((v) => v.toString(16).padStart(2, '0')).join('');
    } catch (err) {
      return null;
    }
  }

  // ------------------------------------------------------------- PDF pages

  drawBackground(ctx, p) {
    const r = bgRect(p.meta);
    const b = this.bgs.get(p.meta.id);
    if (b) { ctx.drawImage(b.canvas, r.x, r.y, r.w, r.h); b.at = performance.now(); }
    const d = this.detail;
    if (d && d.pageId === p.meta.id && (!b || d.scale > b.scale * 1.05)) ctx.drawImage(d.canvas, r.x + d.x, r.y + d.y, d.w, d.h);
  }

  levelFor(r, want) {
    const cap = Math.sqrt(BASE_PX / (r.w * r.h));
    const l = LEVELS.find((v) => v >= want - 0.01) || LEVELS[LEVELS.length - 1];
    return Math.min(l, cap);
  }

  scheduleBackground() {
    if (this.bgJob || !this.nb || !this.vw) return;
    if (this.penId != null) { this.bgWaiting = true; return; }
    const vis = this.visible();
    const want = this.cam.z * (this.cv.width / this.vw);
    // 1. A quick, rough picture for every visible PDF page that has none.
    for (const i of vis) {
      const m = this.pages[i].meta;
      if (m.bg && !this.bgs.has(m.id) && !this.bgFailed.has(m.id)) {
        return this.runBackground(i, Math.min(this.levelFor(bgRect(m), want), 0.75), null);
      }
    }
    if (this.moving) return;
    // 2. Sharper whole-page pictures once the view is still.
    for (const i of vis) {
      const m = this.pages[i].meta;
      if (!m.bg || this.bgFailed.has(m.id)) continue;
      const b = this.bgs.get(m.id), lv = this.levelFor(bgRect(m), want);
      if (b && b.scale < lv - 0.01) return this.runBackground(i, lv, null);
    }
    // 3. When zoomed in past that, a sharp picture of just the visible part.
    for (const i of vis) {
      const p = this.pages[i], m = p.meta;
      if (!m.bg || this.bgFailed.has(m.id)) continue;
      const b = this.bgs.get(m.id);
      if (!b || want <= b.scale * 1.12) continue;
      const r = bgRect(m);
      const pv = this.visibleRect(i);
      const v = [Math.max(0, pv[0] - r.x), pv[1], Math.min(r.w, pv[2] - r.x), pv[3]];
      if (v[2] <= v[0] || v[3] <= v[1]) continue;
      const d = this.detail;
      if (d && d.pageId === m.id && d.scale >= want * 0.95 && d.x <= v[0] && d.y <= v[1] && d.x + d.w >= v[2] && d.y + d.h >= v[3]) continue;
      const mx = (v[2] - v[0]) * 0.15, my = (v[3] - v[1]) * 0.15;
      const reg = { x: Math.max(0, v[0] - mx), y: Math.max(0, v[1] - my) };
      reg.w = Math.min(r.w, v[2] + mx) - reg.x;
      reg.h = Math.min(r.h, v[3] + my) - reg.y;
      const scale = Math.min(want, Math.sqrt(DETAIL_PX / (reg.w * reg.h)));
      if (scale <= b.scale * 1.05) continue;
      return this.runBackground(i, scale, reg);
    }
  }

  runBackground(i, scale, region) {
    const m = this.pages[i].meta, id = m.id, nb = this.nb;
    const job = renderPage(m.bg.file, m.bg.i, scale, region, (next) => {
      if (this.penId != null) this.pendingConts.push(next); else next();
    });
    this.bgJob = { id, job };
    job.promise.then((canvas) => {
      if (this.nb !== nb || this.indexOf(id) < 0) { canvas.width = canvas.height = 0; return; }
      if (region) {
        if (this.detail) this.detail.canvas.width = this.detail.canvas.height = 0;
        this.detail = { pageId: id, ...region, scale, canvas };
      } else {
        const old = this.bgs.get(id);
        if (old) old.canvas.width = old.canvas.height = 0;
        this.bgs.set(id, { scale, canvas, at: performance.now() });
        this.evictBackgrounds();
      }
      this.invalidate('static');
    }).catch((e) => {
      if (this.nb === nb && (!e || !e.cancelled)) { this.bgFailed.add(id); console.warn('PDF page', e); }
    }).finally(() => {
      if (this.bgJob && this.bgJob.job === job) this.bgJob = null;
      setTimeout(() => this.scheduleBackground(), 0);
    });
  }

  evictBackgrounds() {
    let total = 0;
    for (const b of this.bgs.values()) total += b.canvas.width * b.canvas.height;
    if (total <= BG_BUDGET) return;
    const vis = new Set(this.visible().map((i) => this.pages[i].meta.id));
    const old = [...this.bgs.entries()].filter(([id]) => !vis.has(id)).sort((a, b) => a[1].at - b[1].at);
    for (const [id, b] of old) {
      if (total <= BG_BUDGET) break;
      total -= b.canvas.width * b.canvas.height;
      b.canvas.width = b.canvas.height = 0;
      this.bgs.delete(id);
    }
  }

  resumeBackground() {
    const conts = this.pendingConts.splice(0);
    for (const next of conts) next();
    if (this.bgWaiting) { this.bgWaiting = false; this.scheduleBackground(); }
  }

  // Links inside imported PDFs (to web pages, or to other pages of the PDF).
  ensurePdfLinks(m) {
    if (!m.bg || this.pdfLinks.has(m.id)) return;
    const entry = { list: null };
    this.pdfLinks.set(m.id, entry);
    (async () => {
      const doc = await getDoc(m.bg.file);
      const page = await doc.getPage(m.bg.i + 1);
      const ann = await page.getAnnotations({ intent: 'display' });
      const vt = page.getViewport({ scale: 1 }).transform;
      const r = bgRect(m);
      const map = (x, y) => [vt[0] * x + vt[2] * y + vt[4] + r.x, vt[1] * x + vt[3] * y + vt[5]];
      entry.list = ann.filter((a) => a.subtype === 'Link' && (a.url || a.dest) && a.rect).map((a) => {
        const [x0, y0] = map(a.rect[0], a.rect[1]), [x1, y1] = map(a.rect[2], a.rect[3]);
        return { x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.abs(x1 - x0), h: Math.abs(y1 - y0), url: a.url || null, dest: a.dest || null };
      });
      entry.doc = doc;
    })().catch(() => { entry.list = []; });
  }

  async followPdfLink(m, l) {
    if (l.url) { this.hooks.onOpenUrl?.(l.url); return; }
    try {
      const doc = await getDoc(m.bg.file);
      let dest = l.dest;
      if (typeof dest === 'string') dest = await doc.getDestination(dest);
      if (!Array.isArray(dest)) return;
      const idx = typeof dest[0] === 'number' ? dest[0] : await doc.getPageIndex(dest[0]);
      const i = this.pages.findIndex((p) => p.meta.bg && p.meta.bg.file === m.bg.file && p.meta.bg.i === idx);
      if (i >= 0) this.scrollToPage(i, true);
    } catch (e) { /* broken link */ }
  }

  trimMemory() {
    if (!this.nb) return;
    const cur = this.current;
    for (const id of [...this.pathPages]) {
      const i = this.indexOf(id);
      if (i < 0 || Math.abs(i - cur) > 3) {
        for (const s of this.ink.get(id) || []) if (isInk(s)) dropPath(s);
        this.pathPages.delete(id);
      }
    }
    for (const id of [...this.ink.keys()]) {
      const i = this.indexOf(id);
      if ((i < 0 || Math.abs(i - cur) > 8) && !this.dirty.has(id) && !(this.sel && this.sel.pageId === id)) this.ink.delete(id);
    }
  }

  // ------------------------------------------------------------- ink data

  ensureInk(id) {
    if (this.ink.has(id)) return Promise.resolve(this.ink.get(id));
    if (this.loading.has(id)) return this.loading.get(id);
    const nb = this.nb;
    const pr = loadStrokes(id).then((strokes) => {
      this.loading.delete(id);
      if (this.nb !== nb) return null;
      if (!this.ink.has(id)) {
        this.ink.set(id, strokes);
        this.invalidate('static');
        this.zoomWin?.invalidate();
      }
      return this.ink.get(id);
    }).catch((e) => {
      this.loading.delete(id);
      console.warn('ink', e);
      this.hooks.toast?.('This page could not be loaded.');
      return null;
    });
    this.loading.set(id, pr);
    return pr;
  }

  async strokesOf(id) {
    return this.ink.get(id) || (await loadStrokes(id));
  }

  commit(pageId, next) {
    const before = this.ink.get(pageId) || [];
    this.ink.set(pageId, next);
    this.pushUndo({ changes: [{ pageId, before, after: next }] });
  }

  pushUndo(a) {
    this.undoStack.push(a);
    if (this.undoStack.length > 300) this.undoStack.shift();
    this.redoStack.length = 0;
    for (const c of a.changes) this.markDirty(c.pageId);
    this.hooks.onState?.();
  }

  get canUndo() { return this.undoStack.length > 0; }
  get canRedo() { return this.redoStack.length > 0; }
  undo() { this.step(this.undoStack, this.redoStack, 'before'); }
  redo() { this.step(this.redoStack, this.undoStack, 'after'); }

  step(from, to, which) {
    if (!this.nb || this.live || this.erase || this.lasso || this.drag) return;
    this.finishTextEdit();
    const a = from.pop();
    if (!a) return;
    this.clearSelection(true);
    for (const c of a.changes) { this.ink.set(c.pageId, c[which]); this.markDirty(c.pageId); }
    to.push(a);
    const i = this.indexOf(a.changes[0].pageId);
    if (i >= 0 && !this.visible().includes(i)) this.scrollToPage(i, true);
    this.invalidate('static');
    this.hooks.onState?.();
  }

  markDirty(pageId) {
    this.dirty.add(pageId);
    this.thumbDirty.add(pageId);
    this.scheduleSave();
  }

  scheduleSave() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.flush(), 700);
  }

  // Writes changed pages and the notebook to storage now.
  async flush() {
    clearTimeout(this.saveTimer);
    const nb = this.nb;
    if (!nb) return;
    const ids = [...this.dirty].filter((id) => this.ink.has(id));
    const nbDirty = this.nbDirty || ids.length > 0;
    this.dirty.clear();
    this.nbDirty = false;
    if (!ids.length && !nbDirty) return;
    try {
      if (ids.length) {
        await db.putMany('ink', ids.map((id) => [id, { strokes: this.ink.get(id) }]));
        await db.putMany('search', ids.map((id) => ['p:' + id, { nb: nb.id, page: id, text: pageText(this.ink.get(id)) }]));
      }
      nb.modified = Date.now();
      await db.put('notebooks', nb.id, nb);
      this.hooks.onSaved?.();
    } catch (e) {
      if (this.nb === nb) { for (const id of ids) this.dirty.add(id); this.nbDirty = true; }
      this.hooks.onSaveError?.(e);
      return;
    }
    if (this.nb === nb) this.scheduleThumbs();
  }

  scheduleThumbs() {
    clearTimeout(this.thumbTimer);
    this.thumbTimer = setTimeout(() => this.makeThumbs(), 1500);
  }

  // Redraws the small pictures of changed pages.
  makeThumbs() {
    clearTimeout(this.thumbTimer);
    if (this.thumbBusy) return this.thumbBusy;
    const nb = this.nb;
    if (!nb || !this.thumbDirty.size) return Promise.resolve();
    const metas = new Map(nb.pages.map((m) => [m.id, m]));
    const todo = [...this.thumbDirty].filter((id) => metas.has(id));
    this.thumbDirty.clear();
    const ink = new Map(todo.map((id) => [id, this.ink.get(id)]));
    const bgs = new Map(todo.map((id) => [id, this.bgs.get(id)?.canvas]));
    this.thumbBusy = (async () => {
      for (const id of todo) {
        try {
          const strokes = ink.get(id) || (await loadStrokes(id));
          await makeThumb(metas.get(id), strokes, bgs.get(id));
          this.hooks.onThumb?.(id);
        } catch (e) { console.warn('thumb', e); }
      }
    })().finally(() => { this.thumbBusy = null; });
    return this.thumbBusy;
  }

  // ------------------------------------------------------------- pages

  pagesChanged() {
    this.layout();
    this.computeFit();
    this.clampCam();
    this.nbDirty = true;
    this.scheduleSave();
    this.invalidate('static');
    this.updatePageIndicator(true);
    this.hooks.onState?.();
  }

  relayout() {
    if (!this.nb) return;
    const cur = this.current;
    this.layout();
    this.computeFit();
    this.cam.z = this.fitZ;
    this.scrollToPage(cur, false);
    this.renderedCam = null;
    this.invalidate('static');
  }

  newPageLike(ref) {
    const nb = this.nb;
    const m = { id: newId(), w: ref ? ref.w : 595, h: ref ? ref.h : 842, paper: nb.paper || 'lined' };
    if (ref && ref.ext) m.w = ref.w - ref.ext.w;
    if (ref && !ref.bg && !ref.bgImg) { m.paper = ref.paper; if (ref.color) m.color = ref.color; if (ref.tpl) { m.bgImg = ref.tpl; m.tpl = ref.tpl; } }
    return m;
  }

  addPage(after, meta) {
    if (!this.nb) return null;
    this.clearSelection(true);
    const pages = this.nb.pages;
    after = clamp(after, -1, pages.length - 1);
    const m = meta || this.newPageLike(pages[Math.max(0, after)]);
    pages.splice(after + 1, 0, m);
    this.ink.set(m.id, []);
    this.thumbDirty.add(m.id);
    this.pagesChanged();
    this.scheduleThumbs();
    this.scrollToPage(after + 1, true);
    return m;
  }

  insertPages(after, metas) {
    this.clearSelection(true);
    this.nb.pages.splice(after + 1, 0, ...metas);
    for (const m of metas) this.thumbDirty.add(m.id);
    this.pagesChanged();
    this.scheduleThumbs();
    this.scrollToPage(after + 1, true);
  }

  async duplicatePage(i) {
    const src = this.nb.pages[i];
    if (!src) return;
    const strokes = await this.strokesOf(src.id);
    const m = { ...src, id: newId() };
    this.nb.pages.splice(i + 1, 0, m);
    this.ink.set(m.id, strokes);
    this.dirty.add(m.id);
    this.thumbDirty.add(m.id);
    this.pagesChanged();
    this.scheduleThumbs();
    this.scrollToPage(i + 1, true);
  }

  async deletePage(i) {
    const pages = this.nb.pages;
    const m = pages[i];
    if (!m) return;
    this.clearSelection(true);
    pages.splice(i, 1);
    this.ink.delete(m.id);
    this.dirty.delete(m.id);
    this.thumbDirty.delete(m.id);
    const keep = (a) => !a.changes.some((c) => c.pageId === m.id);
    this.undoStack = this.undoStack.filter(keep);
    this.redoStack = this.redoStack.filter(keep);
    const b = this.bgs.get(m.id);
    if (b) { b.canvas.width = b.canvas.height = 0; this.bgs.delete(m.id); }
    if (this.detail && this.detail.pageId === m.id) { this.detail.canvas.width = 0; this.detail = null; }
    if (!pages.length) {
      const n = this.newPageLike(m.bg ? null : m);
      if (m.bg) { n.w = m.w; n.h = m.h; }
      pages.push(n);
      this.ink.set(n.id, []);
      this.thumbDirty.add(n.id);
    }
    this.pagesChanged();
    try { await db.delMany('ink', [m.id]); await db.delMany('thumbs', [m.id]); await db.delMany('search', ['p:' + m.id]); } catch (e) { /* stays unused */ }
    this.scheduleThumbs();
  }

  movePage(from, to) {
    const pages = this.nb.pages;
    if (from === to || !pages[from]) return;
    const [m] = pages.splice(from, 1);
    pages.splice(clamp(to, 0, pages.length), 0, m);
    this.clearSelection(true);
    this.pagesChanged();
  }

  setPaper(indices, paper, color) {
    for (const i of indices) {
      const m = this.nb.pages[i];
      if (!m) continue;
      if (paper) m.paper = paper;
      if (color !== undefined) { if (color === 'white') delete m.color; else m.color = color; }
      this.thumbDirty.add(m.id);
    }
    this.nbDirty = true;
    this.scheduleSave();
    this.invalidate('static');
  }

  // A picture (photo or scanned planner page) as the page's paper.
  setPageImage(indices, fileId) {
    for (const i of indices) {
      const m = this.nb.pages[i];
      if (!m) continue;
      if (fileId) { m.bgImg = fileId; m.tpl = fileId; m.paper = 'blank'; } else { delete m.bgImg; delete m.tpl; }
      this.thumbDirty.add(m.id);
    }
    this.nbDirty = true;
    this.scheduleSave();
    this.invalidate('static');
  }

  // Note margin beside an imported PDF page: side 'left', 'right' or null.
  async setMargin(i, side, width = 280) {
    const m = this.nb.pages[i];
    if (!m || !m.bg) return;
    this.clearSelection(true);
    const oldLeft = m.ext && m.ext.side === 'left' ? m.ext.w : 0;
    const baseW = m.ext ? m.w - m.ext.w : m.w;
    if (side) { m.ext = { side, w: width, paper: (m.ext && m.ext.paper) || 'lined' }; m.w = baseW + width; } else { delete m.ext; m.w = baseW; }
    const newLeft = m.ext && m.ext.side === 'left' ? m.ext.w : 0;
    const shift = newLeft - oldLeft;
    if (shift) {
      const arr = await this.strokesOf(m.id);
      const T = makeTransform(1, 0, 0, 0, shift, 0);
      this.ink.set(m.id, arr.map((it) => transformItem(it, T)));
      this.undoStack = this.undoStack.filter((a) => !a.changes.some((c) => c.pageId === m.id));
      this.redoStack = this.redoStack.filter((a) => !a.changes.some((c) => c.pageId === m.id));
      this.dirty.add(m.id);
    }
    this.pdfLinks.delete(m.id);
    this.thumbDirty.add(m.id);
    this.pagesChanged();
    this.scrollToPage(i, false);
  }

  toggleBookmark(i) {
    const m = this.nb.pages[i];
    if (!m) return false;
    if (m.bm) delete m.bm; else m.bm = true;
    this.nbDirty = true;
    this.scheduleSave();
    this.invalidate('static');
    return !!m.bm;
  }

  clearPage(i) {
    const m = this.nb.pages[i];
    if (!m) return;
    this.clearSelection(true);
    const go = (arr) => { if (arr.length) { this.commit(m.id, []); this.invalidate('static'); } };
    const arr = this.ink.get(m.id);
    if (arr) go(arr); else this.ensureInk(m.id).then((a) => a && go(a));
  }

  setTool() {
    this.finishTextEdit();
    this.clearSelection();
    this.hover = null;
    this.invalidate('wet');
  }

  setReadOnly(on) {
    this.readOnly = !!on;
    this.finishTextEdit();
    this.cancelTool();
    this.clearSelection(true);
    this.hover = null;
    this.invalidate('static');
    this.invalidate('wet');
    this.hooks.onState?.();
  }

  setPlayback(pb) {
    this.playback = pb;
    this.invalidate('static');
  }
}
