// Calculator: a safe expression evaluator (no eval), number formatting, the
// floating calculator panel, and "type = after a sum" for text boxes.
import { h, icon, clamp, toast } from './ui.js';

// ------------------------------------------------------------------ evaluator

const DEG = Math.PI / 180;
const turn = (x, m) => ((x % m) + m) % m;
// Exact values at the right angles, so sin 180° is 0 and not 1.2e-16.
const sinD = (x) => { const r = turn(x, 360); return r % 90 === 0 ? [0, 1, 0, -1][r / 90] : Math.sin(x * DEG); };
const cosD = (x) => { const r = turn(x, 360); return r % 90 === 0 ? [1, 0, -1, 0][r / 90] : Math.cos(x * DEG); };
const tanD = (x) => { const r = turn(x, 180); return r === 0 ? 0 : r === 90 ? NaN : r === 45 ? 1 : r === 135 ? -1 : Math.tan(x * DEG); };

const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const FN = {
  sin: (x, d) => (d ? sinD(x) : Math.sin(x)),
  cos: (x, d) => (d ? cosD(x) : Math.cos(x)),
  tan: (x, d) => (d ? tanD(x) : Math.tan(x)),
  asin: (x, d) => Math.asin(x) / (d ? DEG : 1),
  acos: (x, d) => Math.acos(x) / (d ? DEG : 1),
  atan: (x, d) => Math.atan(x) / (d ? DEG : 1),
  sinh: Math.sinh, cosh: Math.cosh, tanh: Math.tanh,
  ln: Math.log, log: Math.log10, lg: Math.log10, log2: Math.log2,
  sqrt: Math.sqrt, cbrt: Math.cbrt, abs: Math.abs, exp: Math.exp,
  round: Math.round, floor: Math.floor, ceil: Math.ceil,
};
const CONST = { pi: Math.PI, e: Math.E, tau: Math.PI * 2 };
const NAMES = Object.keys(FN).concat(Object.keys(CONST)).sort((a, b) => b.length - a.length);
const NUM_RE = /^(?:\d{1,3}(?:,\d{3})+(?:\.\d*)?|\d+(?:\.\d*)?|\.\d+)(?:[Ee][+-]?\d+)?/;
const ID_RE = /^[A-Za-z_À-ÖØ-öø-ɏ][A-Za-z0-9_À-ÖØ-öø-ɏ]*/;
const SYMBOLS = ['⁻¹', '**', '+', '-', '−', '–', '*', '×', '·', '/', '÷', '∶', '^', '(', ')', '%', '!', '²', '³', '√', '∛', 'π', 'τ', 'ℯ'];
const SYM_NORM = { '−': '-', '–': '-', '×': '*', '·': '*', '÷': '/', '∶': '/', '**': '^', 'π': 'pi', 'τ': 'tau', 'ℯ': 'e' };
const BAD = new Error('Not a sum');

export function tokenize(src, vars = {}) {
  const s = String(src), out = [];
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (ch === ' ' || ch === '\t' || ch === ' ' || ch === ' ') { i++; continue; }
    const rest = s.slice(i);
    let m = NUM_RE.exec(rest);
    if (m) { out.push({ t: 'num', v: parseFloat(m[0].replace(/,/g, '')) }); i += m[0].length; continue; }
    m = ID_RE.exec(rest);
    if (m) {
      let w = m[0];
      if (!has(FN, w) && !has(CONST, w) && !has(vars, w)) {
        const last = out[out.length - 1];
        // "3x4" means 3 × 4 when no x is defined.
        if (w[0] === 'x' && !has(vars, 'x') && last && (last.t === 'num' || last.v === ')')) { out.push({ t: 'op', v: '*' }); i += 1; continue; }
        // "sin30", "2pi": a function or constant name stuck to what follows.
        const pre = NAMES.find((k) => w.startsWith(k));
        if (pre) w = pre;
      }
      i += w.length;
      if ((w === 'sin' || w === 'cos' || w === 'tan') && s.startsWith('⁻¹', i)) { w = 'a' + w; i += 2; }
      out.push({ t: 'id', v: w });
      continue;
    }
    const sym = SYMBOLS.find((x) => s.startsWith(x, i));
    if (!sym) throw BAD;
    i += sym.length;
    const v = SYM_NORM[sym] || sym;
    out.push(v === 'pi' || v === 'tau' || v === 'e' ? { t: 'id', v } : { t: 'op', v });
  }
  return out;
}

export function parse(tokens) {
  let p = 0;
  const peek = () => tokens[p];
  const isOp = (v) => tokens[p] && tokens[p].t === 'op' && tokens[p].v === v;
  const startsOperand = () => {
    const t = tokens[p];
    return !!t && (t.t === 'num' || t.t === 'id' || (t.t === 'op' && (t.v === '(' || t.v === '√' || t.v === '∛')));
  };
  function additive() {
    let a = term();
    while (isOp('+') || isOp('-')) { const op = tokens[p++].v; a = { k: 'add', op, a, b: term() }; }
    return a;
  }
  function term() {
    let a = unary();
    for (;;) {
      if (isOp('*') || isOp('/')) { const op = tokens[p++].v; a = { k: 'mul', op, a, b: unary() }; }
      else if (startsOperand()) a = { k: 'mul', op: '*', a, b: power() }; // 2π, 3(4+1), 2 sin 30
      else return a;
    }
  }
  function unary() {
    if (isOp('-')) { p++; return { k: 'neg', a: unary() }; }
    if (isOp('+')) { p++; return unary(); }
    return power();
  }
  function power() {
    const a = postfix();
    if (isOp('^')) { p++; return { k: 'pow', a, b: unary() }; }
    return a;
  }
  function postfix() {
    let a = primary();
    for (;;) {
      if (isOp('!')) { p++; a = { k: 'fact', a }; }
      else if (isOp('%')) { p++; a = { k: 'pct', a }; }
      else if (isOp('²')) { p++; a = { k: 'pow', a, b: { k: 'num', v: 2 } }; }
      else if (isOp('³')) { p++; a = { k: 'pow', a, b: { k: 'num', v: 3 } }; }
      else if (isOp('⁻¹')) { p++; a = { k: 'inv', a }; }
      else return a;
    }
  }
  function group() {
    const e = additive();
    if (isOp(')')) p++;
    else if (peek()) throw BAD; // a missing ")" is only forgiven at the very end
    return e;
  }
  function primary() {
    const t = tokens[p++];
    if (!t) throw BAD;
    if (t.t === 'num') return { k: 'num', v: t.v };
    if (t.t === 'op') {
      if (t.v === '(') return group();
      if (t.v === '√' || t.v === '∛') return { k: 'fn', f: t.v === '√' ? 'sqrt' : 'cbrt', a: unary() };
      throw BAD;
    }
    if (has(FN, t.v)) {
      if (isOp('(')) { p++; return { k: 'fn', f: t.v, a: group() }; }
      return { k: 'fn', f: t.v, a: power() }; // "sin 30"
    }
    if (has(CONST, t.v)) return { k: 'num', v: CONST[t.v] };
    return { k: 'var', name: t.v };
  }
  if (!tokens.length) throw BAD;
  const tree = additive();
  if (p < tokens.length) throw BAD;
  return tree;
}

function ev(n, c) {
  switch (n.k) {
    case 'num': return n.v;
    case 'var': if (c.vars && has(c.vars, n.name)) return c.vars[n.name]; throw BAD;
    case 'neg': return -ev(n.a, c);
    case 'add': {
      const a = ev(n.a, c);
      // 50 + 10% is 55, as on a pocket calculator.
      const b = n.b.k === 'pct' ? (a * ev(n.b.a, c)) / 100 : ev(n.b, c);
      return n.op === '+' ? a + b : a - b;
    }
    case 'mul': { const a = ev(n.a, c), b = ev(n.b, c); return n.op === '*' ? a * b : a / b; }
    case 'pow': return Math.pow(ev(n.a, c), ev(n.b, c));
    case 'pct': return ev(n.a, c) / 100;
    case 'inv': return 1 / ev(n.a, c);
    case 'fact': {
      const v = ev(n.a, c), r = Math.round(v);
      if (Math.abs(v - r) > 1e-9 || r < 0) return NaN;
      if (r > 170) return Infinity;
      let f = 1;
      for (let i = 2; i <= r; i++) f *= i;
      return f;
    }
    case 'fn': return FN[n.f](ev(n.a, c), c.deg);
    default: throw BAD;
  }
}

// Works out a sum; throws when it isn't one. Options: deg (angles in
// degrees, the default), vars (names and values).
export function evaluate(src, { deg = true, vars = {} } = {}) {
  return ev(parse(tokenize(src, vars)), { deg, vars });
}

const groupInt = (d) => d.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
// "1234.5" → "1,234.5"; numbers inside a sum get commas too.
export function groupDigits(s) {
  return String(s).replace(/(\d+)(\.\d*)?/g, (m, i, f) => groupInt(i) + (f || ''));
}

export function fmtNum(v, group = true) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return 'Error';
  if (Math.abs(v) < 1e-15) v = 0;
  const a = Math.abs(v);
  let s;
  if (a >= 1e16 || (a > 0 && a < 1e-9)) s = v.toExponential(9).replace(/\.?0+e/, 'e').replace('e+', 'e');
  else s = String(Number(v.toPrecision(12)));
  if (group && !s.includes('e')) s = s.replace(/^(-?)(\d+)/, (m, sg, d) => sg + groupInt(d));
  return s.replace(/^-/, '−');
}

// The value of the maths on one line of a text box (up to `end`), using
// values named on earlier lines ("rent = 1200"). Null when it isn't a sum.
function lineValue(text, end, deg) {
  const start = text.lastIndexOf('\n', end - 1) + 1;
  const line = text.slice(start, end);
  const parts = line.split('=');
  let src = parts[parts.length - 1];
  if (src.includes(':')) src = src.slice(src.lastIndexOf(':') + 1); // "Shopping: 3 × 4.50 ="
  src = src.trim();
  if (!src || src.length > 240) return null;
  const vars = {};
  for (const l of text.slice(0, start).split('\n')) {
    const m = /^\s*([A-Za-z_\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u024F][\w\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u024F]*)\s*=\s*([^=]+?)\s*(?:=.*)?$/.exec(l);
    if (!m || has(FN, m[1]) || has(CONST, m[1])) continue;
    try { const v = evaluate(m[2], { deg, vars }); if (Number.isFinite(v)) vars[m[1]] = v; } catch (e) { /* not maths */ }
  }
  let tree;
  try { tree = parse(tokenize(src, vars)); } catch (e) { return null; }
  if (tree.k === 'num' || (tree.k === 'neg' && tree.a.k === 'num')) return null; // a plain number
  let v;
  try { v = ev(tree, { deg, vars }); } catch (e) { return null; }
  return Number.isFinite(v) ? { v, line } : null;
}

// For "type = to solve" in text boxes: when the line before the caret ends
// with "=" (typed, written with Scribble or pasted), returns the answer to put
// after it, else null.
export function solveTyped(text, caret, deg = true) {
  if (text[caret - 1] !== '=' || text[caret - 2] === '=') return null;
  if (!/^[ \t]*(\n|$)/.test(text.slice(caret))) return null;
  const r = lineValue(text, caret - 1, deg);
  return r ? (/\s$/.test(r.line) ? ' ' : '') + fmtNum(r.v) : null;
}

// The answer so far for the maths before the caret (shown above the text box).
export function mathPreview(text, caret, deg = true) {
  const start = text.lastIndexOf('\n', caret - 1) + 1;
  if (/=\s*$/.test(text.slice(start, caret))) return null;
  const r = lineValue(text, caret, deg);
  return r ? fmtNum(r.v) : null;
}

// ------------------------------------------------------------------ the panel

const HIST_KEY = 'pencil-notes-calc-history';
const PREF_KEY = 'pencil-notes-calc';
const OPS = /[+−×÷^]$/;
const ENDS_VALUE = /[\d.)πℯ!²%¹]$/;
const openCount = (s) => (s.match(/\(/g) || []).length - (s.match(/\)/g) || []).length;
const rawNum = (v) => String(Number(v.toPrecision(12))).replace(/^-/, '−');
const wrapNeg = (s) => (s.startsWith('−') ? `(${s})` : s);
const pretty = (s) => groupDigits(s);
const stripOps = (s) => s.replace(/[+−×÷^(]+$/, '');

const LABELS = {
  back: '⌫', mode: 'f(x)', deg: 'Deg', '±': '±', 'xʸ': 'xʸ', '1/x': '¹⁄ₓ', 'eˣ': 'eˣ', 'ℯ': 'e',
};
const ARIA = {
  back: 'Delete', mode: 'Scientific keys', deg: 'Degrees or radians', '±': 'Change sign', '%': 'Percent',
  '÷': 'Divide', '×': 'Multiply', '−': 'Minus', '+': 'Plus', '=': 'Equals', '.': 'Decimal point',
  'x²': 'Square', 'xʸ': 'Power', '√': 'Square root', '1/x': 'One over', 'x!': 'Factorial', 'eˣ': 'e to the power',
  '10ˣ': '10 to the power', 'ℯ': 'e', π: 'pi', 'sin⁻¹': 'Inverse sine', 'cos⁻¹': 'Inverse cosine', 'tan⁻¹': 'Inverse tangent',
};
const PREFIX = {
  sin: 'sin(', cos: 'cos(', tan: 'tan(', 'sin⁻¹': 'sin⁻¹(', 'cos⁻¹': 'cos⁻¹(', 'tan⁻¹': 'tan⁻¹(',
  ln: 'ln(', log: 'log(', '√': '√(', 'eˣ': 'ℯ^(', '10ˣ': '10^(',
};
const POSTFIX = { 'x²': '²', '1/x': '⁻¹', 'x!': '!' };

export class Calculator {
  constructor(el, opts = {}) {
    this.el = el;
    this.opts = opts;
    this.expr = '';
    this.done = false;
    this.result = null;
    this.prev = '';
    this.pos = null;
    this.history = [];
    try { this.history = JSON.parse(localStorage.getItem(HIST_KEY) || '[]').filter((x) => x && Number.isFinite(x.r)); } catch (e) { /* none */ }
    let pref = {};
    try { pref = JSON.parse(localStorage.getItem(PREF_KEY) || '{}'); } catch (e) { /* none */ }
    this.sci = !!pref.sci;
    this.deg = pref.deg !== false;
    this.build();
    window.addEventListener('resize', () => this.visible && this.place());
  }

  get visible() { return !this.el.hidden; }
  toggle(on = !this.visible) {
    this.el.hidden = !on;
    if (on) { this.showHistory(false); this.render(); this.place(); }
    this.opts.onToggle?.(on);
  }

  savePrefs() { try { localStorage.setItem(PREF_KEY, JSON.stringify({ sci: this.sci, deg: this.deg })); } catch (e) { /* private mode */ } }
  saveHistory() { try { localStorage.setItem(HIST_KEY, JSON.stringify(this.history.slice(0, 50))); } catch (e) { /* private mode */ } }

  build() {
    const el = this.el;
    el.classList.add('calc');
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-label', 'Calculator');
    const hb = (a, ic, label) => h('button', { class: 'calc-hb', type: 'button', 'aria-label': label, title: label, dataset: { a } }, icon(ic));
    this.head = h('div', { class: 'calc-head' },
      hb('hist', 'i-history', 'History'),
      h('span', { class: 'calc-grab', 'aria-hidden': 'true' }),
      hb('copy', 'i-copy', 'Copy the answer'),
      hb('insert', 'i-addtext', 'Add to the page'),
      hb('close', 'i-x', 'Close the calculator'));
    this.modeEl = h('span', { class: 'calc-mode' });
    this.topEl = h('div', { class: 'calc-top', 'aria-live': 'polite' });
    this.mainEl = h('div', { class: 'calc-main' });
    const sciKeys = ['(', ')', 'x²', 'xʸ', 'sin', 'cos', 'tan', '√', 'ln', 'log', 'eˣ', '10ˣ', 'π', 'ℯ', '1/x', 'x!', 'deg', 'sin⁻¹', 'cos⁻¹', 'tan⁻¹'];
    const padKeys = ['back', '±', '%', '÷', '7', '8', '9', '×', '4', '5', '6', '−', '1', '2', '3', '+', 'mode', '0', '.', '='];
    this.sciEl = h('div', { class: 'calc-sci' }, sciKeys.map((k) => this.key(k, 'sci')));
    this.padEl = h('div', { class: 'calc-pad' }, padKeys.map((k) => this.key(k, /^[0-9.]$/.test(k) ? 'num' : '÷×−+='.includes(k) ? 'op' : 'fn')));
    this.histList = h('div', { class: 'calc-hlist' });
    this.histEl = h('div', { class: 'calc-hist', hidden: true },
      h('div', { class: 'calc-hhead' },
        h('button', { class: 'calc-tbtn', type: 'button', dataset: { a: 'hclear' } }, 'Clear'),
        h('b', { text: 'History' }),
        h('button', { class: 'calc-tbtn', type: 'button', dataset: { a: 'hdone' } }, 'Done')),
      this.histList);
    el.replaceChildren(this.head, h('div', { class: 'calc-display' }, this.modeEl, this.topEl, this.mainEl),
      h('div', { class: 'calc-keys' }, this.sciEl, this.padEl), this.histEl);
    this.backKey = this.padEl.querySelector('[data-k="back"]');
    this.degKey = this.sciEl.querySelector('[data-k="deg"]');
    el.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b || !el.contains(b)) return;
      if (b.dataset.k) this.press(b.dataset.k);
      else if (b.dataset.a) this.action(b.dataset.a);
    });
    // Touch and hold ⌫ to clear everything.
    let hold = 0;
    this.backKey.addEventListener('pointerdown', () => { clearTimeout(hold); hold = setTimeout(() => { hold = -1; this.clear(); this.render(); }, 600); });
    this.backKey.addEventListener('pointerup', () => clearTimeout(hold));
    this.backKey.addEventListener('pointercancel', () => clearTimeout(hold));
    this.backKey.addEventListener('click', (e) => { if (hold === -1) { hold = 0; e.stopImmediatePropagation(); } }, true);
    // Drag it by its top edge.
    let drag = null;
    this.head.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button')) return;
      const r = el.getBoundingClientRect();
      drag = { dx: e.clientX - r.left, dy: e.clientY - r.top, id: e.pointerId };
      try { this.head.setPointerCapture(e.pointerId); } catch (err) { /* synthetic */ }
      e.preventDefault();
    });
    this.head.addEventListener('pointermove', (e) => { if (drag && e.pointerId === drag.id) this.moveTo(e.clientX - drag.dx, e.clientY - drag.dy); });
    const end = () => { drag = null; };
    this.head.addEventListener('pointerup', end);
    this.head.addEventListener('pointercancel', end);
  }

  key(k, kind) {
    return h('button', { class: `ck ${kind}`, type: 'button', 'aria-label': ARIA[k] || k, dataset: { k } }, LABELS[k] || k);
  }

  moveTo(x, y) {
    const w = this.el.offsetWidth, hh = this.el.offsetHeight;
    this.pos = { x: clamp(x, 6, Math.max(6, innerWidth - w - 6)), y: clamp(y, 6, Math.max(6, innerHeight - hh - 6)) };
    Object.assign(this.el.style, { left: this.pos.x + 'px', top: this.pos.y + 'px', right: 'auto' });
  }
  place() { if (this.pos) this.moveTo(this.pos.x, this.pos.y); }

  clear() { this.expr = ''; this.done = false; this.result = null; this.prev = ''; }
  startNew() { this.expr = ''; this.done = false; }
  continueFrom(s) { this.expr = s == null ? '' : s; this.done = false; }
  get answer() { return this.done && Number.isFinite(this.result) ? rawNum(this.result) : null; }

  press(k) {
    if (k === 'mode') { this.sci = !this.sci; this.savePrefs(); this.render(); this.place(); return; }
    if (k === 'deg') { this.deg = !this.deg; this.savePrefs(); this.render(); return; }
    if (k === 'back') {
      if (this.done || !this.expr) this.clear();
      else this.expr = this.expr.replace(/(?:sin⁻¹|cos⁻¹|tan⁻¹|sin|cos|tan|ln|log)\($|√\($|ℯ\^\($|10\^\($|⁻¹$|[\s\S]$/u, '');
      this.render();
      return;
    }
    if (k === '=') { this.equals(); return; }
    const ans = this.answer;
    let e = this.expr;
    if (/^[0-9]$/.test(k)) {
      if (this.done) { this.startNew(); e = ''; }
      if (/(^|[+−×÷^(])0$/.test(e)) e = e.slice(0, -1) + k; // no "05"
      else if (/[)πℯ!²%¹]$/.test(e)) e += '×' + k;
      else e += k;
    } else if (k === '.') {
      if (this.done) { this.startNew(); e = ''; }
      const num = /[\d.]*$/.exec(e)[0];
      if (!num.includes('.')) e += num ? '.' : (/[)πℯ!²%¹]$/.test(e) ? '×0.' : '0.');
    } else if ('+−×÷'.includes(k) || k === 'xʸ') {
      const op = k === 'xʸ' ? '^' : k;
      if (this.done) { this.continueFrom(ans); e = this.expr; }
      if (!e) e = op === '−' ? '−' : '0' + op;
      else if (e.endsWith('(')) { if (op === '−') e += op; }
      else if (OPS.test(e)) e = op === '−' && /[×÷^]$/.test(e) ? e + op : e.replace(/[+−×÷^]+$/, '') + op;
      else e += op;
    } else if (k === '%') {
      if (this.done) { this.continueFrom(ans); e = this.expr; }
      if (ENDS_VALUE.test(e)) e += '%';
    } else if (k === '±') {
      if (this.done) { this.continueFrom(ans == null ? null : (ans.startsWith('−') ? ans.slice(1) : '−' + ans)); e = this.expr; }
      else e = toggleSign(e);
    } else if (k === '(') {
      if (this.done) { this.startNew(); e = ''; }
      e += ENDS_VALUE.test(e) ? '×(' : '(';
    } else if (k === ')') {
      if (openCount(e) > 0 && !/[+−×÷^(]$/.test(e)) e += ')';
    } else if (k === 'π' || k === 'ℯ') {
      if (this.done) { this.startNew(); e = ''; }
      e += (ENDS_VALUE.test(e) ? '×' : '') + k;
    } else if (PREFIX[k]) {
      if (this.done && ans != null) { this.expr = PREFIX[k] + ans + ')'; this.done = false; this.equals(); return; }
      if (this.done) { this.startNew(); e = ''; }
      e += (ENDS_VALUE.test(e) ? '×' : '') + PREFIX[k];
    } else if (POSTFIX[k]) {
      if (this.done && ans != null) { this.expr = wrapNeg(ans) + POSTFIX[k]; this.done = false; this.equals(); return; }
      if (ENDS_VALUE.test(e)) e += POSTFIX[k];
    }
    this.expr = e;
    this.done = false;
    this.render();
  }

  evalExpr(src) {
    const s = stripOps(src);
    if (!s) return null;
    try { const v = evaluate(s, { deg: this.deg }); return Number.isFinite(v) ? v : NaN; } catch (e) { return null; }
  }
  // The answer so far, while a sum is being typed (null when there is none).
  preview() {
    const s = stripOps(this.expr);
    if (!/[+−×÷^%!²¹√(]|sin|cos|tan|ln|log|π|ℯ/.test(s.replace(/^−/, ''))) return null;
    const v = this.evalExpr(s);
    return v != null && Number.isFinite(v) ? v : null;
  }

  equals() {
    if (this.done || !this.expr) return;
    const src = stripOps(this.expr);
    if (!src) return;
    const full = src + ')'.repeat(Math.max(0, openCount(src)));
    const v = this.evalExpr(full);
    this.prev = full;
    this.result = v == null ? NaN : v;
    this.done = true;
    if (Number.isFinite(this.result) && /[^\d.−]/.test(full)) {
      this.history.unshift({ e: full, r: this.result });
      this.history.length = Math.min(this.history.length, 50);
      this.saveHistory();
    }
    this.render();
  }

  render() {
    const empty = this.done || !this.expr;
    this.backKey.textContent = empty ? 'AC' : '⌫';
    this.backKey.setAttribute('aria-label', empty ? 'Clear' : 'Delete');
    this.degKey.textContent = this.deg ? 'Deg' : 'Rad';
    this.el.classList.toggle('sci', this.sci);
    this.modeEl.textContent = this.sci ? (this.deg ? 'Deg' : 'Rad') : '';
    if (this.done) {
      this.topEl.textContent = pretty(this.prev);
      this.mainEl.textContent = Number.isFinite(this.result) ? fmtNum(this.result) : 'Error';
    } else {
      const pv = this.preview();
      this.topEl.textContent = pv == null ? '' : '= ' + fmtNum(pv);
      this.mainEl.textContent = this.expr ? pretty(this.expr) : '0';
    }
    if (this.visible) this.fit();
  }

  fit() {
    const m = this.mainEl;
    let fs = this.sci ? 50 : 56;
    m.style.fontSize = fs + 'px';
    while (m.scrollWidth > m.clientWidth + 1 && fs > 24) { fs -= 2; m.style.fontSize = fs + 'px'; }
    m.scrollLeft = m.scrollWidth;
  }

  // What Copy and Add to page use: [the sum, its answer].
  current() {
    if (this.done) return Number.isFinite(this.result) ? [this.prev, this.result] : null;
    const src = stripOps(this.expr);
    const v = this.evalExpr(src + ')'.repeat(Math.max(0, openCount(src))));
    return v != null && Number.isFinite(v) ? [src, v] : null;
  }

  async action(a) {
    if (a === 'close') { this.toggle(false); return; }
    if (a === 'hist') { this.showHistory(this.histEl.hidden); return; }
    if (a === 'hdone') { this.showHistory(false); return; }
    if (a === 'hclear') { this.history = []; this.saveHistory(); this.showHistory(true); return; }
    const cur = this.current();
    if (a === 'copy') {
      if (!cur) { toast('There is no answer to copy yet.'); return; }
      const s = fmtNum(cur[1], false).replace('−', '-');
      try { await navigator.clipboard.writeText(s); toast(`Copied ${s}.`); } catch (e) { toast('Copying is not allowed here.'); }
      return;
    }
    if (a === 'insert') {
      if (!this.opts.canInsert?.()) { toast('Open a notebook to add answers to a page.'); return; }
      if (!cur) { toast('Work something out first.'); return; }
      const plain = !/[^\d.,−]/.test(cur[0]);
      this.opts.onInsert?.(plain ? fmtNum(cur[1]) : `${pretty(cur[0])} = ${fmtNum(cur[1])}`);
    }
  }

  showHistory(on) {
    this.histEl.hidden = !on;
    this.el.classList.toggle('hist-open', on);
    if (!on) return;
    this.histList.replaceChildren(...(this.history.length
      ? this.history.map((x) => h('button', {
        class: 'calc-hrow', type: 'button',
        onclick: () => { this.prev = x.e; this.result = x.r; this.done = true; this.showHistory(false); this.render(); },
      }, h('span', { text: pretty(x.e) }), h('b', { text: fmtNum(x.r) })))
      : [h('p', { class: 'calc-hnone', text: 'Your sums will appear here.' })]));
  }

  // Keyboard: digits, + - * / ^ % ( ) . Enter and Backspace. Returns true when used.
  handleKey(e) {
    if (!this.visible || e.metaKey || e.ctrlKey || e.altKey) return false;
    const map = {
      '+': '+', '-': '−', '*': '×', x: '×', X: '×', '/': '÷', '^': 'xʸ', '%': '%', '(': '(', ')': ')',
      '.': '.', ',': '.', Enter: '=', '=': '=', Backspace: 'back', Delete: 'back', Escape: 'clear',
    };
    const k = /^[0-9]$/.test(e.key) ? e.key : map[e.key];
    if (!k) return false;
    e.preventDefault();
    if (k === 'clear') { this.clear(); this.render(); } else this.press(k);
    return true;
  }
}

// Changes the sign of the number being typed (5−3 → 5+3, 5×3 → 5×−3).
function toggleSign(e) {
  const m = /(−?)((?:\d+\.?\d*|\.\d+|π|ℯ)(?:%|!|²|⁻¹)*)$/.exec(e);
  if (!m) return !e || /[+−×÷^(]$/.test(e) ? e + '−' : e;
  const before = e.slice(0, e.length - m[0].length);
  if (m[1]) return !before || /[+−×÷^(]$/.test(before) ? before + m[2] : before + '+' + m[2];
  if (before.endsWith('+')) return before.slice(0, -1) + '−' + m[2];
  return before + '−' + m[2];
}
