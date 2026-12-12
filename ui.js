// Small shared pieces of the interface: building elements, icons, toasts,
// a busy indicator, popovers and menus, dialogs, and the share sheet.
const $ = (s) => document.querySelector(s);
const SVGNS = 'http://www.w3.org/2000/svg';
export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

export function h(tag, props, ...kids) {
  const e = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (k === 'class') e.className = v;
      else if (k === 'style') e.style.cssText = v;
      else if (k === 'dataset') Object.assign(e.dataset, v);
      else if (k === 'text') e.textContent = v;
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v === true ? '' : v);
    }
  }
  for (const k of kids.flat(Infinity)) if (k != null && k !== false) e.append(k instanceof Node ? k : String(k));
  return e;
}
export function icon(name) {
  const s = document.createElementNS(SVGNS, 'svg');
  s.setAttribute('class', 'ic');
  s.setAttribute('aria-hidden', 'true');
  const u = document.createElementNS(SVGNS, 'use');
  u.setAttribute('href', '#' + name);
  s.append(u);
  return s;
}

const els = () => ({
  popover: $('#popover'), scrim: $('#scrim'), dialog: $('#dialog'), busy: $('#busy'), busyMsg: $('#busyMsg'), toast: $('#toast'),
});

let toastTimer = 0;
export function toast(msg, ms = 3400) {
  const t = els().toast;
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, ms);
}
export function showBusy(msg) { const e = els(); e.busyMsg.textContent = msg; e.busy.hidden = false; }
export function busyText(msg) { els().busyMsg.textContent = msg; }
export function hideBusy() { els().busy.hidden = true; }

export function fmtSize(n) {
  if (n < 1024) return n + ' bytes';
  if (n < 1024 * 1024) return Math.round(n / 1024) + ' KB';
  if (n < 1024 * 1024 * 1024) return (n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0) + ' MB';
  return (n / 1024 / 1024 / 1024).toFixed(1) + ' GB';
}
export const dayFmt = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
const timeFmt = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
export function when(t) {
  if (!t) return '';
  const d = new Date(t), now = new Date();
  const days = Math.round((new Date(now.toDateString()) - new Date(d.toDateString())) / 864e5);
  if (days === 0) return 'Today ' + timeFmt.format(d);
  if (days === 1) return 'Yesterday';
  return dayFmt.format(d);
}
export const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
export function fmtTime(sec) {
  sec = Math.max(0, Math.floor(sec || 0));
  const m = Math.floor(sec / 60), s = sec % 60, hh = Math.floor(m / 60);
  return hh ? `${hh}:${String(m % 60).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}

// ------------------------------------------------------------------ popovers

let popState = null;
export function openPopover(anchor, content, opts = {}) {
  closePopover();
  const p = els().popover;
  p.replaceChildren(content);
  p.hidden = false;
  p.style.left = '0px';
  p.style.top = '0px';
  popState = { anchor, onClose: opts.onClose };
  placePopover();
}
export function placePopover() {
  if (!popState) return;
  const p = els().popover, r = popState.anchor.getBoundingClientRect();
  const pw = p.offsetWidth, ph = p.offsetHeight, vw = innerWidth, vh = innerHeight;
  const x = clamp(r.left + r.width / 2 - pw / 2, 10, vw - pw - 10);
  let y = r.bottom + 8;
  const above = y + ph > vh - 10 && r.top - ph - 8 > 10;
  if (above) y = r.top - ph - 8;
  y = clamp(y, 10, Math.max(10, vh - ph - 10));
  p.style.left = x + 'px';
  p.style.top = y + 'px';
  // It grows out of the button that opened it.
  p.style.setProperty('--ox', Math.round(r.left + r.width / 2 - x) + 'px');
  p.style.setProperty('--oy', Math.round((above ? r.top : r.bottom) - y) + 'px');
}
export function closePopover() {
  if (!popState) return;
  const s = popState;
  popState = null;
  const p = els().popover;
  p.hidden = true;
  p.replaceChildren();
  s.onClose?.();
}
export const popoverOpen = () => !!popState;
export function togglePopover(anchor, build) {
  if (popState && popState.anchor === anchor) { closePopover(); return; }
  openPopover(anchor, build());
}
document.addEventListener('pointerdown', (e) => {
  if (popState && !els().popover.contains(e.target) && !popState.anchor.contains(e.target)) closePopover();
}, true);
window.addEventListener('resize', () => placePopover());

export function menu(items) {
  return h('div', { class: 'menu', role: 'menu' }, items.filter(Boolean).map((it) => {
    if (it === '-') return h('div', { class: 'menu-sep' });
    if (it.node) return it.node;
    if (it.heading) return h('div', { class: 'menu-label', text: it.heading });
    return h('button', {
      class: 'menu-item' + (it.danger ? ' danger' : '') + (it.on ? ' on' : ''), role: 'menuitem', disabled: it.disabled,
      onclick: () => { if (!it.keep) closePopover(); it.run(); },
    }, it.icon && icon(it.icon), h('span', { text: it.label }), it.on ? h('span', { class: 'menu-check', text: '✓' }) : null);
  }));
}
export function openMenu(anchor, items) { togglePopover(anchor, () => menu(items)); }

export function seg(options, value, onChange) {
  const box = h('div', { class: 'seg', role: 'radiogroup' }, h('i', { class: 'seg-thumb', 'aria-hidden': 'true' }));
  box.style.setProperty('--n', options.length);
  // A sliding pill marks the choice.
  const mark = (v) => {
    let at = -1;
    box.querySelectorAll('button').forEach((b, i) => { const on = b.dataset.v === String(v); b.classList.toggle('on', on); b.setAttribute('aria-checked', on); if (on) at = i; });
    box.style.setProperty('--i', Math.max(0, at));
    box.classList.toggle('no-pick', at < 0);
  };
  for (const [v, label] of options) {
    box.append(h('button', { type: 'button', role: 'radio', dataset: { v }, onclick: () => { mark(v); onChange(v); } }, label));
  }
  mark(value);
  return box;
}
export function toggleRow(label, sub, checked, onChange) {
  const input = h('input', { type: 'checkbox', role: 'switch' });
  input.checked = !!checked;
  input.addEventListener('change', () => onChange(input.checked));
  return h('label', { class: 'toggle-row' }, h('span', {}, label, sub && h('small', { text: sub })), h('span', { class: 'switch' }, input, h('span')));
}
export function paletteNode(colors, current, onPick) {
  return h('div', { class: 'palette' }, colors.map((c) => h('button', {
    class: 'sw' + (current && same(c, current) ? ' on' : ''), style: `--c:${c}`, 'aria-label': c, onclick: () => onPick(c),
  }, h('i'))));
}

// ------------------------------------------------------------------ dialogs

// Buttons either return a value (closing the dialog) or run `onClick(close)`
// right inside the tap, which sharing needs.
let dialogClose = null;
export const dialogOpen = () => !!dialogClose;
export function closeDialog() { dialogClose?.(null); }
export function dialog({ title, text, body, buttons, init, wide }) {
  closePopover();
  if (dialogClose) dialogClose(null);
  return new Promise((resolve) => {
    const { dialog: d, scrim } = els();
    const close = (v) => {
      if (dialogClose !== close) return;
      dialogClose = null;
      d.hidden = true;
      scrim.hidden = true;
      d.classList.remove('wide', 'alert');
      d.replaceChildren();
      resolve(v);
    };
    dialogClose = close;
    const btns = (buttons || [{ label: 'OK', value: true, kind: 'primary' }]).map((b) => h('button', {
      class: 'btn ' + (b.kind || ''), type: 'button',
      onclick: () => { if (b.onClick) b.onClick(close); else close(typeof b.value === 'function' ? b.value() : b.value); },
    }, b.label));
    const primary = btns[btns.length - 1];
    d.replaceChildren(...[h('h2', { text: title }), text && h('p', { text }), body, h('div', { class: 'actions' }, btns)].filter(Boolean));
    d.classList.toggle('wide', !!wide);
    // Short questions (no form, or one text box) look like iOS alerts.
    d.classList.toggle('alert', !wide && (!body || !!(body.classList && body.classList.contains('field'))));
    d.onkeydown = (e) => { if (e.key === 'Enter' && e.target.matches('input[type="text"], input[type="password"], input[type="url"], input[type="number"]')) { e.preventDefault(); primary.click(); } };
    d.hidden = false;
    scrim.hidden = false;
    if (init) init(d, close); else primary.focus({ preventScroll: true });
  });
}
document.addEventListener('DOMContentLoaded', () => {});
const scrimEl = $('#scrim');
if (scrimEl) scrimEl.addEventListener('click', () => dialogClose?.(null));

export function ask(title, text, okLabel = 'OK', danger = false) {
  return dialog({ title, text, buttons: [{ label: 'Cancel', value: false }, { label: okLabel, value: true, kind: danger ? 'danger primary' : 'primary' }] });
}
export function promptText(title, value, okLabel, text, type = 'text') {
  const input = h('input', { type, value: value || '', maxlength: 400, autocomplete: 'off', enterkeyhint: 'done' });
  return dialog({
    title, text, body: h('label', { class: 'field' }, input),
    buttons: [{ label: 'Cancel', value: null }, { label: okLabel, value: () => input.value, kind: 'primary' }],
    init: () => { input.focus(); input.select(); },
  });
}
export function askPassword(wrong) {
  const input = h('input', { type: 'password', autocomplete: 'off', enterkeyhint: 'done' });
  return dialog({
    title: wrong ? 'Wrong password' : 'This PDF is locked',
    text: wrong ? 'That password did not work. Try again.' : 'Type the password to open it.',
    body: h('label', { class: 'field' }, input),
    buttons: [{ label: 'Cancel', value: null }, { label: 'Open', value: () => input.value, kind: 'primary' }],
    init: () => input.focus(),
  });
}

export function download(file) {
  const url = URL.createObjectURL(file);
  const a = h('a', { href: url, download: file.name, style: 'display:none' });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

export function canShareFiles(files) {
  if (!navigator.canShare) return false;
  try { return navigator.canShare({ files }); } catch (e) { return false; }
}

// Shows finished files with Share (the iPad share sheet: Save to Files,
// AirDrop, Mail, other apps…) and Save buttons.
export function showFiles(files, title, text, onSaved) {
  const canShare = canShareFiles(files);
  const kind = (f) => (f.type === 'application/pdf' ? 'i-pdf' : f.type.startsWith('image/') ? 'i-image' : f.type.startsWith('audio/') ? 'i-mic' : 'i-box');
  const list = h('div', { class: 'files-list' },
    files.slice(0, 4).map((f) => h('div', { class: 'file-row' }, icon(kind(f)), h('div', {}, h('b', { text: f.name }), h('small', { text: fmtSize(f.size) })))),
    files.length > 4 ? h('p', { text: `and ${files.length - 4} more` }) : null);
  const buttons = [{ label: 'Close', value: null }];
  buttons.push({
    label: canShare ? 'Download' : 'Save',
    kind: canShare ? '' : 'primary',
    onClick: (close) => { for (const f of files) download(f); onSaved?.(); close('save'); },
  });
  if (canShare) {
    buttons.push({
      label: 'Share or save…', kind: 'primary',
      onClick: (close) => {
        navigator.share({ files, title: files.length === 1 ? files[0].name : title })
          .then(() => { onSaved?.(); close('share'); })
          .catch((e) => { if (e && e.name !== 'AbortError') toast('Sharing did not work. Try Download instead.'); });
      },
    });
  }
  return dialog({ title, text, body: list, buttons });
}

// Lets the user choose a picture (from Photos or Files, or the camera).
export function pickImage(camera) {
  return new Promise((resolve) => {
    const input = h('input', { type: 'file', accept: 'image/*', style: 'display:none' });
    if (camera) input.setAttribute('capture', 'environment');
    input.addEventListener('change', () => { resolve(input.files[0] || null); input.remove(); });
    input.addEventListener('cancel', () => { resolve(null); input.remove(); });
    document.body.append(input);
    input.click();
  });
}
