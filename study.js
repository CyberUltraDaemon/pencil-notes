// Study sets: flashcards with spaced repetition. Cards can be typed, or made
// from a picture of selected writing in a notebook. Reviewing a card asks how
// well you knew it; cards you know well come back later, others sooner.
import { db, putFile, getFile } from './store.js';
import { newId } from './ink.js';
import {
  h, icon, toast, dialog, ask, promptText, openMenu, plural, when, showFiles, pickImage,
} from './ui.js';

const DAY = 864e5;
let root = null, onExit = null;
const thumbUrls = new Map();

export function initStudy(el, exit) {
  root = el;
  onExit = exit;
}

async function allSets() {
  const list = await db.all('study');
  return list.sort((a, b) => (b.modified || 0) - (a.modified || 0));
}
async function saveSet(set) {
  set.modified = Date.now();
  await db.put('study', set.id, set);
}
const dueCards = (set, now = Date.now()) => (set.cards || []).filter((c) => (c.due || 0) <= now);

// Next review time for a rating: 0 again, 1 hard, 2 good, 3 easy.
export function schedule(card, rating, now = Date.now()) {
  const c = { ...card };
  c.ease = c.ease || 2.5;
  c.reps = c.reps || 0;
  c.ivl = c.ivl || 0;
  if (rating === 0) {
    c.reps = 0; c.lapses = (c.lapses || 0) + 1; c.ivl = 0;
    c.ease = Math.max(1.3, c.ease - 0.2);
    c.due = now + 60 * 1000;
  } else {
    if (rating === 1) { c.ivl = Math.max(1, c.ivl * 1.2); c.ease = Math.max(1.3, c.ease - 0.15); }
    else if (rating === 2) c.ivl = c.reps === 0 ? 1 : c.reps === 1 ? 3 : Math.round(c.ivl * c.ease);
    else { c.ivl = c.reps === 0 ? 4 : Math.round(c.ivl * c.ease * 1.3); c.ease += 0.15; }
    c.reps += 1;
    c.due = now + c.ivl * DAY;
  }
  c.seen = now;
  return c;
}
function nextLabel(card, rating) {
  const c = schedule(card, rating, 0);
  if (rating === 0) return '1 min';
  const d = Math.round(c.ivl);
  return d < 1 ? '<1 day' : d === 1 ? '1 day' : d < 31 ? `${d} days` : d < 365 ? `${Math.round(d / 30)} mo` : `${(d / 365).toFixed(1)} yr`;
}

async function imgUrl(id) {
  if (thumbUrls.has(id)) return thumbUrls.get(id);
  const rec = await getFile(id);
  if (!rec) return '';
  const url = URL.createObjectURL(rec.blob);
  thumbUrls.set(id, url);
  return url;
}
function face(side) {
  const box = h('div', { class: 'card-face' });
  if (side && side.img) {
    const img = h('img', { alt: '' });
    imgUrl(side.img).then((u) => { img.src = u; });
    box.append(img);
  }
  if (side && side.text) box.append(h('div', { class: 'card-text', text: side.text }));
  if (!side || (!side.img && !side.text)) box.append(h('div', { class: 'card-text muted', text: '(empty)' }));
  return box;
}

// ------------------------------------------------------------------ screens

export async function showStudy() {
  root.hidden = false;
  const sets = await allSets();
  const now = Date.now();
  const list = h('div', { class: 'study-list' }, sets.length ? sets.map((s) => {
    const due = dueCards(s, now).length;
    return h('div', { class: 'study-row' },
      h('button', { class: 'study-open', onclick: () => showSet(s.id) },
        h('b', { text: s.title }),
        h('small', { text: `${plural((s.cards || []).length, 'card', 'cards')} · ${due ? due + ' to review' : 'all reviewed'}` })),
      h('button', { class: 'btn primary', disabled: !(s.cards || []).length, onclick: () => studySession(s.id) }, 'Study'),
      h('button', { class: 'icon-btn', 'aria-label': 'Options', onclick: (e) => setMenu(s, e.currentTarget) }, icon('i-more')));
  }) : h('div', { class: 'empty small' },
    h('h2', { text: 'Study with flashcards' }),
    h('p', { text: 'Make a study set and add cards: type them, or select writing in a notebook with the lasso and choose Flashcard. Pencil Notes brings each card back just before you would forget it.' })));
  root.replaceChildren(
    h('header', { class: 'pv-head' },
      h('button', { class: 'btn', onclick: () => { root.hidden = true; onExit?.(); } }, icon('i-back'), 'Notebooks'),
      h('h2', { text: 'Study sets' }),
      h('button', { class: 'btn primary', onclick: newSet }, icon('i-plus'), 'New set')),
    h('main', { class: 'study-main' }, list));
}

async function newSet() {
  const title = await promptText('New study set', 'Study set', 'Create');
  if (title == null) return;
  const set = { id: newId(), title: title.trim() || 'Study set', created: Date.now(), cards: [] };
  await saveSet(set);
  showSet(set.id);
}

function setMenu(set, anchor) {
  openMenu(anchor, [
    { icon: 'i-edit', label: 'Rename', run: async () => { const t = await promptText('Rename study set', set.title, 'Rename'); if (t && t.trim()) { set.title = t.trim(); await saveSet(set); showStudy(); } } },
    { icon: 'i-share', label: 'Export as a spreadsheet (CSV)', run: () => exportCsv(set) },
    { icon: 'i-restore', label: 'Reset progress', run: async () => { set.cards = set.cards.map((c) => ({ ...c, due: 0, ivl: 0, reps: 0, ease: 2.5 })); await saveSet(set); toast('All cards are new again.'); showStudy(); } },
    '-',
    { icon: 'i-trash', label: 'Delete', danger: true, run: async () => { if (await ask(`Delete “${set.title}”?`, `Its ${plural(set.cards.length, 'card', 'cards')} will be removed. This can't be undone.`, 'Delete', true)) { await db.del('study', set.id); showStudy(); } } },
  ]);
}

async function showSet(id) {
  const set = await db.get('study', id);
  if (!set) return showStudy();
  const cards = set.cards || [];
  root.replaceChildren(
    h('header', { class: 'pv-head' },
      h('button', { class: 'btn', onclick: showStudy }, icon('i-back'), 'Study sets'),
      h('h2', { text: set.title }),
      h('div', { class: 'row-actions' },
        h('button', { class: 'btn', onclick: () => importCsv(set) }, 'Import'),
        h('button', { class: 'btn', onclick: () => editCard(set) }, icon('i-plus'), 'Card'),
        h('button', { class: 'btn primary', disabled: !cards.length, onclick: () => studySession(set.id) }, 'Study'))),
    h('main', { class: 'study-main' },
      cards.length ? h('div', { class: 'card-grid' }, cards.map((c) => h('button', { class: 'card-tile', onclick: () => editCard(set, c) },
        face(c.front), h('div', { class: 'card-back-preview', text: (c.back && c.back.text) || (c.back && c.back.img ? '(picture)' : '') }),
        h('small', { text: c.due && c.reps ? 'Next: ' + when(c.due) : 'New' }))))
        : h('div', { class: 'empty small' }, h('p', { text: 'No cards yet. Tap “Card” to add one, or select writing in a notebook with the lasso and choose Flashcard.' }))));
}

async function editCard(set, card) {
  const front = h('textarea', { rows: 3, placeholder: 'Question (front)' });
  const back = h('textarea', { rows: 3, placeholder: 'Answer (back)' });
  front.value = (card && card.front && card.front.text) || '';
  back.value = (card && card.back && card.back.text) || '';
  let frontImg = card && card.front && card.front.img, backImg = card && card.back && card.back.img;
  const picRow = (getter, setter) => {
    const label = h('span', { text: getter() ? 'Picture added' : 'No picture' });
    return h('div', { class: 'pic-row' }, label,
      h('button', { class: 'btn', type: 'button', onclick: async () => {
        const f = await pickImage(false);
        if (!f) return;
        const id = 'i' + newId();
        await putFile(id, { name: f.name || 'picture', blob: f, kind: 'image' });
        setter(id);
        label.textContent = 'Picture added';
      } }, 'Add picture'),
      h('button', { class: 'btn', type: 'button', onclick: () => { setter(null); label.textContent = 'No picture'; } }, 'Remove'));
  };
  const body = h('div', { class: 'card-edit' },
    h('div', { class: 'flabel', text: 'Front' }), front, picRow(() => frontImg, (v) => { frontImg = v; }),
    h('div', { class: 'flabel', text: 'Back' }), back, picRow(() => backImg, (v) => { backImg = v; }));
  const buttons = [{ label: 'Cancel', value: null }];
  if (card) buttons.push({ label: 'Delete', value: 'delete', kind: 'danger' });
  buttons.push({ label: card ? 'Save' : 'Add card', value: 'save', kind: 'primary' });
  const r = await dialog({ title: card ? 'Edit card' : 'New card', body, buttons, init: () => front.focus() });
  if (!r) return;
  if (r === 'delete') set.cards = set.cards.filter((c) => c.id !== card.id);
  else {
    const f = { text: front.value.trim() }, b = { text: back.value.trim() };
    if (frontImg) f.img = frontImg;
    if (backImg) b.img = backImg;
    if (!f.text && !f.img) { toast('The front of the card is empty.'); return; }
    if (card) set.cards = set.cards.map((c) => (c.id === card.id ? { ...c, front: f, back: b } : c));
    else set.cards = (set.cards || []).concat([{ id: newId(), front: f, back: b, created: Date.now(), due: 0, ivl: 0, reps: 0, ease: 2.5 }]);
  }
  await saveSet(set);
  showSet(set.id);
}

// A card whose front is a picture of selected writing (from a notebook).
export async function cardFromPicture(blob) {
  const sets = await allSets();
  let choice = sets[0] ? sets[0].id : '__new';
  const select = h('select', { class: 'select' },
    sets.map((s) => h('option', { value: s.id, text: s.title })),
    h('option', { value: '__new', text: 'New study set…' }));
  select.value = choice;
  select.addEventListener('change', () => { choice = select.value; });
  const back = h('textarea', { rows: 3, placeholder: 'Answer (back of the card)' });
  const preview = h('img', { class: 'card-preview', alt: '' });
  preview.src = URL.createObjectURL(blob);
  const r = await dialog({
    title: 'New flashcard', text: 'The selected writing becomes the front of the card.',
    body: h('div', { class: 'card-edit' }, preview, h('div', { class: 'flabel', text: 'Study set' }), select, h('div', { class: 'flabel', text: 'Back' }), back),
    buttons: [{ label: 'Cancel', value: null }, { label: 'Add card', value: true, kind: 'primary' }],
    init: () => back.focus(),
  });
  URL.revokeObjectURL(preview.src);
  if (!r) return;
  let set = sets.find((s) => s.id === choice);
  if (!set) {
    const title = await promptText('New study set', 'Study set', 'Create');
    if (title == null) return;
    set = { id: newId(), title: title.trim() || 'Study set', created: Date.now(), cards: [] };
  }
  const id = 'i' + newId();
  await putFile(id, { name: 'flashcard.png', blob, kind: 'image' });
  set.cards = (set.cards || []).concat([{ id: newId(), front: { img: id }, back: { text: back.value.trim() }, created: Date.now(), due: 0, ivl: 0, reps: 0, ease: 2.5 }]);
  await saveSet(set);
  toast(`Added to “${set.title}”.`);
}

async function studySession(id, all) {
  const set = await db.get('study', id);
  if (!set) return showStudy();
  let queue = (all ? set.cards.slice() : dueCards(set)).sort((a, b) => (a.due || 0) - (b.due || 0));
  if (!queue.length) {
    const r = await dialog({
      title: 'All caught up', text: 'No cards in this set are due for review yet. You can study them all anyway.',
      buttons: [{ label: 'Not now', value: false }, { label: 'Study all', value: true, kind: 'primary' }],
    });
    if (!r) return;
    queue = set.cards.slice();
  }
  const total = queue.length;
  let done = 0, again = 0;
  const stage = h('div', { class: 'study-stage' });
  root.replaceChildren(
    h('header', { class: 'pv-head' },
      h('button', { class: 'btn', onclick: () => showSet(set.id) }, icon('i-x'), 'End'),
      h('h2', { text: set.title }),
      h('span', { class: 'study-count', text: '' })),
    stage);
  const count = root.querySelector('.study-count');
  const showCard = () => {
    if (!queue.length) {
      stage.replaceChildren(h('div', { class: 'empty small' },
        h('h2', { text: 'Done!' }),
        h('p', { text: `You reviewed ${plural(done, 'card', 'cards')}${again ? `; ${again} will come back soon` : ''}.` }),
        h('button', { class: 'btn primary big', onclick: () => showSet(set.id) }, 'Back to the set')));
      count.textContent = '';
      return;
    }
    const card = queue[0];
    count.textContent = `${Math.min(done + 1, total)} / ${total}`;
    const answer = h('div', { class: 'study-answer', hidden: true }, h('div', { class: 'card-sep' }), face(card.back));
    const rate = h('div', { class: 'rate-row', hidden: true }, [['Again', 0], ['Hard', 1], ['Good', 2], ['Easy', 3]].map(([label, r]) =>
      h('button', { class: 'btn rate r' + r, onclick: async () => {
        const next = schedule(card, r);
        set.cards = set.cards.map((c) => (c.id === card.id ? next : c));
        await saveSet(set);
        queue.shift();
        if (r === 0) { again++; queue.push(next); } else done++;
        showCard();
      } }, h('b', { text: label }), h('small', { text: nextLabel(card, r) }))));
    const reveal = h('button', { class: 'btn primary big', onclick: () => { answer.hidden = false; rate.hidden = false; reveal.hidden = true; } }, 'Show answer');
    stage.replaceChildren(h('div', { class: 'study-card' }, face(card.front), answer), reveal, rate);
  };
  showCard();
}

// ------------------------------------------------------------------ CSV

function csvLine(cells) {
  return cells.map((c) => (/[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(',');
}
function parseCsv(text) {
  const rows = [];
  let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') q = false; else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',' || ch === '\t' || ch === ';') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim()));
}
function exportCsv(set) {
  const text = (set.cards || []).map((c) => csvLine([(c.front && c.front.text) || '', (c.back && c.back.text) || ''])).join('\n');
  const file = new File([text], `${set.title.replace(/[\\/:*?"<>|]+/g, ' ')}.csv`, { type: 'text/csv' });
  showFiles([file], 'Your study set is ready', 'Each line holds the front and the back of one card (typed text only).');
}
async function importCsv(set) {
  const input = h('input', { type: 'file', accept: '.csv,.txt,text/csv,text/plain', style: 'display:none' });
  input.addEventListener('change', async () => {
    const f = input.files[0];
    input.remove();
    if (!f) return;
    const rows = parseCsv(await f.text());
    const cards = rows.filter((r) => r[0] && r[0].trim()).map((r) => ({
      id: newId(), front: { text: r[0].trim() }, back: { text: (r[1] || '').trim() }, created: Date.now(), due: 0, ivl: 0, reps: 0, ease: 2.5,
    }));
    if (!cards.length) { toast('No cards were found in that file. Each line should be: front, back'); return; }
    set.cards = (set.cards || []).concat(cards);
    await saveSet(set);
    toast(`Added ${plural(cards.length, 'card', 'cards')}.`);
    showSet(set.id);
  });
  document.body.append(input);
  input.click();
}
