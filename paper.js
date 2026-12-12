// Paper: page sizes, paper colours, page templates (blank, lined, grid, dotted,
// narrow ruled, Cornell, music, to-do, fine grid) and note margins on PDF pages.

export const SIZES = {
  a4: { name: 'A4', w: 595, h: 842 },
  letter: { name: 'US Letter', w: 612, h: 792 },
  a5: { name: 'A5', w: 420, h: 595 },
  board: { name: 'Whiteboard', w: 2400, h: 1600 },
};
export function pageSize(size, orient) {
  const s = SIZES[size] || SIZES.a4;
  if (size === 'board') return { w: s.w, h: s.h };
  return orient === 'landscape' ? { w: s.h, h: s.w } : { w: s.w, h: s.h };
}

export const PAPERS = [
  { id: 'blank', name: 'Blank' },
  { id: 'lined', name: 'Lined' },
  { id: 'narrow', name: 'Narrow' },
  { id: 'grid', name: 'Grid' },
  { id: 'fine', name: 'Fine grid' },
  { id: 'dotted', name: 'Dotted' },
  { id: 'cornell', name: 'Cornell' },
  { id: 'todo', name: 'To-do' },
  { id: 'music', name: 'Music' },
];
export const PAPER_COLORS = {
  white: { name: 'White', fill: '#ffffff' },
  cream: { name: 'Cream', fill: '#fbf6e6' },
  grey: { name: 'Grey', fill: '#f1f2f4' },
};

const LINE = '#c9d4e2';
const LINE_PDF = [0.788, 0.831, 0.886];
const DARK = '#9aa6b6';
const DARK_PDF = [0.604, 0.651, 0.714];
const MARGIN = '#efb7b7';
const MARGIN_PDF = [0.937, 0.718, 0.718];
const DOT = '#a9b4c2';
const DOT_PDF = [0.663, 0.706, 0.761];
const LINED = { gap: 24, top: 72 };
const DOTS = { gap: 18, r: 0.95 };

export function paperFill(page) {
  return (PAPER_COLORS[page.color] || PAPER_COLORS.white).fill;
}

// The pattern as groups of lines [x0, y0, x1, y1] in page points, each group
// with its colour and width; dots separately.
function pattern(page) {
  const { w, h } = page;
  const groups = [];
  const lines = (color, pdf, width, list) => { if (list.length) groups.push({ color, pdf, width, list }); };
  const ruled = (gap, top, x0 = 0, x1 = w, y1 = h - 12) => {
    const out = [];
    for (let y = top; y < y1; y += gap) out.push([x0, y, x1, y]);
    return out;
  };
  const grid = (g) => {
    const out = [];
    const ox = (w % g) / 2, oy = (h % g) / 2;
    for (let x = ox; x <= w; x += g) out.push([x, 0, x, h]);
    for (let y = oy; y <= h; y += g) out.push([0, y, w, y]);
    return out;
  };
  switch (page.paper) {
    case 'lined': lines(LINE, LINE_PDF, 0.6, ruled(LINED.gap, LINED.top)); break;
    case 'narrow':
      lines(LINE, LINE_PDF, 0.55, ruled(18, 72));
      lines(MARGIN, MARGIN_PDF, 0.8, [[Math.min(64, w * 0.12), 0, Math.min(64, w * 0.12), h]]);
      break;
    case 'grid': lines(LINE, LINE_PDF, 0.5, grid(18)); break;
    case 'fine': lines(LINE, LINE_PDF, 0.4, grid(14.17)); break;
    case 'cornell': {
      const cue = Math.round(w * 0.3), sum = Math.round(h * 0.8), top = 64;
      lines(LINE, LINE_PDF, 0.6, ruled(24, top + 24, cue, w, sum - 6));
      lines(DARK, DARK_PDF, 1.1, [[0, top, w, top], [cue, top, cue, sum], [0, sum, w, sum]]);
      break;
    }
    case 'todo': {
      const out = [], boxes = [];
      for (let y = 84; y < h - 24; y += 30) {
        out.push([52, y, w - 28, y]);
        const s = 12, bx = 28, by = y - 15;
        boxes.push([bx, by, bx + s, by], [bx + s, by, bx + s, by + s], [bx + s, by + s, bx, by + s], [bx, by + s, bx, by]);
      }
      lines(LINE, LINE_PDF, 0.6, out);
      lines(DARK, DARK_PDF, 0.9, boxes);
      break;
    }
    case 'music': {
      const out = [];
      for (let top = 72; top + 28 < h - 40; top += 64) {
        for (let k = 0; k < 5; k++) out.push([36, top + k * 7, w - 36, top + k * 7]);
      }
      lines(DARK, DARK_PDF, 0.6, out);
      break;
    }
    default: break;
  }
  return groups;
}
function patternDots(page) {
  const { w, h } = page;
  const g = DOTS.gap;
  const ox = (w % g) / 2 || g / 2, oy = (h % g) / 2 || g / 2;
  return { ox, oy, g };
}

// Where an imported PDF page sits on a page that has a note margin.
export function bgRect(page) {
  const e = page.ext;
  if (!e) return { x: 0, y: 0, w: page.w, h: page.h };
  return { x: e.side === 'left' ? e.w : 0, y: 0, w: page.w - e.w, h: page.h };
}
// The note margin itself, as a small "page" with its own paper.
export function extRect(page) {
  const e = page.ext;
  if (!e) return null;
  return { x: e.side === 'left' ? 0 : page.w - e.w, y: 0, w: e.w, h: page.h, paper: e.paper || 'lined' };
}

// Draws the paper colour and pattern. The canvas transform maps page points to
// pixels; `ppx` is device pixels per point; `view` limits drawing to [x0, y0, x1, y1].
export function drawPaper(ctx, page, ppx, view, opts = {}) {
  const v = view || [0, 0, page.w, page.h];
  if (!opts.noFill) {
    ctx.fillStyle = paperFill(page);
    ctx.fillRect(0, 0, page.w, page.h);
  }
  const groups = pattern(page);
  for (const g of groups) {
    ctx.strokeStyle = g.color;
    // Never thinner than one device pixel, so lines stay visible when zoomed out.
    ctx.lineWidth = Math.max(g.width, 0.9 / ppx);
    ctx.beginPath();
    for (const [x0, y0, x1, y1] of g.list) {
      if (Math.max(x0, x1) < v[0] || Math.min(x0, x1) > v[2] || Math.max(y0, y1) < v[1] || Math.min(y0, y1) > v[3]) continue;
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
    }
    ctx.stroke();
  }
  if (page.paper === 'dotted') {
    const { ox, oy, g } = patternDots(page);
    const r = Math.max(DOTS.r, 0.8 / ppx);
    ctx.fillStyle = DOT;
    ctx.beginPath();
    const ix0 = Math.max(0, Math.floor((v[0] - ox) / g)), ix1 = Math.min(Math.floor((page.w - ox) / g), Math.ceil((v[2] - ox) / g));
    const iy0 = Math.max(0, Math.floor((v[1] - oy) / g)), iy1 = Math.min(Math.floor((page.h - oy) / g), Math.ceil((v[3] - oy) / g));
    const square = r * ppx < 1.6;
    for (let iy = iy0; iy <= iy1; iy++) {
      const y = oy + iy * g;
      for (let ix = ix0; ix <= ix1; ix++) {
        const x = ox + ix * g;
        if (square) ctx.rect(x - r, y - r, r * 2, r * 2);
        else { ctx.moveTo(x + r, y); ctx.arc(x, y, r, 0, Math.PI * 2); }
      }
    }
    ctx.fill();
  }
}

// Paper for a whole page: its own pattern (on plain pages, or on top of a PDF
// when chosen), and the lined note margin of a widened PDF page.
export function drawPagePaper(ctx, page, ppx, view) {
  if (!page.bg) {
    drawPaper(ctx, page, ppx, view, { noFill: true });
  } else if (page.paper && page.paper !== 'blank') {
    const r = bgRect(page);
    ctx.save();
    ctx.translate(r.x, 0);
    drawPaper(ctx, { ...page, w: r.w, ext: null }, ppx, view && [view[0] - r.x, view[1], view[2] - r.x, view[3]], { noFill: true });
    ctx.restore();
  }
  const e = extRect(page);
  if (e) {
    ctx.save();
    ctx.translate(e.x, 0);
    ctx.fillStyle = paperFill(page);
    ctx.fillRect(0, 0, e.w, e.h);
    drawPaper(ctx, { w: e.w, h: e.h, paper: e.paper }, ppx, view && [view[0] - e.x, view[1], view[2] - e.x, view[3]], { noFill: true });
    // A soft edge where the PDF page meets the margin.
    ctx.fillStyle = 'rgba(40,50,70,0.10)';
    ctx.fillRect(page.ext.side === 'left' ? e.w - 0.8 : 0, 0, 0.8, e.h);
    ctx.restore();
  }
}

// The pattern for export, in page coordinates: groups of lines to stroke,
// dots (drawn as round-capped points), with colours (0..1 RGB) and widths.
export function paperOpsInfo(page, offsetX = 0) {
  const groups = pattern(page).map((g) => ({
    color: g.pdf, width: g.width, list: g.list.map(([a, b, c, d]) => [a + offsetX, b, c + offsetX, d]),
  }));
  const dots = [];
  if (page.paper === 'dotted') {
    const { ox, oy, g } = patternDots(page);
    for (let y = oy; y <= page.h; y += g) for (let x = ox; x <= page.w; x += g) dots.push([x + offsetX, y]);
  }
  return { groups, dots, dotColor: DOT_PDF, dotWidth: DOTS.r * 2 };
}

export function hexToRgb01(hex) {
  const v = parseInt(String(hex).slice(1, 7), 16);
  return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
}
