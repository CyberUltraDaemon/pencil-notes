// Ink geometry: turns pen samples into smooth filled outlines, and answers
// "does the eraser touch this stroke?" and "is this stroke inside the lasso?".
//
// A stroke is stored as
//   { id, t: 'pen' | 'hl', c: '#rrggbb', s: nominal width in points,
//     st: 'fountain' | 'ball' | 'brush' | 'pencil' (pens only),
//     p: Float32Array [x, y, pressure, ...], ta?: [recording id, seconds] }
// in page coordinates (points, origin at the page's top-left corner).
// Stroke objects are never changed after creation: edits make new objects, so
// undo can keep the old ones and cached outlines stay valid.

export const MOUSE_PRESSURE = 0.3; // what a mouse or finger counts as

// Radius of the ink at a given pen pressure (0..1).
export function radiusAt(s, p) {
  const r = s.s / 2;
  if (s.t === 'hl') return r;
  const q = p > 1 ? 1 : p < 0 ? 0 : p;
  if (s.st === 'ball') return r * (0.88 + 0.3 * q);
  if (s.st === 'pencil') return r * (0.7 + 0.55 * q);
  if (s.st === 'brush') return r * (0.12 + 2.4 * Math.pow(q, 0.8)); // strong swell and taper
  return r * (0.32 + 1.5 * Math.pow(q, 0.62)); // fountain pen: pressure-sensitive
}

const TAU = Math.PI * 2;
const CAP = 8; // segments in a half-circle cap

// Outline polygon of a stroke, as a flat array [x0, y0, x1, y1, ...].
// `pts` holds [x, y, pressure] triples; `more` optionally adds predicted samples.
export function outline(s, pts, more) {
  const xs = [], ys = [], rs = [];
  const minD = Math.max(0.02, s.s * 0.02);
  const add = (x, y, p) => {
    const n = xs.length;
    const r = radiusAt(s, p);
    if (n) {
      const dx = x - xs[n - 1], dy = y - ys[n - 1];
      if (dx * dx + dy * dy < minD * minD) {
        if (r > rs[n - 1]) rs[n - 1] = r;
        return;
      }
    }
    xs.push(x); ys.push(y); rs.push(r);
  };
  for (let i = 0; i + 2 < pts.length; i += 3) add(pts[i], pts[i + 1], pts[i + 2]);
  if (more) for (let i = 0; i + 2 < more.length; i += 3) add(more[i], more[i + 1], more[i + 2]);
  const n = xs.length;
  const out = [];
  if (!n) return out;
  if (n === 1) {
    const r = rs[0], k = 16;
    for (let i = 0; i < k; i++) out.push(xs[0] + Math.cos((i / k) * TAU) * r, ys[0] + Math.sin((i / k) * TAU) * r);
    return out;
  }
  // Unit direction of each segment.
  const dx = new Float64Array(n - 1), dy = new Float64Array(n - 1);
  for (let i = 0; i < n - 1; i++) {
    const ex = xs[i + 1] - xs[i], ey = ys[i + 1] - ys[i];
    const len = Math.hypot(ex, ey) || 1;
    dx[i] = ex / len; dy[i] = ey / len;
  }
  const L = [], R = [];
  for (let i = 0; i < n; i++) {
    const x = xs[i], y = ys[i], r = rs[i];
    if (i === 0 || i === n - 1) {
      const j = i === 0 ? 0 : n - 2;
      const nx = -dy[j], ny = dx[j];
      L.push(x + nx * r, y + ny * r);
      R.push(x - nx * r, y - ny * r);
      continue;
    }
    const ax = dx[i - 1], ay = dy[i - 1], bx = dx[i], by = dy[i];
    const dot = ax * bx + ay * by;
    if (dot < 0.5) {
      // Sharp turn (over 60 degrees): round the corner on both sides.
      const turn = Math.atan2(ax * by - ay * bx, dot);
      const a0 = Math.atan2(ax, -ay); // angle of the left normal before the turn
      const k = Math.max(2, Math.ceil(Math.abs(turn) / (Math.PI / 8)));
      for (let m = 0; m <= k; m++) {
        const a = a0 + (turn * m) / k;
        const cx = Math.cos(a) * r, cy = Math.sin(a) * r;
        L.push(x + cx, y + cy);
        R.push(x - cx, y - cy);
      }
    } else {
      let nx = -(ay + by), ny = ax + bx;
      const len = Math.hypot(nx, ny) || 1;
      nx /= len; ny /= len;
      const f = 1 / Math.max(0.7, nx * -ay + ny * ax); // keep the width through gentle bends
      L.push(x + nx * r * f, y + ny * r * f);
      R.push(x - nx * r * f, y - ny * r * f);
    }
  }
  // Polygon: left side forward, round end cap, right side backward, round start cap.
  for (let i = 0; i < L.length; i++) out.push(L[i]);
  {
    const j = n - 2, x = xs[n - 1], y = ys[n - 1], r = rs[n - 1];
    const a0 = Math.atan2(dx[j], -dy[j]);
    for (let m = 1; m < CAP; m++) {
      const a = a0 - (Math.PI * m) / CAP;
      out.push(x + Math.cos(a) * r, y + Math.sin(a) * r);
    }
  }
  for (let i = R.length - 2; i >= 0; i -= 2) out.push(R[i], R[i + 1]);
  {
    const x = xs[0], y = ys[0], r = rs[0];
    const a0 = Math.atan2(dx[0], -dy[0]) + Math.PI;
    for (let m = 1; m < CAP; m++) {
      const a = a0 - (Math.PI * m) / CAP;
      out.push(x + Math.cos(a) * r, y + Math.sin(a) * r);
    }
  }
  return out;
}

// Walks a closed polygon as smooth quadratic curves through the midpoints of
// its edges. `emit` receives ('M', x, y) once, then ('Q', cx, cy, x, y).
function smoothPolygon(poly, emit) {
  const m = poly.length / 2;
  if (m < 3) return false;
  const mx = (i) => (poly[2 * (i % m)] + poly[2 * ((i + 1) % m)]) / 2;
  const my = (i) => (poly[2 * (i % m) + 1] + poly[2 * ((i + 1) % m) + 1]) / 2;
  emit('M', mx(m - 1), my(m - 1));
  for (let i = 0; i < m; i++) emit('Q', poly[2 * i], poly[2 * i + 1], mx(i), my(i));
  return true;
}

export function polygonPath(poly, path = new Path2D()) {
  smoothPolygon(poly, (op, a, b, c, d) => {
    if (op === 'M') path.moveTo(a, b);
    else path.quadraticCurveTo(a, b, c, d);
  });
  path.closePath();
  return path;
}

export function polygonBBox(poly) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < poly.length; i += 2) {
    const x = poly[i], y = poly[i + 1];
    if (x < x0) x0 = x; if (x > x1) x1 = x;
    if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  return [x0, y0, x1, y1];
}

// Cached geometry per stroke object: outline, Path2D, bounding box.
const geoCache = new WeakMap();
export function geo(s) {
  let g = geoCache.get(s);
  if (!g) {
    const poly = outline(s, s.p);
    g = { poly, bbox: poly.length ? polygonBBox(poly) : [0, 0, 0, 0], path: null };
    geoCache.set(s, g);
  }
  return g;
}
export function strokePath(s) {
  const g = geo(s);
  if (!g.path) g.path = polygonPath(g.poly);
  return g.path;
}
export function dropPath(s) {
  const g = geoCache.get(s);
  if (g) g.path = null;
}

// Draws strokes onto a canvas whose transform already maps page points to pixels.
export function drawStrokes(ctx, strokes, view, skip) {
  for (const s of strokes) {
    if (skip && skip.has(s.id)) continue;
    const g = geo(s);
    if (view) {
      const b = g.bbox;
      if (b[2] < view[0] || b[0] > view[2] || b[3] < view[1] || b[1] > view[3]) continue;
    }
    drawStroke(ctx, s);
  }
}
const grains = new Map();
function pencilPattern(ctx, color) {
  let c = grains.get(color);
  if (!c) {
    c = document.createElement('canvas');
    c.width = c.height = 48;
    const g = c.getContext('2d');
    const img = g.createImageData(48, 48);
    const v = parseInt(color.slice(1, 7), 16);
    const r = (v >> 16) & 255, gg = (v >> 8) & 255, b = v & 255;
    let seed = 7;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    for (let i = 0; i < 48 * 48; i++) {
      img.data[i * 4] = r; img.data[i * 4 + 1] = gg; img.data[i * 4 + 2] = b;
      img.data[i * 4 + 3] = Math.round(255 * (0.45 + 0.55 * rnd()));
    }
    g.putImageData(img, 0, 0);
    grains.set(color, c);
  }
  return ctx.createPattern(c, 'repeat');
}

export function drawStroke(ctx, s, path) {
  ctx.fillStyle = s.st === 'pencil' ? pencilPattern(ctx, s.c) : s.c;
  if (s.t === 'hl') {
    ctx.globalCompositeOperation = 'multiply';
    ctx.fill(path || strokePath(s));
    ctx.globalCompositeOperation = 'source-over';
  } else {
    ctx.fill(path || strokePath(s));
  }
}

// SVG path data for a stroke (used for export).
export function svgPathData(s, digits = 2) {
  const f = (v) => +v.toFixed(digits);
  const parts = [];
  smoothPolygon(geo(s).poly, (op, a, b, c, d) => {
    parts.push(op === 'M' ? `M${f(a)} ${f(b)}` : `Q${f(a)} ${f(b)} ${f(c)} ${f(d)}`);
  });
  if (parts.length) parts.push('Z');
  return parts.join('');
}
// The same outline as callbacks (for PDF drawing operators).
export function walkOutline(s, emit) {
  return smoothPolygon(geo(s).poly, emit);
}

// ----------------------------------------------------------------- hit tests

function segDist2(px, py, ax, ay, bx, by) {
  const vx = bx - ax, vy = by - ay;
  const len2 = vx * vx + vy * vy;
  let t = len2 ? ((px - ax) * vx + (py - ay) * vy) / len2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const qx = ax + vx * t - px, qy = ay + vy * t - py;
  return qx * qx + qy * qy;
}
function segsCross(ax, ay, bx, by, cx, cy, dx, dy) {
  const d1 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  const d2 = (bx - ax) * (dy - ay) - (by - ay) * (dx - ax);
  const d3 = (dx - cx) * (ay - cy) - (dy - cy) * (ax - cx);
  const d4 = (dx - cx) * (by - cy) - (dy - cy) * (bx - cx);
  return ((d1 > 0) !== (d2 > 0)) && ((d3 > 0) !== (d4 > 0));
}
function segSegDist2(ax, ay, bx, by, cx, cy, dx, dy) {
  if (segsCross(ax, ay, bx, by, cx, cy, dx, dy)) return 0;
  return Math.min(
    segDist2(ax, ay, cx, cy, dx, dy), segDist2(bx, by, cx, cy, dx, dy),
    segDist2(cx, cy, ax, ay, bx, by), segDist2(dx, dy, ax, ay, bx, by),
  );
}

// Does an eraser of radius `rad` moving from (ax, ay) to (bx, by) touch stroke s?
export function strokeHit(s, ax, ay, bx, by, rad) {
  const b = geo(s).bbox;
  if (Math.max(ax, bx) + rad < b[0] || Math.min(ax, bx) - rad > b[2] ||
      Math.max(ay, by) + rad < b[1] || Math.min(ay, by) - rad > b[3]) return false;
  const p = s.p;
  if (p.length <= 3) {
    const r = rad + radiusAt(s, p[2]);
    return segDist2(p[0], p[1], ax, ay, bx, by) <= r * r;
  }
  for (let i = 0; i + 5 < p.length; i += 3) {
    const r = rad + Math.max(radiusAt(s, p[i + 2]), radiusAt(s, p[i + 5]));
    if (segSegDist2(p[i], p[i + 1], p[i + 3], p[i + 4], ax, ay, bx, by) <= r * r) return true;
  }
  return false;
}

export function pointInPolygon(x, y, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 2; i < poly.length; j = i, i += 2) {
    const xi = poly[i], yi = poly[i + 1], xj = poly[j], yj = poly[j + 1];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// Is most of stroke s inside the lasso polygon?
export function strokeInLasso(s, poly, pb) {
  const b = geo(s).bbox;
  if (b[2] < pb[0] || b[0] > pb[2] || b[3] < pb[1] || b[1] > pb[3]) return false;
  const p = s.p, n = p.length / 3;
  const step = Math.max(1, Math.floor(n / 40));
  let inside = 0, total = 0;
  for (let i = 0; i < n; i += step) {
    total++;
    if (pointInPolygon(p[i * 3], p[i * 3 + 1], poly)) inside++;
  }
  return total > 0 && inside / total >= 0.5;
}

export function strokesBBox(strokes) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const s of strokes) {
    const b = geo(s).bbox;
    if (b[0] < x0) x0 = b[0]; if (b[1] < y0) y0 = b[1];
    if (b[2] > x1) x1 = b[2]; if (b[3] > y1) y1 = b[3];
  }
  return [x0, y0, x1, y1];
}

// A copy of a stroke with every point mapped by f(x, y) -> [x, y] and the
// width scaled by k (same id).
export function mapStroke(s, f, k = 1) {
  const p = new Float32Array(s.p.length);
  for (let i = 0; i < p.length; i += 3) {
    const [x, y] = f(s.p[i], s.p[i + 1]);
    p[i] = x; p[i + 1] = y; p[i + 2] = s.p[i + 2];
  }
  return { ...s, s: +(s.s * k).toFixed(3), p };
}

// Partial eraser: cuts away the parts of stroke s within `rad` of the eraser
// moving from (ax, ay) to (bx, by). Returns null when nothing is touched,
// otherwise the pieces that are left (possibly none).
export function eraseFromStroke(s, ax, ay, bx, by, rad) {
  if (!strokeHit(s, ax, ay, bx, by, rad)) return null;
  const p = s.p, n = p.length / 3;
  const keep = new Uint8Array(n);
  let cut = false;
  for (let i = 0; i < n; i++) {
    const r = rad + radiusAt(s, p[i * 3 + 2]) * 0.5;
    if (segDist2(p[i * 3], p[i * 3 + 1], ax, ay, bx, by) <= r * r) cut = true;
    else keep[i] = 1;
  }
  if (!cut) {
    // The eraser crossed between two samples: split there.
    let best = -1, bd = Infinity;
    for (let i = 0; i + 1 < n; i++) {
      const d = segSegDist2(p[i * 3], p[i * 3 + 1], p[i * 3 + 3], p[i * 3 + 4], ax, ay, bx, by);
      if (d < bd) { bd = d; best = i; }
    }
    if (best < 0) return [];
    keep.fill(1);
    keep[best] = 0;
    keep[best + 1] = 0;
  }
  const pieces = [];
  let run = [];
  const flush = () => {
    if (run.length >= 2 || (run.length === 1 && n === 1)) {
      const q = new Float32Array(run.length * 3);
      run.forEach((idx, j) => { q[j * 3] = p[idx * 3]; q[j * 3 + 1] = p[idx * 3 + 1]; q[j * 3 + 2] = p[idx * 3 + 2]; });
      pieces.push({ ...s, id: newId(), p: q });
    }
    run = [];
  };
  for (let i = 0; i < n; i++) { if (keep[i]) run.push(i); else flush(); }
  flush();
  return pieces;
}

// A moved, resized or recoloured copy of a stroke (same id).
// Maps x -> x * k + dx, y -> y * k + dy.
export function transformStroke(s, k, dx, dy, color) {
  const p = new Float32Array(s.p.length);
  for (let i = 0; i < p.length; i += 3) {
    p[i] = s.p[i] * k + dx;
    p[i + 1] = s.p[i + 1] * k + dy;
    p[i + 2] = s.p[i + 2];
  }
  return { ...s, s: +(s.s * k).toFixed(3), c: color || s.c, p };
}

let seq = 0;
export function newId() {
  seq = (seq + 1) % 1679616;
  return Date.now().toString(36) + seq.toString(36).padStart(4, '0');
}
