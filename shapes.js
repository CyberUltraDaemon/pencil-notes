// Shape recognition: turns a hand-drawn line, circle, ellipse, triangle,
// rectangle or polygon into a clean one. Input and output are flat
// [x, y, pressure, ...] arrays in page points. `ppx` (screen pixels per point)
// sets the tolerances so they feel the same at any zoom.

function rdp(pts, eps) {
  if (pts.length < 3) return pts.slice();
  const [ax, ay] = pts[0], [bx, by] = pts[pts.length - 1];
  const dx = bx - ax, dy = by - ay, len = Math.hypot(dx, dy) || 1;
  let best = -1, bd = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const d = Math.abs((pts[i][0] - ax) * dy - (pts[i][1] - ay) * dx) / len;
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
    if (i) L += Math.hypot(x - pts[i - 1][0], y - pts[i - 1][1]);
  }
  const w = x1 - x0, h = y1 - y0, diag = Math.hypot(w, h);
  if (diag * ppx < 18) return null;
  const [sx, sy] = pts[0], [ex, ey] = pts[pts.length - 1];
  const chord = Math.hypot(ex - sx, ey - sy);

  // Straight line.
  if (chord > 0.72 * L) {
    let dev = 0;
    for (const [x, y] of pts) dev = Math.max(dev, Math.abs((x - sx) * (ey - sy) - (y - sy) * (ex - sx)) / (chord || 1));
    if (dev < Math.max(0.06 * chord, 3 / ppx)) {
      let ang = Math.atan2(ey - sy, ex - sx);
      const step = Math.PI / 4, snapped = Math.round(ang / step) * step;
      if (Math.abs(snapped - ang) < (5 * Math.PI) / 180) ang = snapped;
      return { kind: 'line', p: toFlat([[sx, sy], [sx + Math.cos(ang) * chord, sy + Math.sin(ang) * chord]], p) };
    }
    return null;
  }

  // Closed shapes only from here on.
  if (chord > Math.max(0.25 * diag, 0.2 * L)) return null;
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, rx = w / 2 || 1, ry = h / 2 || 1;
  let err = 0;
  for (const [x, y] of pts) err += Math.abs(Math.hypot((x - cx) / rx, (y - cy) / ry) - 1);
  err /= pts.length;
  let corners = rdp(pts, 0.085 * diag);
  if (corners.length > 2 && Math.hypot(corners[0][0] - corners[corners.length - 1][0], corners[0][1] - corners[corners.length - 1][1]) < 0.2 * diag) corners = corners.slice(0, -1);
  // Merge corners that sit close together.
  corners = corners.filter((c, i) => i === 0 || Math.hypot(c[0] - corners[i - 1][0], c[1] - corners[i - 1][1]) > 0.12 * diag);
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
  if (n >= 5 && err < 0.16) return ellipse();
  if (n <= 2) return err < 0.2 ? ellipse() : null;
  if (n === 3) return { kind: 'triangle', p: toFlat([...corners, corners[0]], p) };
  if (n === 4) {
    const angles = corners.map((c, i) => {
      const a = corners[(i + 3) % 4], b = corners[(i + 1) % 4];
      const v1 = [a[0] - c[0], a[1] - c[1]], v2 = [b[0] - c[0], b[1] - c[1]];
      return Math.acos(Math.max(-1, Math.min(1, (v1[0] * v2[0] + v1[1] * v2[1]) / (Math.hypot(...v1) * Math.hypot(...v2) || 1))));
    });
    const square = angles.every((a) => Math.abs(a - Math.PI / 2) < (20 * Math.PI) / 180);
    const e0 = Math.atan2(corners[1][1] - corners[0][1], corners[1][0] - corners[0][0]);
    const axis = Math.abs(Math.sin(2 * e0)) < Math.sin((10 * Math.PI) / 180);
    if (square && axis) return { kind: 'rectangle', p: toFlat([[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]], p) };
    return { kind: 'quad', p: toFlat([...corners, corners[0]], p) };
  }
  if (err < 0.2) return ellipse();
  if (n <= 8) return { kind: 'polygon', p: toFlat([...corners, corners[0]], p) };
  return null;
}
