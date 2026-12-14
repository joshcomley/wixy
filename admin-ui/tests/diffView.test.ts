// The review drawer's list-value rendering (decisions/00081): a whole-array
// op (opening hours, footer links, treatment cards) must read as human
// per-item lines — "Wednesday: value: By phone enquiry → Closed" — never as a
// raw `JSON.stringify` dump, which is what a total-layman site owner was
// asked to review before this existed.

import { describe, expect, it } from "vitest";
import type { PublishDiffEntry } from "../src/api";
import { renderDiffGroups } from "../src/diffView";

function render(entries: PublishDiffEntry[]): HTMLElement {
  return renderDiffGroups({ _global: entries }, { emptyText: "No content edits to review." });
}

const HOURS_OLD = [
  { closed: false, day: "Monday", value: "10:00 – 19:00" },
  { closed: true, day: "Wednesday", value: "By phone enquiry" },
  { closed: true, day: "Sunday", value: "Closed" },
];
const HOURS_NEW = [
  { closed: false, day: "Monday", value: "10:00 – 19:00" },
  { closed: true, day: "Wednesday", value: "Closed" },
  { closed: true, day: "Sunday", value: "Closed" },
];

describe("renderDiffGroups — list entries", () => {
  it("renders a changed list item as a labelled field line, not raw JSON", () => {
    const el = render([{ key: "hours", kind: "list", old: HOURS_OLD, new: HOURS_NEW }]);

    expect(el.textContent).not.toContain('{"');
    const lines = [...el.querySelectorAll(".wx-diff-list-line")].map((l) =>
      l.textContent?.replace(/\s+/g, " ").trim(),
    );
    expect(lines).toEqual(["Wednesday: value: By phone enquiry → Closed"]);
  });

  it("summarises added and removed items instead of dumping them", () => {
    const el = render([
      {
        key: "hours",
        kind: "list",
        old: HOURS_OLD.slice(0, 1),
        new: HOURS_OLD.slice(0, 2),
      },
    ]);
    const text = el.textContent ?? "";
    expect(text).toContain("Added: Wednesday, By phone enquiry");
    expect(text).not.toContain('{"');

    const removed = render([
      { key: "hours", kind: "list", old: HOURS_OLD.slice(0, 2), new: HOURS_OLD.slice(0, 1) },
    ]);
    expect(removed.textContent).toContain("Removed: Wednesday, By phone enquiry");
  });

  it("labels items by an identity-ish key (day/title/label/name) when present", () => {
    const el = render([
      {
        key: "footer.legal",
        kind: "list",
        old: [{ label: "Privacy", href: "/policies.html" }],
        new: [{ label: "Privacy", href: "/privacy" }],
      },
    ]);
    const lines = [...el.querySelectorAll(".wx-diff-list-line")].map((l) => l.textContent);
    expect(lines).toEqual(["Privacy: href: /policies.html → /privacy"]);
  });

  it("treats a null side as all-added / all-removed", () => {
    const el = render([{ key: "hours", kind: "list", old: null, new: HOURS_OLD.slice(0, 1) }]);
    expect(el.textContent).toContain("Added: Monday, 10:00 – 19:00");
  });

  it("caps long lists with an overflow note", () => {
    const many = (suffix: string) =>
      Array.from({ length: 15 }, (_, i) => ({ day: `Day ${i}`, value: `open ${suffix}` }));
    const el = render([{ key: "hours", kind: "list", old: many("old"), new: many("new") }]);
    expect(el.querySelectorAll(".wx-diff-list-line:not(.wx-diff-list-more)").length).toBe(10);
    expect(el.textContent).toContain("…and 5 more");
  });

  it("falls back to the item-count summary when a side isn't an array", () => {
    const el = render([{ key: "hours", kind: "list", old: "not-an-array", new: HOURS_OLD }]);
    expect(el.textContent).toContain("3 item(s)");
  });

  it("keeps the old plain old → new row for non-list kinds", () => {
    const el = render([{ key: "brand.line1", kind: "text", old: "Old", new: "New" }]);
    expect(el.querySelector(".wx-diff-list-line")).toBeNull();
    const values = [...el.querySelectorAll(".wx-diff-value")].map((v) => v.textContent);
    expect(values).toEqual(["Old", "New"]);
  });
});

// -- Readable layout (decisions/00219) -----------------------------------------------------

describe("renderDiffGroups — readable rows", () => {
  const text = (el: Element | null | undefined): string => el?.textContent?.trim() ?? "";

  it("uses the page's human title as the group heading", () => {
    const el = renderDiffGroups(
      { "skin-boosters": [{ key: "intro.title", kind: "text", old: "A", new: "B" }] },
      { emptyText: "none", titles: { "skin-boosters": "Skin Boosters" } },
    );
    expect(text(el.querySelector(".wx-diff-group h4"))).toBe("Skin Boosters");
  });

  it("falls back to a de-slugged heading, and Whole site for _global", () => {
    const el = renderDiffGroups(
      {
        "skin-boosters": [{ key: "a", kind: "text", old: "x", new: "y" }],
        _global: [{ key: "b", kind: "text", old: "x", new: "y" }],
      },
      { emptyText: "none" },
    );
    expect([...el.querySelectorAll("h4")].map((h) => h.textContent)).toEqual([
      "Skin Boosters",
      "Whole site",
    ]);
  });

  it("shows the server label and hint instead of the raw key", () => {
    const el = renderDiffGroups(
      {
        index: [
          {
            key: "intro.body1",
            kind: "text",
            old: "A",
            new: "B",
            label: "Paragraph 1",
            hint: "Section “Quality from within”",
          },
        ],
      },
      { emptyText: "none" },
    );
    expect(text(el.querySelector(".wx-diff-key"))).toBe("Paragraph 1");
    expect(text(el.querySelector(".wx-diff-hint"))).toBe("Section “Quality from within”");
    expect(el.textContent).not.toContain("intro.body1");
  });

  it("falls back to a de-camel-cased key with no label", () => {
    const el = renderDiffGroups(
      { index: [{ key: "pageHero.draftFlag", kind: "text", old: "A", new: "B" }] },
      { emptyText: "none" },
    );
    expect(text(el.querySelector(".wx-diff-key"))).toBe("Draft flag");
  });

  it("stacks a Before block then an After block", () => {
    const el = renderDiffGroups(
      { index: [{ key: "a.b", kind: "text", old: "Old words", new: "New words" }] },
      { emptyText: "none" },
    );
    const sides = [...el.querySelectorAll(".wx-diff-side")];
    expect(sides.map((s) => text(s.querySelector(".wx-diff-side-title")))).toEqual([
      "Before",
      "After",
    ]);
    expect(el.querySelector(".wx-diff-pair")?.children).toHaveLength(2);
  });

  it("highlights removed and added words", () => {
    const el = renderDiffGroups(
      {
        index: [
          { key: "a.b", kind: "text", old: "Deep hydration glow", new: "Deep hydration and glow" },
        ],
      },
      { emptyText: "none" },
    );
    expect([...el.querySelectorAll("del.wx-diff-removed")].map((n) => n.textContent)).toEqual([]);
    expect(text(el.querySelector("ins.wx-diff-added"))).toBe("and");
    const values = [...el.querySelectorAll(".wx-diff-value")].map((v) => v.textContent);
    expect(values).toEqual(["Deep hydration glow", "Deep hydration and glow"]);

    const swapped = renderDiffGroups(
      { index: [{ key: "a.b", kind: "text", old: "New treatment page", new: "Skin Boosters page" }] },
      { emptyText: "none" },
    );
    expect(text(swapped.querySelector("del.wx-diff-removed"))).toBe("New treatment");
    expect(text(swapped.querySelector("ins.wx-diff-added"))).toBe("Skin Boosters");
  });

  it("shows plain text when the two sides share no words", () => {
    const el = renderDiffGroups(
      { index: [{ key: "a.b", kind: "text", old: "Alpha", new: "Beta" }] },
      { emptyText: "none" },
    );
    expect(el.querySelector(".wx-diff-added, .wx-diff-removed")).toBeNull();
  });

  it("reads 'Marked as done' for a cleared owner note", () => {
    const el = renderDiffGroups(
      {
        "skin-boosters": [
          {
            key: "draftFlag",
            kind: "text",
            old: "New treatment page — Purdi to review",
            new: "",
            label: "Note for you (never shown on your website)",
            previewOnly: true,
          },
        ],
      },
      { emptyText: "none" },
    );
    expect(text(el.querySelector(".wx-diff-done"))).toBe("Marked as done");
    expect(el.querySelector(".wx-diff-pair")).toBeNull();
    expect(text(el.querySelector(".wx-diff-key"))).toBe("Note for you (never shown on your website)");
  });

  it("keeps a retyped owner note clearly labelled as a note", () => {
    const el = renderDiffGroups(
      {
        "skin-boosters": [
          {
            key: "draftFlag",
            kind: "text",
            old: "New treatment page",
            new: "Skin Boosters",
            label: "Note for you (never shown on your website)",
            previewOnly: true,
          },
        ],
      },
      { emptyText: "none" },
    );
    expect(el.querySelector(".wx-diff-row-note")).not.toBeNull();
    expect(text(el.querySelector(".wx-diff-note-hint"))).toContain("not text for your website");
    expect(el.querySelector(".wx-diff-pair")).not.toBeNull();
  });

  it("shows images as thumbnails inside Before/After", () => {
    const el = renderDiffGroups(
      {
        index: [
          {
            key: "hero.bg",
            kind: "bg",
            old: { src: "images/a.jpg", alt: "" },
            new: { src: "images/b.jpg", alt: "" },
            label: "Background picture",
          },
        ],
      },
      { emptyText: "none" },
    );
    expect(el.querySelectorAll(".wx-diff-side img.wx-diff-thumb")).toHaveLength(2);
  });
});

describe("wordDiff punctuation", () => {
  it("highlights only the added ', your nurse', not the whole word before the comma", () => {
    const el = renderDiffGroups(
      { index: [{ key: "a.b", kind: "text", old: "Meet Purdi", new: "Meet Purdi, your nurse" }] },
      { emptyText: "none" },
    );
    expect(el.querySelectorAll("del.wx-diff-removed")).toHaveLength(0);
    expect(el.querySelector("ins.wx-diff-added")?.textContent).toBe(", your nurse");
  });
});
