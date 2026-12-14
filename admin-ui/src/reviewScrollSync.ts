// Scroll sync for the Review drawer's Before / After frames (decisions/00221). On a switch
// the frame being left is read once for an ANCHOR (the first element at or spanning the
// viewport top that has a stable identity present in both renders), and the other frame is
// scrolled so the same element sits at the same place. Nothing listens continuously.
//
// Identity, strongest first: a `data-wx*` binding key (qualified by the list item it sits
// in, so "title" in item 2 is not "title" in item 3), a list item (`list#index`), a
// `data-wx-change` number, then a structural path (`tag:nth-of-type` chain from body).
// If nothing matches the fallback is the same fraction of the scrollable height.

export interface ScrollAnchor {
  /** Keyed identity, or null when the anchor is structural only. */
  id: string | null;
  /** Which of several elements sharing `id` (document order). */
  ordinal: number;
  /** Structural path to the same element, `tag:index/...` from body. */
  path: string | null;
  /** Anchor top relative to the viewport top, px (negative = scrolled into it). */
  top: number;
  /** When the viewport top is inside the anchor: how far in, as a fraction of its height. */
  fraction: number;
  /** Whole-document scroll fraction, the last resort. */
  ratio: number;
}

export type AnchorMatch = "key" | "path" | "ratio";

const KEY_ATTRS = ["data-wx", "data-wx-img", "data-wx-bg", "data-wx-href", "data-wx-list"];
const CANDIDATE_SELECTOR = [
  ...KEY_ATTRS.map((a) => `[${a}]`),
  "[data-wx-list-item]",
  "[data-wx-change]",
].join(",");
const MAX_DEPTH = 12;

function scroller(doc: Document): HTMLElement {
  return (doc.scrollingElement as HTMLElement | null) ?? doc.documentElement;
}

function viewportHeight(doc: Document): number {
  return doc.defaultView?.innerHeight || doc.documentElement.clientHeight || 0;
}

function isRendered(rect: DOMRect): boolean {
  return rect.width > 0 || rect.height > 0;
}

function listItemIndex(item: Element): number {
  const parent = item.parentElement;
  if (parent === null) return 0;
  let n = 0;
  for (const sib of Array.from(parent.children)) {
    if (!sib.hasAttribute("data-wx-list-item")) continue;
    if (sib === item) return n;
    n += 1;
  }
  return n;
}

function ownIdentity(el: Element): string | null {
  for (const attr of KEY_ATTRS) {
    const v = el.getAttribute(attr);
    if (v !== null) return `${attr}=${v}`;
  }
  if (el.hasAttribute("data-wx-list-item")) return "item";
  const change = el.getAttribute("data-wx-change");
  if (change !== null) return `change=${change}`;
  return null;
}

/** `list#index` for every list item above `el` (and `el` itself) — the qualifier. */
function itemChain(el: Element): string {
  const parts: string[] = [];
  for (let cur: Element | null = el; cur !== null && cur.tagName !== "BODY"; cur = cur.parentElement) {
    if (cur.hasAttribute("data-wx-list-item")) {
      const list = cur.parentElement?.getAttribute("data-wx-list") ?? "";
      parts.push(`${list}#${listItemIndex(cur)}`);
    }
  }
  return parts.reverse().join(">");
}

export function identityOf(el: Element): string | null {
  const own = ownIdentity(el);
  return own === null ? null : `${itemChain(el)}|${own}`;
}

export function pathOf(el: Element, body: Element): string | null {
  const parts: string[] = [];
  let cur: Element | null = el;
  while (cur !== null && cur !== body) {
    const parent: Element | null = cur.parentElement;
    if (parent === null) return null;
    const tag = cur.tagName;
    const same = Array.from(parent.children).filter((c) => c.tagName === tag);
    parts.push(`${tag.toLowerCase()}:${same.indexOf(cur)}`);
    cur = parent;
  }
  if (cur === null || parts.length > MAX_DEPTH) return null;
  return parts.reverse().join("/");
}

export function resolvePath(path: string, body: Element): Element | null {
  let cur: Element = body;
  for (const part of path.split("/")) {
    const [tag, idx] = part.split(":");
    const same = Array.from(cur.children).filter((c) => c.tagName.toLowerCase() === tag);
    const next = same[Number(idx)];
    if (next === undefined) return null;
    cur = next;
  }
  return cur;
}

function scrollRatio(doc: Document): number {
  const s = scroller(doc);
  const room = s.scrollHeight - (s.clientHeight || viewportHeight(doc));
  return room > 0 ? s.scrollTop / room : 0;
}

/** A fixed/sticky header (or its logo) is always "at the top" - never a scroll landmark. */
function isPinned(el: Element): boolean {
  const win = el.ownerDocument.defaultView;
  if (win === null || typeof win.getComputedStyle !== "function") return false;
  for (let cur: Element | null = el; cur !== null && cur.tagName !== "BODY"; cur = cur.parentElement) {
    const position = win.getComputedStyle(cur).position;
    if (position === "fixed" || position === "sticky") return true;
  }
  return false;
}

/** First keyed element at/below the viewport top, or spanning it (but not a giant wrapper). */
function keyedCandidate(doc: Document): Element | null {
  const vh = viewportHeight(doc);
  for (const el of Array.from(doc.querySelectorAll(CANDIDATE_SELECTOR))) {
    const r = el.getBoundingClientRect();
    if (!isRendered(r) || r.bottom <= 0) continue;
    if (r.top < 0 && vh > 0 && r.height > vh * 1.5) continue; // a wrapper, not a landmark
    if (identityOf(el) === null || isPinned(el)) continue;
    return el;
  }
  return null;
}

/** Structural fallback: descend through whatever spans the viewport top. */
function structuralCandidate(doc: Document): Element | null {
  const body = doc.body;
  let cur: Element = body;
  for (let depth = 0; depth < MAX_DEPTH; depth += 1) {
    let next: Element | null = null;
    for (const child of Array.from(cur.children)) {
      const r = child.getBoundingClientRect();
      if (!isRendered(r) || r.bottom <= 0 || isPinned(child)) continue;
      next = child;
      break;
    }
    if (next === null) break;
    cur = next;
    if (next.getBoundingClientRect().top >= 0) break;
  }
  return cur === body ? null : cur;
}

function occurrenceOf(doc: Document, el: Element, id: string): number {
  let n = 0;
  for (const other of Array.from(doc.querySelectorAll(CANDIDATE_SELECTOR))) {
    if (identityOf(other) !== id) continue;
    if (other === el) return n;
    n += 1;
  }
  return n;
}

export function captureAnchor(doc: Document): ScrollAnchor {
  const ratio = scrollRatio(doc);
  const el = keyedCandidate(doc) ?? structuralCandidate(doc);
  if (el === null) return { id: null, ordinal: 0, path: null, top: 0, fraction: 0, ratio };
  const rect = el.getBoundingClientRect();
  const id = identityOf(el);
  return {
    id,
    ordinal: id === null ? 0 : occurrenceOf(doc, el, id),
    path: pathOf(el, doc.body),
    top: rect.top,
    fraction: rect.top < 0 && rect.height > 0 ? -rect.top / rect.height : 0,
    ratio,
  };
}

function findById(doc: Document, anchor: ScrollAnchor): Element | null {
  if (anchor.id === null) return null;
  const matches = Array.from(doc.querySelectorAll(CANDIDATE_SELECTOR)).filter(
    (el) => identityOf(el) === anchor.id,
  );
  return matches[anchor.ordinal] ?? matches[0] ?? null;
}

/** Scroll `doc` so the anchor lands where it was; returns how it matched. */
export function applyAnchor(doc: Document, anchor: ScrollAnchor): AnchorMatch {
  const s = scroller(doc);
  const root = doc.documentElement;
  const previous = root.style.scrollBehavior;
  root.style.scrollBehavior = "auto"; // never animate a sync
  try {
    let el = findById(doc, anchor);
    let how: AnchorMatch = "key";
    if (el === null && anchor.path !== null) {
      el = resolvePath(anchor.path, doc.body);
      how = "path";
    }
    if (el === null) {
      const room = s.scrollHeight - (s.clientHeight || viewportHeight(doc));
      s.scrollTop = Math.max(0, anchor.ratio * Math.max(0, room));
      return "ratio";
    }
    const rect = el.getBoundingClientRect();
    const absTop = rect.top + s.scrollTop;
    const wanted = anchor.top < 0 ? absTop + anchor.fraction * rect.height : absTop - anchor.top;
    s.scrollTop = Math.max(0, wanted);
    return how;
  } finally {
    root.style.scrollBehavior = previous;
  }
}
