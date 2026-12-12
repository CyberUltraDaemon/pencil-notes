// Neatens hand-drawn chemical structures, skeletal and displayed formulas alike.
// Bonds become straight and equal in length at tidy angles: multiples of 30°
// for skeletal formulas, 90° (or 45°) for displayed ones. Rings become
// regular, and fused rings share their edge. Double and triple bonds become
// evenly spaced parallel lines; double bonds in rings sit on the inside.
// Letters (atom labels such as C, H, OH, Cl) stay as written and move with
// their atom. Benzene circles are centred in their ring.
import { rdp, resample } from './shapes.js';
import { newId } from './ink.js';

const DEG = Math.PI / 180;
const dist = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const median = (arr) => { const s = arr.slice().sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : 0; };

function strokePts(it) {
  const p = it.p, out = [];
  for (let i = 0; i + 2 < p.length; i += 3) out.push([p[i], p[i + 1]]);
  return out;
}
function bboxOf(pts) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of pts) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  return { x0, y0, x1, y1, w: x1 - x0, h: y1 - y0 };
}
// Smallest turn at each corner of a polyline (radians); closed lines wrap round.
function turns(poly, closed) {
  const out = [], n = poly.length;
  for (let i = closed ? 0 : 1; i < (closed ? n : n - 1); i++) {
    const a = poly[(i - 1 + n) % n], b = poly[i], c = poly[(i + 1) % n];
    out.push(Math.abs(wrap(Math.atan2(c[1] - b[1], c[0] - b[0]) - Math.atan2(b[1] - a[1], b[0] - a[0]))));
  }
  return out;
}
function segDist(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy || 1;
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2));
  return { d: Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy), t };
}
// True when two segments cross well inside both (as in a "+" or "x"); bonds
// that overshoot a little where they meet do not count.
function crosses(a, b, c, d) {
  const r = [b[0] - a[0], b[1] - a[1]], s = [d[0] - c[0], d[1] - c[1]];
  const den = r[0] * s[1] - r[1] * s[0];
  if (Math.abs(den) < 1e-9) return false;
  const t = ((c[0] - a[0]) * s[1] - (c[1] - a[1]) * s[0]) / den;
  const u = ((c[0] - a[0]) * r[1] - (c[1] - a[1]) * r[0]) / den;
  return t > 0.2 && t < 0.8 && u > 0.2 && u < 0.8;
}
// How unevenly a closed stroke bends: about 1-2 for a circle, 3+ for a polygon
// (measured on a smoothed copy, so pen wobble doesn't count).
function cornerRatio(pts) {
  let R = resample(pts, 49).slice(0, 48);
  const n = R.length;
  R = R.map((_, i) => {
    let x = 0, y = 0;
    for (let k = -1; k <= 1; k++) { const q = R[(i + k + n) % n]; x += q[0]; y += q[1]; }
    return [x / 3, y / 3];
  });
  const t = [];
  for (let i = 0; i < n; i++) {
    const a = R[(i - 2 + n) % n], b = R[i], c = R[(i + 2) % n];
    t.push(Math.abs(wrap(Math.atan2(c[1] - b[1], c[0] - b[0]) - Math.atan2(b[1] - a[1], b[0] - a[0]))));
  }
  const mean = t.reduce((x, y) => x + y, 0) / n || 1;
  return Math.max(...t) / mean;
}
// The usual bond length: the group of similar lengths that carries most of
// the drawing (longer pieces count more, so many small letters don't win).
function bondLength(lens) {
  let best = 0, bestScore = -1;
  for (const li of lens) {
    let score = 0;
    for (const lj of lens) if (lj >= 0.75 * li && lj <= 1.33 * li) score += lj ** 1.5;
    if (score > bestScore) { bestScore = score; best = li; }
  }
  return median(lens.filter((l) => l >= 0.75 * best && l <= 1.33 * best));
}
function lineFlat(a, b) {
  const out = [];
  for (let i = 0; i <= 5; i++) out.push(a[0] + ((b[0] - a[0]) * i) / 5, a[1] + ((b[1] - a[1]) * i) / 5, 0.5);
  return Float32Array.from(out);
}

// items: the selected page items. Returns { items, bonds, rings } with the
// neatened items that replace them, or null when no structure was found.
export function neatenStructure(items) {
  const strokes = items.filter((it) => it.t === 'pen' && it.p && it.p.length >= 6);
  if (!strokes.length) return null;
  const info = strokes.map((it) => {
    const pts = strokePts(it);
    const b = bboxOf(pts), diag = Math.hypot(b.w, b.h) || 1;
    let L = 0;
    for (let i = 1; i < pts.length; i++) L += dist(pts[i - 1], pts[i]);
    const closed = pts.length > 4 && dist(pts[0], pts[pts.length - 1]) < Math.max(0.25 * diag, 0.2 * L);
    let poly = rdp(pts, Math.max(0.8, 0.06 * diag));
    if (closed && poly.length > 3 && dist(poly[0], poly[poly.length - 1]) < 0.25 * diag) poly = poly.slice(0, -1);
    const c = [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2];
    const radii = pts.map((p) => dist(p, c)), R = radii.reduce((s, r) => s + r, 0) / radii.length || 1;
    const round = radii.reduce((s, r) => s + Math.abs(r - R), 0) / radii.length / R;
    const segs = [];
    for (let i = 1; i < poly.length; i++) segs.push([poly[i - 1], poly[i]]);
    if (closed && poly.length > 2) segs.push([poly[poly.length - 1], poly[0]]);
    const sharp = turns(poly, closed && poly.length > 2).every((t) => t > 30 * DEG);
    return { it, pts, b, size: Math.max(b.w, b.h), L, closed, poly, segs, sharp, centre: c, R, round, kind: 'label' };
  });

  // How long a bond is.
  const lens = [];
  for (const s of info) if (s.sharp) for (const [a, b] of s.segs) lens.push(dist(a, b));
  const Lref = lens.length ? bondLength(lens) : 0;
  if (!Lref) return null;

  for (const s of info) {
    if (s.closed && s.round < 0.15 && s.size >= 0.45 * Lref && cornerRatio(s.pts) < 2.3) s.kind = 'circle';
    else if (s.sharp && s.size >= 0.6 * Lref && s.segs.length <= 14 && s.segs.every(([a, b]) => dist(a, b) >= 0.42 * Lref)) s.kind = 'bond';
  }
  // Short strokes that meet another short stroke in its middle, or cross it,
  // are letters (H, T, F, +), not bonds: bonds only meet at their ends.
  const shortish = info.filter((s) => s.kind === 'bond' && s.segs.length === 1 && s.size < 0.75 * Lref);
  for (const A of shortish) {
    for (const B of info) {
      if (A === B || B.kind === 'circle' || B.size > 0.9 * Lref || !B.segs.length) continue;
      const [a0, a1] = A.segs[0];
      const touches = B.segs.some(([b0, b1]) => [a0, a1].some((e) => { const q = segDist(e, b0, b1); return q.d < 0.15 * Lref && q.t > 0.2 && q.t < 0.8; }));
      const cross = B.segs.some(([b0, b1]) => crosses(a0, a1, b0, b1));
      if (touches || cross) { A.kind = 'label'; if (B.kind === 'bond') B.kind = 'label'; }
    }
  }
  const bonds = info.filter((s) => s.kind === 'bond');
  if (!bonds.length) return null;

  // Atom labels: letters close together form one label (CH3, OH, Cl).
  const labels = [];
  for (const s of info.filter((x) => x.kind === 'label')) {
    const g = 0.22 * Lref;
    let host = labels.find((lb) => s.b.x0 <= lb.x1 + g && s.b.x1 >= lb.x0 - g && s.b.y0 <= lb.y1 + g && s.b.y1 >= lb.y0 - g);
    if (!host) { host = { x0: s.b.x0, y0: s.b.y0, x1: s.b.x1, y1: s.b.y1, strokes: [] }; labels.push(host); }
    host.strokes.push(s);
    host.x0 = Math.min(host.x0, s.b.x0); host.y0 = Math.min(host.y0, s.b.y0); host.x1 = Math.max(host.x1, s.b.x1); host.y1 = Math.max(host.y1, s.b.y1);
  }
  // Labels that grew into each other join up.
  for (let i = 0; i < labels.length; i++) {
    for (let j = labels.length - 1; j > i; j--) {
      const a = labels[i], b = labels[j], g = 0.22 * Lref;
      if (b.x0 <= a.x1 + g && b.x1 >= a.x0 - g && b.y0 <= a.y1 + g && b.y1 >= a.y0 - g) {
        a.strokes.push(...b.strokes);
        a.x0 = Math.min(a.x0, b.x0); a.y0 = Math.min(a.y0, b.y0); a.x1 = Math.max(a.x1, b.x1); a.y1 = Math.max(a.y1, b.y1);
        labels.splice(j, 1);
      }
    }
  }

  // Nodes: atom labels, and the corners where bonds meet.
  const nodes = labels.map((lb) => ({ label: lb, x: (lb.x0 + lb.x1) / 2, y: (lb.y0 + lb.y1) / 2, hw: (lb.x1 - lb.x0) / 2, hh: (lb.y1 - lb.y0) / 2 }));
  const ends = [];
  const segments = [];
  for (const s of bonds) {
    for (const [a, b] of s.segs) {
      const seg = { a, b, src: s.it, na: -1, nb: -1 };
      segments.push(seg);
      ends.push({ p: a, seg, key: 'na' }, { p: b, seg, key: 'nb' });
    }
  }
  const nearLabel = (p) => {
    let best = -1, bd = 0.38 * Lref;
    nodes.forEach((n, i) => {
      if (!n.label) return;
      const dx = Math.max(n.label.x0 - p[0], 0, p[0] - n.label.x1), dy = Math.max(n.label.y0 - p[1], 0, p[1] - n.label.y1);
      const d = Math.hypot(dx, dy);
      if (d < bd) { bd = d; best = i; }
    });
    return best;
  };
  const loose = [];
  for (const e of ends) {
    const li = nearLabel(e.p);
    if (li >= 0) e.seg[e.key] = li; else loose.push(e);
  }
  // Corners: bond ends that meet (union-find).
  const parent = loose.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (let i = 0; i < loose.length; i++) {
    for (let j = i + 1; j < loose.length; j++) if (dist(loose[i].p, loose[j].p) < 0.32 * Lref) parent[find(i)] = find(j);
  }
  const groups = new Map();
  loose.forEach((e, i) => { const r = find(i); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(e); });
  for (const members of groups.values()) {
    const idx = nodes.length;
    nodes.push({ x: members.reduce((s, e) => s + e.p[0], 0) / members.length, y: members.reduce((s, e) => s + e.p[1], 0) / members.length });
    for (const e of members) e.seg[e.key] = idx;
  }

  // Bonds between pairs of nodes; parallel lines make double and triple bonds.
  const edges = new Map();
  for (const sg of segments) {
    if (sg.na === sg.nb) continue;
    const key = Math.min(sg.na, sg.nb) + '-' + Math.max(sg.na, sg.nb);
    if (!edges.has(key)) edges.set(key, { u: Math.min(sg.na, sg.nb), v: Math.max(sg.na, sg.nb), mult: 0, src: sg.src, side: 0 });
    edges.get(key).mult = Math.min(3, edges.get(key).mult + 1);
  }
  // In skeletal formulas the second line of a double bond floats beside the
  // first: it touches nothing else.
  const degree = (i) => [...edges.values()].filter((e) => e.u === i || e.v === i).length;
  for (const [key, e] of [...edges]) {
    const A = nodes[e.u], B = nodes[e.v];
    if (e.mult !== 1 || A.label || B.label || degree(e.u) !== 1 || degree(e.v) !== 1) continue;
    const da = Math.atan2(B.y - A.y, B.x - A.x), len = Math.hypot(B.x - A.x, B.y - A.y), mid = [(A.x + B.x) / 2, (A.y + B.y) / 2];
    let host = null;
    for (const [k2, m] of edges) {
      if (k2 === key) continue;
      const P = nodes[m.u], Q = nodes[m.v];
      const dm = Math.atan2(Q.y - P.y, Q.x - P.x);
      if (Math.abs(Math.sin(da - dm)) > Math.sin(14 * DEG)) continue;
      const q = segDist(mid, [P.x, P.y], [Q.x, Q.y]);
      if (q.d > 0.5 * Lref || q.d < 0.05 * Lref || q.t <= 0.05 || q.t >= 0.95) continue;
      const mlen = Math.hypot(Q.x - P.x, Q.y - P.y);
      if (len < 0.35 * mlen) continue;
      host = { m, side: Math.sign((Q.x - P.x) * (mid[1] - P.y) - (Q.y - P.y) * (mid[0] - P.x)) };
      break;
    }
    if (host) {
      host.m.mult = Math.min(3, host.m.mult + 1);
      host.m.side = host.side;
      edges.delete(key);
      nodes[e.u].gone = nodes[e.v].gone = true;
    }
  }
  const E = [...edges.values()];
  if (!E.length) return null;
  const adj = new Map();
  nodes.forEach((n, i) => { if (!n.gone) adj.set(i, new Set()); });
  for (const e of E) { adj.get(e.u).add(e.v); adj.get(e.v).add(e.u); }

  const Lb = median(E.map((e) => Math.hypot(nodes[e.v].x - nodes[e.u].x, nodes[e.v].y - nodes[e.u].y)));
  // Tidy angles: 90° for displayed formulas, 30° for skeletal, 45° in between.
  const dirs = E.map((e) => Math.atan2(nodes[e.v].y - nodes[e.u].y, nodes[e.v].x - nodes[e.u].x));
  const dev = (step) => dirs.reduce((s, a) => s + Math.abs(wrap(a - Math.round(a / step) * step)), 0) / dirs.length;
  const schemes = [[90 * DEG, 0], [45 * DEG, 3 * DEG], [30 * DEG, 2.5 * DEG]];
  const step = schemes.reduce((b, s) => (dev(s[0]) + s[1] < dev(b[0]) + b[1] ? s : b))[0];

  // Rings: the shortest way round from each bond back to itself.
  const rings = [], seen = new Set();
  for (const e of E) {
    const prev = new Map([[e.u, -1]]), q = [e.u];
    while (q.length && !prev.has(e.v)) {
      const x = q.shift();
      for (const y of adj.get(x)) {
        if (prev.has(y) || (x === e.u && y === e.v)) continue;
        prev.set(y, x);
        q.push(y);
      }
    }
    if (!prev.has(e.v)) continue;
    const ring = [];
    for (let x = e.v; x !== -1; x = prev.get(x)) ring.push(x);
    if (ring.length < 3 || ring.length > 8) continue;
    const key = ring.slice().sort((a, b) => a - b).join(',');
    if (!seen.has(key)) { seen.add(key); rings.push(ring); }
  }

  const pos = new Map();
  const P = (i) => pos.get(i);
  const ringPlace = (ring) => {
    const k = ring.length, R = Lb / (2 * Math.sin(Math.PI / k)), apo = Lb / (2 * Math.tan(Math.PI / k));
    const placed = ring.filter((i) => pos.has(i));
    const oc = [ring.reduce((s, i) => s + nodes[i].x, 0) / k, ring.reduce((s, i) => s + nodes[i].y, 0) / k];
    let area = 0;
    for (let i = 0; i < k; i++) { const a = nodes[ring[i]], b = nodes[ring[(i + 1) % k]]; area += a.x * b.y - b.x * a.y; }
    const dir = area > 0 ? 1 : -1, dstep = (2 * Math.PI) / k;
    let C, phi0, i0 = 0;
    const shared = placed.length >= 2 ? ring.findIndex((i, j) => pos.has(i) && pos.has(ring[(j + 1) % k])) : -1;
    if (shared >= 0) {
      // A fused ring: build it on the far side of the shared bond.
      const A = P(ring[shared]), B = P(ring[(shared + 1) % k]);
      const M = [(A[0] + B[0]) / 2, (A[1] + B[1]) / 2], len = dist(A, B) || 1;
      let n = [-(B[1] - A[1]) / len, (B[0] - A[0]) / len];
      if ((oc[0] - M[0]) * n[0] + (oc[1] - M[1]) * n[1] < 0) n = [-n[0], -n[1]];
      C = [M[0] + n[0] * apo, M[1] + n[1] * apo];
      i0 = shared;
      phi0 = Math.atan2(A[1] - C[1], A[0] - C[0]);
      const a1 = phi0 + dstep, a2 = phi0 - dstep;
      const step1 = Math.hypot(C[0] + R * Math.cos(a1) - B[0], C[1] + R * Math.sin(a1) - B[1]);
      const step2 = Math.hypot(C[0] + R * Math.cos(a2) - B[0], C[1] + R * Math.sin(a2) - B[1]);
      const d = step1 < step2 ? dstep : -dstep;
      ring.forEach((_, j) => { const id = ring[(i0 + j) % k]; if (!pos.has(id)) pos.set(id, [C[0] + R * Math.cos(phi0 + d * j), C[1] + R * Math.sin(phi0 + d * j)]); });
      return;
    }
    if (placed.length === 1) {
      // Shares one atom: grow it out from that atom.
      const s = placed[0], S = P(s);
      let a = Math.atan2(oc[1] - nodes[s].y, oc[0] - nodes[s].x);
      a = Math.round(a / step) * step;
      C = [S[0] + Math.cos(a) * R, S[1] + Math.sin(a) * R];
      i0 = ring.indexOf(s);
      phi0 = Math.atan2(S[1] - C[1], S[0] - C[0]);
    } else {
      C = oc;
      let sx = 0, sy = 0;
      ring.forEach((i, j) => { const a = Math.atan2(nodes[i].y - C[1], nodes[i].x - C[0]) - dir * dstep * j; sx += Math.cos(a); sy += Math.sin(a); });
      const snap = k === 6 ? 30 * DEG : k === 5 ? 18 * DEG : k === 4 ? 45 * DEG : k === 3 ? 30 * DEG : 15 * DEG;
      phi0 = Math.round(Math.atan2(sy, sx) / snap) * snap;
    }
    ring.forEach((_, j) => { const id = ring[(i0 + j) % k]; if (!pos.has(id)) pos.set(id, [C[0] + R * Math.cos(phi0 + dir * dstep * j), C[1] + R * Math.sin(phi0 + dir * dstep * j)]); });
  };
  const todo = rings.slice().sort((a, b) => b.length - a.length);
  while (todo.length) {
    let i = todo.findIndex((r) => r.filter((x) => pos.has(x)).length >= 2);
    if (i < 0) i = todo.findIndex((r) => r.some((x) => pos.has(x)));
    if (i < 0) i = 0;
    ringPlace(todo.splice(i, 1)[0]);
  }
  // Everything else grows out from what is placed, one bond at a time.
  const grow = (queue) => {
    while (queue.length) {
      const u = queue.shift();
      for (const v of adj.get(u)) {
        if (pos.has(v)) continue;
        const a0 = Math.atan2(nodes[v].y - nodes[u].y, nodes[v].x - nodes[u].x);
        const cands = [];
        for (let a = -Math.PI; a < Math.PI - 1e-9; a += step) cands.push(a);
        cands.sort((x, y) => Math.abs(wrap(x - a0)) - Math.abs(wrap(y - a0)));
        const used = [...adj.get(u)].filter((w) => pos.has(w)).map((w) => Math.atan2(P(w)[1] - P(u)[1], P(w)[0] - P(u)[0]));
        let pick = cands[0];
        for (const a of cands.slice(0, 5)) {
          if (used.some((b) => Math.abs(wrap(a - b)) < 25 * DEG)) continue;
          const at = [P(u)[0] + Math.cos(a) * Lb, P(u)[1] + Math.sin(a) * Lb];
          if ([...pos.values()].some((q) => dist(q, at) < 0.45 * Lb)) continue;
          pick = a;
          break;
        }
        pos.set(v, [P(u)[0] + Math.cos(pick) * Lb, P(u)[1] + Math.sin(pick) * Lb]);
        queue.push(v);
      }
    }
  };
  grow([...pos.keys()]);
  for (const i of adj.keys()) {
    if (pos.has(i)) continue;
    // A new piece without rings: start from its busiest atom, where it was drawn.
    const comp = [i], seenC = new Set([i]);
    for (let j = 0; j < comp.length; j++) for (const y of adj.get(comp[j])) if (!seenC.has(y)) { seenC.add(y); comp.push(y); }
    const root = comp.reduce((b, x) => (adj.get(x).size > adj.get(b).size ? x : b), comp[0]);
    pos.set(root, [nodes[root].x, nodes[root].y]);
    grow([root]);
  }
  // Keep each piece where it was drawn.
  const done = new Set();
  for (const i of adj.keys()) {
    if (done.has(i)) continue;
    const comp = [i];
    done.add(i);
    for (let j = 0; j < comp.length; j++) for (const y of adj.get(comp[j])) if (!done.has(y)) { done.add(y); comp.push(y); }
    let dx = 0, dy = 0;
    for (const x of comp) { dx += nodes[x].x - P(x)[0]; dy += nodes[x].y - P(x)[1]; }
    dx /= comp.length; dy /= comp.length;
    for (const x of comp) pos.set(x, [P(x)[0] + dx, P(x)[1] + dy]);
  }

  // Build the new strokes.
  const out = items.filter((it) => !strokes.includes(it));
  const ringOf = (e) => rings.find((r) => { const d = Math.abs(r.indexOf(e.u) - r.indexOf(e.v)); return r.includes(e.u) && r.includes(e.v) && (d === 1 || d === r.length - 1); });
  const centreOf = (r) => [r.reduce((s, i) => s + P(i)[0], 0) / r.length, r.reduce((s, i) => s + P(i)[1], 0) / r.length];
  const line = (A, B, src) => {
    const it = { id: newId(), t: 'pen', c: src.c, s: src.s, p: lineFlat(A, B) };
    if (src.st) it.st = src.st;
    return it;
  };
  for (const e of E) {
    let A = P(e.u), B = P(e.v);
    const len = dist(A, B) || 1, ux = (B[0] - A[0]) / len, uy = (B[1] - A[1]) / len;
    // Leave a little gap at atom labels.
    const trim = (n) => (nodes[n].label ? 0.9 * (Math.abs(ux) * nodes[n].hw + Math.abs(uy) * nodes[n].hh) + 0.07 * Lb : 0);
    let ta = trim(e.u), tb = trim(e.v);
    if (ta + tb > 0.75 * len) { const f = (0.75 * len) / (ta + tb); ta *= f; tb *= f; }
    A = [A[0] + ux * ta, A[1] + uy * ta];
    B = [B[0] - ux * tb, B[1] - uy * tb];
    const nx = -uy, ny = ux;
    const off = (d, cut) => line([A[0] + nx * d + ux * cut, A[1] + ny * d + uy * cut], [B[0] + nx * d - ux * cut, B[1] + ny * d - uy * cut], e.src);
    const ring = e.mult === 2 ? ringOf(e) : null;
    if (e.mult === 1) out.push(line(A, B, e.src));
    else if (e.mult === 2 && (ring || e.side)) {
      let side = e.side;
      if (ring) { const C = centreOf(ring); side = Math.sign((C[0] - A[0]) * nx + (C[1] - A[1]) * ny) || 1; }
      out.push(line(A, B, e.src), off(side * 0.17 * Lb, 0.13 * Lb));
    } else if (e.mult === 2) out.push(off(-0.075 * Lb, 0), off(0.075 * Lb, 0));
    else out.push(off(-0.13 * Lb, 0), line(A, B, e.src), off(0.13 * Lb, 0));
  }
  // Letters move with their atom.
  nodes.forEach((n, i) => {
    if (!n.label) return;
    const to = pos.get(i), dx = to ? to[0] - n.x : 0, dy = to ? to[1] - n.y : 0;
    for (const s of n.label.strokes) {
      if (!dx && !dy) { out.push(s.it); continue; }
      const p = Float32Array.from(s.it.p);
      for (let j = 0; j + 2 < p.length; j += 3) { p[j] += dx; p[j + 1] += dy; }
      out.push({ ...s.it, p });
    }
  });
  // Benzene circles sit in the middle of their ring.
  for (const s of info.filter((x) => x.kind === 'circle')) {
    const r = rings.find((rg) => { const oc = [rg.reduce((a, i) => a + nodes[i].x, 0) / rg.length, rg.reduce((a, i) => a + nodes[i].y, 0) / rg.length]; return dist(oc, s.centre) < 0.5 * Lb; });
    if (!r) { out.push(s.it); continue; }
    const C = centreOf(r), rad = 0.6 * (Lb / (2 * Math.tan(Math.PI / r.length))), pts = [];
    for (let i = 0; i <= 48; i++) { const a = (i / 48) * Math.PI * 2; pts.push(C[0] + Math.cos(a) * rad, C[1] + Math.sin(a) * rad, 0.5); }
    out.push({ ...s.it, id: newId(), p: Float32Array.from(pts) });
  }
  return { items: out, bonds: E.length, rings: rings.length };
}
