import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initOverlay } from "../src/overlay";
import type { OverlayToShellMessage, PageBindings } from "../src/protocol";
import { installFakeVisualViewport, uninstallFakeVisualViewport } from "./fakeVisualViewport";

interface FakeWindow {
  location: { origin: string; href: string };
  parent: { postMessage: (message: unknown, origin: string) => void };
  addEventListener: (type: string, listener: (event: Event) => void) => void;
  removeEventListener: (type: string, listener: (event: Event) => void) => void;
}

interface Harness {
  win: Window;
  fake: FakeWindow;
  sent: OverlayToShellMessage[];
  dispatchShellMessage: (data: unknown) => void;
  teardown: () => void;
}

function createHarness(): Omit<Harness, "teardown"> & { start: () => () => void } {
  const listeners = new Map<string, Set<(event: Event) => void>>();
  const sent: OverlayToShellMessage[] = [];
  const fake: FakeWindow = {
    location: { origin: "https://wixy.test", href: "https://wixy.test/admin/preview/index.html" },
    parent: {
      postMessage: (message) => {
        sent.push(message as OverlayToShellMessage);
      },
    },
    addEventListener: (type, listener) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)?.add(listener);
    },
    removeEventListener: (type, listener) => {
      listeners.get(type)?.delete(listener);
    },
  };
  const win = fake as unknown as Window;
  const dispatchShellMessage = (data: unknown): void => {
    const event = { origin: "https://wixy.test", data } as MessageEvent;
    listeners.get("message")?.forEach((l) => l(event));
  };
  return { win, fake, sent, dispatchShellMessage, start: () => initOverlay(win) };
}

/** Starts the overlay against the fake window and immediately delivers `init`. */
function initFor(page: string, bindings: PageBindings, draftRev = 0): Harness {
  const harness = createHarness();
  const teardown = harness.start();
  harness.dispatchShellMessage({ wx: 1, type: "init", page, bindings, draftRev });
  return {
    win: harness.win,
    fake: harness.fake,
    sent: harness.sent,
    dispatchShellMessage: harness.dispatchShellMessage,
    teardown,
  };
}

describe("initOverlay", () => {
  let root: HTMLElement;

  beforeEach(() => {
    root = document.createElement("div");
    document.body.appendChild(root);
  });

  afterEach(() => {
    uninstallFakeVisualViewport();
    root.remove();
    document.body.innerHTML = "";
    document.head.querySelectorAll('meta[name="viewport"]').forEach((m) => m.remove());
    // Tests that stub scroll offsets (document-anchored chrome) reset them here.
    Object.defineProperty(window, "scrollX", { value: 0, configurable: true, writable: true });
    Object.defineProperty(window, "scrollY", { value: 0, configurable: true, writable: true });
  });

  it("sends ready to the shell immediately on startup", () => {
    const harness = createHarness();
    const teardown = harness.start();
    expect(harness.sent).toEqual([{ wx: 1, type: "ready" }]);
    teardown();
  });

  describe("hover chrome", () => {
    it("adds an outline class and a chip on hover of a bound element", () => {
      root.innerHTML = `<h1 data-wx="hero.title">Title</h1>`;
      const h1 = root.querySelector("h1") as HTMLElement;
      const { teardown } = initFor("index", { page: "index", fields: [] });

      h1.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));

      expect(h1.classList.contains("wx-hover-outline")).toBe(true);
      expect(document.querySelector(".wx-hover-chip")?.textContent).toBe("Text");
      teardown();
    });

    it("does not add hover chrome for @nav (computed, not generically editable)", () => {
      root.innerHTML = `<ul data-wx-list="@nav"><li data-wx-list-item></li></ul>`;
      const ul = root.querySelector("ul") as HTMLElement;
      const { teardown } = initFor("index", { page: "index", fields: [] });

      ul.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));

      expect(ul.classList.contains("wx-hover-outline")).toBe(false);
      expect(document.querySelector(".wx-hover-chip")).toBeNull();
      teardown();
    });

    it("anchors the chip in DOCUMENT coordinates so it scrolls with its element (decisions/00086)", () => {
      root.innerHTML = `<h1 data-wx="hero.title">Title</h1>`;
      const h1 = root.querySelector("h1") as HTMLElement;
      // jsdom has no layout: stub the anchor's rect and the scroll offsets —
      // the chip's whole job is to bake the CURRENT scroll into its coords so a
      // LATER scroll moves it together with the element.
      vi.spyOn(h1, "getBoundingClientRect").mockReturnValue({
        left: 40, top: 200, bottom: 260, right: 300, width: 260, height: 60, x: 40, y: 200,
        toJSON: () => ({}),
      } as DOMRect);
      Object.defineProperty(window, "scrollX", { value: 7, configurable: true, writable: true });
      Object.defineProperty(window, "scrollY", { value: 500, configurable: true, writable: true });
      const { teardown } = initFor("index", { page: "index", fields: [] });

      h1.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));

      const chip = document.querySelector(".wx-hover-chip") as HTMLElement;
      expect(chip.style.position).toBe("absolute");
      expect(chip.style.left).toBe("47px"); // rect.left 40 + scrollX 7
      expect(chip.style.top).toBe("764px"); // rect.bottom 260 + 4 + scrollY 500
      teardown();
    });
  });

  describe("text editing", () => {
    it("clicking a text binding opens the composer; committing applies the DOM and emits an op", () => {
      root.innerHTML = `<h1 data-wx="hero.title">Original</h1>`;
      const h1 = root.querySelector("h1") as HTMLElement;
      const { sent, teardown } = initFor("index", { page: "index", fields: [] });

      h1.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      const input = document.querySelector(".wx-composer-input") as HTMLTextAreaElement;
      expect(input).not.toBeNull();
      input.value = "Edited";
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }));

      expect(h1.innerHTML).toBe("Edited");
      expect(sent.at(-1)).toEqual({
        wx: 1,
        type: "op",
        file: "index",
        path: "hero.title",
        value: "Edited",
      });
      teardown();
    });

    it("emits an op targeting _global for an @-prefixed key", () => {
      root.innerHTML = `<div data-wx="@brand.line1">Cottage</div>`;
      const el = root.querySelector("div") as HTMLElement;
      const { sent, teardown } = initFor("index", { page: "index", fields: [] });

      el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      const input = document.querySelector(".wx-composer-input") as HTMLTextAreaElement;
      input.value = "New Brand";
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }));

      expect(sent.at(-1)).toEqual({
        wx: 1,
        type: "op",
        file: "_global",
        path: "brand.line1",
        value: "New Brand",
      });
      teardown();
    });

    it("typing in the composer live-previews rendered markdown without emitting an op", () => {
      root.innerHTML = `<p data-wx="body">Original</p>`;
      const p = root.querySelector("p") as HTMLElement;
      const { sent, teardown } = initFor("index", { page: "index", fields: [] });

      p.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      const input = document.querySelector(".wx-composer-input") as HTMLTextAreaElement;
      input.value = "A **bold** preview";
      input.dispatchEvent(new Event("input", { bubbles: true }));

      // rendered into the page immediately, but nothing committed yet
      expect(p.innerHTML).toBe("A <strong>bold</strong> preview");
      expect(sent.filter((m) => m.type === "op")).toHaveLength(0);
      teardown();
    });

    it("the composer seed demotes rendered allowlist html back to markdown source", () => {
      root.innerHTML = `<p data-wx="body"><strong>Easy, free parking</strong> right<br>outside</p>`;
      const p = root.querySelector("p") as HTMLElement;
      const { teardown } = initFor("index", { page: "index", fields: [] });

      p.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      const input = document.querySelector(".wx-composer-input") as HTMLTextAreaElement;
      expect(input.value).toBe("**Easy, free parking** right\noutside");
      teardown();
    });

    it("committing stores markdown SOURCE while the page shows the rendered form", () => {
      root.innerHTML = `<p data-wx="body">Original</p>`;
      const p = root.querySelector("p") as HTMLElement;
      const { sent, teardown } = initFor("index", { page: "index", fields: [] });

      p.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      const input = document.querySelector(".wx-composer-input") as HTMLTextAreaElement;
      input.value = "A *calm* space";
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }));

      expect(p.innerHTML).toBe("A <em>calm</em> space");
      expect(sent.at(-1)).toEqual({
        wx: 1,
        type: "op",
        file: "index",
        path: "body",
        value: "A *calm* space",
      });
      teardown();
    });

    it("cancel restores the exact pre-edit DOM after live previews", () => {
      root.innerHTML = `<p data-wx="body"><strong>Legacy</strong> html</p>`;
      const p = root.querySelector("p") as HTMLElement;
      const { sent, teardown } = initFor("index", { page: "index", fields: [] });

      p.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      const input = document.querySelector(".wx-composer-input") as HTMLTextAreaElement;
      input.value = "completely *different*";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));

      expect(p.innerHTML).toBe("<strong>Legacy</strong> html");
      expect(sent.filter((m) => m.type === "op")).toHaveLength(0);
      teardown();
    });

    it("escape cancels without emitting an op or changing the DOM", () => {
      root.innerHTML = `<h1 data-wx="hero.title">Original</h1>`;
      const h1 = root.querySelector("h1") as HTMLElement;
      const { sent, teardown } = initFor("index", { page: "index", fields: [] });

      h1.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      const input = document.querySelector(".wx-composer-input") as HTMLTextAreaElement;
      input.value = "Should not stick";
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));

      expect(h1.innerHTML).toBe("Original");
      expect(sent.filter((m) => m.type === "op")).toHaveLength(0);
      expect(document.querySelector(".wx-composer")).toBeNull();
      teardown();
    });
  });

  describe("link editing", () => {
    it("the CTA pattern (data-wx-href + data-wx on the same element) is treated as Link", () => {
      root.innerHTML = `<a href="/old.html" data-wx-href="hero.ctaHref" data-wx="hero.ctaLabel">Learn more</a>`;
      const a = root.querySelector("a") as HTMLElement;
      const { sent, teardown } = initFor("index", { page: "index", fields: [] });

      a.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      expect(document.querySelector(".wx-hover-chip")?.textContent).toBe("Link");

      a.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      const inputs = Array.from(document.querySelectorAll(".wx-popover input")) as HTMLInputElement[];
      expect(inputs).toHaveLength(2);

      const hrefInput = inputs[1];
      if (hrefInput === undefined) throw new Error("expected an href input");
      hrefInput.value = "/new.html";
      hrefInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));

      expect(a.getAttribute("href")).toBe("/new.html");
      expect(sent.at(-1)).toEqual({
        wx: 1,
        type: "op",
        file: "index",
        path: "hero.ctaHref",
        value: "/new.html",
      });
      teardown();
    });
  });

  describe("image editing", () => {
    it("Replace sends mediaRequest with the binding key", () => {
      root.innerHTML = `<img data-wx-img="hero.img" src="images/old.jpg" alt="old">`;
      const img = root.querySelector("img") as HTMLElement;
      const { sent, teardown } = initFor("index", { page: "index", fields: [] });

      img.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      document.querySelector("button")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));

      expect(sent.at(-1)).toEqual({ wx: 1, type: "mediaRequest", key: "hero.img" });
      teardown();
    });

    it("a matching applyOps batch after Replace updates the DOM and emits the op", () => {
      root.innerHTML = `<img data-wx-img="hero.img" src="images/old.jpg" alt="old">`;
      const img = root.querySelector("img") as HTMLElement;
      const { sent, dispatchShellMessage, teardown } = initFor("index", { page: "index", fields: [] });

      img.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      document.querySelector("button")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      dispatchShellMessage({
        wx: 1,
        type: "applyOps",
        ops: [{ file: "index", path: "hero.img", value: { src: "images/new.jpg", alt: "new" } }],
      });

      expect(img.getAttribute("src")).toBe("images/new.jpg");
      expect(img.getAttribute("alt")).toBe("new");
      expect(sent.at(-1)).toEqual({
        wx: 1,
        type: "op",
        file: "index",
        path: "hero.img",
        value: { src: "images/new.jpg", alt: "new" },
      });
      teardown();
    });

    it("an empty applyOps batch (cancelled) clears the pending target without committing anything", () => {
      root.innerHTML = `<img data-wx-img="hero.img" src="images/old.jpg" alt="old">`;
      const img = root.querySelector("img") as HTMLElement;
      const { sent, dispatchShellMessage, teardown } = initFor("index", { page: "index", fields: [] });

      img.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      document.querySelector("button")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      dispatchShellMessage({ wx: 1, type: "applyOps", ops: [] });

      expect(img.getAttribute("src")).toBe("images/old.jpg");
      expect(sent.filter((m) => m.type === "op")).toHaveLength(0);

      // The target was cleared by the cancel — a LATER batch that happens to
      // share the same path must not be misread as a second, stale answer.
      dispatchShellMessage({
        wx: 1,
        type: "applyOps",
        ops: [{ file: "index", path: "hero.img", value: { src: "images/late.jpg", alt: "late" } }],
      });
      expect(img.getAttribute("src")).toBe("images/old.jpg");
      teardown();
    });

    it("an unrelated non-empty applyOps batch does not clear a pending target; a later matching one still applies", () => {
      root.innerHTML = `<img data-wx-img="hero.img" src="images/old.jpg" alt="old">`;
      const img = root.querySelector("img") as HTMLElement;
      const { sent, dispatchShellMessage, teardown } = initFor("index", { page: "index", fields: [] });

      img.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      document.querySelector("button")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));

      // An unrelated batch — e.g. an edit that was already queued before the
      // dialog opened, whose acceptance echo arrives while it's still open.
      dispatchShellMessage({
        wx: 1,
        type: "applyOps",
        ops: [{ file: "index", path: "intro.body", value: "unrelated" }],
      });
      expect(img.getAttribute("src")).toBe("images/old.jpg");

      dispatchShellMessage({
        wx: 1,
        type: "applyOps",
        ops: [{ file: "index", path: "hero.img", value: { src: "images/new.jpg", alt: "new" } }],
      });
      expect(img.getAttribute("src")).toBe("images/new.jpg");
      expect(sent.filter((m) => m.type === "op")).toHaveLength(1);
      teardown();
    });

    it("picking an item-scoped image emits the WHOLE array, not a per-item path", () => {
      root.innerHTML = `
        <ul data-wx-list="showcase.items">
          <li data-wx-list-item><img data-wx-img=".img" src="images/one.jpg" alt="One"></li>
          <li data-wx-list-item><img data-wx-img=".img" src="images/two.jpg" alt="Two"></li>
        </ul>`;
      const firstImg = root.querySelectorAll("img")[0] as HTMLElement;
      const bindings: PageBindings = {
        page: "index",
        fields: [{ key: "showcase.items", kind: "list", items: [{ key: ".img", kind: "img" }] }],
      };
      const { sent, dispatchShellMessage, teardown } = initFor("index", bindings);

      firstImg.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      document.querySelector("button")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      dispatchShellMessage({
        wx: 1,
        type: "applyOps",
        ops: [{ file: "index", path: ".img", value: { src: "images/picked.jpg", alt: "Picked" } }],
      });

      expect((firstImg as HTMLImageElement).getAttribute("src")).toBe("images/picked.jpg");
      expect(sent.at(-1)).toEqual({
        wx: 1,
        type: "op",
        file: "index",
        path: "showcase.items",
        value: [
          { img: { src: "images/picked.jpg", alt: "Picked" } },
          { img: { src: "images/two.jpg", alt: "Two" } },
        ],
      });
      teardown();
    });

    it("committing alt text updates the DOM and emits the whole {src, alt} op", () => {
      root.innerHTML = `<img data-wx-img="hero.img" src="images/hero.jpg" alt="old alt">`;
      const img = root.querySelector("img") as HTMLElement;
      const { sent, teardown } = initFor("index", { page: "index", fields: [] });

      img.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      const altInput = document.querySelectorAll(".wx-popover input")[0] as HTMLInputElement;
      altInput.value = "new alt";
      altInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));

      expect(img.getAttribute("alt")).toBe("new alt");
      expect(sent.at(-1)).toEqual({
        wx: 1,
        type: "op",
        file: "index",
        path: "hero.img",
        value: { src: "images/hero.jpg", alt: "new alt" },
      });
      teardown();
    });
  });

  describe("data-wx-if eye toggle", () => {
    it("clicking the eye toggle flips data-wx-hidden and emits a boolean op", () => {
      root.innerHTML = `
        <section data-wx-if="hero.showBadge" data-wx-hidden="1">
          <button class="wx-if-eye-toggle" type="button">eye</button>
        </section>`;
      const section = root.querySelector("section") as HTMLElement;
      const { sent, teardown } = initFor("index", { page: "index", fields: [] });

      root
        .querySelector(".wx-if-eye-toggle")
        ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));

      expect(section.hasAttribute("data-wx-hidden")).toBe(false);
      expect(sent.at(-1)).toEqual({
        wx: 1,
        type: "op",
        file: "index",
        path: "hero.showBadge",
        value: true,
      });
      teardown();
    });

    it("handles a negated if-spec (!key) correctly", () => {
      root.innerHTML = `
        <section data-wx-if="!hero.hideExtra">
          <button class="wx-if-eye-toggle" type="button">eye</button>
        </section>`;
      const { sent, teardown } = initFor("index", { page: "index", fields: [] });

      root
        .querySelector(".wx-if-eye-toggle")
        ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));

      // was visible (no data-wx-hidden) -> click makes it hidden -> newTruthy=false
      // -> negated key's real value = !false = true
      expect(sent.at(-1)).toEqual({
        wx: 1,
        type: "op",
        file: "index",
        path: "hero.hideExtra",
        value: true,
      });
      teardown();
    });
  });

  describe("data-wx-if eye toggle auto-injection", () => {
    it("inserts a toggle button into a hidden section that doesn't already have one", () => {
      root.innerHTML = `<section data-wx-if="hero.showBadge" data-wx-hidden="1"><p>Badge</p></section>`;
      const { teardown } = initFor("index", { page: "index", fields: [] });

      const toggle = root.querySelector("section > .wx-if-eye-toggle");
      expect(toggle).not.toBeNull();
      teardown();
    });

    it("does not insert a second toggle when one is already present", () => {
      root.innerHTML = `
        <section data-wx-if="hero.showBadge" data-wx-hidden="1">
          <button class="wx-if-eye-toggle" type="button">eye</button>
        </section>`;
      const { teardown } = initFor("index", { page: "index", fields: [] });

      expect(root.querySelectorAll(".wx-if-eye-toggle")).toHaveLength(1);
      teardown();
    });

    it("clicking an auto-injected toggle on an element that is ALSO a link binding only toggles visibility (no popover)", () => {
      // The real fixture nests this CTA pattern (same element both if-bound and
      // href-bound) inside a list item, where the if-key is item-scoped
      // (builder/tests/fixtures/mini-site/pages/index.html's ".book"/".bookHref").
      // A page-scope key exercises the identical event-conflict concern (does the
      // toggle click ALSO open the link popover?) without needing that list
      // context — item-scoped emission itself is covered by "data-wx-if eye
      // toggle" > "clicking the eye toggle flips data-wx-hidden..." above.
      root.innerHTML = `<a data-wx-if="hero.showBook" data-wx-href="hero.bookHref" data-wx-hidden="1">Book</a>`;
      const { sent, teardown } = initFor("index", { page: "index", fields: [] });

      root
        .querySelector(".wx-if-eye-toggle")
        ?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));

      expect(root.querySelector("a")?.hasAttribute("data-wx-hidden")).toBe(false);
      expect(sent.at(-1)).toEqual({
        wx: 1,
        type: "op",
        file: "index",
        path: "hero.showBook",
        value: true,
      });
      expect(document.querySelector(".wx-popover")).toBeNull();
      teardown();
    });
  });

  describe("overlay chrome never leaks into content values", () => {
    // The 2026-07-21 production incident (decisions/00073): boot injects a
    // .wx-if-eye-toggle into every [data-wx-if] element — including elements that
    // are ALSO text-bound (the ca hours/treatments templates) — and both the
    // whole-array list read and the popover seed then carried the button's markup
    // and its 👁️ label into committed draft values.
    it("an item-scoped commit re-emitting the whole array excludes injected eye toggles", () => {
      root.innerHTML = `
        <ul data-wx-list="@hours">
          <li data-wx-list-item>
            <span data-wx=".day">Monday</span>
            <span class="closed" data-wx-if=".closed" data-wx=".value" data-wx-hidden="1">10:00 – 19:00</span>
            <span data-wx-if="!.closed" data-wx=".value">10:00 – 19:00</span>
          </li>
        </ul>`;
      const bindings: PageBindings = {
        page: "index",
        fields: [
          {
            key: "@hours",
            kind: "list",
            items: [
              { key: ".day", kind: "text" },
              { key: ".value", kind: "text" },
              { key: ".closed", kind: "if" },
            ],
          },
        ],
      };
      const { sent, teardown } = initFor("index", bindings);
      // Boot injected a toggle into BOTH data-wx-if spans.
      expect(root.querySelectorAll(".wx-if-eye-toggle")).toHaveLength(2);

      const day = root.querySelector('[data-wx=".day"]') as HTMLElement;
      day.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      const input = document.querySelector(".wx-composer-input") as HTMLTextAreaElement;
      input.value = "Mon";
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }));

      const op = sent.at(-1);
      const serialized = JSON.stringify(op);
      expect(serialized).not.toContain("wx-if-eye-toggle");
      expect(serialized).not.toContain("\u{1F441}");
      expect(op).toEqual({
        wx: 1,
        type: "op",
        file: "_global",
        path: "hours",
        value: [{ day: "Mon", value: "10:00 – 19:00", closed: false }],
      });
      teardown();
    });

    it("the composer for an if-bound element is seeded without the toggle", () => {
      root.innerHTML = `<span data-wx="hours.note" data-wx-if="!hours.hideNote">10:00 – 19:00</span>`;
      const el = root.querySelector("span") as HTMLElement;
      const { teardown } = initFor("index", { page: "index", fields: [] });
      // Boot injected the toggle (element carries data-wx-if) — it must not
      // enter the composer's seed.
      expect(el.querySelector(".wx-if-eye-toggle")).not.toBeNull();

      el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));

      const input = document.querySelector(".wx-composer-input") as HTMLTextAreaElement;
      expect(input).not.toBeNull();
      expect(input.value).toBe("10:00 – 19:00");
      teardown();
    });

    it("a text commit on an if-bound element keeps its eye toggle attached", () => {
      root.innerHTML = `<span data-wx="hours.note" data-wx-if="!hours.hideNote">10:00 – 19:00</span>`;
      const el = root.querySelector("span") as HTMLElement;
      const { teardown } = initFor("index", { page: "index", fields: [] });

      el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      const input = document.querySelector(".wx-composer-input") as HTMLTextAreaElement;
      input.value = "11:00 – 20:00";
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }));

      expect(el.textContent).toContain("11:00 – 20:00");
      expect(el.querySelector(":scope > .wx-if-eye-toggle")).not.toBeNull();
      teardown();
    });
  });

  describe("structured controls (decisions/00077)", () => {
    it("clicking a data-wx-control=price element opens the price sheet, not the composer", () => {
      root.innerHTML = `<span data-wx="card.price" data-wx-control="price">Full Face — £330 · Three Areas — £220</span>`;
      const el = root.querySelector("span") as HTMLElement;
      const { teardown } = initFor("index", { page: "index", fields: [] });

      el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));

      expect(document.querySelector(".wx-control-sheet")).not.toBeNull();
      // no PLAIN composer (the sheet's own free-text textarea shares the
      // composer's input class for styling — distinguish on the shell class)
      expect(document.querySelector(".wx-composer:not(.wx-control-sheet)")).toBeNull();
      expect(document.querySelectorAll(".wx-price-rows .wx-control-row")).toHaveLength(2);
      teardown();
    });

    it("committing the price sheet emits the serialized text as the op value", () => {
      root.innerHTML = `<span data-wx="card.price" data-wx-control="price">Lips — £60</span>`;
      const el = root.querySelector("span") as HTMLElement;
      const { sent, teardown } = initFor("index", { page: "index", fields: [] });

      el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      (document.querySelector(".wx-control-commit") as HTMLButtonElement).click();

      expect(sent.at(-1)).toEqual({
        wx: 1,
        type: "op",
        file: "index",
        path: "card.price",
        value: "Lips — £60",
      });
      teardown();
    });

    it("clicking a data-wx-control=opening-hours element opens the hours sheet and emits ONE whole-array op", () => {
      root.innerHTML = `
        <ul data-wx-list="@hours">
          <li data-wx-list-item>
            <span data-wx=".day">Monday</span>
            <span data-wx-if=".closed" data-wx=".value" data-wx-control="opening-hours" data-wx-hidden="1">10:00 – 19:00</span>
            <span data-wx-if="!.closed" data-wx=".value" data-wx-control="opening-hours">10:00 – 19:00</span>
          </li>
          <li data-wx-list-item>
            <span data-wx=".day">Tuesday</span>
            <span data-wx-if=".closed" data-wx=".value" data-wx-control="opening-hours" data-wx-hidden="1">Closed</span>
            <span data-wx-if="!.closed" data-wx=".value" data-wx-control="opening-hours">Closed</span>
          </li>
        </ul>`;
      const bindings: PageBindings = {
        page: "index",
        fields: [
          {
            key: "@hours",
            kind: "list",
            items: [
              { key: ".day", kind: "text" },
              { key: ".value", kind: "text" },
              { key: ".closed", kind: "if" },
            ],
          },
        ],
      };
      const { sent, teardown } = initFor("index", bindings);

      const firstValue = root.querySelector('[data-wx-if="!.closed"][data-wx-control]') as HTMLElement;
      firstValue.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));

      const sheet = document.querySelector(".wx-control-sheet");
      expect(sheet).not.toBeNull();
      expect(sheet?.querySelectorAll(".wx-control-row")).toHaveLength(2);

      // flip Tuesday's closed toggle before committing
      const closedBoxes = sheet?.querySelectorAll(".wx-control-closed") ?? [];
      (closedBoxes[1] as HTMLInputElement).checked = true;
      (document.querySelector(".wx-control-commit") as HTMLButtonElement).click();

      expect(sent.at(-1)).toEqual({
        wx: 1,
        type: "op",
        file: "_global",
        path: "hours",
        value: [
          { day: "Monday", value: "10:00 – 19:00", closed: false },
          { day: "Tuesday", value: "Closed", closed: true },
        ],
      });
      // and the preview DOM reflected the flip immediately
      const tuesdayClosed = root.querySelectorAll('[data-wx-if=".closed"]')[1];
      expect(tuesdayClosed?.hasAttribute("data-wx-hidden")).toBe(false);
      teardown();
    });

    it("clicking a data-wx-control=qa element opens the FULL-SCREEN sheet with one card per pair, not the composer", () => {
      root.innerHTML = `
        <div data-wx-list="faq.items">
          <details data-wx-list-item>
            <summary data-wx=".question" data-wx-control="qa">Do I need a consultation first?</summary>
            <div class="fbody" data-wx=".answer" data-wx-control="qa">Yes — always free.</div>
          </details>
          <details data-wx-list-item>
            <summary data-wx=".question" data-wx-control="qa">How do I book?</summary>
            <div class="fbody" data-wx=".answer" data-wx-control="qa">Use the <a href="/contact.html">Book Now</a> button.</div>
          </details>
        </div>`;
      const bindings: PageBindings = {
        page: "index",
        fields: [
          {
            key: "faq.items",
            kind: "list",
            items: [
              { key: ".question", kind: "text" },
              { key: ".answer", kind: "text" },
            ],
          },
        ],
      };
      const { teardown } = initFor("index", bindings);

      const firstQuestion = root.querySelector('[data-wx=".question"]') as HTMLElement;
      firstQuestion.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));

      const sheet = document.querySelector(".wx-control-fullscreen");
      expect(sheet).not.toBeNull();
      // no PLAIN composer (distinguish on the shell class, as for the price sheet)
      expect(document.querySelector(".wx-composer:not(.wx-control-sheet)")).toBeNull();
      expect(sheet?.querySelectorAll(".wx-qa-row")).toHaveLength(2);
      teardown();
    });

    it("committing the qa sheet (edit + middle removal) emits ONE whole-array op and reflects the DOM", () => {
      root.innerHTML = `
        <div data-wx-list="faq.items">
          <details data-wx-list-item>
            <summary data-wx=".question" data-wx-control="qa">Q one</summary>
            <div class="fbody" data-wx=".answer" data-wx-control="qa">A one</div>
          </details>
          <details data-wx-list-item>
            <summary data-wx=".question" data-wx-control="qa">Q two</summary>
            <div class="fbody" data-wx=".answer" data-wx-control="qa">A two</div>
          </details>
          <details data-wx-list-item>
            <summary data-wx=".question" data-wx-control="qa">Q three</summary>
            <div class="fbody" data-wx=".answer" data-wx-control="qa">A three</div>
          </details>
        </div>`;
      const bindings: PageBindings = {
        page: "index",
        fields: [
          {
            key: "faq.items",
            kind: "list",
            items: [
              { key: ".question", kind: "text" },
              { key: ".answer", kind: "text" },
            ],
          },
        ],
      };
      const { sent, teardown } = initFor("index", bindings);

      const firstQuestion = root.querySelector('[data-wx=".question"]') as HTMLElement;
      firstQuestion.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));

      const sheet = document.querySelector(".wx-control-fullscreen") as HTMLElement;
      const rows = sheet.querySelectorAll(".wx-qa-row");
      expect(rows).toHaveLength(3);
      // edit the first pair's question and drop the middle pair
      (rows[0]?.querySelector(".wx-qa-question") as HTMLInputElement).value = "Q one edited";
      (rows[1]?.querySelector(".wx-qa-remove") as HTMLButtonElement).click();
      (sheet.querySelector(".wx-control-commit") as HTMLButtonElement).click();

      expect(sent.at(-1)).toEqual({
        wx: 1,
        type: "op",
        file: "index",
        path: "faq.items",
        value: [
          { question: "Q one edited", answer: "A one" },
          { question: "Q three", answer: "A three" },
        ],
      });
      // the preview DOM reflected the new array immediately: two items left,
      // positionally overwritten (the middle pair is gone, not just hidden)
      const items = root.querySelectorAll('[data-wx-list="faq.items"] > [data-wx-list-item]');
      expect(items).toHaveLength(2);
      expect(items[0]?.querySelector('[data-wx=".question"]')?.textContent).toBe("Q one edited");
      expect(items[1]?.querySelector('[data-wx=".question"]')?.textContent).toBe("Q three");
      teardown();
    });

    it("committing an ADDED qa pair emits it and clones a DOM item to show it", () => {
      root.innerHTML = `
        <div data-wx-list="faq.items">
          <details data-wx-list-item>
            <summary data-wx=".question" data-wx-control="qa">Q one</summary>
            <div class="fbody" data-wx=".answer" data-wx-control="qa">A one</div>
          </details>
        </div>`;
      const bindings: PageBindings = {
        page: "index",
        fields: [
          {
            key: "faq.items",
            kind: "list",
            items: [
              { key: ".question", kind: "text" },
              { key: ".answer", kind: "text" },
            ],
          },
        ],
      };
      const { sent, teardown } = initFor("index", bindings);

      const firstQuestion = root.querySelector('[data-wx=".question"]') as HTMLElement;
      firstQuestion.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));

      const sheet = document.querySelector(".wx-control-fullscreen") as HTMLElement;
      (sheet.querySelector(".wx-qa-add") as HTMLButtonElement).click();
      const rows = sheet.querySelectorAll(".wx-qa-row");
      (rows[1]?.querySelector(".wx-qa-question") as HTMLInputElement).value = "Q two";
      (rows[1]?.querySelector(".wx-qa-answer") as HTMLTextAreaElement).value = "A **two**";
      (sheet.querySelector(".wx-control-commit") as HTMLButtonElement).click();

      expect(sent.at(-1)).toEqual({
        wx: 1,
        type: "op",
        file: "index",
        path: "faq.items",
        value: [
          { question: "Q one", answer: "A one" },
          { question: "Q two", answer: "A **two**" },
        ],
      });
      const items = root.querySelectorAll('[data-wx-list="faq.items"] > [data-wx-list-item]');
      expect(items).toHaveLength(2);
      // markdown source renders into the cloned item exactly like a composer commit
      expect(items[1]?.querySelector('[data-wx=".answer"]')?.innerHTML).toBe("A <strong>two</strong>");
      teardown();
    });

    it("the qa sheet cover-pins to the visual viewport and releases on close (decisions/00090)", () => {
      root.innerHTML = `
        <div data-wx-list="faq.items">
          <details data-wx-list-item>
            <summary data-wx=".question" data-wx-control="qa">Q one</summary>
            <div class="fbody" data-wx=".answer" data-wx-control="qa">A one</div>
          </details>
        </div>`;
      const bindings: PageBindings = {
        page: "index",
        fields: [
          {
            key: "faq.items",
            kind: "list",
            items: [
              { key: ".question", kind: "text" },
              { key: ".answer", kind: "text" },
            ],
          },
        ],
      };
      installFakeVisualViewport({ width: 390, height: 500 });
      const { teardown } = initFor("index", bindings);
      try {
        const firstQuestion = root.querySelector('[data-wx=".question"]') as HTMLElement;
        firstQuestion.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
        const sheet = document.querySelector(".wx-control-fullscreen") as HTMLElement;
        expect(sheet).not.toBeNull();
        expect(sheet.style.top).toBe("0px");
        expect(sheet.style.width).toBe("390px");
        expect(sheet.style.height).toBe("500px");

        (sheet.querySelector(".wx-composer-cancel") as HTMLButtonElement).click();
        expect(document.querySelector(".wx-control-fullscreen")).toBeNull();
      } finally {
        teardown();
      }
    });

    it("a plain text element still opens the composer, not a control", () => {
      root.innerHTML = `<p data-wx="body">Plain</p>`;
      const el = root.querySelector("p") as HTMLElement;
      const { teardown } = initFor("index", { page: "index", fields: [] });

      el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));

      expect(document.querySelector(".wx-composer:not(.wx-control-sheet) .wx-composer-input")).not.toBeNull();
      expect(document.querySelector(".wx-control-sheet")).toBeNull();
      teardown();
    });

    it("an open sheet pins to the visual viewport and releases on close (decisions/00084)", () => {
      root.innerHTML = `<span data-wx="card.price" data-wx-control="price">Lips — £60</span>`;
      installFakeVisualViewport({ width: 390, height: 500 });
      const { teardown } = initFor("index", { page: "index", fields: [] });
      try {
        const el = root.querySelector("span") as HTMLElement;
        el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
        const sheet = document.querySelector(".wx-control-sheet") as HTMLElement;
        expect(sheet).not.toBeNull();
        expect(sheet.style.bottom).toBe(`${window.innerHeight - 500}px`);
        expect(sheet.style.left).toBe("0px");

        (sheet.querySelector(".wx-composer-cancel") as HTMLButtonElement).click();
        expect(document.querySelector(".wx-control-sheet")).toBeNull();
      } finally {
        // teardown must run even when an assertion above fails — a skipped one
        // leaves the overlay's delegated click listener attached and every
        // later test's clicks get handled twice (the 2026-07-21 pollution).
        teardown();
      }
    });
  });

  describe("visual viewport setup (decisions/00084)", () => {
    it("startup adds interactive-widget=resizes-content to the page's viewport meta", () => {
      const meta = document.createElement("meta");
      meta.name = "viewport";
      meta.content = "width=device-width, initial-scale=1";
      document.head.appendChild(meta);
      const { teardown } = initFor("index", { page: "index", fields: [] });
      try {
        expect(meta.content).toContain("interactive-widget=resizes-content");
      } finally {
        teardown();
      }
    });
  });

  describe("internal/external link navigation", () => {
    it("intercepts a same-origin page link, notifies the shell, and rewrites the iframe to the preview equivalent", () => {
      root.innerHTML = `<nav><a href="/about.html">About</a></nav>`;
      const anchor = root.querySelector("a") as HTMLAnchorElement;
      const { sent, fake, teardown } = initFor("index", { page: "index", fields: [] });

      const event = new MouseEvent("click", { bubbles: true, cancelable: true });
      anchor.dispatchEvent(event);

      expect(event.defaultPrevented).toBe(true);
      expect(sent.at(-1)).toEqual({ wx: 1, type: "navigate", page: "about" });
      expect(fake.location.href).toBe("/admin/preview/about.html");
      teardown();
    });

    it("treats the home link (/) as the index page", () => {
      root.innerHTML = `<nav><a href="/">Home</a></nav>`;
      const anchor = root.querySelector("a") as HTMLAnchorElement;
      const { sent, teardown } = initFor("about", { page: "about", fields: [] });

      anchor.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));

      expect(sent.at(-1)).toEqual({ wx: 1, type: "navigate", page: "index" });
      teardown();
    });

    it("treats a different-origin link as external: no navigation, a toast instead", () => {
      root.innerHTML = `<a href="https://example.com/other">Elsewhere</a>`;
      const anchor = root.querySelector("a") as HTMLAnchorElement;
      const { sent, fake, teardown } = initFor("index", { page: "index", fields: [] });
      const originalHref = fake.location.href;

      const event = new MouseEvent("click", { bubbles: true, cancelable: true });
      anchor.dispatchEvent(event);

      expect(event.defaultPrevented).toBe(true);
      expect(sent.some((m) => m.type === "navigate")).toBe(false);
      expect(fake.location.href).toBe(originalHref);
      expect(document.querySelector(".wx-toast")?.textContent).toBe("External link");
      teardown();
    });

    it("does not intercept a data-wx-href BINDING (that's an editable field, routed to the link popover)", () => {
      root.innerHTML = `<a data-wx-href="cta.href" href="/about.html">CTA</a>`;
      const anchor = root.querySelector("a") as HTMLAnchorElement;
      const { sent, teardown } = initFor("index", { page: "index", fields: [] });

      anchor.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));

      expect(sent.some((m) => m.type === "navigate")).toBe(false);
      expect(document.querySelector(".wx-popover")).not.toBeNull();
      teardown();
    });
  });

  describe("browse mode (decisions/00091)", () => {
    it("once enabled via setBrowseMode, a bound link navigates instead of opening its popover", () => {
      root.innerHTML = `<a data-wx-href="cta.href" href="/about.html">CTA</a>`;
      const anchor = root.querySelector("a") as HTMLAnchorElement;
      const { sent, fake, dispatchShellMessage, teardown } = initFor("index", { page: "index", fields: [] });

      dispatchShellMessage({ wx: 1, type: "setBrowseMode", enabled: true });
      anchor.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));

      expect(document.querySelector(".wx-popover")).toBeNull();
      expect(sent.at(-1)).toEqual({ wx: 1, type: "navigate", page: "about" });
      expect(fake.location.href).toBe("/admin/preview/about.html");
      teardown();
    });

    it("a fresh overlay boots straight into browse mode when init says so (a real navigation destroys prior JS state, so this can't be a follow-up round trip)", () => {
      root.innerHTML = `<a data-wx-href="cta.href" href="/about.html">CTA</a>`;
      const anchor = root.querySelector("a") as HTMLAnchorElement;
      const harness = createHarness();
      const teardown = harness.start();
      harness.dispatchShellMessage({
        wx: 1,
        type: "init",
        page: "index",
        bindings: { page: "index", fields: [] },
        draftRev: 0,
        browseMode: true,
      });

      anchor.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));

      expect(document.querySelector(".wx-popover")).toBeNull();
      expect(harness.sent.at(-1)).toEqual({ wx: 1, type: "navigate", page: "about" });
      teardown();
    });

    it("leaves a click on a bound non-link element inert — no popover, no op, exactly like browsing the real site", () => {
      root.innerHTML = `<h1 data-wx="hero.title">Title</h1>`;
      const h1 = root.querySelector("h1") as HTMLElement;
      const { sent, dispatchShellMessage, teardown } = initFor("index", { page: "index", fields: [] });
      dispatchShellMessage({ wx: 1, type: "setBrowseMode", enabled: true });

      h1.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));

      expect(document.querySelector(".wx-composer-input")).toBeNull();
      expect(sent.some((m) => m.type === "op")).toBe(false);
      teardown();
    });

    it("suppresses hover chrome (outline + chip)", () => {
      root.innerHTML = `<h1 data-wx="hero.title">Title</h1>`;
      const h1 = root.querySelector("h1") as HTMLElement;
      const { dispatchShellMessage, teardown } = initFor("index", { page: "index", fields: [] });
      dispatchShellMessage({ wx: 1, type: "setBrowseMode", enabled: true });

      h1.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));

      expect(h1.classList.contains("wx-hover-outline")).toBe(false);
      expect(document.querySelector(".wx-hover-chip")).toBeNull();
      teardown();
    });

    it("suppresses the list item toolbar", () => {
      root.innerHTML = `
        <ul data-wx-list="showcase.items">
          <li data-wx-list-item><h3 data-wx=".title">One</h3></li>
        </ul>`;
      const item = root.querySelector("[data-wx-list-item]") as HTMLElement;
      const { dispatchShellMessage, teardown } = initFor("index", {
        page: "index",
        fields: [{ key: "showcase.items", kind: "list", items: [{ key: ".title", kind: "text" }] }],
      });
      dispatchShellMessage({ wx: 1, type: "setBrowseMode", enabled: true });

      item.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));

      expect(document.querySelector(".wx-item-toolbar")).toBeNull();
      teardown();
    });

    it("leaves the data-wx-if eye toggle inert while browsing", () => {
      root.innerHTML = `
        <section data-wx-if="hero.showBadge" data-wx-hidden="1">
          <button class="wx-if-eye-toggle" type="button">eye</button>
        </section>`;
      const section = root.querySelector("section") as HTMLElement;
      const { sent, dispatchShellMessage, teardown } = initFor("index", { page: "index", fields: [] });
      dispatchShellMessage({ wx: 1, type: "setBrowseMode", enabled: true });

      root
        .querySelector(".wx-if-eye-toggle")
        ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));

      expect(section.hasAttribute("data-wx-hidden")).toBe(true);
      expect(sent.some((m) => m.type === "op")).toBe(false);
      teardown();
    });

    it("marks <html> with wx-browse-mode while on (the CSS hook for the eye toggle) and clears it when off", () => {
      const { dispatchShellMessage, teardown } = initFor("index", { page: "index", fields: [] });

      dispatchShellMessage({ wx: 1, type: "setBrowseMode", enabled: true });
      expect(document.documentElement.classList.contains("wx-browse-mode")).toBe(true);

      dispatchShellMessage({ wx: 1, type: "setBrowseMode", enabled: false });
      expect(document.documentElement.classList.contains("wx-browse-mode")).toBe(false);
      teardown();
    });

    it("turning browse mode on mid-session clears an already-open popover and hover chrome", () => {
      root.innerHTML = `<h1 data-wx="hero.title">Title</h1><p data-wx="hero.tag">Tag</p>`;
      const h1 = root.querySelector("h1") as HTMLElement;
      const p = root.querySelector("p") as HTMLElement;
      const { dispatchShellMessage, teardown } = initFor("index", { page: "index", fields: [] });

      // Composer open on h1, AND hovering a different element's chip — both
      // are edit-only chrome the shell's toggle button (outside the iframe)
      // fires no mouseout/blur to clear on its own (decisions/00091).
      h1.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      expect(document.querySelector(".wx-composer-input")).not.toBeNull();
      p.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      expect(document.querySelector(".wx-hover-chip")).not.toBeNull();

      dispatchShellMessage({ wx: 1, type: "setBrowseMode", enabled: true });

      expect(document.querySelector(".wx-composer-input")).toBeNull();
      expect(document.querySelector(".wx-hover-chip")).toBeNull();
      expect(p.classList.contains("wx-hover-outline")).toBe(false);
      teardown();
    });

    it("leaving browse mode restores normal click-to-edit on whatever page you land on", () => {
      root.innerHTML = `<h1 data-wx="hero.title">Title</h1>`;
      const h1 = root.querySelector("h1") as HTMLElement;
      const { sent, dispatchShellMessage, teardown } = initFor("index", { page: "index", fields: [] });
      dispatchShellMessage({ wx: 1, type: "setBrowseMode", enabled: true });
      dispatchShellMessage({ wx: 1, type: "setBrowseMode", enabled: false });

      h1.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      const input = document.querySelector(".wx-composer-input") as HTMLTextAreaElement;
      expect(input).not.toBeNull();
      input.value = "Edited after browsing";
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }));

      expect(sent.at(-1)).toEqual({
        wx: 1,
        type: "op",
        file: "index",
        path: "hero.title",
        value: "Edited after browsing",
      });
      teardown();
    });
  });

  describe("list item structural editing", () => {
    const showcaseBindings: PageBindings = {
      page: "index",
      fields: [
        { key: "showcase.items", kind: "list", items: [{ key: ".title", kind: "text" }] },
      ],
    };

    function renderShowcase(): void {
      root.innerHTML = `
        <ul data-wx-list="showcase.items">
          <li data-wx-list-item><h3 data-wx=".title">One</h3></li>
          <li data-wx-list-item><h3 data-wx=".title">Two</h3></li>
        </ul>`;
    }

    it("editing an item field emits the WHOLE array, not a per-item path", () => {
      renderShowcase();
      const firstTitle = root.querySelector('[data-wx=".title"]') as HTMLElement;
      const { sent, teardown } = initFor("index", showcaseBindings);

      firstTitle.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      const input = document.querySelector(".wx-composer-input") as HTMLTextAreaElement;
      input.value = "One Edited";
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }));

      expect(sent.at(-1)).toEqual({
        wx: 1,
        type: "op",
        file: "index",
        path: "showcase.items",
        value: [{ title: "One Edited" }, { title: "Two" }],
      });
      teardown();
    });

    it("the toolbar names the list and the item it belongs to, and follows the pointer to another item", () => {
      renderShowcase();
      const items = root.querySelectorAll("[data-wx-list-item]");
      const { teardown } = initFor("index", showcaseBindings);

      items[1]?.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      let toolbar = document.querySelector<HTMLElement>(".wx-item-toolbar");
      expect(toolbar?.dataset["wxToolbarList"]).toBe("showcase.items");
      expect(toolbar?.dataset["wxToolbarIndex"]).toBe("1");

      items[0]?.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      expect(document.querySelectorAll(".wx-item-toolbar")).toHaveLength(1);
      toolbar = document.querySelector<HTMLElement>(".wx-item-toolbar");
      expect(toolbar?.dataset["wxToolbarIndex"]).toBe("0");
      teardown();
    });

    it("hovering an item shows a toolbar; delete removes the item and emits the shrunk array", () => {
      renderShowcase();
      const firstItem = root.querySelectorAll("[data-wx-list-item]")[0] as HTMLElement;
      const { sent, teardown } = initFor("index", showcaseBindings);

      firstItem.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      const toolbar = document.querySelector(".wx-item-toolbar");
      expect(toolbar).not.toBeNull();

      toolbar
        ?.querySelector('[data-wx-toolbar-action="delete"]')
        ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));

      expect(root.querySelectorAll("[data-wx-list-item]")).toHaveLength(1);
      expect(sent.at(-1)).toEqual({
        wx: 1,
        type: "op",
        file: "index",
        path: "showcase.items",
        value: [{ title: "Two" }],
      });
      teardown();
    });

    it("moveDown swaps the item order and emits the reordered array", () => {
      renderShowcase();
      const firstItem = root.querySelectorAll("[data-wx-list-item]")[0] as HTMLElement;
      const { sent, teardown } = initFor("index", showcaseBindings);

      firstItem.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      document
        .querySelector('[data-wx-toolbar-action="moveDown"]')
        ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));

      const titles = Array.from(root.querySelectorAll('[data-wx=".title"]')).map(
        (el) => el.textContent,
      );
      expect(titles).toEqual(["Two", "One"]);
      const last = sent.at(-1);
      expect(last?.type).toBe("op");
      expect(last && "value" in last ? last.value : undefined).toEqual([
        { title: "Two" },
        { title: "One" },
      ]);
      teardown();
    });

    it("add clones the first item and blanks its text field", () => {
      renderShowcase();
      const firstItem = root.querySelectorAll("[data-wx-list-item]")[0] as HTMLElement;
      const { sent, teardown } = initFor("index", showcaseBindings);

      firstItem.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      document
        .querySelector('[data-wx-toolbar-action="add"]')
        ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));

      expect(root.querySelectorAll("[data-wx-list-item]")).toHaveLength(3);
      // The SENT op value comes from applyListStructuralOp/blankStrings
      // (listOps.ts -- pure data, blanks every string leaf to "") -- a separate
      // mechanism from blankTextLikeFields's DOM-side non-breaking-space fix
      // (this file, decisions/00030), which only keeps the CLONED ELEMENT
      // clickable in the current session; the value the server actually
      // stores stays "".
      const last = sent.at(-1);
      expect(last && "value" in last ? last.value : undefined).toEqual([
        { title: "One" },
        { title: "Two" },
        { title: "" },
      ]);
      teardown();
    });

    it("add blanks the cloned element's own text with a non-breaking space, not an empty string", () => {
      renderShowcase();
      const firstItem = root.querySelectorAll("[data-wx-list-item]")[0] as HTMLElement;
      initFor("index", showcaseBindings);

      firstItem.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      document
        .querySelector('[data-wx-toolbar-action="add"]')
        ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));

      // A genuinely empty element has no line box in a real browser (0 height --
      // jsdom doesn't render real layout, so this was invisible to the unit
      // suite until found via E2E verification, decisions/00030) and becomes
      // permanently unclickable, so a freshly added item's title could never be
      // filled in through the visual editor. A non-breaking space keeps a
      // minimal, real click target alive without touching this file's own
      // "editing chrome never mutates layout metrics" CSS rule -- it's ordinary
      // bound content, replaced the instant the user actually edits the field.
      const newTitle = root.querySelectorAll('[data-wx=".title"]')[2] as HTMLElement;
      expect(newTitle.textContent).toBe(" ");
    });

    it("REGRESSION: a structural op over a list containing a hidden item preserves its visible: false", () => {
      // Same incident class as decisions/00095's `.cat` attr-drop: preview-mode
      // HTML renders a hidden item marked data-wx-item-hidden (builder/
      // bindings.py), and EVERY structural toolbar op re-reads the WHOLE list
      // from the DOM (contentModel.ts:readListValue) before re-emitting it.
      // Without the marker being taught to that read-back, this would silently
      // strip `visible: false` and un-hide the item the moment ANY OTHER item
      // in the same list is reordered/deleted/added/duplicated.
      root.innerHTML = `
        <ul data-wx-list="showcase.items">
          <li data-wx-list-item data-wx-item-hidden="1"><h3 data-wx=".title">One</h3></li>
          <li data-wx-list-item><h3 data-wx=".title">Two</h3></li>
        </ul>`;
      const secondItem = root.querySelectorAll("[data-wx-list-item]")[1] as HTMLElement;
      const { sent, teardown } = initFor("index", showcaseBindings);

      secondItem.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      document
        .querySelector('[data-wx-toolbar-action="moveUp"]')
        ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));

      const last = sent.at(-1);
      expect(last?.type).toBe("op");
      expect(last && "value" in last ? last.value : undefined).toEqual([
        { title: "Two" },
        { title: "One", visible: false },
      ]);
      teardown();
    });
  });

  describe("shell messages", () => {
    it("themeVars sets CSS custom properties on the document root", () => {
      const harness = createHarness();
      const teardown = harness.start();
      harness.dispatchShellMessage({ wx: 1, type: "themeVars", vars: { "--clay": "#B26E4A" } });
      expect(document.documentElement.style.getPropertyValue("--clay")).toBe("#B26E4A");
      teardown();
    });

    describe("themeFonts", () => {
      afterEach(() => {
        document.head
          .querySelectorAll("link")
          .forEach((link) => link.href.includes("fonts.googleapis.com") && link.remove());
      });

      it("swaps an existing Google Fonts link's href", () => {
        const existing = document.createElement("link");
        existing.rel = "stylesheet";
        existing.href = "https://fonts.googleapis.com/css2?family=Jost:wght@400";
        document.head.appendChild(existing);

        const harness = createHarness();
        const teardown = harness.start();
        harness.dispatchShellMessage({
          wx: 1,
          type: "themeFonts",
          url: "https://fonts.googleapis.com/css2?family=Roboto:wght@400",
        });

        const links = Array.from(document.head.querySelectorAll("link")).filter((l) =>
          l.href.includes("fonts.googleapis.com"),
        );
        expect(links).toHaveLength(1);
        expect(links[0]?.href).toBe("https://fonts.googleapis.com/css2?family=Roboto:wght@400");
        teardown();
      });

      it("creates a fonts link if none exists yet", () => {
        const harness = createHarness();
        const teardown = harness.start();
        harness.dispatchShellMessage({
          wx: 1,
          type: "themeFonts",
          url: "https://fonts.googleapis.com/css2?family=Roboto:wght@400",
        });

        const link = Array.from(document.head.querySelectorAll("link")).find((l) =>
          l.href.includes("fonts.googleapis.com"),
        );
        expect(link?.href).toBe("https://fonts.googleapis.com/css2?family=Roboto:wght@400");
        expect(link?.rel).toBe("stylesheet");
        teardown();
      });
    });

    it("select scrolls the matching bound element into view", () => {
      root.innerHTML = `<h1 data-wx="hero.title">Title</h1>`;
      const h1 = root.querySelector("h1") as HTMLElement;
      const scrollIntoView = vi.fn();
      h1.scrollIntoView = scrollIntoView;

      const harness = createHarness();
      const teardown = harness.start();
      harness.dispatchShellMessage({ wx: 1, type: "select", key: "hero.title" });

      expect(scrollIntoView).toHaveBeenCalled();
      teardown();
    });
  });

  describe("owner notes (data-wx-preview-only)", () => {
    const NOTE = `<div class="draft-flag" data-wx="draftFlag" data-wx-preview-only="1">Please review</div>`;

    it("puts a visible label and a Mark as done button just before each note", () => {
      root.innerHTML = `<section>${NOTE}<p data-wx="intro.body">hi</p></section>`;
      const { teardown } = initFor("skin-boosters", { page: "skin-boosters", fields: [] });

      const note = root.querySelector("[data-wx-preview-only]") as HTMLElement;
      const bar = note.previousElementSibling as HTMLElement;
      expect(bar.className).toBe("wx-note-bar");
      expect(bar.querySelector(".wx-note-label")?.textContent).toBe(
        "Note for you \u2014 never shown on your website",
      );
      expect(bar.querySelector("button")?.textContent).toBe("Mark as done");
      // Ordinary text gets no bar.
      expect(root.querySelectorAll(".wx-note-bar")).toHaveLength(1);
      teardown();
    });

    it("Mark as done sends the same text op as an inline edit, with an empty value, and hides the note", () => {
      root.innerHTML = `<section>${NOTE}</section>`;
      const { sent, teardown } = initFor("skin-boosters", { page: "skin-boosters", fields: [] });
      const note = root.querySelector("[data-wx-preview-only]") as HTMLElement;

      (root.querySelector(".wx-note-done") as HTMLElement).click();

      expect(sent.filter((m) => m.type === "op")).toEqual([
        { wx: 1, type: "op", file: "skin-boosters", path: "draftFlag", value: "" },
      ]);
      expect(note.hasAttribute("data-wx-hidden")).toBe(true);
      expect(note.textContent).toBe("");
      expect((root.querySelector(".wx-note-bar") as HTMLElement).hidden).toBe(true);
      teardown();
    });

    it("a note that is already cleared starts hidden, bar included", () => {
      root.innerHTML = `<section><div data-wx="draftFlag" data-wx-preview-only="1" data-wx-hidden="1"></div></section>`;
      const { teardown } = initFor("skin-boosters", { page: "skin-boosters", fields: [] });
      expect((root.querySelector(".wx-note-bar") as HTMLElement).hidden).toBe(true);
      teardown();
    });

    it("teardown removes the bars", () => {
      root.innerHTML = `<section>${NOTE}</section>`;
      const { teardown } = initFor("skin-boosters", { page: "skin-boosters", fields: [] });
      teardown();
      expect(root.querySelector(".wx-note-bar")).toBeNull();
    });
  });
});
