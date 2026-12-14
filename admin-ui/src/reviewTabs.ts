// The Review & publish drawer's three views (decisions/00220): "Changes" (the page in
// context with edits marked), "Before / After" (the plain page, two little tabs) and
// "List" (the stacked card view from diffView.ts, unchanged). Frames are the server's
// `/admin/review/<page>.html?side=` renders — same-origin, so the parent scrolls and
// pulses the changed elements (`[data-wx-change]`) directly.

import type { PublishDiffEntry, PublishPreview, ReviewSummary } from "./api";
import { renderDiffGroups } from "./diffView";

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

  function goTo(frame: HTMLIFrameElement, index: number, pulse: boolean): void {
    const els = changeEls(frame);
    const target = els[index];
    if (target === undefined) return;
    target.scrollIntoView({ block: "center" });
    if (pulse) {
      target.classList.remove("wx-pulse");
      void target.offsetWidth; // restart the animation
      target.classList.add("wx-pulse");
      setTimeout(() => target.classList.remove("wx-pulse"), 2000);
    }
  }

  // -- Full screen (decisions/00220): hides every bit of drawer chrome but one floating
  // restore button (and the Before | After pills). Pure CSS class toggles — the frames
  // are never re-rendered, so tab, page, change number and scroll all survive.
  let maximized = false;

  function onMaxKey(event: KeyboardEvent): void {
    if (!root.isConnected) {
      document.removeEventListener("keydown", onMaxKey);
      return;
    }
    if (event.key === "Escape" && maximized) setMaximized(false);
  }

  function setMaximized(next: boolean): void {
    maximized = next;
    root.classList.toggle("is-max", next);
    root.closest(".wx-drawer")?.classList.toggle("wx-review-max", next);
    document.removeEventListener("keydown", onMaxKey);
    if (next) document.addEventListener("keydown", onMaxKey);
    for (const b of root.querySelectorAll<HTMLElement>(".wx-review-restore")) b.hidden = !next;
  }

  function restoreButton(): HTMLButtonElement {
    const b = button("wx-review-restore", "", "Show menus");
    b.title = "Show menus";
    // Four corner arrows pointing inward: the usual "exit full screen" glyph.
    b.innerHTML =
      '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" ' +
      'stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/></svg>';
    b.hidden = !maximized;
    b.addEventListener("click", () => setMaximized(false));
    return b;
  }

  /** The compact "‹ Change 1 of 3 ›" pill; `getFrame` is whichever frame is visible. */
  function stepper(getFrame: () => HTMLIFrameElement | null): {
    element: HTMLElement;
    refresh: () => void;
  } {
    const bar = el("div", "wx-review-stepper"); // its own slim row, never over the page
    const group = el("span", "wx-review-step-group");
    const prev = button("wx-review-step-prev", "‹", "Previous change");
    const label = el("span", "wx-review-step-label");
    label.setAttribute("aria-live", "polite");
    const next = button("wx-review-step-next", "›", "Next change");
    group.append(prev, label, next);
    const maxButton = button("wx-review-max-btn", "\u2922", "Full screen");
    maxButton.title = "Full screen";
    maxButton.addEventListener("click", () => setMaximized(true));
    bar.append(group, maxButton);
    const refresh = (): void => {
      const frame = getFrame();
      const total = frame === null ? 0 : changeEls(frame).length;
      group.hidden = total === 0;
      if (changeIndex >= total) changeIndex = 0;
      label.textContent = `Change ${changeIndex + 1} of ${total}`;
    };
    const step = (delta: number): void => {
      const frame = getFrame();
      const total = frame === null ? 0 : changeEls(frame).length;
      if (frame === null || total === 0) return;
      changeIndex = (changeIndex + delta + total) % total;
      refresh();
      goTo(frame, changeIndex, true);
    };
    prev.addEventListener("click", () => step(-1));
    next.addEventListener("click", () => step(1));
    group.hidden = true;
    return { element: bar, refresh };
  }

  function onFrameReady(frame: HTMLIFrameElement, refresh: () => void): void {
    const ready = (): void => {
      if (frame.hidden) return; // the other side: refreshed when switched to
      refresh();
      goTo(frame, changeIndex, true);
      // images/fonts settle after load and move things — land again
      setTimeout(() => goTo(frame, changeIndex, false), 500);
    };
    frame.addEventListener("load", ready);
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
    holder.append(frame, restoreButton());
    stage.append(step.element, holder);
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
    // The frame not showing loads silently; when it is switched to it lands on the same change.
    holder.append(frames.before, frames.after, restoreButton());

    const seg = el("div", "wx-review-sides");
    seg.setAttribute("role", "tablist");
    const sideButtons = new Map<ReviewSide, HTMLButtonElement>();
    for (const which of ["before", "after"] as const) {
      const b = button("wx-review-side", which === "before" ? "Before" : "After");
      b.dataset["side"] = which;
      b.setAttribute("role", "tab");
      b.addEventListener("click", () => {
        if (side === which) return;
        side = which;
        frames.before.hidden = side !== "before";
        frames.after.hidden = side !== "after";
        for (const [key, btn] of sideButtons) {
          btn.classList.toggle("is-active", key === side);
          btn.setAttribute("aria-selected", String(key === side));
        }
        step.refresh();
        goTo(current(), changeIndex, false);
      });
      sideButtons.set(which, b);
      seg.appendChild(b);
    }
    for (const [key, btn] of sideButtons) {
      btn.classList.toggle("is-active", key === side);
      btn.setAttribute("aria-selected", String(key === side));
    }
    holder.appendChild(seg);
    stage.append(step.element, holder);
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
