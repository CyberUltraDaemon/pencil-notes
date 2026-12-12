// Zoom window: a magnified strip at the bottom of the screen for writing small.
// A box on the page shows which part is magnified; writing in the strip goes
// into the box, and the box moves along the line (and to the next line) as you
// write. A finger on the box (on the page) or on the strip moves it.
import { outline, polygonPath } from './ink.js';
import { paperFill } from './paper.js';

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

export class ZoomWindow {
  constructor(ed, el) {
    this.ed = ed;
    this.el = el;
    this.canvas = el.querySelector('canvas');
    this.ctx = this.canvas.getContext('2d');
    this.visible = false;
    this.box = null;
    this.dirty = true;
    this.pan = null;
    const stop = (e) => { if (e.cancelable) e.preventDefault(); };
    this.canvas.addEventListener('touchstart', stop, { passive: false });
    this.canvas.addEventListener('touchmove', stop, { passive: false });
    this.canvas.addEventListener('pointerdown', (e) => this.down(e));
    this.canvas.addEventListener('pointermove', (e) => this.move(e));
    this.canvas.addEventListener('pointerup', (e) => this.up(e, false));
    this.canvas.addEventListener('pointercancel', (e) => this.up(e, true));
    el.querySelector('[data-zw="left"]').onclick = () => this.step(-1);
    el.querySelector('[data-zw="right"]').onclick = () => this.step(1);
    el.querySelector('[data-zw="line"]').onclick = () => this.newLine();
    el.querySelector('[data-zw="close"]').onclick = () => { this.hide(); this.ed.hooks.onState?.(); };
  }

  show() {
    const ed = this.ed;
    if (!ed.nb) return;
    this.visible = true;
    this.el.hidden = false;
    ed.hooks.onLayout?.(); // the pages make room above it
    this.resize();
    const pi = ed.current, p = ed.pages[pi];
    const v = ed.visibleRect(pi);
    const w = p.meta.w * 0.42;
    const h = w * (this.ch / this.cw);
    this.box = { pi, x: 24, y: clamp(v[1] + (v[3] - v[1]) * 0.15, 0, p.meta.h - h), w, h };
    this.snapToLine();
    this.invalidate();
    ed.invalidate('wet');
  }

  hide() {
    this.visible = false;
    this.el.hidden = true;
    this.ed.hooks.onLayout?.();
    this.ed.invalidate('wet');
  }

  toggle() { if (this.visible) this.hide(); else this.show(); }

  resize() {
    if (!this.visible) return;
    const r = this.canvas.getBoundingClientRect();
    this.cw = r.width || 600;
    this.ch = r.height || 200;
    const px = Math.min(window.devicePixelRatio || 1, 3);
    this.canvas.width = Math.round(this.cw * px);
    this.canvas.height = Math.round(this.ch * px);
    if (this.box) this.box.h = this.box.w * (this.ch / this.cw);
    this.invalidate();
  }

  scale() { return this.box ? this.cw / this.box.w : 1; }
  invalidate() { this.dirty = true; if (this.visible) this.ed.invalidate('wet'); }

  // Lines up the box with the lines of lined paper.
  snapToLine() {
    const ed = this.ed, b = this.box, m = ed.pages[b.pi]?.meta;
    if (!m) return;
    const gap = m.paper === 'lined' ? 24 : m.paper === 'narrow' ? 18 : 0, top = 72;
    if (gap && b.y > top - gap) {
      // Put a ruled line at about two thirds of the box height.
      const line = Math.round((b.y + b.h * 0.68 - top) / gap) * gap + top;
      b.y = line - b.h * 0.68;
    }
    b.y = clamp(b.y, 0, Math.max(0, m.h - b.h));
  }

  pageCoords(e) {
    const r = this.canvas.getBoundingClientRect(), k = this.scale();
    return [this.box.x + (e.clientX - r.left) / k, this.box.y + (e.clientY - r.top) / k];
  }

  down(e) {
    const ed = this.ed;
    if (!this.box || ed.readOnly) return;
    if (e.pointerType === 'touch') {
      if (ed.penId != null || performance.now() - ed.penUpAt < 260) return;
      this.pan = { id: e.pointerId, x: e.clientX, y: e.clientY };
      try { this.canvas.setPointerCapture(e.pointerId); } catch (err) { /* synthetic pointer */ }
      return;
    }
    if (ed.penId != null || ed.S.tool === 'laser') return;
    ed.rect = ed.vp.getBoundingClientRect();
    if (ed.textEdit) ed.finishTextEdit();
    ed.clearSelection(true);
    ed.penId = e.pointerId;
    ed.penIsTouch = false;
    try { this.canvas.setPointerCapture(e.pointerId); } catch (err) { /* synthetic pointer */ }
    const [x, y] = this.pageCoords(e);
    ed.beginTool(this.box.pi, x, y, e, 'zoom');
    this.invalidate();
  }

  move(e) {
    const ed = this.ed;
    if (this.pan && e.pointerId === this.pan.id) {
      const k = this.scale();
      this.moveBox(-(e.clientX - this.pan.x) / k, -(e.clientY - this.pan.y) / k);
      this.pan.x = e.clientX; this.pan.y = e.clientY;
      return;
    }
    if (e.pointerId !== ed.penId || ed.toolSrc !== 'zoom') return;
    const list = (e.getCoalescedEvents && e.getCoalescedEvents()) || [];
    for (const ev of list.length ? list : [e]) {
      const [x, y] = this.pageCoords(ev);
      ed.moveTool(x, y, ev, ev.clientX, ev.clientY);
    }
    ed.invalidate('wet');
    this.invalidate();
  }

  up(e, cancelled) {
    const ed = this.ed;
    if (this.pan && e.pointerId === this.pan.id) { this.pan = null; return; }
    if (e.pointerId !== ed.penId || ed.toolSrc !== 'zoom') return;
    ed.penUp(e, cancelled);
    this.invalidate();
  }

  // After a stroke near the right edge of the box, move along the line.
  afterStroke(bbox) {
    const b = this.box;
    if (!b || bbox[2] < b.x + b.w * 0.74) return;
    this.step(1);
  }

  step(dir) {
    const b = this.box, m = this.ed.pages[b.pi]?.meta;
    if (!m) return;
    if (dir > 0 && b.x + b.w >= m.w - 4) { this.newLine(); return; }
    b.x = clamp(b.x + dir * b.w * 0.55, 0, Math.max(0, m.w - b.w));
    this.follow();
  }

  newLine() {
    const b = this.box, m = this.ed.pages[b.pi]?.meta;
    if (!m) return;
    const gap = m.paper === 'lined' ? 24 : m.paper === 'narrow' ? 18 : b.h * 0.5;
    b.x = 24;
    b.y = clamp(b.y + gap, 0, Math.max(0, m.h - b.h));
    this.follow();
  }

  moveBox(dx, dy) {
    const b = this.box, m = this.ed.pages[b.pi]?.meta;
    if (!m) return;
    b.x = clamp(b.x + dx, 0, Math.max(0, m.w - b.w));
    b.y = clamp(b.y + dy, 0, Math.max(0, m.h - b.h));
    this.invalidate();
    this.ed.invalidate('wet');
  }

  // Keeps the box in view on the page.
  follow() {
    const ed = this.ed, b = this.box, p = ed.pages[b.pi], z = ed.cam.z;
    const sy0 = (p.y + b.y - ed.cam.y) * z, sy1 = (p.y + b.y + b.h - ed.cam.y) * z;
    // The bars and this window float over the pages; keep the box between them.
    const top = ed.insets.top + 10, limit = ed.vh - Math.max(ed.insets.bottom, this.ch + 30) - 10;
    if (sy0 < top || sy1 > limit) {
      ed.cam.y = p.y + b.y - (top + Math.max(10, (limit - top) * 0.4)) / z;
      ed.clampCam();
      ed.cameraChanged();
    }
    this.invalidate();
    ed.invalidate('wet');
  }

  boxHit(w) {
    const b = this.box;
    if (!b) return false;
    const p = this.ed.pages[b.pi];
    const x = w.x - p.x, y = w.y - p.y;
    return x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h;
  }

  drawBox(ctx, px) {
    const b = this.box, ed = this.ed;
    if (!b || !ed.pages[b.pi]) return;
    ed.pageTransform(ctx, ed.pages[b.pi], px, ed.cam.z);
    ctx.fillStyle = ed.dark ? 'rgba(127,156,255,0.10)' : 'rgba(49,89,232,0.07)';
    ctx.fillRect(b.x, b.y, b.w, b.h);
    ctx.strokeStyle = ed.dark ? '#7f9cff' : '#3159e8';
    ctx.lineWidth = 2 / ed.cam.z;
    ctx.strokeRect(b.x, b.y, b.w, b.h);
  }

  render() {
    const ed = this.ed;
    const busy = (ed.live && ed.live.pi === this.box?.pi) || (ed.erase && ed.erase.pi === this.box?.pi);
    if (!this.visible || !this.box || (!this.dirty && !busy)) return;
    this.dirty = false;
    const ctx = this.ctx, px = this.canvas.width / this.cw, k = this.scale(), b = this.box;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = ed.dark ? '#121214' : '#e5e6ea';
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    const p = ed.pages[b.pi];
    if (!p) return;
    ctx.save();
    ctx.setTransform(px * k, 0, 0, px * k, -b.x * px * k, -b.y * px * k);
    ctx.beginPath();
    ctx.rect(0, 0, p.meta.w, p.meta.h);
    ctx.clip();
    ctx.fillStyle = paperFill(p.meta);
    ctx.fillRect(0, 0, p.meta.w, p.meta.h);
    ed.drawPageContent(ctx, b.pi, px * k, [b.x, b.y, b.x + b.w, b.y + b.h], ed.sel && ed.sel.pageId === p.meta.id ? ed.sel.ids : null);
    const L = ed.live;
    if (L && L.pi === b.pi) {
      ctx.fillStyle = L.s.c;
      if (L.s.t === 'hl') ctx.globalCompositeOperation = 'multiply';
      ctx.fill(polygonPath(outline(L.s, L.pts, L.extra)));
      ctx.globalCompositeOperation = 'source-over';
    }
    if (ed.erase && ed.erase.pi === b.pi && ed.erase.cur) {
      ctx.beginPath();
      ctx.arc(ed.erase.cur[0], ed.erase.cur[1], Math.max(ed.S.eraser.size / 2, 3 / k), 0, Math.PI * 2);
      ctx.lineWidth = 1.5 / k;
      ctx.strokeStyle = 'rgba(60,60,70,0.75)';
      ctx.stroke();
    }
    ctx.restore();
    // Where to move on: a faint line at 74% of the width.
    ctx.setTransform(px, 0, 0, px, 0, 0);
    ctx.strokeStyle = 'rgba(49,89,232,0.35)';
    ctx.setLineDash([5, 5]);
    ctx.beginPath();
    ctx.moveTo(this.cw * 0.74, 8);
    ctx.lineTo(this.cw * 0.74, this.ch - 8);
    ctx.stroke();
    ctx.setLineDash([]);
  }
}
