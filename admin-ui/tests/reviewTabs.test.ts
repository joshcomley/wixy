// The review drawer's three views (decisions/00220): tab control + persistence, page
// chooser chips, plain-line cases, the change stepper and the Before/After pills.

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PublishPreview, ReviewSummary } from "../src/api";
import { THROB_RING_CLASS } from "../src/reviewThrob";
import { mountReviewTabs, REVIEW_TAB_STORAGE_KEY, reviewHasContext } from "../src/reviewTabs";

function memoryStorage(initial: Record<string, string> = {}): Storage {
  const data = new Map(Object.entries(initial));
  return {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (k) => data.get(k) ?? null,
    key: (i) => [...data.keys()][i] ?? null,
    removeItem: (k) => void data.delete(k),
    setItem: (k, v) => void data.set(k, v),
  };
}

const PREVIEW: PublishPreview = {
  changes: { index: [{ key: "hero.title", kind: "text", old: "A", new: "B", label: "Main heading" }] },
  titles: { index: "Home" },
  mediaChanges: { replaced: [], deleted: [] },
  opCount: 1,
  validate: { ok: true, errors: [] },
};

function review(over: Partial<ReviewSummary> = {}): ReviewSummary {
  return {
    pages: [{ slug: "index", title: "Home", count: 2, notes: 0 }],
    pagesAdded: [],
    pagesDeleted: [],
    themeChanged: false,
    anyPage: "index",
    ...over,
  };
}

const text = (e: Element | null | undefined): string => e?.textContent?.trim() ?? "";

/** Gives a frame a fake same-origin document with `n` changed elements, then fires load. */
function loadFrame(frame: HTMLIFrameElement, n: number): HTMLElement[] {
  const doc = document.implementation.createHTMLDocument("x");
  const els: HTMLElement[] = [];
  for (let i = 0; i < n; i += 1) {
    const e = doc.createElement("p");
    e.setAttribute("data-wx-change", String(i + 1));
    e.scrollIntoView = vi.fn();
    doc.body.appendChild(e);
    els.push(e);
  }
  Object.defineProperty(frame, "contentDocument", { value: doc, configurable: true });
  frame.dispatchEvent(new Event("load"));
  return els;
}

describe("reviewHasContext", () => {
  it("is false with nothing to show in context", () => {
    expect(reviewHasContext(undefined)).toBe(false);
    expect(reviewHasContext(review({ pages: [] }))).toBe(false);
    expect(reviewHasContext(review())).toBe(true);
    expect(reviewHasContext(review({ pages: [], themeChanged: true }))).toBe(true);
  });
});

describe("tab control", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  it("defaults to Changes and lists the three tabs in order", () => {
    const { element, tab } = mountReviewTabs(PREVIEW, review(), memoryStorage());
    expect([...element.querySelectorAll(".wx-review-tab")].map((b) => text(b))).toEqual([
      "Changes",
      "Before / After",
      "List",
    ]);
    expect(tab()).toBe("changes");
    expect(element.querySelector(".wx-review-tab.is-active")?.textContent).toBe("Changes");
    expect(element.querySelector("iframe")?.getAttribute("src")).toBe(
      "/admin/review/index.html?side=marked",
    );
  });

  it("remembers the last choice in localStorage", () => {
    const storage = memoryStorage();
    const first = mountReviewTabs(PREVIEW, review(), storage);
    first.element.querySelector<HTMLButtonElement>('[data-tab="list"]')!.click();
    expect(storage.getItem(REVIEW_TAB_STORAGE_KEY)).toBe("list");
    const second = mountReviewTabs(PREVIEW, review(), storage);
    expect(second.tab()).toBe("list");
    expect(second.element.querySelector(".wx-diff-groups")).not.toBeNull();
    expect(second.element.querySelector("iframe")).toBeNull();
  });

  it("ignores a junk stored value", () => {
    const { tab } = mountReviewTabs(PREVIEW, review(), memoryStorage({ [REVIEW_TAB_STORAGE_KEY]: "x" }));
    expect(tab()).toBe("changes");
  });
});

describe("page chooser", () => {
  const two = review({
    pages: [
      { slug: "about", title: "About", count: 2, notes: 0 },
      { slug: "skin-boosters", title: "Skin Boosters", count: 3, notes: 1 },
    ],
  });

  it("is hidden for one page, shown with counts for several", () => {
    const single = mountReviewTabs(PREVIEW, review(), memoryStorage());
    expect(single.element.querySelector<HTMLElement>(".wx-review-pages")?.hidden).toBe(true);
    const many = mountReviewTabs(PREVIEW, two, memoryStorage());
    const chips = [...many.element.querySelectorAll(".wx-review-chip")];
    expect(chips.map((c) => text(c))).toEqual(["About2", "Skin Boosters3"]);
    expect(chips[0]?.classList.contains("is-active")).toBe(true);
  });

  it("picking a chip loads that page's frame; the List tab hides the chips", () => {
    const { element } = mountReviewTabs(PREVIEW, two, memoryStorage());
    element.querySelectorAll<HTMLButtonElement>(".wx-review-chip")[1]!.click();
    expect(element.querySelector("iframe")?.getAttribute("src")).toBe(
      "/admin/review/skin-boosters.html?side=marked",
    );
    element.querySelector<HTMLButtonElement>('[data-tab="list"]')!.click();
    expect(element.querySelector<HTMLElement>(".wx-review-pages")?.hidden).toBe(true);
  });

  it("says plainly when a page's changes include notes for her", () => {
    const { element } = mountReviewTabs(PREVIEW, two, memoryStorage());
    element.querySelectorAll<HTMLButtonElement>(".wx-review-chip")[1]!.click();
    expect(text(element.querySelector(".wx-review-lines"))).toContain("1 change is a note for you");
  });
});

describe("plain-line cases", () => {
  it("theme-only: Changes shows a one-line note and no frame; Before / After shows a frame", () => {
    const r = review({ pages: [], themeChanged: true });
    const { element } = mountReviewTabs(PREVIEW, r, memoryStorage());
    expect(text(element.querySelector(".wx-review-line"))).toBe(
      "Colour and font changes: see Before / After.",
    );
    expect(element.querySelector("iframe")).toBeNull();
    element.querySelector<HTMLButtonElement>('[data-tab="before-after"]')!.click();
    expect(element.querySelectorAll("iframe")).toHaveLength(2);
    expect(element.querySelector("iframe")?.getAttribute("src")).toBe(
      "/admin/review/index.html?side=before",
    );
  });

  it("added and deleted pages are plain lines, not frames", () => {
    const r = review({
      pages: [],
      pagesAdded: [{ slug: "new", title: "New Page" }],
      pagesDeleted: [{ slug: "old", title: "Old Page" }],
    });
    const { element } = mountReviewTabs(PREVIEW, r, memoryStorage());
    const lines = [...element.querySelectorAll(".wx-review-line")].map((l) => text(l));
    expect(lines).toEqual([
      "New page: New Page. It will be added when you publish.",
      "Page being deleted: Old Page.",
    ]);
    expect(element.querySelector("iframe")).toBeNull();
  });
});

describe("change stepper", () => {
  it("shows '1 / N', steps with wrap-around, scrolls (smooth) and throbs the ring", () => {
    const { element } = mountReviewTabs(PREVIEW, review(), memoryStorage());
    const frame = element.querySelector("iframe")!;
    const els = loadFrame(frame, 3);
    const stepper = element.querySelector<HTMLElement>(".wx-review-stepper")!;
    expect(stepper.hidden).toBe(false);
    expect(text(element.querySelector(".wx-review-step-label"))).toBe("1 / 3");
    expect(els[0]!.scrollIntoView).toHaveBeenCalled(); // auto-scroll to change 1
    expect(els[0]!.ownerDocument.querySelector(`.${THROB_RING_CLASS}`)).not.toBeNull(); // and throb it

    element.querySelector<HTMLButtonElement>(".wx-review-step-next")!.click();
    expect(text(element.querySelector(".wx-review-step-label"))).toBe("2 / 3");
    expect(els[1]!.scrollIntoView).toHaveBeenCalled();
    expect(els[1]!.scrollIntoView).toHaveBeenLastCalledWith({ block: "center", behavior: "smooth" });
    const ring = els[1]!.ownerDocument.querySelectorAll(`.${THROB_RING_CLASS}`);
    expect(ring).toHaveLength(1); // one ring at a time, on the current change

    element.querySelector<HTMLButtonElement>(".wx-review-step-prev")!.click();
    element.querySelector<HTMLButtonElement>(".wx-review-step-prev")!.click();
    expect(text(element.querySelector(".wx-review-step-label"))).toBe("3 / 3");
  });

  it("is hidden when the frame has no changes", () => {
    const { element } = mountReviewTabs(PREVIEW, review(), memoryStorage());
    loadFrame(element.querySelector("iframe")!, 0);
    expect(element.querySelector<HTMLElement>(".wx-review-stepper")?.hidden).toBe(true);
  });
});

describe("keyboard and floating layout", () => {
  it("steps with the arrow keys and J / K, but not while typing", () => {
    document.body.innerHTML = "";
    const { element } = mountReviewTabs(PREVIEW, review(), memoryStorage());
    document.body.appendChild(element);
    loadFrame(element.querySelector("iframe")!, 3);
    const label = (): string => text(element.querySelector(".wx-review-step-label"));
    const press = (key: string, target: EventTarget = document): void => {
      target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    };
    press("ArrowRight");
    expect(label()).toBe("2 / 3");
    press("j");
    expect(label()).toBe("3 / 3");
    press("ArrowLeft");
    press("k");
    expect(label()).toBe("1 / 3");
    const box = document.createElement("textarea");
    document.body.appendChild(box);
    press("ArrowRight", box);
    expect(label()).toBe("1 / 3");
  });

  it("puts the pills and the stepper in one dock, the full-screen button outside it", () => {
    const storage = memoryStorage({ [REVIEW_TAB_STORAGE_KEY]: "before-after" });
    const { element } = mountReviewTabs(PREVIEW, review(), storage);
    const dock = element.querySelector(".wx-review-dock")!;
    expect(dock.querySelector(".wx-review-sides")).not.toBeNull();
    expect(dock.querySelector(".wx-review-stepper")).not.toBeNull();
    expect(dock.querySelector(".wx-review-max-btn")).toBeNull();
    expect(element.querySelector(".wx-review-max-btn")).not.toBeNull();
    expect(element.querySelector(".wx-review-stepper")?.parentElement?.className).toBe("wx-review-dock");
  });

  it("has no stepper row any more: the stepper is the floating pill only", () => {
    const { element } = mountReviewTabs(PREVIEW, review(), memoryStorage());
    expect(element.querySelectorAll(".wx-review-stepper")).toHaveLength(1);
    expect(element.querySelector(".wx-review-stage > .wx-review-stepper")).toBeNull();
  });
});

describe("Before / After", () => {
  it("defaults to After; the pills swap which frame shows", () => {
    const storage = memoryStorage({ [REVIEW_TAB_STORAGE_KEY]: "before-after" });
    const { element } = mountReviewTabs(PREVIEW, review(), storage);
    const frames = element.querySelectorAll<HTMLIFrameElement>("iframe");
    const before = [...frames].find((f) => f.dataset["side"] === "before")!;
    const after = [...frames].find((f) => f.dataset["side"] === "after")!;
    expect(after.hidden).toBe(false);
    expect(before.hidden).toBe(true);
    expect([...element.querySelectorAll(".wx-review-side")].map((b) => text(b))).toEqual([
      "Before",
      "After",
    ]);
    expect(element.querySelector(".wx-review-side.is-active")?.textContent).toBe("After");

    element.querySelector<HTMLButtonElement>('.wx-review-side[data-side="before"]')!.click();
    expect(before.hidden).toBe(false);
    expect(after.hidden).toBe(true);
    expect(element.querySelector(".wx-review-side.is-active")?.textContent).toBe("Before");
  });

  it("switching syncs the scroll position to the other frame (and applies on load if not yet loaded)", () => {
    const storage = memoryStorage({ [REVIEW_TAB_STORAGE_KEY]: "before-after" });
    const { element } = mountReviewTabs(PREVIEW, review(), storage);
    const frames = [...element.querySelectorAll<HTMLIFrameElement>("iframe")];
    const before = frames.find((f) => f.dataset["side"] === "before")!;
    const after = frames.find((f) => f.dataset["side"] === "after")!;
    const keyed = (frame: HTMLIFrameElement, top: number): HTMLElement => {
      const doc = document.implementation.createHTMLDocument("x");
      const p = doc.createElement("p");
      p.setAttribute("data-wx", "intro.body");
      p.getBoundingClientRect = () => ({ top, bottom: top + 100, height: 100, width: 300 }) as DOMRect;
      doc.body.appendChild(p);
      const scrollEl = doc.documentElement;
      Object.defineProperty(doc, "scrollingElement", { value: scrollEl, configurable: true });
      scrollEl.scrollTop = 0;
      Object.defineProperty(frame, "contentDocument", { value: doc, configurable: true });
      frame.dispatchEvent(new Event("load"));
      return p;
    };
    const afterP = keyed(after, 30); // 30px below the top in After
    afterP.ownerDocument.documentElement.scrollTop = 500;
    // Before not loaded yet: the switch is remembered ...
    element.querySelector<HTMLButtonElement>('.wx-review-side[data-side="before"]')!.click();
    expect(before.hidden).toBe(false);
    // ... and lands when Before finishes loading: element top 400 absolute -> scroll 370
    const doc = document.implementation.createHTMLDocument("y");
    const bp = doc.createElement("p");
    bp.setAttribute("data-wx", "intro.body");
    bp.getBoundingClientRect = () => ({ top: 400 - doc.documentElement.scrollTop, bottom: 500, height: 100, width: 300 }) as DOMRect;
    doc.body.appendChild(bp);
    Object.defineProperty(doc, "scrollingElement", { value: doc.documentElement, configurable: true });
    Object.defineProperty(before, "contentDocument", { value: doc, configurable: true });
    before.dispatchEvent(new Event("load"));
    expect(doc.documentElement.scrollTop).toBe(370);
  });
});

describe("full screen", () => {
  const drawer = (): { drawer: HTMLElement; mount: (s?: Storage) => ReturnType<typeof mountReviewTabs> } => {
    const d = document.createElement("div");
    d.className = "wx-drawer";
    document.body.appendChild(d);
    return {
      drawer: d,
      mount: (storage = memoryStorage()) => {
        const handle = mountReviewTabs(PREVIEW, review(), storage);
        d.appendChild(handle.element);
        return handle;
      },
    };
  };

  it("starts normal, with one Full screen button", () => {
    const { mount } = drawer();
    const h = mount();
    expect(h.maximized()).toBe(false);
    expect(h.element.querySelector(".wx-review-max-btn")?.getAttribute("aria-label")).toBe("Full screen");
    expect(h.element.querySelector(".wx-review-restore")).toBeNull();
    const btn = h.element.querySelector(".wx-review-max-btn")!;
    expect(btn.querySelector("svg")).not.toBeNull(); // a drawn icon, never a text glyph
    expect(text(btn)).toBe("");
  });

  it("maximizes via the drawer class and restores with the floating button", () => {
    const { drawer: d, mount } = drawer();
    const h = mount();
    h.element.querySelector<HTMLButtonElement>(".wx-review-max-btn")!.click();
    expect(h.maximized()).toBe(true);
    expect(d.classList.contains("wx-review-max")).toBe(true);
    const restore = h.element.querySelector<HTMLButtonElement>(".wx-review-max-btn")!;
    expect(restore.getAttribute("aria-label")).toBe("Show menus");
    expect(restore.dataset["state"]).toBe("max");
    restore.click();
    expect(h.maximized()).toBe(false);
    expect(d.classList.contains("wx-review-max")).toBe(false);
    expect(restore.getAttribute("aria-label")).toBe("Full screen");
  });

  it("Escape restores; and only while maximized", () => {
    const { drawer: d, mount } = drawer();
    const h = mount();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(h.maximized()).toBe(false);
    h.element.querySelector<HTMLButtonElement>(".wx-review-max-btn")!.click();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(h.maximized()).toBe(false);
    expect(d.classList.contains("wx-review-max")).toBe(false);
  });

  it("keeps tab, page, change number and the very same frame across maximize/restore", () => {
    const { mount } = drawer();
    const two = review({
      pages: [
        { slug: "about", title: "About", count: 2, notes: 0 },
        { slug: "skin-boosters", title: "Skin Boosters", count: 3, notes: 0 },
      ],
    });
    const d2 = document.createElement("div");
    d2.className = "wx-drawer";
    document.body.appendChild(d2);
    const h = mountReviewTabs(PREVIEW, two, memoryStorage());
    d2.appendChild(h.element);
    h.element.querySelectorAll<HTMLButtonElement>(".wx-review-chip")[1]!.click();
    const frame = h.element.querySelector("iframe")!;
    const els = loadFrame(frame, 3);
    h.element.querySelector<HTMLButtonElement>(".wx-review-step-next")!.click();
    const label = (): string => text(h.element.querySelector(".wx-review-step-label"));
    expect(label()).toBe("2 / 3");

    h.element.querySelector<HTMLButtonElement>(".wx-review-max-btn")!.click();
    h.element.querySelector<HTMLButtonElement>(".wx-review-max-btn")!.click();

    expect(h.element.querySelector("iframe")).toBe(frame); // not reloaded: scroll survives
    expect(frame.getAttribute("src")).toBe("/admin/review/skin-boosters.html?side=marked");
    expect(label()).toBe("2 / 3");
    expect(h.tab()).toBe("changes");
    expect(els[1]!.ownerDocument.querySelector(`.${THROB_RING_CLASS}`)).not.toBeNull();
  });

  it("Before / After keeps its pills in the tree while maximized and the side survives", () => {
    const { mount } = drawer();
    const h = mount(memoryStorage({ [REVIEW_TAB_STORAGE_KEY]: "before-after" }));
    h.element.querySelector<HTMLButtonElement>('.wx-review-side[data-side="before"]')!.click();
    h.element.querySelector<HTMLButtonElement>(".wx-review-max-btn")!.click();
    expect(h.element.querySelectorAll(".wx-review-side")).toHaveLength(2);
    h.element.querySelector<HTMLButtonElement>(".wx-review-max-btn")!.click();
    expect(h.element.querySelector(".wx-review-side.is-active")?.textContent).toBe("Before");
  });

  it("is never remembered: a new mount starts normal", () => {
    const storage = memoryStorage();
    const { mount } = drawer();
    mount(storage).element.querySelector<HTMLButtonElement>(".wx-review-max-btn")!.click();
    expect(mount(storage).maximized()).toBe(false);
    expect([...Array(storage.length).keys()].map((i) => storage.key(i))).toEqual([]);
  });
});
