import { describe, expect, it, vi } from "vitest";
import { renderServerMarkdownInto } from "../src/server/markdown";
import { findMarkRanges } from "../src/server/searchMarks";

function render(src: string): HTMLElement {
  const el = document.createElement("div");
  renderServerMarkdownInto(el, src, document);
  return el;
}

describe("server markdown", () => {
  it("preserves consecutive blank lines and their whitespace in plain text", () => {
    for (const text of ["First\n\n \n\nSecond", "\nFirst\n\n", " \n \n"]) {
      expect(render(text).textContent).toBe(text);
    }
  });

  it("preserves UNC paths and Windows filenames that start with punctuation", () => {
    const text = String.raw`See C:\Users\me\.env, D:\build\_cache, \\server\share\guide and "C:\Program Files\app\.env".`;
    expect(render(text).textContent).toBe(text);
  });

  it("preserves apostrophes in Windows directory names", () => {
    const text = String.raw`See C:\Users\O'Neil\_draft.md and \\server\share\O'Neil\.env.`;
    expect(render(text).textContent).toBe(text);
  });

  it("keeps linking uppercase HTTP schemes in existing messages", () => {
    const url = "HTTPS://example.com/abc_";
    expect(render(url).querySelector("a")?.getAttribute("href")).toBe(url);
  });

  it("preserves a wildcard at the end of a bare URL", () => {
    const url = "https://example.com/search?pattern=report*";
    expect(render(`Search ${url}.`).querySelector("a")?.getAttribute("href")).toBe(url);
    const italic = render("*https://example.com/search?pattern=report*");
    expect(italic.querySelector("em a")?.getAttribute("href")).toBe(url.slice(0, -1));
  });

  it("does not reuse failed inline closer searches from a link label", () => {
    const el = render("[Label *word and `](https://example.com/) then *italic* and `code`");
    expect(el.querySelector("a")?.textContent).toBe("Label *word and `");
    expect(el.querySelector("em")?.textContent).toBe("italic");
    expect(el.querySelector("code")?.textContent).toBe("code");
  });

  it("does not rescan suffixes for distinct unclosed backtick runs", () => {
    const input = "text " + Array.from({ length: 70 }, (_, i) => "`".repeat(i + 1) + "a ").join("");
    const indexOf = String.prototype.indexOf;
    let searches = 0;
    const spy = vi.spyOn(String.prototype, "indexOf").mockImplementation(function (this: string, search, from) {
      if (this === input && search === "`") searches += 1;
      return indexOf.call(this, search, from);
    });
    try {
      expect(render(input).textContent).toBe(input);
      expect(searches).toBeLessThanOrEqual(70);
    } finally {
      spy.mockRestore();
    }
  });

  it("ends a GFM table before a heading even when it contains a pipe", () => {
    const el = render("| Name | Value |\n| --- | --- |\n| A | B |\nOnly a name\n# Next | steps");
    expect(el.querySelectorAll("tbody tr")).toHaveLength(2);
    expect(el.querySelector("h4")?.textContent).toBe("Next | steps");
  });

  it("counts unbalanced trailing link parentheses in one pass", () => {
    const url = "https://example.com/a(b)";
    const urlIterator = String.prototype[Symbol.iterator];
    let traversals = 0;
    const spy = vi.spyOn(String.prototype, Symbol.iterator).mockImplementation(function (this: string) {
      if (this.startsWith(url)) traversals += 1;
      return urlIterator.call(this);
    });
    try {
      const text = url + ")".repeat(80);
      const el = render(text);
      expect(el.textContent).toBe(text);
      expect(el.querySelector("a")?.textContent).toBe(url);
      expect(traversals).toBeLessThanOrEqual(2);
    } finally {
      spy.mockRestore();
    }
  });

  it("reads long backtick fence info containing a stray backtick as literal text promptly", () => {
    const line = "```" + "x".repeat(48_000) + "`";
    const started = performance.now();
    expect(render(line).textContent).toBe(line);
    expect(performance.now() - started).toBeLessThan(300);
  });

  it("reads a long indented malformed table delimiter as literal text promptly", () => {
    const text = "First | Second\n" + " ".repeat(36_000) + "not-a-delimiter";
    const started = performance.now();
    expect(render(text).textContent).toBe(text);
    expect(performance.now() - started).toBeLessThan(300);
  });

  it("reads a long heading with internal whitespace promptly", () => {
    const heading = "First" + " ".repeat(36_000) + "Second";
    const started = performance.now();
    expect(render(`# ${heading} ###`).querySelector("h4")?.textContent).toBe(heading);
    expect(performance.now() - started).toBeLessThan(300);
  });

  it("renders ragged table padding without multiplying empty DOM cells", () => {
    const columns = 24;
    const row = `|${" x |".repeat(columns)}`;
    const divider = `|${" --- |".repeat(columns)}`;
    const el = render([row, divider, ...Array<string>(24).fill("| populated |")].join("\n"));
    const cells = [...el.querySelectorAll<HTMLTableCellElement>("tbody tr:first-child td")];
    expect(el.querySelectorAll("tbody td")).toHaveLength(48);
    expect(cells.map((cell) => cell.colSpan)).toEqual([1, 23]);
  });

  it("preserves two-space list nesting after blank lines under ordered items", () => {
    const el = render("10. First\n\n  - Second\n\n    - Third\n11. Fourth");
    expect(el.querySelector("ol > li > ul > li > ul > li")?.textContent).toBe("Third");
    expect(el.querySelectorAll("ol > li")).toHaveLength(2);
  });

  it("keeps plain text and line breaks literal", () => {
    const el = render("first\nsecond");
    expect(el.textContent).toBe("first\nsecond");
    expect(el.children).toHaveLength(1);
    expect(render("a\r\nb").textContent).toBe("a\nb");
  });

  it("linkifies bare URLs with the sentence punctuation peeled", () => {
    const el = render("see https://example.com/x_y_z. ok (https://a.com/Foo_(bar)) https://youtu.be/abc123_");
    const links = el.querySelectorAll("a");
    expect(links).toHaveLength(3);
    expect(links[0]?.getAttribute("href")).toBe("https://example.com/x_y_z");
    expect(links[1]?.getAttribute("href")).toBe("https://a.com/Foo_(bar)");
    expect(links[2]?.getAttribute("href")).toBe("https://youtu.be/abc123_");
    expect(el.querySelector("em")).toBeNull();
    expect(links[0]?.rel).toBe("noopener noreferrer");
  });

  it("keeps closing square brackets outside bare links but preserves IPv6 brackets", () => {
    const text = "[https://example.com] [http://[::1]]";
    const el = render(text);
    expect([...el.querySelectorAll("a")].map((a) => a.getAttribute("href")))
      .toEqual(["https://example.com", "http://[::1]"]);
    expect(el.textContent).toBe(text);
  });

  it("only draws http(s) links", () => {
    for (const bad of ["javascript:alert(1)", "data:text/html,x", "vbscript:x", "/rel"]) {
      const el = render(`[x](${bad})`);
      expect(el.querySelector("a")).toBeNull();
      expect(el.textContent).toBe(`[x](${bad})`);
    }
    const ok = render('[x](https://e.com/Foo_(bar) "t")');
    expect(ok.querySelector("a")?.getAttribute("href")).toBe("https://e.com/Foo_(bar)");
    expect(ok.querySelector("a")?.title).toBe("t");
  });

  it("keeps square brackets inside inline code from ending a link label", () => {
    const el = render("[Type `]` to exit](https://example.com/help)");
    const anchor = el.querySelector("a");
    expect(anchor?.getAttribute("href")).toBe("https://example.com/help");
    expect(anchor?.textContent).toBe("Type ] to exit");
    expect(anchor?.querySelector("code")?.textContent).toBe("]");
  });

  it("keeps a Markdown link intact inside emphasis when its label or destination contains delimiters", () => {
    const url = "https://example.com/search?pattern=**";
    const el = render(`**See [the **search** results](${url})**`);
    const anchor = el.querySelector("strong > a");
    expect(anchor?.getAttribute("href")).toBe(url);
    expect(anchor?.textContent).toBe("the search results");
    expect(anchor?.querySelector("strong")?.textContent).toBe("search");

    const t0 = performance.now();
    const unclosed = "*a **b ***c _d __e ___f ~~g " + "[".repeat(1500);
    expect(render(unclosed).textContent).toBe(unclosed);
    expect(performance.now() - t0).toBeLessThan(400);
  });

  it("never produces markup from hostile text", () => {
    const el = render("<img src=x onerror=alert(1)> <script>x</script> **<b>hi</b>**");
    expect(el.querySelector("img,script,b")).toBeNull();
    expect(el.querySelector("strong")?.textContent).toBe("<b>hi</b>");
    expect(el.querySelectorAll("[style]")).toHaveLength(0);
  });

  it("emphasis, code and strikethrough", () => {
    const el = render("**b** *i* ***bi*** ~~s~~ `c` ``a ` b``");
    expect(el.querySelectorAll("strong")).toHaveLength(2);
    expect(el.querySelectorAll("em")).toHaveLength(2);
    expect(el.querySelector("del")?.textContent).toBe("s");
    const codes = el.querySelectorAll("code");
    expect(codes[0]?.textContent).toBe("c");
    expect(codes[1]?.textContent).toBe("a ` b");
  });

  it("leaves snake_case, env names and Windows paths alone", () => {
    for (const s of ["snake_case_words", "CMD_SESSION_ID and X_Y_Z", "C:\\Users\\josh", "2 * 3 * 4"]) {
      const el = render(s);
      expect(el.textContent).toBe(s);
      expect(el.querySelector("em,strong")).toBeNull();
    }
    expect(render("\\*lit\\*").textContent).toBe("*lit*");
  });

  it("headings, rules, quotes", () => {
    const el = render("# One\n###### Six\n#nope\n---\n> q\n> > deep");
    expect(el.querySelector("h4.wx-srv-md-h1")?.textContent).toBe("One");
    expect(el.querySelector("h6.wx-srv-md-h6")).not.toBeNull();
    expect(el.querySelector("hr")).not.toBeNull();
    expect(el.querySelectorAll("blockquote")).toHaveLength(2);
    expect(el.textContent).toContain("#nope");
  });

  it("fences, including longer fences with inner fences", () => {
    const el = render("````js\n```\ninner\n```\n````\nafter");
    const code = el.querySelector("pre code");
    expect(code?.textContent).toBe("```\ninner\n```");
    expect((code as HTMLElement).dataset["lang"]).toBe("js");
    expect(el.querySelector("p")?.textContent).toBe("after");
    expect(render("~~~\n**x**\n~~~").querySelector("strong")).toBeNull();
    expect(render("```\nunclosed **x**").querySelector("pre")?.textContent).toBe("unclosed **x**");
  });

  it("tables", () => {
    const el = render("| a | b |\n|:--|--:|\n| `x\\|y` | 1\\|2 |\n| z | 2 |");
    expect(el.querySelector("div.wx-srv-md-table-wrap table")).not.toBeNull();
    expect(el.querySelectorAll("th")).toHaveLength(2);
    expect(el.querySelectorAll("tbody tr")).toHaveLength(2);
    expect(el.querySelector("th.wx-srv-md-align-left")).not.toBeNull();
    expect(el.querySelectorAll("td.wx-srv-md-align-right")).toHaveLength(2);
    expect(el.querySelector("td code")?.textContent).toBe("x|y");
  });

  it("lists, nesting, ordered start and task items", () => {
    const el = render("- a\n  - b\n- [x] done\n- [ ] todo\n\n3. three\n4. four");
    expect(el.querySelectorAll("ul")).toHaveLength(2);
    const boxes = el.querySelectorAll<HTMLInputElement>("input.wx-srv-md-task-check");
    expect(boxes).toHaveLength(2);
    expect(boxes[0]?.checked).toBe(true);
    expect(boxes[0]?.disabled).toBe(true);
    expect(boxes[1]?.checked).toBe(false);
    expect((el.querySelector("ol") as HTMLOListElement).start).toBe(3);
    expect(el.querySelectorAll("ol li")).toHaveLength(2);

    const deep = render("1. first\n  - sub A\n    - sub B");
    expect(deep.querySelector("ol > li > ul > li > ul > li")?.textContent).toBe("sub B");
  });

  it("renders a fence that starts a list item as one code block", () => {
    const text = "1. ````js\n   ```\n   const n = 1;\n   ```\n   ````\n2. Done";
    const el = render(text);
    expect(el.querySelectorAll("ol > li")).toHaveLength(2);
    expect(el.querySelectorAll("pre")).toHaveLength(1);
    expect(el.querySelector("ol > li > pre > code")?.textContent).toBe("```\nconst n = 1;\n```");
  });

  it("paragraph break parity and no stray text between blocks", () => {
    const src = "para one\n\npara two https://example.com/x";
    const el = render(src);
    expect(el.textContent).toBe(src);
    expect(el.childNodes).toHaveLength(1);
    expect(el.querySelectorAll("a")).toHaveLength(1);

    const blocks = render("# Heading\n\npara after heading");
    expect([...blocks.childNodes].every((n) => n.nodeType === Node.ELEMENT_NODE)).toBe(true);
  });

  it("is searchable", () => {
    const el = render("hello **world** foo");
    el.className = "wx-srv-bubble-text";
    const host = document.createElement("div");
    host.appendChild(el);
    expect(findMarkRanges(host, ["world"])).toHaveLength(1);
  });

  it("stays linear on unclosed delimiters", () => {
    for (const unit of ["**a ", "*a ", "[a](", "`a ", "_a ", "~~a ", "[[a]", "> "]) {
      const t0 = performance.now();
      render(unit.repeat(Math.ceil(5000 / unit.length)));
      expect(performance.now() - t0).toBeLessThan(1500);
    }
  });
});
