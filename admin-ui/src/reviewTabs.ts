// The Review & publish drawer's three views (decisions/00220): "Changes" (the page in
// context with edits marked), "Before / After" (the plain page, two little tabs) and
// "List" (the stacked card view from diffView.ts, unchanged). Frames are the server's
// `/admin/review/<page>.html?side=` renders — same-origin, so the parent scrolls and
// pulses the changed elements (`[data-wx-change]`) directly.

import type { PublishDiffEntry, PublishPreview, ReviewSummary } from "./api";
import { renderDiffGroups } from "./diffView";
import { applyAnchor, captureAnchor, type ScrollAnchor } from "./reviewScrollSync";
import { injectThrobStyle, repositionThrob, throbElement } from "./reviewThrob";

export type ReviewTab = "changes" | "before-after" | "list";
export type ReviewSide = "before" | "after";

export const REVIEW_TAB_STORAGE_KEY = "wixy.review.tab";
const TAB_LABELS: Array<[ReviewTab, string]> = [
  ["changes", "Changes"],
  ["before-after", "Before / After"],
  ["list", "List"],
];

function isTab(value: string | null): value is ReviewTab {
  return value === "changes" || value === "before-after" || value === "list";
}

function readStoredTab(storage: Storage | null): ReviewTab {
  try {
    const stored = storage?.getItem(REVIEW_TAB_STORAGE_KEY) ?? null;
    return isTab(stored) ? stored : "changes";
  } catch {
    return "changes"; // storage can throw in locked-down contexts
  }
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(className: string, text: string, label?: string): HTMLButtonElement {
  const b = el("button", className, text);
  b.type = "button";
  if (label !== undefined) b.setAttribute("aria-label", label);
  return b;
}

export function reviewHasContext(review: ReviewSummary | undefined): review is ReviewSummary {
  return (
    review !== undefined &&
    (review.pages.length > 0 ||
      review.pagesAdded.length > 0 ||
      review.pagesDeleted.length > 0 ||
      review.themeChanged)
  );
}

export interface ReviewTabsHandle {
  element: HTMLElement;
  /** The tab now showing (tests + the drawer's own height rules). */
  tab(): ReviewTab;
  /** Full-screen state (always starts false; nothing is remembered). */
  maximized(): boolean;
}

export function mountReviewTabs(
  preview: PublishPreview,
  review: ReviewSummary,
  storage: Storage | null = typeof localStorage === "undefined" ? null : localStorage,
): ReviewTabsHandle {
  const root = el("div", "wx-review");
  let tab = readStoredTab(storage);
  let pageSlug: string | null = review.pages[0]?.slug ?? null;
  let side: ReviewSide = "after";
  let changeIndex = 0; // 0-based

  const tabBar = el("div", "wx-review-tabs");
  tabBar.setAttribute("role", "tablist");
  const tabButtons = new Map<ReviewTab, HTMLButtonElement>();
  for (const [id, label] of TAB_LABELS) {
    const b = button("wx-review-tab", label);
    b.setAttribute("role", "tab");
    b.dataset["tab"] = id;
    b.addEventListener("click", () => selectTab(id));
    tabButtons.set(id, b);
    tabBar.appendChild(b);
  }
  const chipRow = el("div", "wx-review-pages");
  const stage = el("div", "wx-review-stage");
  root.append(tabBar, chipRow, stage);

  function selectTab(next: ReviewTab): void {
    tab = next;
    try {
      storage?.setItem(REVIEW_TAB_STORAGE_KEY, next);
    } catch {
      // not persisted — the choice still applies for this drawer
    }
    render();
  }

  function renderChips(): void {
    chipRow.innerHTML = "";
    const show = tab !== "list" && review.pages.length > 1;
    chipRow.hidden = !show;
    if (!show) return;
    for (const page of review.pages) {
      const chip = button("wx-review-chip", page.title);
      chip.dataset["page"] = page.slug;
      chip.setAttribute("aria-pressed", String(page.slug === pageSlug));
      chip.classList.toggle("is-active", page.slug === pageSlug);
      const count = el("span", "wx-review-chip-count", String(page.count));
      chip.appendChild(count);
      chip.addEventListener("click", () => {
        pageSlug = page.slug;
        changeIndex = 0;
        render();
      });
      chipRow.appendChild(chip);
    }
  }

  function plainLines(extra: string[]): HTMLElement | null {
    const lines = [...extra];
    for (const p of review.pagesAdded) lines.push(`New page: ${p.title}. It will be added when you publish.`);
    for (const p of review.pagesDeleted) lines.push(`Page being deleted: ${p.title}.`);
    if (lines.length === 0) return null;
    const box = el("div", "wx-review-lines");
    for (const line of lines) box.appendChild(el("p", "wx-review-line", line));
    return box;
  }

  function frameFor(slug: string, which: "marked" | ReviewSide, hidden: boolean): HTMLIFrameElement {
    const frame = el("iframe", "wx-review-frame");
    frame.title = which === "marked" ? "Your changes on the page" : `The page: ${which}`;
    frame.dataset["side"] = which;
    frame.hidden = hidden;
    frame.src = `/admin/review/${encodeURIComponent(slug)}.html?side=${which}`;
    return frame;
  }

  function changeEls(frame: HTMLIFrameElement): HTMLElement[] {
    try {
      const doc = frame.contentDocument;
      return doc === null ? [] : Array.from(doc.querySelectorAll<HTMLElement>("[data-wx-change]"));
    } catch {
      return [];
    }
  }

  interface GoOptions {
    throb: boolean;
    smooth: boolean;
  }

  function goTo(frame: HTMLIFrameElement, index: number, opts: GoOptions): void {
    const target = changeEls(frame)[index];
    if (target === undefined) return;
    if (opts.throb) throbElement(target); // placed in page coordinates, so it rides the scroll
    target.scrollIntoView({ block: "center", behavior: opts.smooth ? "smooth" : "auto" });
  }

  // -- Full screen (decisions/00220): hides every bit of drawer chrome but the floating
  // controls. Pure CSS class toggles - the frames are never re-rendered, so tab, page,
  // change number and scroll all survive.
  let maximized = false;
  let stepBy: ((delta: number) => void) | null = null;

  function isTyping(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    return target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName);
  }

  function onKey(event: KeyboardEvent): void {
    if (!root.isConnected) {
      document.removeEventListener("keydown", onKey);
      return;
    }
    if (event.key === "Escape" && maximized) {
      setMaximized(false);
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey || isTyping(event.target)) return;
    if (stepBy === null) return;
    if (event.key === "ArrowRight" || event.key === "j" || event.key === "J") stepBy(1);
    else if (event.key === "ArrowLeft" || event.key === "k" || event.key === "K") stepBy(-1);
  }
  document.addEventListener("keydown", onKey);

  function setMaximized(next: boolean): void {
    maximized = next;
    root.classList.toggle("is-max", next);
    root.closest(".wx-drawer")?.classList.toggle("wx-review-max", next);
    for (const b of root.querySelectorAll<HTMLButtonElement>(".wx-review-max-btn")) paintMaxButton(b);
  }

  const chevron = (d: string): string =>
    '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" ' +
    'stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" ' +
    `focusable="false"><path d="${d}"/></svg>`;
  const CHEVRON_LEFT = chevron("M14.5 5.5 8 12l6.5 6.5");
  const CHEVRON_RIGHT = chevron("M9.5 5.5 16 12l-6.5 6.5");
  const SVG_OPEN =
    '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" ' +
    'stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" ' +
    'focusable="false"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>';
  const SVG_CLOSE =
    '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" ' +
    'stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" ' +
    'focusable="false"><path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/></svg>';

  function paintMaxButton(b: HTMLButtonElement): void {
    b.innerHTML = maximized ? SVG_CLOSE : SVG_OPEN;
    const label = maximized ? "Show menus" : "Full screen";
    b.setAttribute("aria-label", label);
    b.title = label;
    b.dataset["state"] = maximized ? "max" : "normal";
  }

  /** ONE round button, floating top-right under the site's own header: Full screen / Show menus. */
  function maxButton(): HTMLButtonElement {
    const b = button("wx-review-max-btn", "");
    paintMaxButton(b);
    b.addEventListener("click", () => setMaximized(!maximized));
    return b;
  }

  /** The floating "‹ 2 / 5 ›" pill; `getFrame` is whichever frame is visible. */
  function stepper(getFrame: () => HTMLIFrameElement | null): {
    element: HTMLElement;
    refresh: () => void;
  } {
    const group = el("div", "wx-review-stepper");
    group.setAttribute("role", "group");
    const prev = button("wx-review-step-prev", "", "Previous change");
    prev.innerHTML = CHEVRON_LEFT;
    const label = el("span", "wx-review-step-label");
    label.setAttribute("aria-live", "polite");
    const next = button("wx-review-step-next", "", "Next change");
    next.innerHTML = CHEVRON_RIGHT;
    group.append(prev, label, next);
    const total = (): number => {
      const frame = getFrame();
      return frame === null ? 0 : changeEls(frame).length;
    };
    const refresh = (): void => {
      const n = total();
      group.hidden = n === 0; // a page whose only change is a note: no stepper
      if (changeIndex >= n) changeIndex = 0;
      label.textContent = `${changeIndex + 1} / ${n}`;
      group.setAttribute("aria-label", `Change ${changeIndex + 1} of ${n}`);
    };
    const step = (delta: number): void => {
      const frame = getFrame();
      const n = total();
      if (frame === null || n === 0) return;
      changeIndex = (changeIndex + delta + n) % n;
      refresh();
      goTo(frame, changeIndex, { throb: true, smooth: true });
    };
    prev.addEventListener("click", () => step(-1));
    next.addEventListener("click", () => step(1));
    stepBy = step;
    group.hidden = true;
    return { element: group, refresh };
  }

  const loadedFrames = new WeakSet<HTMLIFrameElement>();
  const pendingAnchors = new WeakMap<HTMLIFrameElement, ScrollAnchor>();

  function onFrameReady(frame: HTMLIFrameElement, refresh: () => void): void {
    frame.addEventListener("load", () => {
      loadedFrames.add(frame);
      const doc = frame.contentDocument;
      if (doc !== null) injectThrobStyle(doc);
      if (frame.hidden) return; // the other side: synced when switched to
      refresh();
      const pending = pendingAnchors.get(frame);
      if (pending !== undefined && doc !== null) {
        pendingAnchors.delete(frame);
        applyAnchor(doc, pending); // the switch happened before this side finished loading
      } else {
        goTo(frame, changeIndex, { throb: true, smooth: false }); // first open: show change 1
      }
      // images/fonts settle after load and move things - land again, ring included
      setTimeout(() => {
        if (pending === undefined) goTo(frame, changeIndex, { throb: false, smooth: false });
        else if (doc !== null) applyAnchor(doc, pending);
        if (doc !== null) repositionThrob(doc);
      }, 500);
    });
  }

  function renderChanges(): void {
    const theme = review.themeChanged ? ["Colour and font changes: see Before / After."] : [];
    const page = review.pages.find((p) => p.slug === pageSlug) ?? null;
    const notes = page !== null && page.notes > 0
      ? [`${page.notes} ${page.notes === 1 ? "change is a note" : "changes are notes"} for you. See List.`]
      : [];
    const lines = plainLines([...notes, ...theme]);
    if (lines !== null) stage.appendChild(lines);
    if (page === null) return;
    const holder = el("div", "wx-review-frame-holder");
    const frame = frameFor(page.slug, "marked", false);
    const step = stepper(() => frame);
    onFrameReady(frame, step.refresh);
    const dock = el("div", "wx-review-dock");
    dock.appendChild(step.element);
    holder.append(frame, maxButton(), dock);
    stage.append(holder);
  }

  function renderBeforeAfter(): void {
    const lines = plainLines([]);
    if (lines !== null) stage.appendChild(lines);
    const slug = pageSlug ?? review.anyPage;
    if (slug === null) return;
    const holder = el("div", "wx-review-frame-holder");
    const frames: Record<ReviewSide, HTMLIFrameElement> = {
      before: frameFor(slug, "before", side !== "before"),
      after: frameFor(slug, "after", side !== "after"),
    };
    const current = (): HTMLIFrameElement => frames[side];
    const step = stepper(current);
    onFrameReady(frames.before, step.refresh);
    onFrameReady(frames.after, step.refresh);
    holder.append(frames.before, frames.after, maxButton());

    const seg = el("div", "wx-review-sides");
    seg.setAttribute("role", "tablist");
    const sideButtons = new Map<ReviewSide, HTMLButtonElement>();
    const paintSides = (): void => {
      for (const [key, btn] of sideButtons) {
        btn.classList.toggle("is-active", key === side);
        btn.setAttribute("aria-selected", String(key === side));
      }
    };
    for (const which of ["before", "after"] as const) {
      const b = button("wx-review-side", which === "before" ? "Before" : "After");
      b.dataset["side"] = which;
      b.setAttribute("role", "tab");
      b.addEventListener("click", () => {
        if (side === which) return;
        const from = frames[side];
        const to = frames[which];
        const fromDoc = from.contentDocument;
        // Read the place we are leaving BEFORE hiding it, apply to the other side in the
        // same task (no paint in between, so no visible jump).
        const anchor = fromDoc !== null && loadedFrames.has(from) ? captureAnchor(fromDoc) : null;
        side = which;
        from.hidden = true;
        to.hidden = false;
        paintSides();
        step.refresh();
        const toDoc = to.contentDocument;
        if (anchor !== null) {
          if (toDoc !== null && loadedFrames.has(to)) {
            applyAnchor(toDoc, anchor);
            repositionThrob(toDoc);
            setTimeout(() => {
              applyAnchor(toDoc, anchor);
              repositionThrob(toDoc);
            }, 400);
          } else pendingAnchors.set(to, anchor);
        }
      });
      sideButtons.set(which, b);
      seg.appendChild(b);
    }
    paintSides();
    const dock = el("div", "wx-review-dock");
    dock.append(seg, step.element);
    holder.appendChild(dock);
    stage.append(holder);
  }

  function renderList(): void {
    const wrap = el("div", "wx-review-list");
    wrap.appendChild(
      renderDiffGroups(preview.changes as Record<string, PublishDiffEntry[]>, {
        emptyText: "No content edits to review.",
        titles: preview.titles,
      }),
    );
    stage.appendChild(wrap);
  }

  function render(): void {
    stage.innerHTML = "";
    stepBy = null;
    if (maximized) setMaximized(false);
    for (const [id, b] of tabButtons) {
      b.classList.toggle("is-active", id === tab);
      b.setAttribute("aria-selected", String(id === tab));
    }
    root.dataset["tab"] = tab;
    renderChips();
    if (tab === "changes") renderChanges();
    else if (tab === "before-after") renderBeforeAfter();
    else renderList();
  }

  render();
  return { element: root, tab: () => tab, maximized: () => maximized };
}
