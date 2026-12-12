// Backup files: everything needed to restore notebooks on this or another
// device (there is no cloud sync). One file holds:
//   "PNOTES01", a 4-byte header length, a JSON header, then binary data
//   (ink points as 32-bit floats; imported PDFs, pictures and recordings),
//   each part 4-byte aligned.
// Format 2 adds text boxes, pictures, tape, links, folders, stickers and study
// sets; format 1 backups can still be read.
import { db, getFile } from './store.js';

const MAGIC = 'PNOTES01';
const enc = new TextEncoder();

// Files (PDFs, pictures, recordings) that notebooks, stickers and study sets use.
export function filesUsedBy({ notebooks = [], inkById = new Map(), stickers = [], study = [] }) {
  const ids = new Set();
  const fromItems = (items) => { for (const it of items || []) if (it.t === 'img' && it.src) ids.add(it.src); };
  for (const nb of notebooks) {
    for (const m of nb.pages) {
      if (m.bg) ids.add(m.bg.file);
      if (m.bgImg) ids.add(m.bgImg);
      if (m.tpl) ids.add(m.tpl);
      fromItems(inkById.get(m.id));
    }
    for (const r of nb.recordings || []) ids.add(r.file);
  }
  for (const s of stickers) fromItems(s.items);
  for (const set of study) for (const c of set.cards || []) { if (c.front?.img) ids.add(c.front.img); if (c.back?.img) ids.add(c.back.img); }
  return ids;
}

// Builds a backup of the given notebooks (and, for a full backup, folders,
// stickers and study sets). Resolves to a Blob.
export async function makeBackup(notebooks, onProgress, extra = {}) {
  const parts = [];
  let offset = 0;
  const pushPart = (data, size) => {
    const at = offset;
    parts.push(data);
    offset += size;
    const pad = (4 - (offset % 4)) % 4;
    if (pad) { parts.push(new Uint8Array(pad)); offset += pad; }
    return at;
  };
  // Items: ink points go to the binary part, everything else stays as JSON.
  const packItems = (items) => {
    let n = 0;
    for (const s of items) if (s.p) n += s.p.length;
    const block = new Float32Array(n);
    let k = 0;
    const list = items.map((s) => {
      if (!s.p) return s;
      block.set(s.p, k);
      k += s.p.length;
      const e = { ...s, n: s.p.length };
      delete e.p;
      return e;
    });
    return { o: n ? pushPart(block, block.byteLength) : 0, items: list };
  };
  const header = {
    app: 'Pencil Notes', format: 2, created: new Date().toISOString(),
    notebooks: [], ink: {}, files: {}, folders: extra.folders || [], stickers: [], study: extra.study || [], search: {},
  };
  const inkById = new Map();
  let done = 0;
  const total = notebooks.reduce((n, nb) => n + nb.pages.length, 0) || 1;
  for (const nb of notebooks) {
    header.notebooks.push(nb);
    for (const m of nb.pages) {
      const rec = await db.get('ink', m.id);
      const items = (rec && rec.strokes) || [];
      inkById.set(m.id, items);
      if (items.length) header.ink[m.id] = packItems(items);
      done++;
      onProgress?.(done, total);
    }
  }
  for (const s of extra.stickers || []) {
    const packed = packItems(s.items || []);
    header.stickers.push({ ...s, items: packed.items, o: packed.o });
  }
  const fileIds = filesUsedBy({ notebooks, inkById, stickers: extra.stickers || [], study: extra.study || [] });
  for (const id of fileIds) {
    const rec = await getFile(id);
    if (!rec) continue;
    const f = { name: rec.name || 'file', type: rec.blob.type || 'application/octet-stream', size: rec.blob.size };
    if (rec.kind) f.kind = rec.kind;
    if (rec.password) f.password = rec.password;
    if (rec.duration) f.duration = rec.duration;
    f.o = pushPart(rec.blob, rec.blob.size);
    header.files[id] = f;
    const text = await db.get('search', 'f:' + id);
    if (text) header.search[id] = text.pages;
  }
  const head = enc.encode(JSON.stringify(header));
  const pre = new Uint8Array(12);
  pre.set(enc.encode(MAGIC), 0);
  new DataView(pre.buffer).setUint32(8, head.length, true);
  const headPad = (4 - ((12 + head.length) % 4)) % 4;
  return new Blob([pre, head, new Uint8Array(headPad), ...parts], { type: 'application/octet-stream' });
}

// Reads a backup file. Resolves to { notebooks, ink: Map(pageId -> items),
// files: Map(id -> record), folders, stickers, study, search, created }.
export async function readBackup(file) {
  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);
  if (bytes.length < 12 || new TextDecoder().decode(bytes.subarray(0, 8)) !== MAGIC) {
    throw new Error('This is not a Pencil Notes backup file.');
  }
  const n = new DataView(buf).getUint32(8, true);
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(12, 12 + n)));
  if (!header || !(header.format === 1 || header.format === 2) || !Array.isArray(header.notebooks)) {
    throw new Error('This backup was made by a newer version of the app.');
  }
  const base = 12 + n + ((4 - ((12 + n) % 4)) % 4);
  const unpack = (o, list) => {
    let at = base + (o || 0);
    return list.map((s) => {
      if (s.n == null) return s;
      const p = new Float32Array(buf.slice(at, at + s.n * 4));
      at += s.n * 4;
      const out = { ...s, p };
      delete out.n;
      return out;
    });
  };
  const ink = new Map();
  for (const [pageId, e] of Object.entries(header.ink || {})) {
    ink.set(pageId, unpack(e.o, e.items || e.strokes || []));
  }
  const files = new Map();
  for (const [id, f] of Object.entries(header.files || {})) {
    const blob = new Blob([buf.slice(base + f.o, base + f.o + f.size)], { type: f.type || 'application/pdf' });
    const rec = { name: f.name, blob };
    if (f.kind) rec.kind = f.kind;
    if (f.password) rec.password = f.password;
    if (f.duration) rec.duration = f.duration;
    files.set(id, rec);
  }
  const stickers = (header.stickers || []).map((s) => {
    const out = { ...s, items: unpack(s.o, s.items || []) };
    delete out.o;
    return out;
  });
  return {
    notebooks: header.notebooks, ink, files, created: header.created,
    folders: header.folders || [], stickers, study: header.study || [], search: header.search || {},
  };
}
