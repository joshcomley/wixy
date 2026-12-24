import { describe, expect, it } from "vitest";
import { renderServerMarkdownInto } from "../../src/server/markdown";
import { quoteRangeOf, sliceQuote } from "../../src/server/quoteRange";

/** Renders `source`, selects the `nth` on-screen `words`, and returns the part of the source quoted. */
function quoted(source: string, words: string, nth = 0): string | null {
  const container = document.createElement("div");
  document.body.replaceChildren(container);
  renderServerMarkdownInto(container, source, document, true);
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  const spots: { node: Node; offset: number }[] = [];
  let seen = "";
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const text = node.nodeValue ?? "";
    for (let i = 0; i < text.length; i += 1) spots.push({ node, offset: i });
    seen += text;
  }
  let at = seen.indexOf(words);
  for (let i = 0; i < nth; i += 1) at = seen.indexOf(words, at + 1);
  expect(at, `"${words}" is not on screen in "${seen}"`).toBeGreaterThanOrEqual(0);
  const first = spots[at]!;
  const last = spots[at + words.length - 1]!;
  const range = document.createRange();
  range.setStart(first.node, first.offset);
  range.setEnd(last.node, last.offset + 1);
  const quote = quoteRangeOf(range, container, source);
  return quote === null ? null : sliceQuote(source, quote);
}

describe("quoteRangeOf", () => {
  it("quotes plain words, whichever copy of them was selected", () => {
    expect(quoted("one two one two", "two", 1)).toBe("two");
    const source = "a cat, a dog";
    const container = document.createElement("div");
    renderServerMarkdownInto(container, source, document, true);
    const node = container.querySelector("p")!.firstChild!;
    const range = document.createRange();
    range.setStart(node, 7);
    range.setEnd(node, 8);
    expect(quoteRangeOf(range, container, source)).toEqual({ start: 7, end: 8 });
  });

  it("counts in code points, as the server does", () => {
    const source = "🎉🎉 later";
    const container = document.createElement("div");
    renderServerMarkdownInto(container, source, document, true);
    const node = container.querySelector("p")!.firstChild!;
    const range = document.createRange();
    range.setStart(node, 5);
    range.setEnd(node, 10);
    expect(quoteRangeOf(range, container, source)).toEqual({ start: 3, end: 8 });
  });

  it("drops the blank space around the words", () => {
    expect(quoted("one two three", " two ")).toBe("two");
    expect(quoted("one two", " ")).toBeNull();
  });

  it("sees through Markdown", () => {
    expect(quoted("some **bold words** here", "bold")).toBe("bold");
    expect(quoted("some **bold words** here", "words here")).toBe("words** here");
    expect(quoted("- first\n- second item", "second")).toBe("second");
    expect(quoted("> said\n> twice", "twice")).toBe("twice");
    expect(quoted("a \\* star here", "star")).toBe("star");
    expect(quoted("a \\* star here", "* star")).toBe("* star");
    expect(quoted("first line\n\nsecond line", "line\n\nsecond")).toBe("line\n\nsecond");
  });

  it("is not fooled by a link's address, which is not on screen", () => {
    expect(quoted("see [the page](https://a.example/a-map) a map", "a map")).toBe("a map");
    expect(quoted("see [**the page**](https://a.example/a) a", " a", 0)).toBe("a");
  });

  it("maps displayed text past hidden Markdown even when the hidden source repeats it", () => {
    expect(quoted("see [page](https://a.example/ \"title) **word\") **word** tail", "word tail")).toBe("word** tail");
    expect(quoted("> said\n> twice\n\n```hi\nhi there\n```", "hi there")).toBe("hi there");
    expect(quoted("```hi\nhi\n```\nnext", "hinext")).toBe("hi\n```\nnext");
    expect(quoted("- [x] x\n- next", "xnext")).toBe("x\n- next");
    expect(quoted("a | b\n--- | ---\n`x\\|y` | later", "|y")).toBe("|y");
    expect(quoted("a***b*** \\* a", "* a")).toBe("* a");
  });

});
