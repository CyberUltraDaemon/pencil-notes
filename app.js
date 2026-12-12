// Pencil Notes: library (folders, favourites, trash, search), toolbar and
// menus, page overview, import, export, backup, stickers, recordings, timer,
// settings, install and offline support. The writing surface is editor.js.
import { Editor } from './editor.js';
import { ZoomWindow } from './zoomwin.js';
import { db, putFile, getThumb, requestPersist, storageInfo, loadSettings, saveSettings } from './store.js';
import { PAPERS, pageSize } from './paper.js';
import { openPdfBytes, pageInfos, closeDoc } from './pdfdocs.js';
import { makeThumb, loadStrokes, renderItemsPicture, canvasBlob, renderPageCanvas } from './pagerender.js';
import { exportPdf, exportPng, safeName } from './exporter.js';
import { makeBackup, readBackup, filesUsedBy } from './backup.js';
import { newId, outline, polygonPath } from './ink.js';
import { itemsBBox, makeTransform, transformItem, withLayout, fontOf, STICKY_COLORS, TAPE_COLORS, FONT_NAMES } from './items.js';
import { Calculator, solveTyped, mathPreview } from './calc.js';
import { neatenStructure } from './chem.js';
import { suggestFor } from './glossary.js';
import { recordingSupported, startRecording, openPlayer } from './audio.js';
import { initStudy, showStudy, cardFromPicture } from './study.js';
import {
  h, icon, clamp, same, toast, showBusy, busyText, hideBusy, fmtSize, dayFmt, when, plural, fmtTime,
  openPopover, placePopover, closePopover, togglePopover, popoverOpen, openMenu, seg, toggleRow, paletteNode,
  dialog, dialogOpen, closeDialog, ask, promptText, askPassword, showFiles, canShareFiles, pickImage, download,
} from './ui.js';

const APP_VERSION = '3.0';
const $ = (s) => document.querySelector(s);

const PEN_PALETTE = [
  '#1c1c1e', '#4a4d55', '#8e939b', '#1f4fd8', '#1c7ed6', '#0b7285',
  '#2f9e44', '#66a80f', '#e03131', '#c2255c', '#9c36b5', '#6741d9',
  '#e8590c', '#f08c00', '#8d5a3b', '#ffffff',
];
const HL_PALETTE = [
  '#ffe14d', '#ffd43b', '#b5f096', '#8ce99a', '#9fd4ff', '#74c0fc',
  '#ffb3d9', '#faa2c1', '#ffc078', '#d0bfff', '#99e9f2', '#dee2e6',
];
const COVERS = ['#3159e8', '#e8590c', '#2f9e44', '#c2255c', '#7048e8', '#0c8599', '#f08c00', '#495057'];
const FOLDER_COLORS = ['#4f7cff', '#f08c00', '#2f9e44', '#e03131', '#9c36b5', '#0c8599', '#868e96'];
const SIZE_RANGE = { pen: [0.4, 10, 0.1], hl: [4, 40, 1], eraser: [4, 60, 1], text: [8, 72, 1], tape: [6, 60, 1] };
const TRASH_DAYS = 30;

const S = loadSettings();
S.penSizes ||= [1, 1.6, 2.8];
S.hlSizes ||= [8, 14, 22];
S.eraserSizes ||= [8, 14, 30];
S.textSizes ||= [12, 16, 24];
S.tapeSizes ||= [14, 22, 34];
S.textColors ||= ['#1c1c1e', '#1f4fd8', '#e03131', '#2f9e44'];
S.penBy ||= {};            // colour and size kept for each pen type
S.mathNotes ??= true;      // type "12 × 4 =" in a text box to get the answer
S.solid ??= false;         // Reduce transparency
S.trayPos ||= 'bottom';    // where the tool tray floats
S.aiTray ??= true;         // Ask AI button in the tool tray
S.suggest ??= true;        // suggestions above text boxes (A-level terms, maths answers)

const ui = {
  library: $('#library'), editor: $('#editor'), shelf: $('#shelf'), empty: $('#empty'), banners: $('#banners'),
  libTitle: $('#libTitle'), libCrumb: $('#libCrumb'), libSearch: $('#libSearch'), libChips: $('#libChips'), found: $('#found'),
  pdfFile: $('#pdfFile'), backupFile: $('#backupFile'), opts: $('#opts'), title: $('#tbTitle'),
  undo: $('#tbUndo'), redo: $('#tbRedo'), more: $('#tbMore'), pill: $('#pagePill'),
  pagesView: $('#pagesView'), grid: $('#pageGrid'), pvTabs: $('#pvTabs'), selBar: $('#selBar'),
  recPill: $('#recPill'), player: $('#player'), timer: $('#timer'), roPill: $('#roPill'), study: $('#studyView'),
  toolbar: $('#toolbar'), tray: $('#tray'), edMain: $('#edMain'), zoomWin: $('#zoomWin'), rulerBtn: $('#tbRuler'),
  suggest: $('#suggest'),
};

const isAndroid = /Android/i.test(navigator.userAgent);
const isIOS = !isAndroid && (/iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));
const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

let nb = null; // the open notebook
let pdfTarget = null; // where an imported PDF goes: null (new notebook) or a page index
const lib = { folder: null, filter: 'all', query: '' };
const thumbUrls = new Map(); // page id -> object URL
const coverImgs = new Map(); // page id -> <img> on the library screen
const gridImgs = new Map(); // page id -> <img> in the page overview
let recording = null, recTimer = 0, player = null, playTimer = 0, timerState = null;

const editor = new Editor(
  {
    viewport: $('#viewport'), ink: $('#inkCanvas'), wet: $('#wetCanvas'), selBox: $('#selBox'), selBar: $('#selBar'),
    overlay: $('#overlay'), ruler: $('#ruler'),
  },
  S,
  {
    onState: () => updateToolbar(),
    onPage: (i, n) => { ui.pill.textContent = `${i + 1} / ${n}`; },
    onThumb: (id) => refreshThumb(id),
    onSaveError: (e) => toast(e && e.name === 'QuotaExceededError'
      ? 'Your last change could not be saved: this device is out of space.'
      : 'Your last change could not be saved. It will be tried again.'),
    toast,
    onOpenUrl: (url) => openUrl(url),
    onSeek: (t) => { if (player) { player.seek(t); player.play(); } },
    onTextInput: (ta, ev) => textInput(ta, ev),
    onCapture: (c) => openAITab(c),
    onLayout: () => measureInsets(),
  },
);
editor.zoomWin = new ZoomWindow(editor, $('#zoomWin'));
initStudy(ui.study, () => { showView('library'); renderLibrary(); });
const calc = new Calculator($('#calc'), {
  canInsert: () => !!nb && !ui.editor.hidden,
  onInsert: (text) => insertCalcText(text),
  onToggle: () => updateToolbar(),
});

function openUrl(url) {
  let u = String(url).trim();
  if (!/^[a-z][a-z0-9+.-]*:/i.test(u)) u = 'https://' + u;
  if (!/^(https?|mailto|tel):/i.test(u)) { toast('That link cannot be opened.'); return; }
  window.open(u, '_blank', 'noopener');
}

// ------------------------------------------------------------------ theme

const darkMQ = matchMedia('(prefers-color-scheme: dark)');
function applyTheme() {
  const dark = S.theme === 'dark' || (S.theme !== 'light' && darkMQ.matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.body.classList.toggle('dim-pages', dark && !!S.dimPages);
  document.body.classList.toggle('solid', !!S.solid);
  ui.editor.classList.toggle('tray-top', S.trayPos === 'top');
  for (const m of document.querySelectorAll('meta[name="theme-color"]')) {
    if (S.theme === 'auto') m.content = m.media.includes('dark') ? '#000000' : '#f2f2f7';
    else m.content = dark ? '#000000' : '#f2f2f7';
  }
  editor.setAppearance({ dark });
  measureInsets();
}
darkMQ.addEventListener?.('change', applyTheme);

function showView(name) {
  ui.library.hidden = name !== 'library';
  ui.editor.hidden = name !== 'editor';
  ui.study.hidden = name !== 'study';
  document.body.classList.toggle('in-editor', name === 'editor');
}

// The bars float over the pages; the editor keeps pages clear of them.
function measureInsets() {
  if (ui.editor.hidden) return;
  const main = ui.edMain.getBoundingClientRect();
  if (!main.height) return;
  const focus = ui.editor.classList.contains('focus');
  const tb = (focus ? $('#exitFull') : ui.toolbar).getBoundingClientRect(), tr = ui.tray.getBoundingClientRect();
  let top = focus ? tb.top - main.top : tb.bottom - main.top, bottom = 10;
  if (S.trayPos === 'top') top = Math.max(top, tr.bottom - main.top);
  else bottom = main.bottom - tr.top;
  if (!ui.zoomWin.hidden) bottom = Math.max(bottom, main.bottom - ui.zoomWin.getBoundingClientRect().top);
  editor.setInsets(top + 6, bottom + 6);
}

// Palm rejection for the floating bars: a hand resting on them while the
// Pencil writes (or just after) must not press buttons.
function guardChrome(el) {
  const blocked = new Set();
  let until = 0;
  el.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'touch') return;
    const penBusy = (editor.penId != null && !editor.penIsTouch) || performance.now() - editor.penUpAt < 450;
    if (penBusy || e.width > 90 || e.height > 90) { blocked.add(e.pointerId); e.preventDefault(); e.stopPropagation(); }
  }, true);
  const release = (e) => { if (blocked.delete(e.pointerId)) until = performance.now() + 500; };
  el.addEventListener('pointerup', release, true);
  el.addEventListener('pointercancel', release, true);
  el.addEventListener('click', (e) => { if (blocked.size || performance.now() < until) { e.preventDefault(); e.stopPropagation(); } }, true);
}

// ------------------------------------------------------------------ library

async function allNotebooks() {
  try { return await db.all('notebooks'); } catch (e) { toast('Your notebooks could not be read.'); return []; }
}

async function purgeTrash(list) {
  const old = list.filter((n) => n.deleted && Date.now() - n.deleted > TRASH_DAYS * 864e5);
  for (const n of old) await deleteForever(n, true);
  return list.filter((n) => !old.includes(n));
}

async function renderLibrary() {
  const list = await purgeTrash(await allNotebooks());
  const folders = await db.all('folders');
  const sort = (a, b) => (S.libSort === 'name' ? a.title.localeCompare(b.title, undefined, { numeric: true }) : (b.modified || 0) - (a.modified || 0));
  const live = list.filter((n) => !n.deleted);
  const trash = list.filter((n) => n.deleted);
  const q = lib.query.trim().toLowerCase();
  let shown, shownFolders = [];
  if (lib.filter === 'trash') shown = trash;
  else if (lib.filter === 'fav') shown = live.filter((n) => n.fav);
  else if (q) shown = live.filter((n) => n.title.toLowerCase().includes(q));
  else {
    shown = live.filter((n) => (n.folder || null) === lib.folder);
    shownFolders = folders.filter((f) => (f.parent || null) === lib.folder).sort((a, b) => a.name.localeCompare(b.name));
  }
  shown.sort(sort);
  coverImgs.clear();
  const folder = folders.find((f) => f.id === lib.folder);
  ui.libTitle.textContent = lib.filter === 'trash' ? 'Recently deleted' : lib.filter === 'fav' ? 'Favourites' : q ? 'Search' : folder ? folder.name : 'Notebooks';
  ui.libCrumb.hidden = !(folder && lib.filter === 'all' && !q);
  ui.libCrumb.onclick = () => { lib.folder = folder && folder.parent ? folder.parent : null; renderLibrary(); };
  for (const b of ui.libChips.querySelectorAll('[data-filter]')) b.classList.toggle('on', b.dataset.filter === lib.filter && !q);
  const trashChip = ui.libChips.querySelector('[data-filter="trash"] span');
  if (trashChip) trashChip.textContent = trash.length ? `Recently deleted (${trash.length})` : 'Recently deleted';
  ui.shelf.className = 'shelf' + (S.libView === 'list' ? ' list' : '');
  const cards = [
    ...shownFolders.map((f) => folderCard(f, live.filter((n) => n.folder === f.id).length + folders.filter((x) => x.parent === f.id).length)),
    ...shown.map((n) => notebookCard(n, folders)),
  ];
  if (lib.filter === 'trash' && trash.length) {
    cards.unshift(h('div', { class: 'trash-note' }, h('p', { text: `Notebooks stay here for ${TRASH_DAYS} days, then they are deleted for good.` }),
      h('button', { class: 'btn danger', onclick: emptyTrash }, 'Empty now')));
  }
  ui.shelf.replaceChildren(...cards);
  ui.shelf.hidden = !cards.length;
  ui.empty.hidden = !!cards.length || lib.filter !== 'all' || !!q || !!lib.folder;
  ui.found.replaceChildren();
  if (!cards.length && !q && (lib.filter !== 'all' || lib.folder)) {
    ui.found.append(h('p', { class: 'none', text: lib.filter === 'trash' ? 'Nothing here.' : lib.filter === 'fav' ? 'Star a notebook (••• › Favourite) to see it here.' : 'This folder is empty.' }));
  }
  if (q) searchInside(q, live);
  renderBanners(live);
  loadCovers(shown);
  return live;
}

function folderCard(f, count) {
  return h('div', { class: 'nb folder', role: 'listitem' },
    h('button', { class: 'folder-cover', style: `--fc:${f.color || FOLDER_COLORS[0]}`, 'aria-label': 'Open folder ' + f.name, onclick: () => { lib.folder = f.id; renderLibrary(); } },
      icon('i-folder')),
    h('div', { class: 'nb-info' },
      h('div', { class: 'nb-title', text: f.name }),
      h('button', { class: 'nb-more', 'aria-label': `Options for ${f.name}`, onclick: (e) => folderMenu(f, e.currentTarget) }, icon('i-more')),
      h('div', { class: 'nb-meta', text: plural(count, 'item', 'items') })));
}

function notebookCard(n, folders) {
  const first = n.pages[0] || { id: '', w: 595, h: 842 };
  const img = h('img', { alt: '' });
  if (first.id && !n.lock) coverImgs.set(first.id, img);
  const cover = h('button', {
    class: 'nb-cover' + (n.kind === 'board' ? ' board' : ''), style: `--nb:${n.color || COVERS[0]};aspect-ratio:${first.w}/${first.h}`,
    'aria-label': 'Open ' + n.title, onclick: (e) => (n.deleted ? trashMenu(n, e.currentTarget) : openNotebook(n.id)),
  }, img, n.kind === 'board' ? null : h('span', { class: 'nb-spine' }), n.lock ? h('span', { class: 'nb-lock' }, icon('i-lock')) : null);
  const more = h('button', { class: 'nb-more', 'aria-label': `Options for ${n.title}`, onclick: (e) => (n.deleted ? trashMenu(n, e.currentTarget) : notebookMenu(n, e.currentTarget, folders)) }, icon('i-more'));
  const meta = n.deleted ? `Deleted ${when(n.deleted)}` : `${plural(n.pages.length, 'page', 'pages')} · ${when(n.modified)}`;
  return h('div', { class: 'nb', role: 'listitem' }, cover,
    h('div', { class: 'nb-info' },
      h('div', { class: 'nb-title' }, n.fav ? h('span', { class: 'star', text: '★ ' }) : null, n.title), more,
      h('div', { class: 'nb-meta', text: meta })));
}

function setImg(img, pageId, blob) {
  const old = thumbUrls.get(pageId);
  const url = URL.createObjectURL(blob);
  thumbUrls.set(pageId, url);
  img.src = url;
  if (old) setTimeout(() => URL.revokeObjectURL(old), 3000);
}

// Pictures for pages that have none yet are made one at a time, in the background.
let thumbQueue = Promise.resolve();
function queueThumb(meta, img) {
  thumbQueue = thumbQueue.then(async () => {
    if (!img.isConnected) return;
    try {
      const blob = await makeThumb(meta, await loadStrokes(meta.id));
      if (blob && img.isConnected) setImg(img, meta.id, blob);
    } catch (e) { console.warn('thumb', e); }
  });
}
function showThumb(meta, img) {
  getThumb(meta.id).then((blob) => {
    if (blob) setImg(img, meta.id, blob);
    else queueThumb(meta, img);
  }).catch(() => {});
}
function loadCovers(list) {
  for (const n of list) {
    const first = n.pages[0];
    if (first && coverImgs.get(first.id)) showThumb(first, coverImgs.get(first.id));
  }
}
function refreshThumb(pageId) {
  const imgs = [coverImgs.get(pageId), gridImgs.get(pageId)].filter((i) => i && i.isConnected);
  if (!imgs.length) return;
  getThumb(pageId).then((blob) => { if (blob) for (const img of imgs) setImg(img, pageId, blob); }).catch(() => {});
}

// Search inside notebooks: typed text, PDF text and outline titles.
let searchSeq = 0;
async function searchInside(q, live) {
  const seq = ++searchSeq;
  const entries = await db.all('search');
  if (seq !== searchSeq) return;
  const byPage = new Map(), byFile = new Map();
  for (const e of entries) {
    if (e.page) byPage.set(e.page, e.text || '');
    else if (e.file) byFile.set(e.file, e.pages || []);
  }
  const hits = [];
  const snippet = (text) => {
    const i = text.toLowerCase().indexOf(q);
    if (i < 0) return null;
    const a = Math.max(0, i - 40), b = Math.min(text.length, i + q.length + 60);
    return (a ? '…' : '') + text.slice(a, b).replace(/\s+/g, ' ') + (b < text.length ? '…' : '');
  };
  for (const n of live) {
    if (n.lock) continue;
    n.pages.forEach((m, i) => {
      const texts = [byPage.get(m.id)];
      if (m.bg && byFile.has(m.bg.file)) texts.push(byFile.get(m.bg.file)[m.bg.i]);
      for (const t of texts) {
        const s = t && snippet(t);
        if (s) { hits.push({ n, i, s }); break; }
      }
    });
    for (const o of n.outline || []) {
      if (o.title.toLowerCase().includes(q)) {
        const i = n.pages.findIndex((m) => m.id === o.page);
        if (i >= 0) hits.push({ n, i, s: 'Outline: ' + o.title });
      }
    }
  }
  if (seq !== searchSeq) return;
  ui.found.replaceChildren(
    h('h3', { text: hits.length ? `Found inside notebooks (${hits.length})` : 'Nothing found inside notebooks' }),
    hits.length ? h('div', { class: 'found-list' }, hits.slice(0, 120).map((x) => h('button', { class: 'found-row', onclick: () => openNotebook(x.n.id, null, x.i) },
      h('b', { text: `${x.n.title} · page ${x.i + 1}` }), h('span', { text: x.s }))))
      : h('p', { class: 'none', text: 'Search looks in notebook titles, typed text, the text of imported PDFs and outlines. It cannot read handwriting.' }));
}

function notebookMenu(n, anchor, folders = []) {
  openMenu(anchor, [
    { icon: 'i-star', label: n.fav ? 'Remove from favourites' : 'Favourite', run: async () => { if (n.fav) delete n.fav; else n.fav = true; await db.put('notebooks', n.id, n); renderLibrary(); } },
    { icon: 'i-edit', label: 'Rename', run: () => renameNotebook(n) },
    { icon: 'i-folder', label: 'Move to folder…', run: () => moveToFolder(n, folders) },
    { icon: 'i-palette', label: 'Cover colour', run: () => coverColour(n, anchor) },
    { icon: 'i-dup', label: 'Duplicate', run: () => duplicateNotebook(n) },
    { icon: 'i-merge', label: 'Merge into another notebook…', run: () => mergeNotebook(n) },
    { icon: 'i-lock', label: n.lock ? 'Remove passcode' : 'Lock with a passcode…', run: () => (n.lock ? unlockNotebook(n) : lockNotebook(n)) },
    '-',
    { icon: 'i-pdf', label: 'Export as PDF', run: () => exportNotebookPdf(n) },
    { icon: 'i-box', label: 'Back up this notebook', run: () => backupNotebooks([n]) },
    '-',
    { icon: 'i-trash', label: 'Delete', danger: true, run: () => trashNotebook(n) },
  ]);
}

function trashMenu(n, anchor) {
  openMenu(anchor, [
    { icon: 'i-restore', label: 'Put back', run: async () => { delete n.deleted; await db.put('notebooks', n.id, n); toast(`“${n.title}” is back.`); renderLibrary(); } },
    { icon: 'i-trash', label: 'Delete for good', danger: true, run: async () => { if (await ask(`Delete “${n.title}” for good?`, 'This can\'t be undone.', 'Delete', true)) { await deleteForever(n); renderLibrary(); } } },
  ]);
}

async function emptyTrash() {
  const list = (await allNotebooks()).filter((n) => n.deleted);
  if (!list.length) return;
  if (!(await ask('Empty Recently deleted?', `${plural(list.length, 'notebook', 'notebooks')} will be deleted for good. This can't be undone.`, 'Delete all', true))) return;
  for (const n of list) await deleteForever(n, true);
  await cleanupFiles();
  renderLibrary();
}

function folderMenu(f, anchor) {
  openMenu(anchor, [
    { icon: 'i-edit', label: 'Rename', run: async () => { const v = await promptText('Rename folder', f.name, 'Rename'); if (v && v.trim()) { f.name = v.trim(); await db.put('folders', f.id, f); renderLibrary(); } } },
    { icon: 'i-palette', label: 'Colour', run: () => openPopover(anchor, h('div', { class: 'cover-pick', style: 'padding:8px' }, FOLDER_COLORS.map((c) => h('button', {
      class: 'sw' + (same(c, f.color) ? ' on' : ''), style: `--c:${c}`, 'aria-label': c, onclick: async () => { closePopover(); f.color = c; await db.put('folders', f.id, f); renderLibrary(); },
    }, h('i'))))) },
    '-',
    { icon: 'i-trash', label: 'Delete folder', danger: true, run: () => deleteFolder(f) },
  ]);
}

async function newFolder() {
  const name = await promptText('New folder', 'Folder', 'Create');
  if (name == null) return;
  const f = { id: newId(), name: name.trim() || 'Folder', color: FOLDER_COLORS[0], parent: lib.folder, created: Date.now() };
  await db.put('folders', f.id, f);
  renderLibrary();
}

async function deleteFolder(f) {
  const ok = await ask(`Delete the folder “${f.name}”?`, 'Its notebooks and folders move up one level; nothing inside is deleted.', 'Delete folder', true);
  if (!ok) return;
  for (const n of await allNotebooks()) if (n.folder === f.id) { n.folder = f.parent || null; await db.put('notebooks', n.id, n); }
  for (const x of await db.all('folders')) if (x.parent === f.id) { x.parent = f.parent || null; await db.put('folders', x.id, x); }
  await db.del('folders', f.id);
  renderLibrary();
}

async function moveToFolder(n, folders) {
  folders = folders.length ? folders : await db.all('folders');
  const path = (f) => { const names = []; let x = f; while (x) { names.unshift(x.name); const p = x.parent; x = folders.find((y) => y.id === p); } return names.join(' › '); };
  const select = h('select', { class: 'select' }, h('option', { value: '', text: 'Notebooks (top level)' }),
    folders.map((f) => h('option', { value: f.id, text: path(f) })).sort((a, b) => a.textContent.localeCompare(b.textContent)));
  select.value = n.folder || '';
  const r = await dialog({
    title: `Move “${n.title}”`, body: h('label', { class: 'field' }, h('span', { text: 'Folder' }), select),
    buttons: [{ label: 'Cancel', value: null }, { label: 'New folder…', value: 'new' }, { label: 'Move', value: 'move', kind: 'primary' }],
  });
  if (r === 'new') {
    const name = await promptText('New folder', 'Folder', 'Create');
    if (name == null) return;
    const f = { id: newId(), name: name.trim() || 'Folder', color: FOLDER_COLORS[0], parent: null, created: Date.now() };
    await db.put('folders', f.id, f);
    n.folder = f.id;
  } else if (r === 'move') n.folder = select.value || null;
  else return;
  await db.put('notebooks', n.id, n);
  renderLibrary();
}

function coverColour(n, anchor) {
  openPopover(anchor, h('div', {},
    h('div', { class: 'menu-label', text: 'Cover colour' }),
    h('div', { class: 'cover-pick', style: 'padding:6px 8px' }, COVERS.map((c) => h('button', {
      class: 'sw' + (same(c, n.color) ? ' on' : ''), style: `--c:${c}`, 'aria-label': c,
      onclick: async () => { closePopover(); n.color = c; await db.put('notebooks', n.id, n); renderLibrary(); },
    }, h('i'))))));
}

async function renameNotebook(n) {
  const v = await promptText('Rename notebook', n.title, 'Rename');
  if (v == null || !v.trim()) return;
  n.title = v.trim().slice(0, 120);
  if (nb && nb.id === n.id) {
    nb.title = n.title;
    ui.title.textContent = nb.title;
    editor.nbDirty = true;
    editor.scheduleSave();
  } else {
    await db.put('notebooks', n.id, n);
    renderLibrary();
  }
}

// Copies pages (with their writing and thumbnails) under new ids.
async function copyPages(metas) {
  const pages = metas.map((m) => ({ ...m, id: newId() }));
  const ink = [], thumbs = [], search = [];
  for (let i = 0; i < pages.length; i++) {
    const rec = await db.get('ink', metas[i].id);
    if (rec) ink.push([pages[i].id, rec]);
    const t = await db.get('thumbs', metas[i].id);
    if (t) thumbs.push([pages[i].id, t]);
    const s = await db.get('search', 'p:' + metas[i].id);
    if (s) search.push(['p:' + pages[i].id, { ...s, page: pages[i].id }]);
  }
  if (ink.length) await db.putMany('ink', ink);
  if (thumbs.length) await db.putMany('thumbs', thumbs);
  if (search.length) await db.putMany('search', search);
  return pages;
}

async function duplicateNotebook(n) {
  showBusy('Duplicating…');
  try {
    const pages = await copyPages(n.pages);
    const map = new Map(n.pages.map((m, i) => [m.id, pages[i].id]));
    const now = Date.now();
    const rec = { ...n, id: newId(), title: n.title + ' copy', pages, created: now, modified: now, last: 0, recordings: [] };
    if (rec.outline) rec.outline = rec.outline.map((o) => ({ ...o, id: newId(), page: map.get(o.page) || o.page }));
    delete rec.fav;
    delete rec.quick;
    await db.put('notebooks', rec.id, rec);
  } catch (e) {
    toast('The notebook could not be duplicated.');
  }
  hideBusy();
  renderLibrary();
}

async function chooseNotebook(title, exceptId) {
  const list = (await allNotebooks()).filter((n) => !n.deleted && n.id !== exceptId && !n.lock);
  if (!list.length) { toast('There is no other notebook to choose.'); return null; }
  const select = h('select', { class: 'select' }, list.sort((a, b) => a.title.localeCompare(b.title)).map((n) => h('option', { value: n.id, text: n.title })));
  const r = await dialog({ title, body: h('label', { class: 'field' }, h('span', { text: 'Notebook' }), select), buttons: [{ label: 'Cancel', value: null }, { label: 'Choose', value: () => select.value, kind: 'primary' }] });
  return r ? list.find((n) => n.id === r) : null;
}

async function mergeNotebook(n) {
  if (n.lock && !(await checkPasscode(n))) return;
  const target = await chooseNotebook(`Merge “${n.title}” into…`, n.id);
  if (!target) return;
  showBusy('Merging…');
  const pages = await copyPages(n.pages);
  target.pages = target.pages.concat(pages);
  target.modified = Date.now();
  await db.put('notebooks', target.id, target);
  n.deleted = Date.now();
  await db.put('notebooks', n.id, n);
  hideBusy();
  toast(`Its pages were added to “${target.title}”. The original is in Recently deleted.`);
  renderLibrary();
}

async function trashNotebook(n) {
  n.deleted = Date.now();
  await db.put('notebooks', n.id, n);
  toast(`“${n.title}” moved to Recently deleted.`);
  renderLibrary();
}

async function deleteForever(n, quiet) {
  const ids = n.pages.map((m) => m.id);
  try {
    await db.del('notebooks', n.id);
    await db.delMany('ink', ids);
    await db.delMany('thumbs', ids);
    await db.delMany('search', ids.map((id) => 'p:' + id));
    if (!quiet) await cleanupFiles();
  } catch (e) { toast('Something went wrong while deleting.'); }
}

// Removes imported PDFs, pictures and recordings that nothing uses any more.
async function cleanupFiles() {
  const notebooks = await db.all('notebooks');
  const inkById = new Map();
  for (const n of notebooks) for (const m of n.pages) { const r = await db.get('ink', m.id); if (r) inkById.set(m.id, r.strokes); }
  const used = filesUsedBy({ notebooks, inkById, stickers: await db.all('stickers'), study: await db.all('study') });
  const unused = (await db.keys('files')).filter((id) => !used.has(id));
  if (unused.length) {
    await db.delMany('files', unused);
    await db.delMany('search', unused.map((id) => 'f:' + id));
  }
}

// Passcode lock (keeps others from opening the notebook in this app; the
// notebook is not encrypted).
async function hashCode(code, salt) {
  const data = new TextEncoder().encode(salt + ':' + code);
  const buf = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
async function lockNotebook(n) {
  const code = await promptText('Lock with a passcode', '', 'Next', 'Choose a passcode. The notebook will ask for it before it opens. It keeps others out of this app; it does not encrypt the notebook.', 'password');
  if (!code) return;
  const again = await promptText('Type the passcode again', '', 'Lock', null, 'password');
  if (again !== code) { toast('The passcodes did not match.'); return; }
  const salt = newId();
  n.lock = { salt, hash: await hashCode(code, salt) };
  await db.put('notebooks', n.id, n);
  await db.delMany('thumbs', n.pages.map((m) => m.id));
  toast('Locked.');
  renderLibrary();
}
async function checkPasscode(n) {
  const code = await promptText(`“${n.title}” is locked`, '', 'Open', 'Type its passcode.', 'password');
  if (code == null) return false;
  if ((await hashCode(code, n.lock.salt)) !== n.lock.hash) { toast('Wrong passcode.'); return false; }
  return true;
}
async function unlockNotebook(n) {
  if (!(await checkPasscode(n))) return;
  delete n.lock;
  await db.put('notebooks', n.id, n);
  toast('The passcode was removed.');
  renderLibrary();
}

function libraryMenu(anchor) {
  openMenu(anchor, [
    { heading: 'Show notebooks as' },
    { node: seg([['grid', 'Grid'], ['list', 'List']], S.libView, (v) => { S.libView = v; saveSettings(S); renderLibrary(); }) },
    { heading: 'Sort by' },
    { node: seg([['date', 'Date'], ['name', 'Name']], S.libSort, (v) => { S.libSort = v; saveSettings(S); renderLibrary(); }) },
    '-',
    { icon: 'i-box', label: 'Back up everything', run: () => backupAll() },
    { icon: 'i-restore', label: 'Restore from a backup…', run: () => ui.backupFile.click() },
    '-',
    { icon: 'i-calc', label: 'Calculator', on: calc.visible, run: () => calc.toggle() },
    { icon: 'i-gear', label: 'Settings', run: () => settingsDialog() },
  ]);
}

function newMenu(anchor) {
  openMenu(anchor, [
    { icon: 'i-paper', label: 'Notebook', run: () => newNotebook() },
    { icon: 'i-board', label: 'Whiteboard', run: () => newWhiteboard() },
    { icon: 'i-folder', label: 'Folder', run: () => newFolder() },
    '-',
    { icon: 'i-pdf', label: 'Import a PDF…', run: () => pickPdf(null) },
    { icon: 'i-camera', label: 'Scan or photograph a page…', run: () => notebookFromPhotos() },
  ]);
}

// ------------------------------------------------------------------ banners

let installPrompt = null;
const BACKUP_KEY = 'pencil-notes-last-backup';
const NAG_KEY = 'pencil-notes-backup-later';
const INSTALL_KEY = 'pencil-notes-install-hidden';
function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* blocked */ } }

function renderBanners(list) {
  const out = [];
  if (db.memoryOnly) {
    out.push(h('div', { class: 'banner' }, icon('i-box'),
      h('p', {}, h('b', { text: 'Notes are not being saved in this browser window. ' }), 'Private browsing or a blocked setting keeps the app from storing anything. Open it from your Home Screen or a normal Safari window.')));
  }
  if (!standalone && lsGet(INSTALL_KEY) !== '1') {
    let msg = null, action = null;
    if (installPrompt) {
      msg = [h('b', { text: 'Install Pencil Notes ' }), 'as an app. It then opens from its own icon and works offline.'];
      action = h('button', { class: 'btn primary', onclick: async () => { try { await installPrompt.prompt(); } catch (e) { /* dismissed */ } installPrompt = null; renderLibrary(); } }, 'Install');
    } else if (isIOS) {
      msg = [h('b', { text: 'Add it to your Home Screen. ' }), 'In Safari, tap Share, then “Add to Home Screen”. It then works offline, and Safari will not clear your notes.'];
    }
    if (msg) {
      out.push(h('div', { class: 'banner' }, icon('i-share'), h('p', {}, msg), action,
        h('button', { class: 'icon-btn', 'aria-label': 'Hide this tip', onclick: () => { lsSet(INSTALL_KEY, '1'); renderBanners(list); } }, icon('i-x'))));
    }
  }
  const last = +lsGet(BACKUP_KEY) || 0;
  const later = +lsGet(NAG_KEY) || 0;
  const newest = list.reduce((m, n) => Math.max(m, n.modified || 0), 0);
  const firstMade = list.reduce((m, n) => Math.min(m, n.created || Date.now()), Date.now());
  if (list.length && newest > last && Date.now() > later && Date.now() - Math.max(last, firstMade) > 3 * 864e5) {
    out.push(h('div', { class: 'banner' }, icon('i-box'),
      h('p', {}, h('b', { text: last ? 'Time for a new backup. ' : 'Keep a backup of your notes. ' }), 'There is no iCloud sync, so save a backup file in Files or iCloud Drive now and then.'),
      h('button', { class: 'btn primary', onclick: () => backupAll() }, 'Back up'),
      h('button', { class: 'btn', onclick: () => { lsSet(NAG_KEY, String(Date.now() + 3 * 864e5)); renderBanners(list); } }, 'Later')));
  }
  ui.banners.replaceChildren(...out);
}

// ------------------------------------------------------------------ notebooks

async function newNotebook() {
  const count = (await db.keys('notebooks')).length;
  let paper = S.newPaper || 'lined', size = S.newSize || 'a4', orient = S.newOrient || 'portrait', pcolor = 'white';
  let cover = COVERS[count % COVERS.length];
  const title = h('input', { type: 'text', value: `Notebook ${count + 1}`, maxlength: 120, autocomplete: 'off', enterkeyhint: 'done', 'aria-label': 'Title' });
  const paperPick = h('div', { class: 'paper-pick', role: 'radiogroup', 'aria-label': 'Paper' });
  const drawPaperPick = () => {
    paperPick.replaceChildren(...PAPERS.map((p) => h('button', {
      type: 'button', role: 'radio', 'aria-checked': p.id === paper, class: 'paper-opt' + (p.id === paper ? ' on' : ''),
      onclick: () => { paper = p.id; drawPaperPick(); },
    }, h('span', { class: `pp ${p.id}${pcolor !== 'white' ? ' ' + pcolor : ''}` }), p.name)));
  };
  drawPaperPick();
  const covers = h('div', { class: 'cover-pick' });
  const drawCovers = () => {
    covers.replaceChildren(...COVERS.map((c) => h('button', {
      type: 'button', class: 'sw' + (c === cover ? ' on' : ''), style: `--c:${c}`, 'aria-label': 'Cover colour',
      onclick: () => { cover = c; drawCovers(); },
    }, h('i'))));
  };
  drawCovers();
  const body = h('div', {},
    h('label', { class: 'field' }, h('span', { text: 'Title' }), title),
    h('div', { class: 'flabel', text: 'Paper' }), paperPick,
    h('div', { class: 'row2' },
      h('div', {}, h('div', { class: 'flabel', text: 'Page size' }), seg([['a4', 'A4'], ['letter', 'Letter'], ['a5', 'A5']], size, (v) => { size = v; })),
      h('div', {}, h('div', { class: 'flabel', text: 'Direction' }), seg([['portrait', 'Portrait'], ['landscape', 'Landscape']], orient, (v) => { orient = v; }))),
    h('div', { class: 'row2' },
      h('div', {}, h('div', { class: 'flabel', text: 'Paper colour' }), seg([['white', 'White'], ['cream', 'Cream'], ['grey', 'Grey']], pcolor, (v) => { pcolor = v; drawPaperPick(); })),
      h('div', {}, h('div', { class: 'flabel', text: 'Cover' }), covers)));
  const ok = await dialog({
    title: 'New notebook', body, wide: true,
    buttons: [{ label: 'Cancel', value: false }, { label: 'Create', value: true, kind: 'primary' }],
    init: () => { if (!isIOS) { title.focus(); title.select(); } },
  });
  if (!ok) return;
  Object.assign(S, { newPaper: paper, newSize: size, newOrient: orient });
  saveSettings(S);
  await createNotebook({ title: title.value, paper, size, orient, paperColor: pcolor, color: cover });
}

async function newWhiteboard() {
  const count = (await db.all('notebooks')).filter((n) => n.kind === 'board').length;
  await createNotebook({ title: `Whiteboard ${count + 1}`, paper: 'dotted', size: 'board', kind: 'board', color: '#495057' });
}

async function createNotebook({ title, paper = 'lined', size = 'a4', orient = 'portrait', paperColor = 'white', color = COVERS[0], open = true, kind, quick } = {}) {
  const { w, h: ph } = pageSize(size, orient);
  const page = { id: newId(), w, h: ph, paper };
  if (paperColor !== 'white') page.color = paperColor;
  const now = Date.now();
  const rec = { id: newId(), title: (title || '').trim() || 'Untitled notebook', color, paper, created: now, modified: now, pages: [page], last: 0, folder: lib.folder };
  if (kind) rec.kind = kind;
  if (quick) rec.quick = true;
  try {
    await db.put('notebooks', rec.id, rec);
  } catch (e) {
    toast('The notebook could not be saved on this device.');
    return null;
  }
  requestPersist();
  if (open) await openNotebook(rec.id, rec);
  return rec;
}

// Quick note: a fresh page at the end of the "Quick notes" notebook.
async function quickNote() {
  const list = await allNotebooks();
  const q = list.find((n) => n.quick && !n.deleted);
  if (!q) { await createNotebook({ title: 'Quick notes', paper: 'lined', quick: true, color: '#f08c00' }); return; }
  const lastPage = q.pages[q.pages.length - 1];
  const inkRec = lastPage && (await db.get('ink', lastPage.id));
  if (inkRec && inkRec.strokes && inkRec.strokes.length) q.pages.push({ id: newId(), w: 595, h: 842, paper: 'lined' });
  q.last = q.pages.length - 1;
  await db.put('notebooks', q.id, q);
  await openNotebook(q.id, q, q.pages.length - 1);
}

async function openNotebook(id, rec, page) {
  closePopover();
  rec = rec || (await db.get('notebooks', id));
  if (!rec) { toast('That notebook could not be found.'); S.openNb = null; saveSettings(S); renderLibrary(); return; }
  if (rec.lock && !(await checkPasscode(rec))) return;
  if (!rec.pages || !rec.pages.length) rec.pages = [{ id: newId(), w: 595, h: 842, paper: 'lined' }];
  if (page != null) rec.last = page;
  nb = rec;
  ui.title.textContent = nb.title;
  showView('editor');
  updateToolbar();
  measureInsets();
  editor.open(nb);
  S.openNb = nb.lock ? null : nb.id;
  saveSettings(S);
  updateToolbar();
}

async function closeNotebook() {
  closePopover();
  closePages();
  await stopRecording();
  closePlayer();
  S.openNb = null;
  saveSettings(S);
  showView('library');
  await editor.close(true);
  nb = null;
  await renderLibrary();
}

// ------------------------------------------------------------------ toolbar

const COLOR_TOOLS = ['pen', 'hl', 'shape', 'text', 'tape'];
function optsKey(t = S.tool) { return t === 'shape' ? 'pen' : t; }
function toolOpts(t = S.tool) { const k = optsKey(t); return k === 'hl' ? S.hl : k === 'eraser' ? S.eraser : k === 'text' ? S.text : k === 'tape' ? S.tape : S.pen; }
function colorSlots(t = S.tool) { const k = optsKey(t); return k === 'hl' ? S.hlColors : k === 'text' ? S.textColors : k === 'tape' ? TAPE_COLORS.slice(0, 4) : S.penColors; }
function sizeSlots(t = S.tool) { const k = optsKey(t); return k === 'hl' ? S.hlSizes : k === 'eraser' ? S.eraserSizes : k === 'text' ? S.textSizes : k === 'tape' ? S.tapeSizes : S.penSizes; }
function dotSize(v, slots) {
  const i = slots.findIndex((s) => Math.abs(s - v) < 1e-6);
  if (i >= 0) return [7, 11, 16][i] || 11;
  const [lo, , hi] = slots;
  return clamp(7 + ((v - lo) / ((hi - lo) || 1)) * 9, 5, 19);
}

const PEN_SIZE = { ball: 1.2, fountain: 1.6, brush: 3, pencil: 1.4 };
const penColorFor = (st) => (st === (S.pen.style || 'fountain') ? S.pen.color : (S.penBy[st] && S.penBy[st].color) || S.pen.color);

function updateToolbar() {
  if (!nb) return;
  const style = S.pen.style || 'fountain';
  for (const b of document.querySelectorAll('#tray .tool')) {
    const on = b.dataset.tool === S.tool && (!b.dataset.style || b.dataset.style === style);
    b.classList.toggle('on', on);
    b.setAttribute('aria-checked', on);
    if (b.dataset.style) { b.classList.toggle('cur', b.dataset.style === style); b.style.setProperty('--c', penColorFor(b.dataset.style)); }
    else if (b.dataset.tool === 'hl') b.style.setProperty('--c', S.hl.color);
  }
  for (const t of ['tape', 'laser']) document.querySelector(`#tray .gtool[data-tool="${t}"]`).hidden = S.tool !== t;
  document.querySelector('#tray .gtool[data-tool="aicap"]').hidden = !S.aiTray && S.tool !== 'aicap';
  if (!editor.editingText) ui.suggest.hidden = true;
  requestAnimationFrame(placeLens);
  ui.rulerBtn.classList.toggle('on', !!editor.rulerOn);
  ui.rulerBtn.setAttribute('aria-pressed', !!editor.rulerOn);
  ui.undo.disabled = !editor.canUndo;
  ui.redo.disabled = !editor.canRedo;
  ui.roPill.hidden = !editor.readOnly;
  document.body.classList.toggle('read-only', editor.readOnly);
  $('#tbExtras').classList.toggle('on', !!(editor.zoomWin.visible || timerState || calc.visible || S.tool === 'tape' || S.tool === 'laser'));
  renderOpts();
}

// Each pen type keeps its own colour and thickness, like the tools in Notes.
function switchPenStyle(st) {
  const cur = S.pen.style || 'fountain';
  if (cur === st) return;
  S.penBy[cur] = { color: S.pen.color, size: S.pen.size };
  const next = S.penBy[st] || { color: S.pen.color, size: PEN_SIZE[st] || S.pen.size };
  Object.assign(S.pen, { style: st, color: next.color, size: next.size });
  saveSettings(S);
}
// The glass bubble behind the chosen drawn tool slides from tool to tool.
function placeLens() {
  const lens = $('#trayLens'), b = document.querySelector('#tray .ptool.on');
  if (!lens) return;
  lens.classList.toggle('off', !b);
  if (b) { lens.style.width = b.offsetWidth + 'px'; lens.style.transform = `translateX(${b.offsetLeft}px)`; }
}

function pickTool(b) {
  const t = b.dataset.tool, st = b.dataset.style;
  if (t === 'aicap') { if (S.tool === 'aicap') { setTool(ai.prevTool || 'pen'); } else startCapture(); return; }
  if (t === 'pen' && st && (S.pen.style || 'fountain') !== st) {
    switchPenStyle(st);
    if (S.tool === 'pen') { closePopover(); updateToolbar(); return; }
  }
  setTool(t, b);
}
function toggleRuler() {
  editor.setRuler(!editor.rulerOn);
  if (editor.rulerOn) toast('Move the ruler with one finger, turn it with two. Write along its edge for straight lines.');
  updateToolbar();
}

function renderOpts() {
  const t = S.tool, kids = [];
  if (COLOR_TOOLS.includes(t)) {
    const o = toolOpts(), slots = colorSlots();
    kids.push(h('div', { class: 'sw-inline' }, slots.map((c, i) => h('button', {
      class: 'sw' + (same(c, o.color) ? ' on' : ''), style: `--c:${c}`, 'aria-label': `Colour ${i + 1}`,
      title: same(c, o.color) ? 'Tap again to change this colour' : '',
      onclick: (e) => pickColorSlot(i, e.currentTarget),
    }, h('i')))));
    kids.push(h('button', { class: 'sw wheel', style: `--c:${o.color}`, 'aria-label': 'More colours', title: 'More colours', onclick: (e) => togglePopover(e.currentTarget, () => toolPanel(['color'])) }, h('i')));
  }
  if (t !== 'lasso' && t !== 'laser') {
    const o = toolOpts(), slots = sizeSlots();
    kids.push(h('div', { class: 'sz-inline' }, slots.map((v, i) => h('button', {
      class: 'sz' + (Math.abs(v - o.size) < 1e-6 ? ' on' : ''), 'aria-label': `Size ${i + 1}`,
      onclick: (e) => pickSizeSlot(i, e.currentTarget),
    }, h('i', { style: `--d:${[7, 11, 16][i]}px` })))));
    kids.push(h('button', { class: 'sz sz-compact on', 'aria-label': 'Size', onclick: (e) => togglePopover(e.currentTarget, () => toolPanel(['size'])) },
      h('i', { style: `--d:${dotSize(o.size, slots)}px` })));
  }
  if (t === 'eraser') kids.push(h('button', { class: 'chip', onclick: (e) => togglePopover(e.currentTarget, () => toolPanel(['size'])) }, S.eraser.mode === 'stroke' ? 'Whole strokes' : 'Partial'));
  if (t === 'text') kids.push(h('button', { class: 'chip', onclick: (e) => togglePopover(e.currentTarget, () => toolPanel(['font'])) }, (FONT_NAMES[S.text.font] || 'Sans') + (S.text.bold ? ' · Bold' : '')));
  if (t === 'lasso') kids.push(h('span', { class: 'hint', text: 'Circle ink to select it' }));
  if (t === 'laser') kids.push(h('span', { class: 'hint', text: 'Point and draw; the trail fades' }));
  if (t === 'shape') kids.push(h('span', { class: 'hint', text: 'Shapes come out clean' }));
  ui.opts.replaceChildren(...kids);
}

function setTool(t, anchor) {
  if (editor.readOnly) { editor.setReadOnly(false); toast('Read-only mode is off.'); }
  if (S.tool === t) {
    if (anchor) togglePopover(anchor, () => toolPanel(COLOR_TOOLS.includes(t) ? ['color', 'size', ...(t === 'text' ? ['font'] : []), ...(t === 'shape' ? ['shape'] : [])] : t === 'eraser' ? ['size'] : [t]));
    return;
  }
  closePopover();
  S.tool = t;
  saveSettings(S);
  editor.setTool(t);
  updateToolbar();
}

function pickColorSlot(i, anchor) {
  const o = toolOpts(), slots = colorSlots();
  if (same(slots[i], o.color)) { togglePopover(anchor, () => toolPanel(['color'], i)); return; }
  o.color = slots[i];
  saveSettings(S);
  renderOpts();
}
function pickSizeSlot(i, anchor) {
  const o = toolOpts(), slots = sizeSlots();
  if (Math.abs(slots[i] - o.size) < 1e-6) { togglePopover(anchor, () => toolPanel(['size'], null, i)); return; }
  o.size = slots[i];
  saveSettings(S);
  renderOpts();
}

// The options panel for the current tool.
function toolPanel(parts, colorSlot, sizeSlot) {
  const t = S.tool, key = optsKey(t), o = toolOpts();
  const root = h('div', { style: 'width:min(340px, calc(100vw - 40px))' });
  const draw = () => {
    const kids = [];
    if (parts.includes('color') && COLOR_TOOLS.includes(t)) {
      const slots = colorSlots();
      let slot = colorSlot ?? slots.findIndex((c) => same(c, o.color));
      if (slot == null || slot < 0) slot = 0;
      const editable = key !== 'tape';
      const setColor = (c) => { o.color = c; if (editable) slots[slot] = c; colorSlot = slot; saveSettings(S); renderOpts(); draw(); };
      kids.push(h('div', { class: 'menu-label', text: editable ? 'Quick colours (tap one, then pick its colour)' : 'Tape colour' }));
      if (editable) {
        kids.push(h('div', { class: 'slots' }, slots.map((c, i) => h('button', {
          class: 'sw' + (i === slot ? ' on' : ''), style: `--c:${c}`, 'aria-label': `Quick colour ${i + 1}`,
          onclick: () => { colorSlot = i; o.color = c; saveSettings(S); renderOpts(); draw(); },
        }, h('i')))));
      }
      kids.push(paletteNode(key === 'hl' ? HL_PALETTE : key === 'tape' ? TAPE_COLORS : PEN_PALETTE, o.color, setColor));
      const custom = h('input', { type: 'color', value: /^#[0-9a-f]{6}$/i.test(o.color) ? o.color : '#000000', 'aria-label': 'Any colour' });
      custom.addEventListener('change', () => setColor(custom.value));
      kids.push(h('div', { class: 'custom-color' },
        h('label', { class: 'cc' }, h('span', { text: 'Any colour' }), custom),
        h('button', { class: 'btn', type: 'button', onclick: () => {
          closePopover();
          toast('Tap the page where you want to pick a colour.');
          editor.pickColor = (c) => { if (c) { o.color = c; if (editable) slots[slot] = c; saveSettings(S); renderOpts(); toast('Colour picked.'); } };
        } }, icon('i-drop'), 'Pick from page')));
    }
    if (parts.includes('size') && t !== 'lasso' && t !== 'laser') {
      const slots = sizeSlots();
      let slot = sizeSlot ?? slots.findIndex((v) => Math.abs(v - o.size) < 1e-6);
      if (slot == null || slot < 0) slot = 1;
      const [min, max, step] = SIZE_RANGE[key] || SIZE_RANGE.pen;
      if (kids.length) kids.push(h('div', { class: 'menu-sep' }));
      kids.push(h('div', { class: 'menu-label', text: key === 'eraser' ? 'Eraser size' : key === 'text' ? 'Text size' : key === 'tape' ? 'Tape width' : 'Thickness' }));
      kids.push(h('div', { class: 'slots' }, slots.map((v, i) => h('button', {
        class: 'sz' + (i === slot ? ' on' : ''), 'aria-label': `Size ${i + 1}`,
        onclick: () => { sizeSlot = i; o.size = v; saveSettings(S); renderOpts(); draw(); },
      }, h('i', { style: `--d:${[7, 11, 16][i]}px` })))));
      const out = h('output', { text: fmtPt(o.size) });
      const range = h('input', { type: 'range', min, max, step, value: o.size, 'aria-label': 'Size' });
      const preview = key === 'pen' || key === 'hl' ? h('canvas', { class: 'size-preview', width: 600, height: 108 }) : null;
      range.addEventListener('input', () => {
        const v = +range.value;
        o.size = v; slots[slot] = v; sizeSlot = slot;
        out.textContent = fmtPt(v);
        drawPreview(preview, key, o);
        renderOpts();
      });
      range.addEventListener('change', () => saveSettings(S));
      kids.push(h('div', { class: 'range-row' }, h('span', { text: 'Size' }), range, out));
      if (preview) { kids.push(preview); requestAnimationFrame(() => drawPreview(preview, key, o)); }
      if (key === 'pen') {
        kids.push(h('div', { class: 'menu-label', text: 'Pen type' }));
        kids.push(seg([['ball', 'Pen'], ['fountain', 'Fountain'], ['brush', 'Brush'], ['pencil', 'Pencil']], o.style || 'fountain', (v) => { switchPenStyle(v); updateToolbar(); draw(); }));
        kids.push(h('div', { class: 'store-line', text: 'Each pen keeps its own colour and thickness. Fountain and brush pens get thicker the harder you press; the pencil has a grainy look.' }));
      }
      if (key === 'eraser') {
        kids.push(h('div', { class: 'menu-label', text: 'Erase' }));
        kids.push(seg([['partial', 'Only what it touches'], ['stroke', 'Whole strokes']], o.mode || 'partial', (v) => { o.mode = v; saveSettings(S); renderOpts(); }));
        kids.push(toggleRow('Highlighter only', 'Leaves pen writing alone.', o.hlOnly, (v) => { o.hlOnly = v; saveSettings(S); }));
      }
    }
    if (parts.includes('font') && t === 'text') {
      if (kids.length) kids.push(h('div', { class: 'menu-sep' }));
      kids.push(h('div', { class: 'menu-label', text: 'Font' }));
      kids.push(seg(Object.entries(FONT_NAMES), S.text.font, (v) => { S.text.font = v; saveSettings(S); renderOpts(); }));
      kids.push(toggleRow('Bold', null, S.text.bold, (v) => { S.text.bold = v; saveSettings(S); renderOpts(); }));
      kids.push(h('div', { class: 'store-line', text: 'Tap the page to type. Tap a text box to change it. You can also write in a text box with the Pencil and iPadOS turns it into typing (Scribble).' }));
    }
    if (parts.includes('lasso')) {
      kids.push(h('div', { class: 'menu-label', text: 'Lasso' }));
      kids.push(h('div', { class: 'store-line', text: 'Draw a loop around writing, text or pictures to select them; tap an object to select just it. Drag to move it, use the round handles to resize or turn it. The bar above it has more.' }));
    }
    if (parts.includes('laser')) {
      kids.push(h('div', { class: 'menu-label', text: 'Laser pointer' }));
      kids.push(h('div', { class: 'store-line', text: 'Draw to point things out while presenting. The trail fades away and is not saved.' }));
    }
    if (parts.includes('shape')) {
      kids.push(h('div', { class: 'store-line', text: 'With the Shapes tool, lines, circles, triangles and rectangles come out clean. With the pen, draw a shape and keep the Pencil still for a moment.' }));
    }
    if (parts.includes('tape')) {
      kids.push(h('div', { class: 'store-line', text: 'Draw tape over answers to hide them; tap the tape to see what is underneath, tap again to cover it.' }));
    }
    root.replaceChildren(...kids);
    placePopover();
  };
  draw();
  return root;
}
function fmtPt(v) { return (v < 10 ? (+v).toFixed(1) : String(Math.round(v))) + ' pt'; }

function drawPreview(canvas, key, o) {
  if (!canvas) return;
  const ctx = canvas.getContext('2d'), w = canvas.width, hh = canvas.height;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, hh);
  const k = 2.2;
  const s = { t: key === 'hl' ? 'hl' : 'pen', c: o.color, s: o.size, st: o.style };
  const pts = [];
  for (let i = 0; i <= 80; i++) {
    const u = i / 80;
    pts.push(30 + u * (w / k - 60), hh / k / 2 + Math.sin(u * Math.PI * 2) * (hh / k / 2 - 10) * 0.6, key === 'hl' ? 0.3 : 0.1 + 0.6 * Math.sin(u * Math.PI));
  }
  ctx.setTransform(k, 0, 0, k, 0, 0);
  ctx.fillStyle = s.c;
  if (s.t === 'hl') ctx.globalCompositeOperation = 'multiply';
  ctx.fill(polygonPath(outline(s, pts)));
  ctx.globalCompositeOperation = 'source-over';
}

// ------------------------------------------------------------------ editor menus

function insertMenu(anchor) {
  if (!nb) return;
  const i = editor.current;
  openMenu(anchor, [
    { icon: 'i-image', label: 'Photo or picture…', run: () => insertPicture(false) },
    { icon: 'i-camera', label: 'Take a photo…', run: () => insertPicture(true) },
    { icon: 'i-sticker', label: 'Stickers…', run: () => stickerPanel(anchor) },
    { icon: 'i-note', label: 'Sticky note', run: () => stickyColor(anchor) },
    { icon: 'i-text', label: 'Text box', run: () => { setTool('text'); toast('Tap the page where the text should go.'); } },
    '-',
    { icon: 'i-addpage', label: 'Blank page after this one', run: () => editor.addPage(i) },
    { icon: 'i-camera', label: 'Page from a photo or scan…', run: () => pageFromPhoto(i) },
    { icon: 'i-pdf', label: 'Pages from a PDF…', run: () => pickPdf(i) },
    '-',
    recording
      ? { icon: 'i-stop', label: 'Stop recording', run: () => stopRecording() }
      : { icon: 'i-mic', label: 'Record audio', run: () => beginRecording() },
  ]);
}

function extrasMenu(anchor) {
  if (!nb) return;
  openMenu(anchor, [
    { icon: 'i-spark', label: 'Ask AI (circle what to ask about)', on: S.tool === 'aicap', run: () => startCapture() },
    { icon: 'i-calc', label: 'Calculator', on: calc.visible, run: () => calc.toggle() },
    { icon: 'i-expand', label: 'Full screen (tools only)', on: ui.editor.classList.contains('focus'), run: () => toggleFocus() },
    { icon: 'i-ruler', label: 'Ruler', on: editor.rulerOn, run: () => toggleRuler() },
    { icon: 'i-zoom', label: 'Zoom window', on: editor.zoomWin.visible, run: () => { editor.zoomWin.toggle(); updateToolbar(); } },
    { icon: 'i-eye', label: 'Read-only mode', on: editor.readOnly, run: () => { editor.setReadOnly(!editor.readOnly); if (editor.readOnly) toast('Read only: the Pencil now scrolls, and taps follow links and open tape.'); } },
    { icon: 'i-timer', label: 'Timer', on: !!timerState, run: () => toggleTimer() },
    { icon: 'i-tape', label: 'Tape (hide and reveal)', on: S.tool === 'tape', run: () => setTool('tape') },
    { icon: 'i-laser', label: 'Laser pointer', on: S.tool === 'laser', run: () => setTool('laser') },
    '-',
    { icon: 'i-share', label: 'Share this page as a picture…', run: () => askAI() },
  ]);
}

function moreMenu(anchor) {
  if (!nb) return;
  const i = editor.current, m = nb.pages[i];
  const all = nb.pages.map((_, k) => k);
  const paperSelect = h('select', { class: 'select', 'aria-label': 'Paper', onchange: (e) => editor.setPaper([i], e.target.value) },
    PAPERS.map((p) => h('option', { value: p.id, text: p.name })));
  paperSelect.value = m.paper || 'blank';
  const items = [
    { heading: `Page ${i + 1}: paper` },
    { node: paperSelect },
    !m.bg && { node: seg([['white', 'White'], ['cream', 'Cream'], ['grey', 'Grey']], m.color || 'white', (v) => editor.setPaper([i], null, v)) },
    { icon: 'i-paper', label: 'Use this paper on every page', run: () => { editor.setPaper(all, m.paper || 'blank', m.bg ? undefined : (m.color || 'white')); nb.paper = m.paper || nb.paper; toast('Paper changed on every page.'); } },
    !m.bg && { icon: 'i-image', label: 'Use a photo as this page\'s paper…', run: () => photoTemplate(i) },
    m.bgImg && { icon: 'i-x', label: 'Remove the photo paper', run: () => editor.setPageImage([i], null) },
    m.bg && { heading: 'Note space beside the PDF page' },
    m.bg && { node: seg([['none', 'None'], ['left', 'Left'], ['right', 'Right']], m.ext ? m.ext.side : 'none', (v) => { editor.setMargin(i, v === 'none' ? null : v, m.ext ? m.ext.w : 280); closePopover(); }) },
    m.bg && { icon: 'i-paper', label: 'Note space on every PDF page…', run: () => marginAll() },
    '-',
    { icon: 'i-bookmark', label: m.bm ? 'Remove bookmark' : 'Bookmark this page', run: () => { const on = editor.toggleBookmark(i); toast(on ? 'Bookmarked. Find bookmarks in the page overview.' : 'Bookmark removed.'); } },
    { icon: 'i-list', label: 'Add this page to the outline…', run: () => addOutline(i) },
    { icon: 'i-addpage', label: 'Add page after this one', run: () => editor.addPage(i) },
    { icon: 'i-dup', label: 'Duplicate this page', run: () => editor.duplicatePage(i) },
    { icon: 'i-x', label: 'Clear this page', run: () => editor.clearPage(i) },
    { icon: 'i-trash', label: 'Delete this page', danger: true, run: () => confirmDeletePage(i) },
    '-',
    editor.canPaste && { icon: 'i-paste', label: 'Paste', run: () => editor.paste() },
    { icon: 'i-tape', label: 'Open all tape on this page', run: () => editor.setAllTape(true) },
    { icon: 'i-tape', label: 'Close all tape on this page', run: () => editor.setAllTape(false) },
    { icon: 'i-lock', label: 'Unlock objects on this page', run: () => { const n = editor.unlockPage(i); toast(n ? `Unlocked ${plural(n, 'object', 'objects')}.` : 'Nothing on this page is locked.'); } },
    (nb.recordings || []).length > 0 && { icon: 'i-mic', label: `Recordings (${nb.recordings.length})…`, run: () => recordingsDialog() },
    '-',
    { icon: 'i-share', label: 'Export…', run: () => exportMenu(ui.more) },
    { icon: 'i-edit', label: 'Rename notebook', run: () => renameNotebook(nb) },
    { icon: 'i-gear', label: 'Settings', run: () => settingsDialog() },
  ];
  openMenu(anchor, items);
}

async function marginAll() {
  const side = await dialog({
    title: 'Note space on every PDF page', text: 'Adds a lined strip beside each imported PDF page for your notes. Pages that already have one keep it.',
    buttons: [{ label: 'Cancel', value: null }, { label: 'Left side', value: 'left' }, { label: 'Right side', value: 'right', kind: 'primary' }],
  });
  if (!side) return;
  let n = 0;
  for (let k = 0; k < nb.pages.length; k++) if (nb.pages[k].bg && !nb.pages[k].ext) { await editor.setMargin(k, side); n++; }
  toast(n ? `Added note space to ${plural(n, 'page', 'pages')}.` : 'Every PDF page already has note space.');
}

async function confirmDeletePage(i, fromGrid) {
  if (!nb) return;
  const ok = await ask(`Delete page ${i + 1}?`, 'The page and everything on it will be removed. This can\'t be undone.', 'Delete', true);
  if (!ok) return;
  await editor.deletePage(i);
  if (fromGrid) renderPageGrid();
}

async function addOutline(i) {
  const m = nb.pages[i];
  const title = await promptText('Add to the outline', `Page ${i + 1}`, 'Add', 'A title for this page in the notebook\'s outline (table of contents).');
  if (title == null || !title.trim()) return;
  nb.outline = (nb.outline || []).concat([{ id: newId(), title: title.trim(), page: m.id }]);
  editor.nbDirty = true;
  editor.scheduleSave();
  toast('Added to the outline. Find it in the page overview.');
}

function stickyColor(anchor) {
  openPopover(anchor, h('div', {},
    h('div', { class: 'menu-label', text: 'Sticky note colour' }),
    h('div', { class: 'cover-pick', style: 'padding:6px 8px' }, STICKY_COLORS.map((c) => h('button', {
      class: 'sw', style: `--c:${c}`, 'aria-label': 'Sticky note colour', onclick: () => { closePopover(); editor.addSticky(c); },
    }, h('i'))))));
}

// Pictures are stored once, at most 2400 pixels on their long side.
async function storePicture(file) {
  let blob = file, w, hh;
  try {
    const bmp = await createImageBitmap(file);
    w = bmp.width; hh = bmp.height;
    const big = Math.max(w, hh) > 2400 || file.size > 1.5e6 || !/png|jpe?g/i.test(file.type);
    if (big) {
      const k = Math.min(1, 2400 / Math.max(w, hh));
      const c = document.createElement('canvas');
      c.width = Math.round(w * k); c.height = Math.round(hh * k);
      c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
      blob = await canvasBlob(c, /png/i.test(file.type) ? 'image/png' : 'image/jpeg', 0.88);
      w = c.width; hh = c.height;
      c.width = c.height = 0;
    }
    bmp.close?.();
  } catch (e) {
    toast('That picture could not be read.');
    return null;
  }
  const id = 'i' + newId();
  try {
    await putFile(id, { name: file.name || 'picture', blob, kind: 'image' });
  } catch (e) {
    toast('There is not enough space on this device for that picture.');
    return null;
  }
  return { id, w, h: hh };
}

async function insertPicture(camera) {
  const f = await pickImage(camera);
  if (!f) return;
  showBusy('Adding the picture…');
  const pic = await storePicture(f);
  hideBusy();
  if (!pic) return;
  const k = 300 / Math.max(pic.w, pic.h);
  editor.insertImage(pic.id, pic.w * k, pic.h * k);
  setTool('lasso');
}

async function pageFromPhoto(after) {
  const f = await pickImage(true);
  if (!f) return;
  showBusy('Adding the page…');
  const pic = await storePicture(f);
  hideBusy();
  if (!pic) return;
  editor.addPage(after, { id: newId(), w: 595, h: Math.round((595 * pic.h) / pic.w), paper: 'blank', bgImg: pic.id });
}

async function photoTemplate(i) {
  const f = await pickImage(false);
  if (!f) return;
  const pic = await storePicture(f);
  if (!pic) return;
  editor.setPageImage([i], pic.id);
  toast('Pages added after this one use the same photo paper.');
}

async function notebookFromPhotos() {
  const f = await pickImage(true);
  if (!f) return;
  showBusy('Making the notebook…');
  const pic = await storePicture(f);
  hideBusy();
  if (!pic) return;
  const rec = await createNotebook({ title: 'Scan ' + dayFmt.format(new Date()), paper: 'blank', open: false });
  if (!rec) return;
  rec.pages = [{ id: newId(), w: 595, h: Math.round((595 * pic.h) / pic.w), paper: 'blank', bgImg: pic.id }];
  await db.put('notebooks', rec.id, rec);
  await openNotebook(rec.id, rec);
  toast('To add more scans, use + › Page from a photo or scan.');
}

// ------------------------------------------------------------------ stickers

const BUILT_IN = [
  { name: 'Star', c: '#f08c00', paths: [Array.from({ length: 11 }, (_, i) => { const a = -Math.PI / 2 + (i * Math.PI) / 5, r = i % 2 ? 0.2 : 0.48; return [0.5 + Math.cos(a) * r, 0.52 + Math.sin(a) * r]; })] },
  { name: 'Heart', c: '#e03131', paths: [Array.from({ length: 41 }, (_, i) => { const t = (i / 40) * Math.PI * 2; return [0.5 + 0.026 * 16 * Math.sin(t) ** 3, 0.47 - 0.026 * (13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t))]; })] },
  { name: 'Tick', c: '#2f9e44', paths: [[[0.15, 0.55], [0.4, 0.8], [0.88, 0.2]]] },
  { name: 'Cross', c: '#e03131', paths: [[[0.2, 0.2], [0.8, 0.8]], [[0.8, 0.2], [0.2, 0.8]]] },
  { name: 'Arrow', c: '#1f4fd8', paths: [[[0.08, 0.5], [0.9, 0.5]], [[0.66, 0.26], [0.9, 0.5], [0.66, 0.74]]] },
  { name: 'Important', c: '#e03131', paths: [[[0.5, 0.12], [0.5, 0.66]], [[0.5, 0.86], [0.5, 0.87]]] },
  { name: 'Question', c: '#7048e8', paths: [Array.from({ length: 20 }, (_, i) => { const t = Math.PI * (1.1 - (i / 19) * 1.55); return [0.5 + Math.cos(t) * 0.24, 0.32 - Math.sin(t) * 0.2]; }).concat([[0.5, 0.6], [0.5, 0.68]]), [[0.5, 0.86], [0.5, 0.87]]] },
  { name: 'Smile', c: '#f08c00', paths: [Array.from({ length: 49 }, (_, i) => { const t = (i / 48) * Math.PI * 2; return [0.5 + Math.cos(t) * 0.4, 0.5 + Math.sin(t) * 0.4]; }), [[0.36, 0.4], [0.36, 0.41]], [[0.64, 0.4], [0.64, 0.41]], Array.from({ length: 13 }, (_, i) => { const t = Math.PI * (0.2 + (i / 12) * 0.6); return [0.5 + Math.cos(t) * 0.22, 0.5 + Math.sin(t) * 0.2]; })] },
];
function builtInItems(st, size = 80) {
  return st.paths.map((path) => {
    const p = new Float32Array(path.length * 3);
    path.forEach(([x, y], i) => { p[i * 3] = x * size; p[i * 3 + 1] = y * size; p[i * 3 + 2] = 0.35; });
    return { id: newId(), t: 'pen', c: st.c, s: 3.2, st: 'ball', p };
  });
}

async function stickerPanel(anchor) {
  const saved = (await db.all('stickers')).sort((a, b) => (b.created || 0) - (a.created || 0));
  const tile = (items, label, onDelete) => {
    const c = h('canvas', { class: 'sticker-canvas', width: 120, height: 120 });
    renderItemsPicture(items, itemsBBox(items), 120).then((pic) => {
      const g = c.getContext('2d');
      const k = Math.min(110 / pic.width, 110 / pic.height, 1.6);
      g.drawImage(pic, (120 - pic.width * k) / 2, (120 - pic.height * k) / 2, pic.width * k, pic.height * k);
      pic.width = pic.height = 0;
    });
    return h('div', { class: 'sticker' },
      h('button', { class: 'sticker-btn', 'aria-label': label, onclick: () => { closePopover(); editor.placeItems(items.map((it) => ({ ...it, id: newId() })), null); setTool('lasso'); } }, c),
      onDelete ? h('button', { class: 'sticker-del', 'aria-label': 'Delete sticker', onclick: onDelete }, icon('i-x')) : null);
  };
  openPopover(anchor, h('div', { style: 'width:min(360px, calc(100vw - 40px))' },
    h('div', { class: 'menu-label', text: 'Your stickers' }),
    saved.length ? h('div', { class: 'sticker-grid' }, saved.map((s) => tile(s.items, s.name || 'Sticker', async () => { await db.del('stickers', s.id); closePopover(); toast('Sticker deleted.'); })))
      : h('div', { class: 'store-line', text: 'Select writing, text or pictures with the lasso and choose ••• › Save as a sticker to keep it here.' }),
    h('div', { class: 'menu-label', text: 'Basic stickers' }),
    h('div', { class: 'sticker-grid' }, BUILT_IN.map((st) => tile(builtInItems(st), st.name)))));
}

async function saveSticker() {
  const items = editor.selectionItems;
  if (!items.length) return;
  const b = itemsBBox(items);
  const T = makeTransform(1, 0, 0, 0, -b[0], -b[1]);
  const st = { id: newId(), name: 'Sticker', created: Date.now(), items: items.map((it) => transformItem(it, T)) };
  await db.put('stickers', st.id, st);
  toast('Saved as a sticker. Find it under + › Stickers.');
}

async function makeFlashcard() {
  const c = editor.selectionPicture(3);
  if (!c) return;
  const blob = await canvasBlob(c, 'image/png');
  c.width = c.height = 0;
  await cardFromPicture(blob);
}

// ------------------------------------------------------------------ selection bar

function selMoreMenu(anchor) {
  openMenu(anchor, [
    { icon: 'i-copy', label: 'Copy', run: () => { editor.copySelection(); toast('Copied. To paste, open More (•••) and choose Paste.'); } },
    { icon: 'i-cut', label: 'Cut', run: () => { editor.cutSelection(); toast('Cut. To paste, open More (•••) and choose Paste.'); } },
    { icon: 'i-link', label: 'Link…', run: () => linkDialog() },
    { icon: 'i-sticker', label: 'Save as a sticker', run: () => saveSticker() },
    { icon: 'i-cards', label: 'Make a flashcard…', run: () => makeFlashcard() },
    { icon: 'i-front', label: 'Bring to front', run: () => editor.restackSelection(true) },
    { icon: 'i-back2', label: 'Send to back', run: () => editor.restackSelection(false) },
    { icon: 'i-pages', label: 'Move to another page…', run: () => moveSelDialog() },
    { icon: 'i-lock', label: 'Lock in place', run: () => editor.lockSelection() },
    '-',
    { icon: 'i-hex', label: 'Neaten structure (chemistry)', run: () => neatenSelection() },
    { icon: 'i-spark', label: 'Ask AI about this…', run: () => { const s = editor.sel, b = s && s.bbox; if (b) openAITab({ pi: s.pi, rect: [b[0] - 8, b[1] - 8, b[2] + 8, b[3] + 8].map((v, i) => clamp(v, 0, i % 2 ? nb.pages[s.pi].h : nb.pages[s.pi].w)), whole: false }); } },
  ]);
}

async function linkDialog() {
  const url = h('input', { type: 'url', placeholder: 'https://…', autocomplete: 'off', autocapitalize: 'off' });
  const page = h('input', { type: 'number', min: 1, max: nb.pages.length, placeholder: `1 to ${nb.pages.length}` });
  const r = await dialog({
    title: 'Link', text: 'Tapping the selection with a finger will open a web page, or jump to a page of this notebook.',
    body: h('div', {}, h('label', { class: 'field' }, h('span', { text: 'Web address' }), url), h('label', { class: 'field' }, h('span', { text: 'or page number' }), page)),
    buttons: [{ label: 'Cancel', value: null }, { label: 'Make link', value: true, kind: 'primary' }],
    init: () => url.focus(),
  });
  if (!r) return;
  const n = parseInt(page.value, 10);
  if (url.value.trim()) editor.linkSelection({ url: url.value.trim() });
  else if (n >= 1 && n <= nb.pages.length) editor.linkSelection({ page: nb.pages[n - 1].id });
  else toast('Type a web address or a page number.');
}

async function moveSelDialog() {
  const page = h('input', { type: 'number', min: 1, max: nb.pages.length, value: Math.min(nb.pages.length, editor.current + 2) });
  const r = await dialog({
    title: 'Move to page', body: h('label', { class: 'field' }, h('span', { text: `Page (1 to ${nb.pages.length})` }), page),
    buttons: [{ label: 'Cancel', value: null }, { label: 'Move', value: () => page.value, kind: 'primary' }],
    init: () => { page.focus(); page.select(); },
  });
  const n = parseInt(r, 10);
  if (n >= 1 && n <= nb.pages.length) editor.moveSelectionToPage(n - 1);
}

// ------------------------------------------------------------------ export, AI

function exportMenu(anchor) {
  openMenu(anchor, [
    { icon: 'i-pdf', label: 'Notebook as PDF', run: () => runExport('pdf-all') },
    { icon: 'i-pdf', label: 'This page as PDF', run: () => runExport('pdf-page') },
    { icon: 'i-pdf', label: 'Notebook as a flat PDF (pictures)', run: () => runExport('pdf-flat') },
    { icon: 'i-image', label: 'This page as a picture', run: () => runExport('png-page') },
    { icon: 'i-image', label: 'Every page as a picture', run: () => runExport('png-all') },
    '-',
    { icon: 'i-box', label: 'Backup file of this notebook', run: () => backupNotebooks([nb]) },
  ]);
}

async function runExport(kind) {
  if (!nb) return;
  editor.finishTextEdit();
  editor.clearSelection();
  await editor.flush();
  const cur = editor.current;
  const metas = kind.endsWith('page') ? [nb.pages[cur]] : nb.pages.slice();
  const base = safeName(nb.title);
  const strokesOf = (m) => editor.strokesOf(m.id);
  try {
    if (kind.startsWith('pdf')) {
      showBusy('Making the PDF…');
      const blob = await exportPdf(nb.title, metas, strokesOf, (k, n) => { if (n > 1) busyText(`Making the PDF… page ${k} of ${n}`); }, { flatten: kind === 'pdf-flat' });
      hideBusy();
      const name = kind === 'pdf-page' ? `${base} - page ${cur + 1}.pdf` : `${base}.pdf`;
      await showFiles([new File([blob], name, { type: 'application/pdf' })], 'Your PDF is ready');
    } else {
      showBusy('Making the picture…');
      const files = [];
      for (let k = 0; k < metas.length; k++) {
        if (metas.length > 1) busyText(`Making pictures… ${k + 1} of ${metas.length}`);
        const blob = await exportPng(metas[k], await strokesOf(metas[k]));
        const num = kind === 'png-page' ? cur + 1 : k + 1;
        files.push(new File([blob], `${base} - page ${num}.png`, { type: 'image/png' }));
      }
      hideBusy();
      await showFiles(files, files.length > 1 ? 'Your pictures are ready' : 'Your picture is ready');
    }
  } catch (e) {
    hideBusy();
    console.error(e);
    toast('The export did not work: ' + (e && e.message ? e.message : e));
  }
}

async function exportNotebookPdf(n) {
  if (n.lock && !(await checkPasscode(n))) return;
  showBusy('Making the PDF…');
  try {
    const blob = await exportPdf(n.title, n.pages, (m) => loadStrokes(m.id), (k, total) => { if (total > 1) busyText(`Making the PDF… page ${k} of ${total}`); });
    hideBusy();
    await showFiles([new File([blob], safeName(n.title) + '.pdf', { type: 'application/pdf' })], 'Your PDF is ready');
  } catch (e) {
    hideBusy();
    toast('The export did not work: ' + (e && e.message ? e.message : e));
  }
}

// Sends a picture of the page to an AI app (Claude, ChatGPT…) through the
// share sheet, so it can read the page and answer questions about it.
async function askAI() {
  if (!nb) return;
  editor.finishTextEdit();
  editor.clearSelection();
  const m = nb.pages[editor.current];
  showBusy('Preparing the page…');
  let file;
  try {
    const c = await renderPageCanvas(m, await editor.strokesOf(m.id), Math.min(2.5, 2000 / Math.max(m.w, m.h)));
    const blob = await canvasBlob(c, 'image/png');
    c.width = c.height = 0;
    file = new File([blob], `${safeName(nb.title)} - page ${editor.current + 1}.png`, { type: 'image/png' });
  } catch (e) {
    hideBusy();
    toast('The page could not be prepared.');
    return;
  }
  hideBusy();
  const canShare = canShareFiles([file]);
  await dialog({
    title: 'Ask AI about this page',
    text: canShare
      ? 'Tap Share, then choose the Claude app (or ChatGPT) and ask your question, for example “Explain this page” or “Check my working”. The page goes to that app only when you share it.'
      : 'Save the picture, then add it to an AI app such as Claude and ask your question.',
    body: h('div', { class: 'files-list' }, h('div', { class: 'file-row' }, icon('i-spark'), h('div', {}, h('b', { text: file.name }), h('small', { text: fmtSize(file.size) })))),
    buttons: [
      { label: 'Close', value: null },
      canShare
        ? { label: 'Share…', kind: 'primary', onClick: (close) => { navigator.share({ files: [file] }).then(() => close(true)).catch((e) => { if (e && e.name !== 'AbortError') toast('Sharing did not work.'); }); } }
        : { label: 'Save', kind: 'primary', onClick: (close) => { const url = URL.createObjectURL(file); const a = h('a', { href: url, download: file.name }); document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 60000); close(true); } },
    ],
  });
}

// ------------------------------------------------------------------ recordings

async function beginRecording() {
  if (!recordingSupported()) { toast('Recording is not available in this browser.'); return; }
  try {
    const n = (nb.recordings || []).length + 1;
    recording = await startRecording(`Recording ${n}`);
  } catch (e) {
    recording = null;
    toast(e && e.name === 'NotAllowedError' ? 'Pencil Notes needs permission to use the microphone.' : 'Recording could not start.');
    return;
  }
  editor.recording = { id: recording.id, t0: recording.t0 };
  ui.recPill.hidden = false;
  const tick = () => { ui.recPill.querySelector('.rec-time').textContent = fmtTime(recording ? recording.seconds : 0); };
  tick();
  recTimer = setInterval(tick, 500);
  toast('Recording. What you write now is linked to the recording.');
}

async function stopRecording() {
  if (!recording) return;
  const r = recording;
  recording = null;
  clearInterval(recTimer);
  ui.recPill.hidden = true;
  editor.recording = null;
  const target = nb;
  try {
    const entry = await r.stop();
    if (target) {
      target.recordings = (target.recordings || []).concat([entry]);
      if (editor.nb === target) { editor.nbDirty = true; await editor.flush(); } else await db.put('notebooks', target.id, target);
    }
    toast('Recording saved. Play it from More › Recordings.');
  } catch (e) {
    toast('The recording could not be saved.');
  }
}

async function recordingsDialog() {
  const list = nb.recordings || [];
  const rows = list.map((r) => h('div', { class: 'rec-row' },
    h('div', {}, h('b', { text: r.name }), h('small', { text: `${when(r.created)} · ${fmtTime(r.duration)}` })),
    h('button', { class: 'btn primary', onclick: () => { closeDialog(); playRecording(r); } }, 'Play'),
    h('button', { class: 'icon-btn', 'aria-label': 'Options', onclick: (e) => openMenu(e.currentTarget, [
      { icon: 'i-edit', label: 'Rename', run: async () => { const v = await promptText('Rename recording', r.name, 'Rename'); if (v && v.trim()) { r.name = v.trim(); editor.nbDirty = true; editor.scheduleSave(); } } },
      { icon: 'i-share', label: 'Share or save…', run: async () => { const p = await openPlayer(r); const f = p.file(); p.close(); showFiles([f], 'Your recording'); } },
      { icon: 'i-trash', label: 'Delete', danger: true, run: async () => {
        if (!(await ask(`Delete “${r.name}”?`, 'The recording will be removed. Your writing stays.', 'Delete', true))) return;
        nb.recordings = nb.recordings.filter((x) => x.id !== r.id);
        editor.nbDirty = true;
        await editor.flush();
        cleanupFiles();
      } },
    ]) }, icon('i-more'))));
  await dialog({
    title: 'Recordings', text: 'While a recording plays, writing made later than that moment is faded; tap a stroke with your finger to jump to when it was written.',
    body: h('div', { class: 'rec-list' }, rows), buttons: [{ label: 'Done', value: true, kind: 'primary' }],
  });
}

async function playRecording(r) {
  closePlayer();
  try { player = await openPlayer(r); } catch (e) { toast(e.message || 'This recording cannot be played.'); return; }
  const bar = ui.player;
  const playBtn = bar.querySelector('[data-p="play"]'), range = bar.querySelector('input[type=range]'), time = bar.querySelector('.p-time');
  bar.querySelector('.p-name').textContent = r.name;
  bar.hidden = false;
  const sync = () => {
    if (!player) return;
    const t = player.time, d = player.duration;
    range.max = String(d || 0);
    if (!range.matches(':active')) range.value = String(t);
    time.textContent = `${fmtTime(t)} / ${fmtTime(d)}`;
    playBtn.replaceChildren(icon(player.audio.paused ? 'i-play' : 'i-pause'));
    editor.setPlayback({ id: r.id, time: t });
  };
  for (const ev of ['timeupdate', 'play', 'pause', 'loadedmetadata']) player.audio.addEventListener(ev, sync);
  playBtn.onclick = () => { if (player.audio.paused) player.play(); else player.pause(); };
  bar.querySelector('[data-p="back"]').onclick = () => player.seek(player.time - 15);
  bar.querySelector('[data-p="fwd"]').onclick = () => player.seek(player.time + 15);
  bar.querySelector('[data-p="close"]').onclick = () => closePlayer();
  const rate = bar.querySelector('[data-p="rate"]');
  const rates = [1, 1.25, 1.5, 2, 0.75];
  let ri = 0;
  rate.textContent = '1×';
  rate.onclick = () => { ri = (ri + 1) % rates.length; player.rate(rates[ri]); rate.textContent = rates[ri] + '×'; };
  range.oninput = () => player.seek(+range.value);
  clearInterval(playTimer);
  playTimer = setInterval(sync, 250);
  sync();
  player.play().catch(() => {});
}

function closePlayer() {
  clearInterval(playTimer);
  if (player) { player.close(); player = null; }
  ui.player.hidden = true;
  editor.setPlayback(null);
}

// ------------------------------------------------------------------ calculator

// Puts "sum = answer" from the calculator on the page as a text box.
function insertCalcText(text) {
  if (!nb) return;
  const o = S.text;
  const it = { id: newId(), t: 'text', x: 0, y: 0, w: 10, h: 10, text, font: o.font || 'sans', fs: o.size || 16, c: o.color || '#1c1c1e' };
  if (o.bold) it.b = true;
  const g = document.createElement('canvas').getContext('2d');
  g.font = fontOf(it);
  it.w = Math.ceil(Math.min(440, Math.max(40, ...text.split('\n').map((l) => g.measureText(l).width)) + 6));
  editor.placeItems([withLayout(it)], null);
  toast('Added to the page. Drag it where you want it.');
}

// Typing "=" after a sum in a text box writes the answer, whether it was
// typed, written with Scribble or pasted (Settings can turn it off).
function textInput(ta, ev) {
  if (S.mathNotes && ev && /^insert/.test(ev.inputType || 'insertText') && ta.selectionStart === ta.selectionEnd) {
    const at = ta.selectionStart, ans = solveTyped(ta.value, at, calc.deg);
    if (ans) ta.setRangeText(ans, at, at, 'end');
  }
  updateSuggest(ta);
}

// The bar above a text box: the answer to the sum being typed, and ways to
// carry on after an A-level term ("the use of auxins:").
function updateSuggest(ta) {
  const bar = ui.suggest;
  if (!ta || !editor.editingText || ta.selectionStart !== ta.selectionEnd) { bar.hidden = true; return; }
  const text = ta.value, at = ta.selectionStart;
  const line = text.slice(text.lastIndexOf('\n', at - 1) + 1, at);
  const gap = /\s$/.test(line) || !line ? '' : ' ';
  const chips = [];
  if (S.mathNotes) {
    const ans = mathPreview(text, at, calc.deg);
    if (ans) chips.push({ cls: 'math', label: '= ' + ans, add: gap + '= ' + ans });
  }
  const g = S.suggest ? suggestFor(line) : null;
  if (g) for (const c of g.items) chips.push({ cls: '', label: c, add: (/[:\-=]\s*$|\s(is|are)\s*$/i.test(line) ? gap : gap + '– ') + c });
  if (!chips.length) { bar.hidden = true; return; }
  bar.replaceChildren(...chips.map((c) => h('button', {
    class: 'sug ' + c.cls, type: 'button',
    onpointerdown: (e) => { e.preventDefault(); insertInText(ta, c.add); },
  }, c.label)), h('button', { class: 'sug-x', type: 'button', 'aria-label': 'Hide suggestions', onpointerdown: (e) => { e.preventDefault(); bar.hidden = true; } }, icon('i-x')));
  bar.hidden = false;
  const r = ta.getBoundingClientRect(), bw = bar.offsetWidth, bh = bar.offsetHeight;
  let top = r.top - bh - 10;
  if (top < editor.rect.top + editor.insets.top) top = r.bottom + 10;
  bar.style.left = clamp(r.left, 10, Math.max(10, innerWidth - bw - 10)) + 'px';
  bar.style.top = clamp(top, 10, Math.max(10, innerHeight - bh - 10)) + 'px';
}
function insertInText(ta, add) {
  const at = ta.selectionStart;
  ta.setRangeText(add, at, ta.selectionEnd, 'end');
  ta.focus();
  ta.dispatchEvent(new Event('input'));
}

// ------------------------------------------------------------------ chemistry

function neatenSelection() {
  const res = neatenStructure(editor.selectionItems);
  if (!res) { toast('No structure found. Draw bonds as straight lines and write atom letters a little smaller than the bonds.', 5000); return; }
  editor.replaceSelection(res.items);
  toast(`Neatened ${plural(res.bonds, 'bond', 'bonds')}${res.rings ? ` and ${plural(res.rings, 'ring', 'rings')}` : ''}. Undo puts it back.`);
}

// ------------------------------------------------------------------ Ask AI tab

// The part of the page to ask about goes to the Claude app (or another AI
// app) through the share sheet, with a question ready to go. Free.
const AI_PROMPTS = [
  ['Explain this', 'Explain this to me at A-level standard, step by step, in simple words.'],
  ['Check my working', 'Check my working in this picture. Point out any mistakes and show the correct method.'],
  ['Continue my sentence', 'Continue my handwritten sentence in this picture with an accurate A-level answer. Give 3 different ways to finish it.'],
  ['Suggest answers', 'Suggest model answers to the question in this picture at A-level standard, with the key points an examiner looks for.'],
  ['Solve step by step', 'Solve this step by step, explaining each step.'],
  ['Make flashcards', 'Make 5 revision flashcards (question and answer) from this.'],
];
const ai = { el: $('#aiTab'), file: null, url: null, prompt: AI_PROMPTS[0][1], prevTool: null, busy: false };

function startCapture() {
  if (!nb) return;
  if (S.tool !== 'aicap') ai.prevTool = S.tool;
  setTool('aicap');
  toast('Circle or highlight what you want to ask about. A tap takes everything on screen.');
}

async function captureFile(pi, rect, whole) {
  const m = nb.pages[pi], w = rect[2] - rect[0], hh = rect[3] - rect[1];
  const k = Math.min(3, 1600 / Math.max(w, hh));
  const page = await renderPageCanvas(m, await editor.strokesOf(m.id), k);
  const out = document.createElement('canvas');
  out.width = Math.max(1, Math.round(w * k));
  out.height = Math.max(1, Math.round(hh * k));
  out.getContext('2d').drawImage(page, rect[0] * k, rect[1] * k, w * k, hh * k, 0, 0, out.width, out.height);
  page.width = page.height = 0;
  const blob = await canvasBlob(out, 'image/png');
  out.width = out.height = 0;
  return new File([blob], `${safeName(nb.title)} - page ${pi + 1}${whole ? '' : ' (part)'}.png`, { type: 'image/png' });
}

async function openAITab(cap) {
  if (!nb) return;
  if (S.tool === 'aicap') setTool(ai.prevTool && ai.prevTool !== 'aicap' ? ai.prevTool : 'pen');
  ai.busy = true;
  renderAITab();
  try {
    const f = await captureFile(cap.pi, cap.rect, cap.whole);
    if (ai.url) URL.revokeObjectURL(ai.url);
    ai.file = f;
    ai.url = URL.createObjectURL(f);
  } catch (e) {
    toast('That part of the page could not be prepared.');
  }
  ai.busy = false;
  renderAITab();
}

function closeAITab() {
  ai.el.hidden = true;
  if (ai.url) URL.revokeObjectURL(ai.url);
  ai.url = null;
  ai.file = null;
  measureInsets();
}

function renderAITab() {
  const el = ai.el;
  const q = h('textarea', { class: 'ai-q', rows: 2, 'aria-label': 'Your question' });
  q.value = ai.prompt;
  q.addEventListener('input', () => { ai.prompt = q.value; });
  const shot = ai.busy
    ? h('div', { class: 'ai-shot loading' }, h('div', { class: 'spinner' }))
    : ai.url ? h('div', { class: 'ai-shot' }, h('img', { src: ai.url, alt: 'The part of the page you chose' })) : h('div', { class: 'ai-shot empty', text: 'Circle or highlight part of the page with the Pencil.' });
  el.replaceChildren(
    h('header', { class: 'ai-head' },
      h('span', { class: 'ai-title' }, icon('i-spark'), 'Ask AI'),
      h('button', { class: 'tb', type: 'button', 'aria-label': 'Close', onclick: closeAITab }, icon('i-x'))),
    shot,
    h('div', { class: 'ai-prompts' }, AI_PROMPTS.map(([label, text]) => h('button', {
      class: 'chip' + (ai.prompt === text ? ' on' : ''), type: 'button',
      onclick: () => { ai.prompt = text; renderAITab(); },
    }, label))),
    q,
    h('div', { class: 'ai-go' },
      h('button', { class: 'btn primary', type: 'button', disabled: !ai.file, onclick: () => aiShare() }, icon('i-share'), 'Ask Claude…'),
      h('button', { class: 'btn', type: 'button', disabled: !ai.file, onclick: () => aiCopyPicture() }, icon('i-copy'), 'Copy picture'),
      h('button', { class: 'btn', type: 'button', onclick: () => aiCopyQuestion() }, 'Copy question')),
    h('div', { class: 'ai-row' },
      h('button', { class: 'chip', type: 'button', onclick: () => startCapture() }, icon('i-lasso'), 'Circle again'),
      h('button', { class: 'chip', type: 'button', onclick: () => openAITab({ pi: editor.current, rect: editor.visibleRect(editor.current), whole: true }) }, icon('i-paper'), 'Whole page')),
    h('p', { class: 'ai-tip', text: 'Ask Claude… opens the share sheet: choose the Claude app. Tip: keep Claude beside your notes in Slide Over (drag it from the Dock onto this side of the screen), then copy and paste.' }));
  el.hidden = false;
}

function aiShare() {
  if (!ai.file) return;
  const data = { files: [ai.file], text: ai.prompt };
  let go = null;
  if (navigator.canShare && navigator.canShare(data)) go = navigator.share(data);
  else if (canShareFiles([ai.file])) go = navigator.share({ files: [ai.file] });
  if (!go) { download(ai.file); toast('Picture saved. Add it to the Claude app with your question.'); return; }
  go.catch((e) => { if (e && e.name !== 'AbortError') toast('Sharing did not work. Try Copy picture instead.'); });
}
async function aiCopyPicture() {
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': ai.file })]);
    toast('Picture copied. Paste it into Claude.');
  } catch (e) { toast('Copying pictures is not allowed here. Use Ask Claude… instead.'); }
}
async function aiCopyQuestion() {
  try { await navigator.clipboard.writeText(ai.prompt); toast('Question copied.'); } catch (e) { toast('Copying is not allowed here.'); }
}

// ------------------------------------------------------------------ full screen

// Hides the bars so only the tool tray shows (and goes truly full screen in a
// Safari tab; the Home Screen app is full screen already).
let fsByUs = false;
function toggleFocus(on = !ui.editor.classList.contains('focus')) {
  ui.editor.classList.toggle('focus', on);
  closePopover();
  const d = document, el = d.documentElement, isFs = () => !!(d.fullscreenElement || d.webkitFullscreenElement);
  try {
    if (on && !standalone && !isFs()) {
      const r = (el.requestFullscreen || el.webkitRequestFullscreen)?.call(el);
      fsByUs = true;
      if (r && r.catch) r.catch(() => { fsByUs = false; });
    } else if (!on && fsByUs && isFs()) {
      fsByUs = false;
      (d.exitFullscreen || d.webkitExitFullscreen)?.call(d);
    }
  } catch (e) { /* not available */ }
  measureInsets();
  setTimeout(measureInsets, 480);
}
for (const ev of ['fullscreenchange', 'webkitfullscreenchange']) {
  document.addEventListener(ev, () => { if (fsByUs && !(document.fullscreenElement || document.webkitFullscreenElement)) { fsByUs = false; toggleFocus(false); } });
}

// ------------------------------------------------------------------ timer

function toggleTimer() {
  if (timerState) { clearInterval(timerState.iv); timerState = null; ui.timer.hidden = true; updateToolbar(); return; }
  timerState = { mode: 'up', start: 0, acc: 0, running: false, target: 0, iv: 0 };
  ui.timer.hidden = false;
  renderTimer();
  timerState.iv = setInterval(renderTimer, 250);
  updateToolbar();
}
function timerSeconds() {
  const t = timerState;
  return (t.acc + (t.running ? performance.now() - t.start : 0)) / 1000;
}
function renderTimer() {
  const t = timerState;
  if (!t) return;
  let s = timerSeconds();
  if (t.mode === 'down') {
    s = t.target - s;
    if (s <= 0 && t.running) {
      t.running = false; t.acc = t.target * 1000; s = 0;
      toast('Time is up!', 6000);
      ui.timer.classList.add('ring');
      setTimeout(() => ui.timer.classList.remove('ring'), 4000);
    }
  }
  ui.timer.querySelector('.t-time').textContent = fmtTime(Math.ceil(Math.max(0, s)));
  ui.timer.querySelector('[data-t="go"]').replaceChildren(icon(t.running ? 'i-pause' : 'i-play'));
}
function bindTimer() {
  const el = ui.timer;
  el.querySelector('[data-t="go"]').onclick = () => {
    const t = timerState;
    if (t.running) { t.acc += performance.now() - t.start; t.running = false; } else { t.start = performance.now(); t.running = true; }
    renderTimer();
  };
  el.querySelector('[data-t="reset"]').onclick = () => { Object.assign(timerState, { acc: 0, running: false }); renderTimer(); };
  el.querySelector('[data-t="mode"]').onclick = (e) => openMenu(e.currentTarget, [
    { label: 'Stopwatch', on: timerState.mode === 'up', run: () => { Object.assign(timerState, { mode: 'up', acc: 0, running: false }); renderTimer(); } },
    ...[5, 10, 15, 25, 45, 60].map((min) => ({ label: `Count down ${min} min`, on: timerState.mode === 'down' && timerState.target === min * 60, run: () => { Object.assign(timerState, { mode: 'down', target: min * 60, acc: 0, running: true, start: performance.now() }); renderTimer(); } })),
  ]);
  el.querySelector('[data-t="close"]').onclick = () => toggleTimer();
  // Drag it by its face.
  let drag = null;
  el.addEventListener('pointerdown', (e) => { if (e.target.closest('button')) return; drag = { x: e.clientX - el.offsetLeft, y: e.clientY - el.offsetTop }; try { el.setPointerCapture(e.pointerId); } catch (err) { /* synthetic */ } });
  el.addEventListener('pointermove', (e) => { if (!drag) return; el.style.left = clamp(e.clientX - drag.x, 4, innerWidth - el.offsetWidth - 4) + 'px'; el.style.top = clamp(e.clientY - drag.y, 4, innerHeight - el.offsetHeight - 4) + 'px'; el.style.right = 'auto'; });
  el.addEventListener('pointerup', () => { drag = null; });
}

// ------------------------------------------------------------------ backup

async function backupNotebooks(list, isAll) {
  if (nb) { editor.finishTextEdit(); editor.clearSelection(); await editor.flush(); }
  showBusy('Making the backup…');
  try {
    const recs = [];
    for (const n of list) { const r = await db.get('notebooks', n.id); if (r) recs.push(r); }
    const extra = isAll ? { folders: await db.all('folders'), stickers: await db.all('stickers'), study: await db.all('study') } : {};
    const blob = await makeBackup(recs, (k, total) => busyText(`Making the backup… ${Math.round((k / total) * 100)}%`), extra);
    hideBusy();
    const date = new Date().toISOString().slice(0, 10);
    const name = isAll ? `Pencil Notes backup ${date}.pnotes` : `${safeName(recs[0]?.title)} backup ${date}.pnotes`;
    await showFiles([new File([blob], name, { type: 'application/octet-stream' })],
      'Your backup is ready',
      'Save it in Files, for example in iCloud Drive. To bring the notes back, choose “Restore from a backup” on the Notebooks screen (•••).',
      () => { if (isAll) { lsSet(BACKUP_KEY, String(Date.now())); if (!nb) renderLibrary(); } });
  } catch (e) {
    hideBusy();
    console.error(e);
    toast('The backup could not be made: ' + (e && e.message ? e.message : e));
  }
}
async function backupAll() {
  const list = await allNotebooks();
  if (!list.length) { toast('There are no notebooks to back up yet.'); return; }
  await backupNotebooks(list, true);
}

async function restoreFromFile(file) {
  if (!file) return;
  showBusy('Reading the backup…');
  let data;
  try { data = await readBackup(file); } catch (e) { hideBusy(); toast(e.message || 'That file could not be read.'); return; }
  hideBusy();
  const existing = new Map((await allNotebooks()).map((n) => [n.id, n]));
  const clash = data.notebooks.filter((n) => existing.has(n.id));
  let mode = 'replace';
  const made = data.created ? dayFmt.format(new Date(data.created)) : 'an earlier day';
  if (clash.length) {
    mode = await dialog({
      title: 'Some notebooks are already here',
      text: `${clash.length === 1 ? 'One notebook' : clash.length + ' notebooks'} in this backup (made ${made}) ${clash.length === 1 ? 'is' : 'are'} already on this device. Replace ${clash.length === 1 ? 'it' : 'them'} with the backup copy, or keep both?`,
      buttons: [{ label: 'Cancel', value: null }, { label: 'Keep both', value: 'both' }, { label: 'Replace', value: 'replace', kind: 'primary' }],
    });
    if (!mode) return;
  } else {
    const ok = await ask('Restore from this backup?', `It holds ${plural(data.notebooks.length, 'notebook', 'notebooks')}, saved ${made}. They will be added to this device.`, 'Restore');
    if (!ok) return;
  }
  showBusy('Restoring…');
  try {
    const have = new Set(await db.keys('files'));
    for (const [id, rec] of data.files) if (!have.has(id)) await putFile(id, rec);
    for (const [id, pages] of Object.entries(data.search || {})) await db.put('search', 'f:' + id, { file: id, pages });
    const folderIds = new Set((await db.all('folders')).map((f) => f.id));
    for (const f of data.folders || []) if (!folderIds.has(f.id)) await db.put('folders', f.id, f);
    for (const s of data.stickers || []) await db.put('stickers', s.id, s);
    for (const s of data.study || []) await db.put('study', s.id, s);
    for (const n0 of data.notebooks) {
      let n = n0;
      const old = existing.get(n0.id);
      const ids = new Map(n0.pages.map((m) => [m.id, m.id]));
      if (old && mode === 'both') {
        n = { ...n0, id: newId(), title: n0.title + ' (from backup)', pages: n0.pages.map((m) => { const id = newId(); ids.set(m.id, id); return { ...m, id }; }) };
        if (n.outline) n.outline = n.outline.map((o) => ({ ...o, page: ids.get(o.page) || o.page }));
      } else if (old) {
        const oldIds = old.pages.map((m) => m.id);
        await db.delMany('ink', oldIds);
        await db.delMany('thumbs', oldIds);
      }
      const entries = [], search = [];
      for (const m of n0.pages) {
        const items = data.ink.get(m.id);
        if (items && items.length) {
          entries.push([ids.get(m.id), { strokes: items }]);
          const text = items.filter((it) => it.t === 'text' && it.text).map((it) => it.text).join('\n');
          if (text) search.push(['p:' + ids.get(m.id), { nb: n.id, page: ids.get(m.id), text }]);
        }
      }
      if (entries.length) await db.putMany('ink', entries);
      if (search.length) await db.putMany('search', search);
      await db.put('notebooks', n.id, n);
    }
    await cleanupFiles();
    hideBusy();
    toast(`Restored ${plural(data.notebooks.length, 'notebook', 'notebooks')}.`);
  } catch (e) {
    hideBusy();
    console.error(e);
    toast('Restoring did not finish: ' + (e && e.name === 'QuotaExceededError' ? 'this device is out of space.' : (e.message || e)));
  }
  requestPersist();
  renderLibrary();
}

// ------------------------------------------------------------------ PDF import

function pickPdf(afterIndex) {
  pdfTarget = afterIndex == null ? null : afterIndex;
  ui.pdfFile.value = '';
  ui.pdfFile.click();
}

// The PDF's own bookmarks become the notebook outline.
async function pdfOutline(doc, metas) {
  try {
    const items = await doc.getOutline();
    if (!items || !items.length) return [];
    const out = [];
    const walk = async (list, depth) => {
      for (const it of list) {
        if (out.length > 400) return;
        let dest = it.dest;
        try {
          if (typeof dest === 'string') dest = await doc.getDestination(dest);
          if (Array.isArray(dest)) {
            const idx = typeof dest[0] === 'number' ? dest[0] : await doc.getPageIndex(dest[0]);
            if (metas[idx]) out.push({ id: newId(), title: (it.title || '').trim() || 'Untitled', page: metas[idx].id, depth });
          }
        } catch (e) { /* skip broken entries */ }
        if (it.items && it.items.length && depth < 3) await walk(it.items, depth + 1);
      }
    };
    await walk(items, 0);
    return out;
  } catch (e) { return []; }
}

async function pdfText(doc, fileId) {
  try {
    const pages = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const tc = await page.getTextContent();
      pages.push(tc.items.map((x) => x.str).join(' ').replace(/\s+/g, ' ').slice(0, 20000));
      page.cleanup();
    }
    await db.put('search', 'f:' + fileId, { file: fileId, pages });
  } catch (e) { /* search simply finds less */ }
}

async function importPdf(file, afterIndex) {
  if (!file) return null;
  if (!/pdf/i.test(file.type) && !/\.pdf$/i.test(file.name)) { toast('Please choose a PDF file.'); return null; }
  showBusy('Opening the PDF…');
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    let opened;
    try {
      opened = await openPdfBytes(bytes.slice(), async (wrong) => {
        hideBusy();
        const pw = await askPassword(wrong);
        if (pw != null) showBusy('Opening the PDF…');
        return pw;
      });
    } catch (e) {
      hideBusy();
      if (!e.cancelled) toast('This PDF could not be opened. It may be damaged.');
      return null;
    }
    const { doc, password } = opened;
    const infos = await pageInfos(doc, (k, n) => { if (n > 30 && k % 10 === 0) busyText(`Reading pages… ${k} of ${n}`); });
    const fileId = 'f' + newId();
    const rec = { name: file.name, blob: new Blob([bytes], { type: 'application/pdf' }), kind: 'pdf' };
    if (password) rec.password = password;
    await putFile(fileId, rec);
    const metas = infos.map((p, i) => ({ id: newId(), w: p.w, h: p.h, paper: 'blank', bg: { file: fileId, i, vt: p.vt } }));
    const outlineList = await pdfOutline(doc, metas);
    busyText('Reading the text for search…');
    await pdfText(doc, fileId);
    closeDoc(doc);
    hideBusy();
    requestPersist();
    if (afterIndex != null && nb) {
      if (outlineList.length) nb.outline = (nb.outline || []).concat(outlineList);
      editor.insertPages(afterIndex, metas);
      toast(`Added ${plural(metas.length, 'page', 'pages')} from the PDF.`);
      return nb;
    }
    const count = (await db.keys('notebooks')).length;
    const now = Date.now();
    const n = {
      id: newId(), title: file.name.replace(/\.pdf$/i, '').trim() || 'PDF', color: COVERS[count % COVERS.length],
      paper: 'lined', created: now, modified: now, pages: metas, last: 0, folder: lib.folder,
    };
    if (outlineList.length) n.outline = outlineList;
    await db.put('notebooks', n.id, n);
    await openNotebook(n.id, n);
    return n;
  } catch (e) {
    hideBusy();
    console.error(e);
    toast(e && e.name === 'QuotaExceededError' ? 'There is not enough space on this device for this PDF.' : 'The PDF could not be imported.');
    return null;
  }
}

// ------------------------------------------------------------------ page overview

let gridObserver = null, pvTab = 'pages';
async function openPages() {
  if (!nb) return;
  closePopover();
  editor.finishTextEdit();
  editor.clearSelection();
  ui.pagesView.hidden = false;
  $('#pvTitle').textContent = nb.title;
  renderPageGrid();
  await editor.flush();
  editor.makeThumbs();
}
function closePages() { ui.pagesView.hidden = true; gridImgs.clear(); }

function renderPageGrid() {
  if (!nb) return;
  for (const b of ui.pvTabs.querySelectorAll('button')) b.classList.toggle('on', b.dataset.tab === pvTab);
  $('#pvHint').hidden = pvTab !== 'pages';
  ui.grid.classList.toggle('as-list', pvTab === 'outline');
  if (pvTab === 'outline') { renderOutline(); return; }
  const cur = editor.current;
  gridImgs.clear();
  gridObserver?.disconnect();
  gridObserver = 'IntersectionObserver' in window ? new IntersectionObserver((entries) => {
    for (const en of entries) {
      if (!en.isIntersecting) continue;
      gridObserver.unobserve(en.target);
      const i = +en.target.dataset.i, m = nb.pages[i];
      if (m) showThumb(m, gridImgs.get(m.id));
    }
  }, { root: ui.grid, rootMargin: '300px' }) : null;
  const pick = nb.pages.map((m, i) => [m, i]).filter(([m]) => pvTab !== 'bookmarks' || m.bm);
  const tiles = pick.map(([m, i]) => {
    const img = h('img', { alt: '' });
    gridImgs.set(m.id, img);
    const tile = h('div', { class: 'pg' + (i === cur ? ' cur' : ''), dataset: { i }, role: 'button', 'aria-label': `Page ${i + 1}` },
      h('div', { class: 'pg-thumb', style: `aspect-ratio:${m.w}/${m.h}` }, img, m.bm ? h('span', { class: 'pg-bm' }) : null),
      h('div', { class: 'pg-foot' }, h('span', { text: String(i + 1) }),
        h('button', { class: 'pg-more', 'aria-label': `Page ${i + 1} options`, onclick: (e) => pageMenu(i, e.currentTarget) }, icon('i-more'))));
    if (gridObserver) gridObserver.observe(tile); else showThumb(m, img);
    return tile;
  });
  if (!tiles.length && pvTab === 'bookmarks') {
    ui.grid.replaceChildren(h('p', { class: 'none', text: 'No bookmarks yet. To bookmark a page, open More (•••) › Bookmark this page.' }));
    return;
  }
  const last = nb.pages[nb.pages.length - 1];
  const add = pvTab === 'pages' ? h('button', { class: 'pg-add', style: `aspect-ratio:${last.w}/${last.h}`, onclick: () => { editor.addPage(nb.pages.length - 1); renderPageGrid(); } }, icon('i-plus'), 'Add page') : null;
  ui.grid.replaceChildren(...tiles, ...(add ? [add] : []));
  const c = ui.grid.querySelector('.pg.cur');
  if (c) c.scrollIntoView({ block: 'center' });
}

function renderOutline() {
  const list = nb.outline || [];
  const rows = list.map((o) => {
    const i = nb.pages.findIndex((m) => m.id === o.page);
    return h('div', { class: 'ol-row', style: `padding-left:${12 + (o.depth || 0) * 20}px` },
      h('button', { class: 'ol-open', disabled: i < 0, onclick: () => { editor.goToPage(i); closePages(); } }, h('span', { text: o.title }), h('small', { text: i >= 0 ? `page ${i + 1}` : 'page removed' })),
      h('button', { class: 'icon-btn', 'aria-label': 'Options', onclick: (e) => openMenu(e.currentTarget, [
        { icon: 'i-edit', label: 'Rename', run: async () => { const v = await promptText('Rename', o.title, 'Rename'); if (v && v.trim()) { o.title = v.trim(); editor.nbDirty = true; editor.scheduleSave(); renderOutline(); } } },
        { icon: 'i-trash', label: 'Remove from the outline', danger: true, run: () => { nb.outline = nb.outline.filter((x) => x.id !== o.id); editor.nbDirty = true; editor.scheduleSave(); renderOutline(); } },
      ]) }, icon('i-more')));
  });
  ui.grid.replaceChildren(rows.length ? h('div', { class: 'ol-list' }, rows) : h('p', { class: 'none', text: 'The outline is empty. Add a page with More (•••) › Add this page to the outline. Imported PDFs bring their own bookmarks here.' }));
}

function pageMenu(i, anchor) {
  const m = nb.pages[i];
  openMenu(anchor, [
    { icon: 'i-back', label: 'Open this page', run: () => { editor.goToPage(i); closePages(); } },
    { icon: 'i-bookmark', label: m.bm ? 'Remove bookmark' : 'Bookmark', run: () => { editor.toggleBookmark(i); renderPageGrid(); } },
    { icon: 'i-addpage', label: 'Add page after it', run: () => { editor.addPage(i); renderPageGrid(); } },
    { icon: 'i-dup', label: 'Duplicate', run: async () => { await editor.duplicatePage(i); renderPageGrid(); } },
    { icon: 'i-copy', label: 'Copy to another notebook…', run: () => pageToNotebook(i, false) },
    { icon: 'i-merge', label: 'Move to another notebook…', run: () => pageToNotebook(i, true) },
    i > 0 && { icon: 'i-back', label: 'Move to the start', run: () => { editor.movePage(i, 0); renderPageGrid(); } },
    '-',
    { icon: 'i-trash', label: 'Delete', danger: true, run: () => confirmDeletePage(i, true) },
  ]);
}

async function pageToNotebook(i, move) {
  await editor.flush();
  const target = await chooseNotebook(move ? 'Move page to…' : 'Copy page to…', nb.id);
  if (!target) return;
  const [page] = await copyPages([nb.pages[i]]);
  const fresh = await db.get('notebooks', target.id);
  fresh.pages.push(page);
  fresh.modified = Date.now();
  await db.put('notebooks', fresh.id, fresh);
  if (move) await editor.deletePage(i);
  renderPageGrid();
  toast(`${move ? 'Moved' : 'Copied'} to “${fresh.title}”.`);
}

// Touch and hold a page (or drag it with the Pencil or a mouse) to move it.
let pgDrag = null;
function setupGridDrag() {
  const grid = ui.grid;
  grid.addEventListener('pointerdown', (e) => {
    const tile = e.target.closest('.pg');
    if (!tile || e.target.closest('.pg-more') || pgDrag) return;
    pgDrag = { id: e.pointerId, x: e.clientX, y: e.clientY, tile, i: +tile.dataset.i, active: false, touch: e.pointerType === 'touch', timer: 0, moved: false };
    if (pgDrag.touch && pvTab === 'pages') pgDrag.timer = setTimeout(() => { if (pgDrag && !pgDrag.moved) beginGridDrag(); }, 380);
  });
  grid.addEventListener('pointermove', (e) => {
    const d = pgDrag;
    if (!d || e.pointerId !== d.id) return;
    const dist = Math.hypot(e.clientX - d.x, e.clientY - d.y);
    if (!d.active) {
      if (dist > 9) {
        d.moved = true;
        if (d.touch || pvTab !== 'pages') { clearTimeout(d.timer); pgDrag = null; return; } // a scroll
        beginGridDrag();
      } else return;
    }
    moveGridDrag(e);
  });
  const end = (e) => {
    const d = pgDrag;
    if (!d || e.pointerId !== d.id) return;
    clearTimeout(d.timer);
    pgDrag = null;
    if (d.active) { endGridDrag(d, e.type === 'pointercancel'); return; }
    if (!d.moved && e.type === 'pointerup') { editor.goToPage(d.i); closePages(); }
  };
  grid.addEventListener('pointerup', end);
  grid.addEventListener('pointercancel', end);
  grid.addEventListener('touchmove', (e) => { if (pgDrag && pgDrag.active && e.cancelable) e.preventDefault(); }, { passive: false });
  grid.addEventListener('contextmenu', (e) => e.preventDefault());
}
function beginGridDrag() {
  const d = pgDrag;
  d.active = true;
  try { ui.grid.setPointerCapture(d.id); } catch (e) { /* synthetic pointer */ }
  const r = d.tile.getBoundingClientRect();
  d.dx = d.x - r.left; d.dy = d.y - r.top;
  d.ghost = d.tile.cloneNode(true);
  d.ghost.classList.add('pg-ghost');
  d.ghost.style.width = r.width + 'px';
  d.ghost.style.left = r.left + 'px';
  d.ghost.style.top = r.top + 'px';
  document.body.append(d.ghost);
  d.tile.classList.add('dragging');
  d.target = d.i;
}
function moveGridDrag(e) {
  const d = pgDrag;
  d.ghost.style.left = e.clientX - d.dx + 'px';
  d.ghost.style.top = e.clientY - d.dy + 'px';
  for (const t of ui.grid.querySelectorAll('.drop-before, .drop-after')) t.classList.remove('drop-before', 'drop-after');
  const tiles = [...ui.grid.querySelectorAll('.pg')];
  let best = null, bestD = Infinity;
  for (const t of tiles) {
    const r = t.getBoundingClientRect();
    const dd = Math.hypot(e.clientX - (r.left + r.width / 2), e.clientY - (r.top + r.height / 2));
    if (dd < bestD) { bestD = dd; best = { t, r }; }
  }
  if (best) {
    const before = e.clientX < best.r.left + best.r.width / 2;
    best.t.classList.add(before ? 'drop-before' : 'drop-after');
    d.target = +best.t.dataset.i + (before ? 0 : 1);
  }
  const gr = ui.grid.getBoundingClientRect();
  d.scroll = e.clientY < gr.top + 70 ? -12 : e.clientY > gr.bottom - 70 ? 12 : 0;
  if (d.scroll && !d.scrollTimer) {
    const tick = () => {
      if (!pgDrag || !pgDrag.scroll) { if (pgDrag) pgDrag.scrollTimer = 0; return; }
      ui.grid.scrollTop += pgDrag.scroll;
      pgDrag.scrollTimer = requestAnimationFrame(tick);
    };
    d.scrollTimer = requestAnimationFrame(tick);
  }
}
function endGridDrag(d, cancelled) {
  d.ghost?.remove();
  d.tile.classList.remove('dragging');
  for (const t of ui.grid.querySelectorAll('.drop-before, .drop-after')) t.classList.remove('drop-before', 'drop-after');
  if (d.scrollTimer) cancelAnimationFrame(d.scrollTimer);
  if (cancelled || d.target == null) return;
  const to = d.target > d.i ? d.target - 1 : d.target;
  if (to !== d.i) { editor.movePage(d.i, to); renderPageGrid(); }
}

// ------------------------------------------------------------------ settings

async function settingsDialog() {
  const info = await storageInfo();
  const body = h('div', {},
    h('div', { class: 'flabel', text: 'Appearance' }),
    seg([['auto', 'Automatic'], ['light', 'Light'], ['dark', 'Dark']], S.theme, (v) => { S.theme = v; saveSettings(S); applyTheme(); }),
    toggleRow('Dark pages in dark mode', 'Shows pages dark while you write. Exports stay as they are.', S.dimPages, (v) => { S.dimPages = v; saveSettings(S); applyTheme(); }),
    toggleRow('Reduce transparency', 'Solid bars instead of see-through glass.', S.solid, (v) => { S.solid = v; saveSettings(S); applyTheme(); }),
    h('div', { class: 'flabel', text: 'Tool tray', style: 'margin-top:10px' }),
    seg([['bottom', 'At the bottom'], ['top', 'At the top']], S.trayPos, (v) => { S.trayPos = v; saveSettings(S); applyTheme(); }),
    h('div', { class: 'flabel', text: 'Turning pages', style: 'margin-top:10px' }),
    seg([['vertical', 'Scroll down'], ['horizontal', 'Side by side']], S.scroll, (v) => { S.scroll = v; saveSettings(S); editor.relayout(); }),
    h('div', { class: 'flabel', text: 'Writing', style: 'margin-top:12px' }),
    toggleRow('Draw with your finger', 'Off: only Apple Pencil writes, and fingers scroll and zoom.', S.fingerDraw, (v) => { S.fingerDraw = v; saveSettings(S); }),
    toggleRow('Hold to make a shape', 'Draw a line, circle, triangle or rectangle and keep the Pencil still: it becomes clean.', S.holdShapes, (v) => { S.holdShapes = v; saveSettings(S); }),
    toggleRow('Scribble to erase', 'Scribble back and forth over writing with the pen to rub it out.', S.scribbleErase, (v) => { S.scribbleErase = v; saveSettings(S); }),
    toggleRow('Two-finger tap to undo', 'And a three-finger tap to redo.', S.tapUndo, (v) => { S.tapUndo = v; saveSettings(S); }),
    toggleRow('Solve maths in text boxes', 'Type a sum and = (like 12 × 4 =) and the answer appears. A line like rent = 1200 names a value for the lines below.', S.mathNotes, (v) => { S.mathNotes = v; saveSettings(S); }),
    toggleRow('Suggestions in text boxes', 'Ways to carry on after A-level terms in biology, chemistry and maths (like “the use of auxins:”).', S.suggest, (v) => { S.suggest = v; saveSettings(S); }),
    toggleRow('Ask AI button in the tool tray', 'Circle or highlight part of a page with the Pencil and ask the Claude app about it.', S.aiTray, (v) => { S.aiTray = v; saveSettings(S); updateToolbar(); }),
    h('div', { class: 'flabel', text: 'Storage', style: 'margin-top:12px' }),
    h('p', { class: 'store-line', text: storageText(info) }),
    h('p', { class: 'about', text: `Pencil Notes ${APP_VERSION}. Your notes are stored only in this app on this device. It includes PDF.js (Apache License 2.0) and pdf-lib (MIT License); their licence files are in the lib folder.` }));
  await dialog({ title: 'Settings', body, buttons: [{ label: 'Done', value: true, kind: 'primary' }] });
}
function storageText(info) {
  const used = info.usage ? `Notes, PDFs, pictures and recordings use about ${fmtSize(info.usage)}.` : '';
  const kept = db.memoryOnly ? ' Nothing is being saved in this window.'
    : info.persisted ? ' The system will not clear them to make space.'
      : ' Safari may clear website data that has not been used for weeks; adding the app to your Home Screen and keeping a backup protects your notes.';
  return (used + kept).trim();
}

// ------------------------------------------------------------------ wiring

function bind() {
  $('#btnNew').onclick = (e) => newMenu(e.currentTarget);
  $('#btnNew2').onclick = newNotebook;
  $('#btnQuick').onclick = quickNote;
  $('#btnImport2').onclick = () => pickPdf(null);
  $('#btnLibMore').onclick = (e) => libraryMenu(e.currentTarget);
  $('#btnStudy').onclick = () => { showView('study'); showStudy(); };
  for (const b of ui.libChips.querySelectorAll('[data-filter]')) b.onclick = () => { lib.filter = b.dataset.filter; lib.query = ''; ui.libSearch.value = ''; if (lib.filter !== 'all') lib.folder = null; renderLibrary(); };
  let searchTimer = 0;
  ui.libSearch.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => { lib.query = ui.libSearch.value; if (lib.query) lib.filter = 'all'; renderLibrary(); }, 220);
  });
  ui.pdfFile.addEventListener('change', () => {
    const f = ui.pdfFile.files[0];
    const target = pdfTarget;
    pdfTarget = null;
    ui.pdfFile.value = '';
    if (f) importPdf(f, target);
  });
  ui.backupFile.addEventListener('change', () => {
    const f = ui.backupFile.files[0];
    ui.backupFile.value = '';
    if (f) restoreFromFile(f);
  });

  $('#tbBack').onclick = closeNotebook;
  $('#tbPages').onclick = openPages;
  ui.pill.onclick = openPages;
  ui.title.onclick = () => nb && renameNotebook(nb);
  for (const b of document.querySelectorAll('#tray .tool')) b.onclick = (e) => pickTool(e.currentTarget);
  ui.rulerBtn.onclick = () => toggleRuler();
  $('#tbFull').onclick = () => toggleFocus(true);
  $('#exitFull').onclick = () => toggleFocus(false);
  // Liquid Glass: the light on glass follows the Pencil or finger.
  let glowRaf = 0, glowEl = null, glowAt = null;
  document.addEventListener('pointermove', (e) => {
    const el = e.target && e.target.closest ? e.target.closest('.glass, .popover, .sel-bar, .ai-tab') : null;
    if (!el) return;
    glowEl = el;
    glowAt = [e.clientX, e.clientY];
    if (!glowRaf) glowRaf = requestAnimationFrame(() => {
      glowRaf = 0;
      const r = glowEl.getBoundingClientRect();
      glowEl.style.setProperty('--gx', (((glowAt[0] - r.left) / r.width) * 100).toFixed(1) + '%');
      glowEl.style.setProperty('--gy', (((glowAt[1] - r.top) / r.height) * 100).toFixed(1) + '%');
    });
  }, { passive: true });
  for (const el of [ui.toolbar, ui.tray, ui.selBar, $('#calc'), ai.el, $('#exitFull')]) guardChrome(el);
  if (window.ResizeObserver) { const ro = new ResizeObserver(() => measureInsets()); for (const el of [ui.toolbar, ui.tray, ui.zoomWin]) ro.observe(el); }
  window.addEventListener('resize', () => measureInsets());
  ui.undo.onclick = () => editor.undo();
  ui.redo.onclick = () => editor.redo();
  $('#tbInsert').onclick = (e) => insertMenu(e.currentTarget);
  $('#tbExtras').onclick = (e) => extrasMenu(e.currentTarget);
  ui.more.onclick = (e) => moreMenu(e.currentTarget);
  $('#pvDone').onclick = closePages;
  $('#pvAdd').onclick = () => { editor.addPage(nb.pages.length - 1); renderPageGrid(); };
  for (const b of ui.pvTabs.querySelectorAll('button')) b.onclick = () => { pvTab = b.dataset.tab; renderPageGrid(); };
  ui.recPill.querySelector('button').onclick = () => stopRecording();
  ui.roPill.onclick = () => { editor.setReadOnly(false); };
  setupGridDrag();
  bindTimer();

  ui.selBar.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const a = b.dataset.sel;
    if (a === 'delete') editor.deleteSelection();
    else if (a === 'duplicate') editor.duplicateSelection();
    else if (a === 'more') selMoreMenu(b);
    else if (a === 'color') {
      togglePopover(b, () => h('div', {},
        h('div', { class: 'menu-label', text: 'Colour of the selection' }),
        paletteNode(PEN_PALETTE.slice(0, 15).concat(HL_PALETTE.slice(0, 3)), null, (c) => { editor.recolorSelection(c); closePopover(); })));
    }
  });

  document.addEventListener('keydown', onKey);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') editor.flush(); });
  window.addEventListener('pagehide', () => editor.flush());
  document.addEventListener('gesturestart', (e) => e.preventDefault());

  // Desktop: drop a PDF or a backup file on the window.
  window.addEventListener('dragover', (e) => { if (!nb) e.preventDefault(); });
  window.addEventListener('drop', (e) => {
    if (nb) return;
    e.preventDefault();
    const f = e.dataTransfer && e.dataTransfer.files[0];
    if (!f) return;
    if (/\.pnotes$/i.test(f.name)) restoreFromFile(f); else importPdf(f, null);
  });
}

function onKey(e) {
  if (e.target.matches && e.target.matches('input, textarea, select')) return;
  if (e.key === 'Escape') {
    if (dialogOpen()) { closeDialog(); return; }
    if (popoverOpen()) { closePopover(); return; }
    if (!ui.pagesView.hidden) { closePages(); return; }
    if (calc.visible && !editor.hasSelection) { calc.handleKey(e); return; }
    editor.clearSelection();
    return;
  }
  if (calc.visible && !dialogOpen() && calc.handleKey(e)) return;
  if (!nb || dialogOpen() || !ui.pagesView.hidden) return;
  const k = e.key.toLowerCase(), mod = e.metaKey || e.ctrlKey;
  if (mod && k === 'z') { e.preventDefault(); if (e.shiftKey) editor.redo(); else editor.undo(); return; }
  if (mod && k === 'y') { e.preventDefault(); editor.redo(); return; }
  if (mod && k === 'c' && editor.hasSelection) { e.preventDefault(); editor.copySelection(); return; }
  if (mod && k === 'x' && editor.hasSelection) { e.preventDefault(); editor.cutSelection(); return; }
  if (mod && k === 'v' && editor.canPaste) { e.preventDefault(); editor.paste(); return; }
  if (mod && k === 'd' && editor.hasSelection) { e.preventDefault(); editor.duplicateSelection(); return; }
  if (mod || e.altKey) return;
  const tools = { p: 'pen', h: 'hl', e: 'eraser', l: 'lasso', s: 'shape', t: 'text', k: 'tape', '1': 'pen', '2': 'hl', '3': 'eraser', '4': 'lasso' };
  if (tools[k]) { setTool(tools[k]); return; }
  if (k === 'r') { toggleRuler(); return; }
  if (k === 'f') { toggleFocus(); return; }
  if (k === 'a') { startCapture(); return; }
  if ((e.key === 'Delete' || e.key === 'Backspace') && editor.hasSelection) { e.preventDefault(); editor.deleteSelection(); return; }
  if (e.key === 'PageDown') { e.preventDefault(); editor.scrollToPage(Math.min(nb.pages.length - 1, editor.current + 1), true); }
  if (e.key === 'PageUp') { e.preventDefault(); editor.scrollToPage(Math.max(0, editor.current - 1), true); }
}

// ------------------------------------------------------------------ install and offline

function registerSW() {
  const local = location.hostname === 'localhost' || location.hostname === '127.0.0.1';
  const inFrame = (() => { try { return window.self !== window.top; } catch (e) { return true; } })();
  if (!('serviceWorker' in navigator) || inFrame) return;
  // On a local test server the offline cache would hide edits, so it is opt-in there (?sw).
  if (local ? !/[?&]sw\b/.test(location.search) : location.protocol !== 'https:') return;
  const had = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('sw.js').catch(() => {});
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (had) toast('Pencil Notes was updated. Close and reopen it to use the new version.', 6000);
  });
}

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installPrompt = e;
  if (!nb) renderLibrary();
});

// ------------------------------------------------------------------ start

applyTheme();
bind();
renderLibrary().then((list) => {
  if (S.openNb && list.some((n) => n.id === S.openNb && !n.lock)) openNotebook(S.openNb);
});
registerSW();
if (standalone) requestPersist();

// Small hook used by automated tests.
window.pencilApp = {
  editor, S, db, lib,
  get nb() { return nb; },
  openNotebook, closeNotebook, createNotebook, importPdf, renderLibrary, setTool, runExport,
  exportPdf, readBackup, makeBackup, restoreFromFile, openPages, closePages, quickNote, newWhiteboard,
  saveSticker, stickerPanel, beginRecording, stopRecording, playRecording, toggleTimer, askAI,
  backupNotebooks, makeFlashcard, cleanupFiles, calc, measureInsets, insertCalcText, applyTheme, settingsDialog,
  startCapture, openAITab, toggleFocus, neatenSelection, updateSuggest,
};
