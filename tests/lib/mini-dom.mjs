/**
 * A small DOM, enough for preact to draw the board page's own components in Node, their hooks and effects running
 * (Board QA round 16: tests/board-round16-member.test.mjs, tests/board-round16-costs.test.mjs). Import it before
 * anything that loads ../../public/admin/vendor.js: preact looks for requestAnimationFrame as it loads.
 * Made-up content only. → { El, Tx, document, words, all, unreadSaid, press, settle }
 */
const ON = ['click', 'input', 'change', 'keydown', 'focus', 'blur', 'toggle', 'error', 'load', 'mouseenter', 'mouseleave', 'scroll', 'submit', 'pointerdown'];
export class Nd {
  constructor(type) { this.nodeType = type; this.childNodes = []; this.parentNode = null; }
  get firstChild() { return this.childNodes[0] || null; }
  get lastChild() { return this.childNodes.at(-1) || null; }
  get nextSibling() { const p = this.parentNode; return p ? p.childNodes[p.childNodes.indexOf(this) + 1] || null : null; }
  get previousSibling() { const p = this.parentNode; return p ? p.childNodes[p.childNodes.indexOf(this) - 1] || null : null; }
  appendChild(c) { return this.insertBefore(c, null); }
  insertBefore(c, ref) {
    if (c.parentNode) c.parentNode.removeChild(c);
    const i = ref ? this.childNodes.indexOf(ref) : -1;
    if (i < 0) this.childNodes.push(c); else this.childNodes.splice(i, 0, c);
    c.parentNode = this;
    return c;
  }
  removeChild(c) { const i = this.childNodes.indexOf(c); if (i >= 0) this.childNodes.splice(i, 1); c.parentNode = null; return c; }
  remove() { this.parentNode?.removeChild(this); }
  append(...cs) { for (const c of cs) this.appendChild(typeof c === 'string' ? new Tx(c) : c); }
  contains(x) { for (let n = x; n; n = n.parentNode) if (n === this) return true; return false; }
  get textContent() { return this.nodeType === 3 ? this.data : this.childNodes.map((c) => c.textContent).join(' '); }
  set textContent(v) { this.childNodes = []; if (v) this.appendChild(new Tx(v)); }
}
export class Tx extends Nd { constructor(d) { super(3); this.data = String(d); } get nodeValue() { return this.data; } }
export class El extends Nd {
  constructor(tag) {
    super(1);
    this.localName = String(tag).toLowerCase();
    this.nodeName = this.tagName = this.localName.toUpperCase();
    this.attributes = {};
    this.style = { setProperty(k, v) { this[k] = v; }, removeProperty(k) { delete this[k]; } };
    this.listeners = {};
  }
  setAttribute(k, v) { this.attributes[k] = String(v); }
  getAttribute(k) { return k in this.attributes ? this.attributes[k] : null; }
  hasAttribute(k) { return k in this.attributes; }
  removeAttribute(k) { delete this.attributes[k]; }
  addEventListener(t, f) { (this.listeners[t.toLowerCase()] ||= []).push(f); }
  removeEventListener(t, f) { this.listeners[t.toLowerCase()] = (this.listeners[t.toLowerCase()] || []).filter((x) => x !== f); }
  querySelector() { return null; }
  querySelectorAll() { return []; }
  closest() { return null; }
  focus() {}
  scrollTo() {}
  getBoundingClientRect() { return { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }; }
}
for (const e of ON) El.prototype[`on${e}`] = null;
export const document = { createElement: (t) => new El(t), createElementNS: (ns, t) => new El(t), createTextNode: (d) => new Tx(d), title: '', activeElement: null, addEventListener() {}, removeEventListener() {},
  documentElement: new El('html'), body: new El('body'), head: new El('head'), getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], visibilityState: 'visible' };
Object.assign(globalThis, {
  document, requestAnimationFrame: (f) => setTimeout(f, 0), cancelAnimationFrame: (t) => clearTimeout(t),
  history: { state: {}, replaceState(s) { this.state = s; } }, dispatchEvent: () => true, addEventListener() {}, removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }), innerWidth: 1280, innerHeight: 900,
});


/** Effects and their reads run out */
export const settle = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 15)); };
/** The words under a node, as a person reads them */
export const words = (root) => root.textContent.replace(/\s+/g, ' ').trim();
/** Every element under `root` that `pick` says */
export const all = (root, pick, out = []) => { for (const c of root.childNodes || []) { if (c.nodeType === 1) { if (pick(c)) out.push(c); all(c, pick, out); } } return out; };
/** What says it couldn't load under `root`: [part, words] */
export const unreadSaid = (root) => all(root, (e) => e.hasAttribute('data-unread')).map((e) => [e.getAttribute('data-unread'), words(e)]);
/** A press of a button, as a tap is */
export async function press(button) { for (const f of button.listeners.click || []) f.call(button, { type: 'click', currentTarget: button, target: button, preventDefault() {}, stopPropagation() {} }); await settle(); }
