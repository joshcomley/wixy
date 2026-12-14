// Anchor finder / matcher for Before <-> After scroll sync (decisions/00221). jsdom has no
// layout, so each fixture gives its elements explicit rectangles.

import { describe, expect, it } from "vitest";
import { applyAnchor, captureAnchor, identityOf, pathOf, resolvePath } from "../src/reviewScrollSync";

interface Box {
  top: number; // absolute (document) top
  height: number;
}

/** A document whose elements report rects from `boxes`, honouring the live scrollTop. */
function page(html: string, boxes: Record<string, Box>, scrollTop = 0, viewport = 800): Document {
  const doc = document.implementation.createHTMLDocument("p");
  doc.body.innerHTML = html;
  const root = doc.documentElement;
  Object.defineProperty(doc, "scrollingElement", { value: root, configurable: true });
  Object.defineProperty(doc, "defaultView", { value: { innerHeight: viewport }, configurable: true });
  Object.defineProperty(root, "scrollHeight", { value: 3000, configurable: true });
  Object.defineProperty(root, "clientHeight", { value: viewport, configurable: true });
  root.scrollTop = scrollTop;
  for (const [id, box] of Object.entries(boxes)) {
    const el = doc.getElementById(id)!;
    el.getBoundingClientRect = () => {
      const top = box.top - root.scrollTop;
      return { top, bottom: top + box.height, height: box.height, width: 300, left: 0, right: 300 } as DOMRect;
    };
  }
  return doc;
}

describe("pinned headers", () => {
  it("never anchors on a fixed/sticky header", () => {
    const doc = page(
      `<header id="hd" style="position:fixed"><b data-wx="brand" id="br"></b></header><p data-wx="intro" id="p"></p>`,
      { br: { top: 0, height: 40 }, p: { top: 600, height: 100 } },
      570,
    );
    Object.defineProperty(doc, "defaultView", {
      value: {
        innerHeight: 800,
        getComputedStyle: (e: Element) => ({ position: e.id === "hd" ? "fixed" : "static" }),
      },
      configurable: true,
    });
    expect(captureAnchor(doc).id).toContain("intro");
  });
});

describe("identity", () => {
  it("qualifies keys by list item so item 2's title is not item 3's", () => {
    const doc = page(
      `<ul data-wx-list="menu"><li data-wx-list-item id="a"><h3 data-wx="title" id="ta"></h3></li>
       <li data-wx-list-item id="b"><h3 data-wx="title" id="tb"></h3></li></ul>`,
      {},
    );
    expect(identityOf(doc.getElementById("ta")!)).not.toBe(identityOf(doc.getElementById("tb")!));
    expect(identityOf(doc.getElementById("b")!)).toContain("menu#1");
  });

  it("builds and resolves a structural path", () => {
    const doc = page(`<div><p></p><p id="x"></p></div>`, {});
    const path = pathOf(doc.getElementById("x")!, doc.body)!;
    expect(path).toBe("div:0/p:1");
    expect(resolvePath(path, doc.body)).toBe(doc.getElementById("x"));
  });
});

describe("captureAnchor + applyAnchor", () => {
  it("matches by data-wx key at the same on-screen offset", () => {
    const from = page(
      `<h1 data-wx="hero.title" id="h"></h1><p data-wx="intro.body" id="p"></p>`,
      { h: { top: 0, height: 100 }, p: { top: 500, height: 100 } },
      480, // intro sits 20px below the viewport top
    );
    const anchor = captureAnchor(from);
    expect(anchor.id).toContain("intro.body");
    expect(anchor.top).toBe(20);
    // the other render has extra content above: the same paragraph is at 900
    const to = page(
      `<h1 data-wx="hero.title" id="h"></h1><p data-wx="intro.body" id="p"></p>`,
      { h: { top: 0, height: 100 }, p: { top: 900, height: 100 } },
    );
    expect(applyAnchor(to, anchor)).toBe("key");
    expect(to.documentElement.scrollTop).toBe(880); // 900 - 20
  });

  it("keeps the fraction when the viewport top is inside a tall element", () => {
    const from = page(`<p data-wx="a" id="a"></p>`, { a: { top: 0, height: 400 } }, 100);
    const anchor = captureAnchor(from);
    expect(anchor.fraction).toBeCloseTo(0.25);
    const to = page(`<p data-wx="a" id="a"></p>`, { a: { top: 200, height: 800 } });
    applyAnchor(to, anchor);
    expect(to.documentElement.scrollTop).toBe(400); // 200 + 0.25 * 800
  });

  it("matches list items by list index, and the same key in another item stays distinct", () => {
    const html = `<ul data-wx-list="svc"><li data-wx-list-item id="i0"></li><li data-wx-list-item id="i1"></li>
      <li data-wx-list-item id="i2"></li></ul>`;
    const from = page(html, { i0: { top: 0, height: 100 }, i1: { top: 300, height: 100 }, i2: { top: 600, height: 100 } }, 250);
    const anchor = captureAnchor(from);
    expect(anchor.id).toContain("svc#1");
    const to = page(html, { i0: { top: 0, height: 150 }, i1: { top: 700, height: 100 }, i2: { top: 900, height: 100 } });
    expect(applyAnchor(to, anchor)).toBe("key");
    expect(to.documentElement.scrollTop).toBe(650); // 700 - 50
  });

  it("falls back to a structural path when nothing keyed is on screen", () => {
    const html = `<main><section id="s0"></section><section id="s1"></section></main>`;
    const from = page(html, { s0: { top: 0, height: 200 }, s1: { top: 200, height: 400 } }, 180);
    // `main` has no rect so the descent starts at its children via getBoundingClientRect zeros
    const main = from.querySelector("main")!;
    main.getBoundingClientRect = () => ({ top: -180, bottom: 420, height: 600, width: 300 }) as DOMRect;
    const anchor = captureAnchor(from);
    expect(anchor.id).toBeNull();
    expect(anchor.path).not.toBeNull();
    const to = page(html, { s0: { top: 0, height: 300 }, s1: { top: 300, height: 400 } });
    to.querySelector("main")!.getBoundingClientRect = () => ({ top: 0, bottom: 700, height: 700, width: 300 }) as DOMRect;
    expect(applyAnchor(to, anchor)).toBe("path");
  });

  it("falls back to the same scroll fraction when the element is gone", () => {
    const from = page(`<p data-wx="only-before" id="x"></p>`, { x: { top: 600, height: 50 } }, 550);
    const anchor = captureAnchor(from);
    const to = page(`<p>nothing here</p>`, {});
    expect(applyAnchor(to, { ...anchor, path: null })).toBe("ratio");
    // ratio = 550 / (3000 - 800) = 0.25; applied to the same room
    expect(to.documentElement.scrollTop).toBeCloseTo(550);
  });
});
