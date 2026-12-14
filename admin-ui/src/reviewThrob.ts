// The "throbbing ring" around the current change in a review frame (decisions/00221).
// The parent injects one style block per frame document and one overlay div per throb;
// the ring animates opacity and transform only (compositor friendly), pulses about every
// 1.1s for ~4s, then fades out. It lives in document coordinates, so smooth scrolling
// carries it along with the element.

export const THROB_STYLE_ID = "wx-throb-style";
export const THROB_RING_CLASS = "wx-throb-ring";
export const THROB_ACTIVE_MS = 4000;
const FADE_MS = 500;
const PAD = 6; // clears the marked frame's own 3px outline + 3px offset

const CSS = `
.${THROB_RING_CLASS}{position:absolute;z-index:2147483000;pointer-events:none;box-sizing:border-box;
border:3px solid #1f7a3d;border-radius:10px;box-shadow:0 0 0 2px rgba(255,255,255,.9);
opacity:.45;transform:scale(1);will-change:opacity,transform;animation:wx-throb 1.1s ease-in-out infinite}
.${THROB_RING_CLASS}.is-out{animation:none;opacity:0;transition:opacity ${FADE_MS}ms ease-out}
@keyframes wx-throb{0%,100%{opacity:.4;transform:scale(1)}50%{opacity:1;transform:scale(1.025)}}
@media (prefers-reduced-motion:reduce){.${THROB_RING_CLASS}{animation:none;opacity:1}}
`;

interface RingState {
  ring: HTMLElement;
  target: Element;
  timers: number[];
}

const states = new WeakMap<Document, RingState>();

export function injectThrobStyle(doc: Document): void {
  if (doc.getElementById(THROB_STYLE_ID) !== null) return;
  const style = doc.createElement("style");
  style.id = THROB_STYLE_ID;
  style.textContent = CSS;
  (doc.head ?? doc.documentElement).appendChild(style);
}

function place(state: RingState): void {
  const doc = state.target.ownerDocument;
  const win = doc.defaultView;
  const r = state.target.getBoundingClientRect();
  const x = (win?.scrollX ?? 0) + r.left - PAD;
  const y = (win?.scrollY ?? 0) + r.top - PAD;
  const s = state.ring.style;
  s.left = `${x}px`;
  s.top = `${y}px`;
  s.width = `${r.width + PAD * 2}px`;
  s.height = `${r.height + PAD * 2}px`;
}

export function clearThrob(doc: Document): void {
  const state = states.get(doc);
  if (state === undefined) return;
  for (const t of state.timers) clearTimeout(t);
  state.ring.remove();
  states.delete(doc);
}

/** Put the ring back on its element (images and fonts settling move things). */
export function repositionThrob(doc: Document): void {
  const state = states.get(doc);
  if (state !== undefined) place(state);
}

export function currentThrobTarget(doc: Document): Element | null {
  return states.get(doc)?.target ?? null;
}

/** Start the throb around `target`; replaces any ring already in that document. */
export function throbElement(target: Element): void {
  const doc = target.ownerDocument;
  clearThrob(doc);
  injectThrobStyle(doc);
  const ring = doc.createElement("div");
  ring.className = THROB_RING_CLASS;
  ring.setAttribute("aria-hidden", "true");
  const state: RingState = { ring, target, timers: [] };
  place(state);
  doc.body.appendChild(ring);
  states.set(doc, state);
  state.timers.push(
    window.setTimeout(() => ring.classList.add("is-out"), THROB_ACTIVE_MS),
    window.setTimeout(() => {
      if (states.get(doc) === state) clearThrob(doc);
    }, THROB_ACTIVE_MS + FADE_MS),
  );
}
