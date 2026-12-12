// Shape recognition: turns a hand-drawn stroke into a clean one when the pen
// is held still at the end (or with the Shapes tool). Input and output are
// flat [x, y, pressure, ...] arrays in page points; `ppx` (screen pixels per
// point) sets the tolerances so they feel the same at any zoom.
//
// Open strokes: straight lines, arrows, axes, carbon chains (zigzags) and
// A-level graphs (quadratic, cubic, exponential, logarithm, reciprocal,
// modulus, sine/cosine). Closed strokes: circles, ellipses, triangles,
// rectangles, regular rings (pentagon, hexagon…) and other polygons.

export function rdp(pts, eps) {
  if (pts.length < 3) return pts.slice();
  const [ax, ay] = pts[0], [bx, by] = pts[pts.length - 1];
  const dx = bx - ax, dy = by - ay, len = Math.hypot(dx, dy);
  let best = -1, bd = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const d = len ? Math.abs((pts[i][0] - ax) * dy - (pts[i][1] - ay) * dx) / len : Math.hypot(pts[i][0] - ax, pts[i][1] - ay);
    if (d > bd) { bd = d; best = i; }
  }
  if (bd <= eps) return [pts[0], pts[pts.length - 1]];
  const left = rdp(pts.slice(0, best + 1), eps), right = rdp(pts.slice(best), eps);
  return left.slice(0, -1).concat(right);
}

const toFlat = (pts, p) => {
  const out = [];
  for (const [x, y] of pts) out.push(x, y, p);
  return out;
};
const dist = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);
const ang = (a, b) => Math.atan2(b[1] - a[1], b[0] - a[0]);
const DEG = Math.PI / 180;
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const snapTo = (a, step) => Math.round(a / step) * step;
const median = (arr) => { const s = arr.slice().sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : 0; };

// Points evenly spaced along the stroke.
export function resample(pts, n) {
  const d = [0];
  for (let i = 1; i < pts.length; i++) d.push(d[i - 1] + dist(pts[i - 1], pts[i]));
  const L = d[d.length - 1];
  if (!L || pts.length < 2) return pts.slice();
  const out = [];
  let j = 0;
  for (let k = 0; k < n; k++) {
    const t = (k / (n - 1)) * L;
    while (j < d.length - 2 && d[j + 1] < t) j++;
    const seg = d[j + 1] - d[j] || 1, f = Math.min(1, Math.max(0, (t - d[j]) / seg));
    out.push([pts[j][0] + (pts[j + 1][0] - pts[j][0]) * f, pts[j][1] + (pts[j + 1][1] - pts[j][1]) * f]);
  }
  return out;
}

// Least squares fit of y ≈ Σ c_i · basis_i(x); returns the coefficients.
function lsq(rows, ys) {
  const m = rows[0].length;
  const M = Array.from({ length: m }, () => new Float64Array(m + 1));
  for (let r = 0; r < rows.length; r++) {
    const a = rows[r], y = ys[r];
    for (let i = 0; i < m; i++) {
      for (let j = 0; j < m; j++) M[i][j] += a[i] * a[j];
      M[i][m] += a[i] * y;
    }
  }
  for (let c = 0; c < m; c++) {
    let p = c;
    for (let r = c + 1; r < m; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-12) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < m; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= m; k++) M[r][k] -= f * M[c][k];
    }
  }
  return Array.from({ length: m }, (_, i) => M[i][m] / M[i][i]);
}

// An arrowhead at `tip` pointing along `a` (radians): tip, wing, tip, wing.
function head(tip, a, size) {
  const w = 27 * DEG;
  const l = [tip[0] - Math.cos(a - w) * size, tip[1] - Math.sin(a - w) * size];
  const r = [tip[0] - Math.cos(a + w) * size, tip[1] - Math.sin(a + w) * size];
  return [tip, l, tip, r];
}
const snapDir = (a, step, tol) => (Math.abs(wrap(a - snapTo(a, step))) < tol ? snapTo(a, step) : a);

// A long line with a short hook at its end: a clean arrow.
function arrowShape(pts, L, diag) {
  const c = rdp(pts, 0.05 * diag);
  if (c.length < 3) return null;
  const shaft = dist(c[0], c[1]);
  if (shaft < 0.6 * L) return null;
  for (let i = 2; i < c.length; i++) if (dist(c[i], c[1]) > 0.4 * shaft) return null;
  const d0 = ang(c[0], c[1]), d1 = ang(c[1], c[2]);
  if (Math.cos(d1 - d0) > -0.2) return null; // the hook must turn back towards the tail
  const a = snapDir(snapDir(d0, Math.PI / 4, 6 * DEG), Math.PI / 12, 3 * DEG);
  const tail = c[0], tip = [tail[0] + Math.cos(a) * shaft, tail[1] + Math.sin(a) * shaft];
  const size = Math.max(6, Math.min(34, 0.16 * shaft));
  return { kind: 'arrow', pts: [tail, ...head(tip, a, size)] };
}

// An "L": a pair of axes with arrowheads.
function axesShape(pts, L, diag) {
  const c = rdp(pts, 0.06 * diag);
  if (c.length !== 3) return null;
  const [A, O, B] = c;
  const l1 = dist(O, A), l2 = dist(O, B);
  if (l1 < 0.3 * L || l2 < 0.3 * L) return null;
  const a1 = ang(O, A), a2 = ang(O, B);
  const s1 = snapTo(a1, Math.PI / 2), s2 = snapTo(a2, Math.PI / 2);
  if (Math.abs(wrap(a1 - s1)) > 16 * DEG || Math.abs(wrap(a2 - s2)) > 16 * DEG) return null;
  if (Math.abs(Math.cos(s1 - s2)) > 0.1) return null; // must be at right angles
  const P = [O[0] + Math.cos(s1) * l1, O[1] + Math.sin(s1) * l1];
  const Q = [O[0] + Math.cos(s2) * l2, O[1] + Math.sin(s2) * l2];
  const size = Math.max(6, Math.min(26, 0.07 * (l1 + l2)));
  return { kind: 'axes', pts: [...head(P, s1, size).reverse(), O, ...head(Q, s2, size)] };
}

// Carbon chains in skeletal formulas: a zigzag with 120° angles and equal bonds.
function chainShape(pts, L, diag) {
  const rough = rdp(pts, 0.04 * diag);
  if (rough.length < 3) return null;
  const segs = rough.slice(1).map((q, i) => dist(rough[i], q));
  const c = rdp(pts, Math.max(0.12 * median(segs), 0.02 * diag));
  const n = c.length - 1;
  if (n < 2 || n > 14) return null;
  const lens = [], dirs = [];
  for (let i = 0; i < n; i++) { lens.push(dist(c[i], c[i + 1])); dirs.push(ang(c[i], c[i + 1])); }
  const m = median(lens);
  if (lens.some((l) => l < 0.55 * m || l > 1.6 * m)) return null;
  let sign = 0;
  for (let i = 1; i < n; i++) {
    const t = wrap(dirs[i] - dirs[i - 1]);
    if (Math.abs(t) < 35 * DEG || Math.abs(t) > 95 * DEG) return null;
    if (n === 2 && (Math.abs(t) < 48 * DEG || Math.abs(t) > 72 * DEG)) return null; // a 90° V is a modulus graph, not a bond pair
    const s = Math.sign(t);
    if (sign && s === sign) return null; // must alternate up and down
    sign = s;
  }
  // Each bond points along a multiple of 30°, alternating ±60° turns.
  const out = [c[0]];
  let a = snapTo(dirs[0], 30 * DEG);
  for (let i = 0; i < n; i++) {
    if (i) a += Math.sign(wrap(dirs[i] - dirs[i - 1])) * 60 * DEG;
    const p = out[out.length - 1];
    out.push([p[0] + Math.cos(a) * m, p[1] + Math.sin(a) * m]);
  }
  return { kind: 'chain', pts: out };
}

// A-level graphs: fits the stroke as y = f(x) with several families of curves
// and keeps the one that matches best.
function graphShape(pts, ppx) {
  const R = resample(pts, 72);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of R) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  const W = x1 - x0, H = y1 - y0;
  if (W * ppx < 50) return null;
  let tot = 0;
  for (let i = 1; i < R.length; i++) tot += Math.abs(R[i][0] - R[i - 1][0]);
  if (Math.abs(R[R.length - 1][0] - R[0][0]) < 0.92 * tot) return null; // must run left to right (or back)
  const s = Math.max(W, H) / 2, xc = (x0 + x1) / 2, yc = (y0 + y1) / 2;
  const U = R.map((p) => (p[0] - xc) / s), V = R.map((p) => (yc - p[1]) / s);
  const umin = Math.min(...U), umax = Math.max(...U), span = umax - umin;
  const vmin = Math.min(...V), vmax = Math.max(...V), vspan = vmax - vmin || 1e-6;
  let best = null;
  const tryFit = (kind, basis, weight, extra) => {
    const c = lsq(U.map(basis), V);
    if (!c || c.some((x) => !Number.isFinite(x))) return;
    const f = (u) => basis(u).reduce((acc, b, i) => acc + b * c[i], 0);
    let e2 = 0, emax = 0;
    for (let i = 0; i < U.length; i++) {
      const h = span * 0.004, fu = f(U[i]);
      const d = (f(U[i] + h) - f(U[i] - h)) / (2 * h);
      const r = (V[i] - fu) / Math.sqrt(1 + (Number.isFinite(d) ? d * d : 1e6));
      e2 += r * r;
      emax = Math.max(emax, Math.abs(r));
    }
    const raw = Math.sqrt(e2 / U.length), err = raw * weight;
    // Judge the fit against the curve's own height too, so wavy handwriting
    // with sharp bends (like a joined-up "mum") is not taken for a sine wave.
    if (emax > 0.14 || emax > 0.13 * vspan || raw > 0.05 * vspan || (best && err >= best.err)) return;
    best = { kind, f, err, extra };
  };
  tryFit('quadratic', (u) => [1, u, u * u], 1);
  tryFit('cubic', (u) => [1, u, u * u, u * u * u], 1.3);
  for (let t = 0.15; t <= 0.851; t += 0.0175) {
    const c = umin + t * span;
    tryFit('modulus', (u) => [1, Math.abs(u - c)], 1);
  }
  for (const k0 of [0.5, 0.75, 1, 1.4, 2, 2.6, 3.3, 4.2, 5.4, 7]) {
    for (const k of [k0, -k0]) tryFit('exponential', (u) => [1, Math.exp((k * 2 * u) / span)], 1);
  }
  for (const q of [0.004, 0.01, 0.02, 0.04, 0.08, 0.15, 0.3, 0.6, 1.2]) {
    const cl = umin - q * span, cr = umax + q * span;
    tryFit('logarithm', (u) => [1, Math.log(u - cl)], 1);
    tryFit('logarithm', (u) => [1, Math.log(cr - u)], 1);
    tryFit('reciprocal', (u) => [1, 1 / (u - cl)], 1);
    tryFit('reciprocal', (u) => [1, 1 / (cr - u)], 1);
  }
  for (let periods = 0.7; periods <= 6.01; periods += 0.05) {
    const w = (2 * Math.PI * periods) / span;
    tryFit('sine', (u) => [1, Math.sin(w * u), Math.cos(w * u)], 1.15);
  }
  if (!best || best.err > 0.04) return null;
  // Draw the chosen curve over the same width, in the direction it was drawn.
  const a = U[0], b = U[U.length - 1], N = 220, lo = vmin - 0.25 * vspan, hi = vmax + 0.25 * vspan;
  const runs = [[]];
  for (let i = 0; i < N; i++) {
    const u = a + ((b - a) * i) / (N - 1), v = best.f(u);
    if (Number.isFinite(v) && v >= lo && v <= hi) runs[runs.length - 1].push([xc + u * s, yc - v * s]);
    else if (runs[runs.length - 1].length) runs.push([]);
  }
  const run = runs.reduce((m, r) => (r.length > m.length ? r : m), []);
  if (run.length < 8) return null;
  return { kind: 'graph-' + best.kind, pts: resample(run, Math.min(140, Math.max(40, Math.round(run.length * 0.7)))) };
}

// Regular rings (chemistry): equal sides and angles, turned to a tidy angle.
function regularPolygon(corners) {
  const n = corners.length;
  const lens = corners.map((c, i) => dist(c, corners[(i + 1) % n]));
  const m = lens.reduce((x, y) => x + y, 0) / n;
  if (lens.some((l) => Math.abs(l - m) > 0.3 * m)) return null;
  const C = [corners.reduce((s, c) => s + c[0], 0) / n, corners.reduce((s, c) => s + c[1], 0) / n];
  let area = 0;
  for (let i = 0; i < n; i++) { const a = corners[i], b = corners[(i + 1) % n]; area += a[0] * b[1] - b[0] * a[1]; }
  const dir = area > 0 ? 1 : -1, step = (2 * Math.PI) / n;
  let sx = 0, sy = 0;
  corners.forEach((c, i) => { const a = Math.atan2(c[1] - C[1], c[0] - C[0]) - dir * step * i; sx += Math.cos(a); sy += Math.sin(a); });
  const snap = n === 6 ? 30 * DEG : n === 5 ? 18 * DEG : n === 4 ? 45 * DEG : n === 3 ? 30 * DEG : 15 * DEG;
  const phi = snapTo(Math.atan2(sy, sx), snap);
  const R = m / (2 * Math.sin(Math.PI / n));
  const out = [];
  for (let i = 0; i <= n; i++) out.push([C[0] + R * Math.cos(phi + dir * step * i), C[1] + R * Math.sin(phi + dir * step * i)]);
  return out;
}

export function recognizeShape(flat, ppx = 1) {
  const pts = [];
  for (let i = 0; i + 2 < flat.length; i += 3) pts.push([flat[i], flat[i + 1]]);
  if (pts.length < 4) return null;
  const pr = flat.filter((_, i) => i % 3 === 2).sort((a, b) => a - b);
  const p = pr[Math.floor(pr.length / 2)] || 0.3;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, L = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x, y] = pts[i];
    x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
    if (i) L += dist(pts[i - 1], pts[i]);
  }
  const w = x1 - x0, h = y1 - y0, diag = Math.hypot(w, h);
  if (diag * ppx < 18) return null;
  const [sx, sy] = pts[0], [ex, ey] = pts[pts.length - 1];
  const chord = Math.hypot(ex - sx, ey - sy);
  const done = (sh) => (sh ? { kind: sh.kind, p: toFlat(sh.pts, p) } : null);

  if (chord > Math.max(0.25 * diag, 0.2 * L)) {
    // Straight line.
    if (chord > 0.72 * L) {
      let dev = 0;
      for (const [x, y] of pts) dev = Math.max(dev, Math.abs((x - sx) * (ey - sy) - (y - sy) * (ex - sx)) / (chord || 1));
      if (dev < Math.max(0.06 * chord, 3 / ppx)) {
        let a = Math.atan2(ey - sy, ex - sx);
        const step = Math.PI / 4, snapped = Math.round(a / step) * step;
        if (Math.abs(snapped - a) < 5 * DEG) a = snapped;
        return { kind: 'line', p: toFlat([[sx, sy], [sx + Math.cos(a) * chord, sy + Math.sin(a) * chord]], p) };
      }
    }
    return done(arrowShape(pts, L, diag) || axesShape(pts, L, diag) || chainShape(pts, L, diag) || graphShape(pts, ppx));
  }

  // Closed shapes.
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, rx = w / 2 || 1, ry = h / 2 || 1;
  let err = 0;
  for (const [x, y] of pts) err += Math.abs(Math.hypot((x - cx) / rx, (y - cy) / ry) - 1);
  err /= pts.length;
  let corners = rdp(pts, 0.085 * diag);
  if (corners.length > 2 && dist(corners[0], corners[corners.length - 1]) < 0.2 * diag) corners = corners.slice(0, -1);
  // Merge corners that sit close together.
  corners = corners.filter((c, i) => i === 0 || dist(c, corners[i - 1]) > 0.12 * diag);
  const n = corners.length;

  const ellipse = () => {
    let a = rx, b = ry;
    if (Math.abs(a - b) < 0.12 * Math.max(a, b)) a = b = (a + b) / 2;
    const out = [];
    for (let i = 0; i <= 72; i++) {
      const t = (i / 72) * Math.PI * 2;
      out.push([cx + Math.cos(t) * a, cy + Math.sin(t) * b]);
    }
    return { kind: a === b ? 'circle' : 'ellipse', p: toFlat(out, p) };
  };
  if (n >= 7 && err < 0.12) return ellipse();
  if (n >= 5 && n <= 8) {
    const ring = regularPolygon(corners);
    if (ring) return { kind: 'ring', p: toFlat(ring, p) };
  }
  if (n >= 5 && err < 0.16) return ellipse();
  if (n <= 2) return err < 0.2 ? ellipse() : null;
  if (n === 3) return { kind: 'triangle', p: toFlat([...corners, corners[0]], p) };
  if (n === 4) {
    const angles = corners.map((c, i) => {
      const a = corners[(i + 3) % 4], b = corners[(i + 1) % 4];
      const v1 = [a[0] - c[0], a[1] - c[1]], v2 = [b[0] - c[0], b[1] - c[1]];
      return Math.acos(Math.max(-1, Math.min(1, (v1[0] * v2[0] + v1[1] * v2[1]) / (Math.hypot(...v1) * Math.hypot(...v2) || 1))));
    });
    const square = angles.every((a) => Math.abs(a - Math.PI / 2) < 20 * DEG);
    const e0 = ang(corners[0], corners[1]);
    const axis = Math.abs(Math.sin(2 * e0)) < Math.sin(10 * DEG);
    if (square && axis) return { kind: 'rectangle', p: toFlat([[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]], p) };
    return { kind: 'quad', p: toFlat([...corners, corners[0]], p) };
  }
  if (err < 0.2) return ellipse();
  if (n <= 8) return { kind: 'polygon', p: toFlat([...corners, corners[0]], p) };
  return null;
}
