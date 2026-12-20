// Server-chat Markdown rendering (paste-and-render). XSS-safe by construction: every node is
// made with createElement / createTextNode / textContent — never innerHTML, outerHTML,
// insertAdjacentHTML or inline `style` — so message text, however hostile, can only ever become
// literal characters or a fixed set of elements carrying fixed class names. Only http(s) URLs
// become links (`rel="noopener noreferrer"`, `target="_blank"`). No dependencies. Plain text with
// no Markdown syntax renders as text nodes whose concatenation equals the input (line breaks are
// literal "\n" inside `white-space: pre-wrap` paragraphs), so search marks and copy keep working.
// The AI chat has its own `../markdown.ts`; this one is deliberately separate.

const MAX_QUOTE_DEPTH = 8;
const MAX_LIST_DEPTH = 6;
const MAX_INLINE_DEPTH = 6;
const MAX_LABEL_SCAN = 1000;
const MAX_URL_SCAN = 2000;

const ESCAPABLE = "\\`*_~[]()#+-.!|>";
const BARE_URL_RE = /https?:\/\/[^\s<>"']+/y;
const HTTP_URL_RE = /^https?:\/\/[^\s<>"'\u0000-\u001f]+$/i;
const ALNUM_RE = /[\p{L}\p{N}]/u;

const FENCE_RE = /^ {0,3}(`{3,}|~{3,})[ \t]*([^\s`]*)[^`]*$/;
const HEADING_RE = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
const HR_RE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const QUOTE_RE = /^ {0,3}>/;
const LIST_RE = /^([ \t]*)([-*+]|\d{1,9}[.)])[ \t]+(\S.*)$/;
const TABLE_DELIM_RE = /^[ \t]*\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;

interface ListMatch {
  indent: number;
  marker: string;
  ordered: boolean;
  /** Column where the item's content starts, relative to the line start. */
  contentIndent: number;
  content: string;
}

function indentWidth(line: string): number {
  let w = 0;
  for (const ch of line) {
    if (ch === " ") w += 1;
    else if (ch === "\t") w += 4;
    else break;
  }
  return w;
}

function isBlank(line: string): boolean {
  return line.trim() === "";
}

function listMatch(line: string): ListMatch | null {
  const m = LIST_RE.exec(line);
  if (m === null) return null;
  const lead = m[1] ?? "";
  const marker = m[2] ?? "";
  const content = m[3] ?? "";
  const indent = indentWidth(lead);
  const contentStart = line.length - content.length;
  const spacing = line.slice(lead.length + marker.length, contentStart);
  return {
    indent,
    marker,
    ordered: /\d/.test(marker),
    contentIndent: indent + marker.length + indentWidth(spacing),
    content,
  };
}

function stripIndent(line: string, width: number): string {
  let w = 0;
  let i = 0;
  while (i < line.length && w < width) {
    const ch = line[i];
    if (ch === " ") w += 1;
    else if (ch === "\t") w += 4;
    else break;
    i += 1;
  }
  return line.slice(i);
}

/** True when `line` starts a block that may interrupt a paragraph. */
function interruptsParagraph(line: string): boolean {
  if (FENCE_RE.test(line)) return true;
  if (HR_RE.test(line)) return true;
  if (QUOTE_RE.test(line)) return true;
  const h = HEADING_RE.exec(line);
  if (h !== null && (h[2] !== undefined || /^ {0,3}#{1,6}[ \t]*$/.test(line))) return true;
  const l = listMatch(line);
  if (l !== null && (!l.ordered || /^1[.)]$/.test(l.marker))) return true;
  return false;
}

// ---------------------------------------------------------------------------------------------
// Inline
// ---------------------------------------------------------------------------------------------

interface InlineState {
  doc: Document;
  /** Delimiters for which a closer search already reached the end of the text empty-handed. */
  failed: Set<string>;
}

function isAlnumAt(s: string, i: number): boolean {
  if (i < 0 || i >= s.length) return false;
  return ALNUM_RE.test(s.charAt(i));
}

function isSpaceAt(s: string, i: number): boolean {
  if (i < 0 || i >= s.length) return true;
  return /\s/.test(s.charAt(i));
}

function runLength(s: string, i: number): number {
  const c = s.charAt(i);
  let j = i;
  while (j < s.length && s.charAt(j) === c) j += 1;
  return j - i;
}

/** Index just past the closing backtick run of exactly `n` ticks, searching from `from`; -1 if none. */
function findCodeEnd(s: string, from: number, n: number, st: InlineState): number {
  const key = "`" + String(n);
  if (st.failed.has(key)) return -1;
  let j = from;
  while (j < s.length) {
    const k = s.indexOf("`", j);
    if (k === -1) break;
    const len = runLength(s, k);
    if (len === n) return k;
    j = k + len;
  }
  st.failed.add(key);
  return -1;
}

/** Position of the closer of an emphasis-style delimiter, or -1. */
function findCloser(s: string, from: number, ch: string, n: number, st: InlineState): number {
  const key = ch + String(n);
  if (st.failed.has(key)) return -1;
  let j = from;
  while (j < s.length) {
    const c = s.charAt(j);
    if (c === "\\") {
      j += 2;
      continue;
    }
    if (c === "`") {
      const len = runLength(s, j);
      const end = findCodeEnd(s, j + len, len, st);
      j = end === -1 ? j + len : end + len;
      continue;
    }
    if (c === ch) {
      const len = runLength(s, j);
      if (len === n && j > from && !isSpaceAt(s, j - 1)) {
        const after = j + len;
        if (ch !== "_" || !isAlnumAt(s, after)) return j;
      }
      j += len;
      continue;
    }
    j += 1;
  }
  st.failed.add(key);
  return -1;
}

/** Index of the `]` matching the `[` at `open`, or -1. */
function findLabelEnd(s: string, open: number): number {
  let depth = 0;
  const limit = Math.min(s.length, open + MAX_LABEL_SCAN);
  for (let j = open; j < limit; j += 1) {
    const c = s.charAt(j);
    if (c === "\\") {
      j += 1;
    } else if (c === "[") {
      depth += 1;
    } else if (c === "]") {
      depth -= 1;
      if (depth === 0) return j;
    }
  }
  return -1;
}

interface ParsedDest {
  url: string;
  title: string | null;
  /** Index just past the closing `)`. */
  end: number;
}

/** Parses `(url "title")` starting at the `(` at `open`. */
function parseDest(s: string, open: number): ParsedDest | null {
  const limit = Math.min(s.length, open + MAX_URL_SCAN);
  let j = open + 1;
  while (j < limit && /[ \t]/.test(s.charAt(j))) j += 1;
  const urlStart = j;
  let parens = 0;
  while (j < limit) {
    const c = s.charAt(j);
    if (/\s/.test(c)) break;
    if (c === "(") parens += 1;
    else if (c === ")") {
      if (parens === 0) break;
      parens -= 1;
    }
    j += 1;
  }
  if (j >= limit) return null;
  const url = s.slice(urlStart, j);
  while (j < limit && /[ \t]/.test(s.charAt(j))) j += 1;
  let title: string | null = null;
  const q = s.charAt(j);
  if (q === '"' || q === "'") {
    const close = s.indexOf(q, j + 1);
    if (close === -1 || close >= limit) return null;
    title = s.slice(j + 1, close);
    j = close + 1;
    while (j < limit && /[ \t]/.test(s.charAt(j))) j += 1;
  }
  if (s.charAt(j) !== ")") return null;
  return { url, title, end: j + 1 };
}

function countChar(s: string, ch: string): number {
  let n = 0;
  for (const c of s) if (c === ch) n += 1;
  return n;
}

/** Splits a bare-URL match into the link and the sentence punctuation that trails it. */
function peelUrl(raw: string): { url: string; trailing: string } {
  let url = raw;
  let trailing = "";
  for (;;) {
    const last = url.slice(-1);
    if (last === "") break;
    if (".,!?;:'\"]*".includes(last)) {
      // fallthrough to peel
    } else if (last === ")") {
      if (countChar(url, "(") >= countChar(url, ")")) break;
    } else {
      break;
    }
    trailing = last + trailing;
    url = url.slice(0, -1);
  }
  return { url, trailing };
}

function renderInline(
  container: HTMLElement,
  s: string,
  st: InlineState,
  depth: number,
  inLink: boolean,
): void {
  const doc = st.doc;
  let buf = "";
  const flush = (): void => {
    if (buf !== "") {
      container.appendChild(doc.createTextNode(buf));
      buf = "";
    }
  };
  const wrap = (tag: "em" | "strong" | "del", cls: string, inner: string): HTMLElement => {
    const node = doc.createElement(tag);
    node.className = cls;
    renderInline(node, inner, st, depth + 1, inLink);
    return node;
  };

  let i = 0;
  while (i < s.length) {
    const c = s.charAt(i);

    if (c === "\\" && i + 1 < s.length && ESCAPABLE.includes(s.charAt(i + 1))) {
      buf += s.charAt(i + 1);
      i += 2;
      continue;
    }

    if (c === "`") {
      const n = runLength(s, i);
      const end = findCodeEnd(s, i + n, n, st);
      if (end === -1) {
        buf += s.slice(i, i + n);
        i += n;
        continue;
      }
      let code = s.slice(i + n, end);
      if (code.length > 2 && code.startsWith(" ") && code.endsWith(" ") && code.trim() !== "") {
        code = code.slice(1, -1);
      }
      flush();
      const node = doc.createElement("code");
      node.className = "wx-srv-md-inline-code";
      node.textContent = code;
      container.appendChild(node);
      i = end + n;
      continue;
    }

    if (c === "h" && !inLink && !isAlnumAt(s, i - 1)) {
      BARE_URL_RE.lastIndex = i;
      const m = BARE_URL_RE.exec(s);
      if (m !== null) {
        const { url, trailing } = peelUrl(m[0]);
        if (url.length > "https://".length - 1 && /^https?:\/\/./i.test(url)) {
          flush();
          const a = doc.createElement("a");
          a.href = url;
          a.rel = "noopener noreferrer";
          a.target = "_blank";
          a.textContent = url;
          container.appendChild(a);
          buf += trailing;
          i += m[0].length;
          continue;
        }
      }
    }

    if (c === "[" && depth < MAX_INLINE_DEPTH) {
      const close = findLabelEnd(s, i);
      if (close !== -1 && s.charAt(close + 1) === "(") {
        const dest = parseDest(s, close + 1);
        if (dest !== null) {
          const label = s.slice(i + 1, close);
          if (!inLink && HTTP_URL_RE.test(dest.url) && label.trim() !== "") {
            flush();
            const a = doc.createElement("a");
            a.href = dest.url;
            a.rel = "noopener noreferrer";
            a.target = "_blank";
            if (dest.title !== null && dest.title !== "") a.title = dest.title;
            renderInline(a, label, st, depth + 1, true);
            container.appendChild(a);
          } else {
            // A refused scheme (javascript:, data:, ...) or a relative target stays literal text.
            buf += s.slice(i, dest.end);
          }
          i = dest.end;
          continue;
        }
      }
      buf += c;
      i += 1;
      continue;
    }

    if ((c === "*" || c === "_" || c === "~") && depth < MAX_INLINE_DEPTH) {
      const run = runLength(s, i);
      const n = c === "~" ? (run === 2 ? 2 : 0) : run <= 3 ? run : 0;
      const openOk =
        n > 0 &&
        !isSpaceAt(s, i + n) &&
        (c !== "_" || !isAlnumAt(s, i - 1));
      if (openOk) {
        const closer = findCloser(s, i + n, c, n, st);
        if (closer !== -1) {
          const inner = s.slice(i + n, closer);
          flush();
          if (c === "~") container.appendChild(wrap("del", "wx-srv-md-del", inner));
          else if (n === 1) container.appendChild(wrap("em", "wx-srv-md-em", inner));
          else if (n === 2) container.appendChild(wrap("strong", "wx-srv-md-strong", inner));
          else {
            const strong = doc.createElement("strong");
            strong.className = "wx-srv-md-strong";
            strong.appendChild(wrap("em", "wx-srv-md-em", inner));
            container.appendChild(strong);
          }
          i = closer + n;
          continue;
        }
      }
      buf += s.slice(i, i + run);
      i += run;
      continue;
    }

    buf += c;
    i += 1;
  }
  flush();
}

// ---------------------------------------------------------------------------------------------
// Blocks
// ---------------------------------------------------------------------------------------------

interface BlockCtx {
  doc: Document;
  inline: InlineState;
}

function appendInline(container: HTMLElement, text: string, ctx: BlockCtx): void {
  // One failure memo per rendered run keeps closer searches linear.
  ctx.inline.failed = new Set<string>();
  renderInline(container, text, ctx.inline, 0, false);
}

function splitRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
  const cells: string[] = [];
  let cur = "";
  let i = 0;
  while (i < s.length) {
    const c = s.charAt(i);
    if (c === "\\" && s.charAt(i + 1) === "|") {
      cur += "\\|";
      i += 2;
    } else if (c === "`") {
      const n = runLength(s, i);
      let j = i + n;
      let end = -1;
      while (j < s.length) {
        const k = s.indexOf("`", j);
        if (k === -1) break;
        const len = runLength(s, k);
        if (len === n) {
          end = k;
          break;
        }
        j = k + len;
      }
      if (end === -1) {
        cur += s.slice(i, i + n);
        i += n;
      } else {
        cur += s.slice(i, end + n).replace(/\\\|/g, "|");
        i = end + n;
      }
    } else if (c === "|") {
      cells.push(cur.trim());
      cur = "";
      i += 1;
    } else {
      cur += c;
      i += 1;
    }
  }
  cells.push(cur.trim());
  return cells;
}

function isTableStart(lines: string[], i: number): boolean {
  const head = lines[i];
  const delim = lines[i + 1];
  if (head === undefined || delim === undefined) return false;
  if (!head.includes("|") || !delim.includes("-")) return false;
  if (!TABLE_DELIM_RE.test(delim)) return false;
  return splitRow(head).length === splitRow(delim).length;
}

function renderTable(container: HTMLElement, lines: string[], start: number, ctx: BlockCtx): number {
  const doc = ctx.doc;
  const head = splitRow(lines[start] ?? "");
  const aligns = splitRow(lines[start + 1] ?? "").map((d) => {
    const left = d.startsWith(":");
    const right = d.endsWith(":");
    return left && right ? "center" : right ? "right" : left ? "left" : "";
  });
  const wrapEl = doc.createElement("div");
  wrapEl.className = "wx-srv-md-table-wrap";
  const table = doc.createElement("table");
  table.className = "wx-srv-md-table";
  const makeRow = (cells: string[], tag: "th" | "td"): HTMLTableRowElement => {
    const tr = doc.createElement("tr");
    for (let c = 0; c < head.length; c += 1) {
      const cell = doc.createElement(tag);
      const align = aligns[c] ?? "";
      cell.className = align === "" ? "wx-srv-md-cell" : `wx-srv-md-cell wx-srv-md-align-${align}`;
      appendInline(cell, cells[c] ?? "", ctx);
      tr.appendChild(cell);
    }
    return tr;
  };
  const thead = doc.createElement("thead");
  thead.appendChild(makeRow(head, "th"));
  table.appendChild(thead);
  const tbody = doc.createElement("tbody");
  let i = start + 2;
  while (i < lines.length) {
    const line = lines[i] ?? "";
    if (isBlank(line) || !line.includes("|")) break;
    tbody.appendChild(makeRow(splitRow(line), "td"));
    i += 1;
  }
  if (tbody.childNodes.length > 0) table.appendChild(tbody);
  wrapEl.appendChild(table);
  container.appendChild(wrapEl);
  return i;
}

function renderList(
  container: HTMLElement,
  lines: string[],
  start: number,
  quoteDepth: number,
  listDepth: number,
  ctx: BlockCtx,
): number {
  const doc = ctx.doc;
  const first = listMatch(lines[start] ?? "");
  if (first === null) return start + 1;
  const base = first.indent;
  const list = doc.createElement(first.ordered ? "ol" : "ul");
  list.className = first.ordered ? "wx-srv-md-list wx-srv-md-ol" : "wx-srv-md-list wx-srv-md-ul";
  if (first.ordered) {
    const startNum = Number.parseInt(first.marker, 10);
    if (Number.isFinite(startNum) && startNum !== 1) (list as HTMLOListElement).start = startNum;
  }
  const isSibling = (m: ListMatch | null): m is ListMatch =>
    m !== null && m.indent - base < 2 && m.indent >= base - 1 && m.ordered === first.ordered;

  let i = start;
  while (i < lines.length) {
    const m = listMatch(lines[i] ?? "");
    if (!isSibling(m)) break;
    const itemLines: string[] = [m.content];
    let childStripIndent = m.contentIndent;
    i += 1;
    while (i < lines.length) {
      const line = lines[i] ?? "";
      if (isBlank(line)) {
        let j = i;
        while (j < lines.length && isBlank(lines[j] ?? "")) j += 1;
        const next = lines[j];
        if (next !== undefined && indentWidth(next) >= childStripIndent) {
          for (let k = i; k < j; k += 1) itemLines.push("");
          i = j;
          continue;
        }
        if (next !== undefined && isSibling(listMatch(next))) i = j;
        break;
      }
      const nested = listMatch(line);
      if (nested !== null && nested.indent - base >= 2 && nested.indent < childStripIndent) {
        childStripIndent = nested.indent;
      }
      if (indentWidth(line) >= childStripIndent) {
        itemLines.push(stripIndent(line, childStripIndent));
        i += 1;
        continue;
      }
      if (nested !== null) {
        break;
      }
      if (interruptsParagraph(line)) break;
      itemLines.push(line.trimStart());
      i += 1;
    }
    list.appendChild(renderItem(itemLines, quoteDepth, listDepth, ctx));
  }
  container.appendChild(list);
  return i;
}

function renderItem(itemLines: string[], quoteDepth: number, listDepth: number, ctx: BlockCtx): HTMLElement {
  const doc = ctx.doc;
  const li = doc.createElement("li");
  li.className = "wx-srv-md-li";
  let headEnd = 1;
  while (headEnd < itemLines.length) {
    const line = itemLines[headEnd] ?? "";
    if (isBlank(line) || listMatch(line) !== null || interruptsParagraph(line)) break;
    headEnd += 1;
  }
  let headText = itemLines.slice(0, headEnd).join("\n");
  const task = /^\[([ xX])\][ \t]+(?=\S)/.exec(headText);
  if (task !== null) {
    const box = doc.createElement("input");
    box.type = "checkbox";
    box.className = "wx-srv-md-task-check";
    box.disabled = true;
    box.checked = (task[1] ?? " ") !== " ";
    li.appendChild(box);
    headText = headText.slice(task[0].length);
  }
  appendInline(li, headText, ctx);
  if (headEnd < itemLines.length) {
    parseBlocks(li, itemLines.slice(headEnd), quoteDepth, listDepth + 1, ctx);
  }
  return li;
}

function parseBlocks(
  container: HTMLElement,
  lines: string[],
  quoteDepth: number,
  listDepth: number,
  ctx: BlockCtx,
): void {
  const doc = ctx.doc;
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? "";
    if (isBlank(line)) {
      i += 1;
      continue;
    }

    const fence = FENCE_RE.exec(line);
    if (fence !== null) {
      const marks = fence[1] ?? "```";
      const lang = fence[2] ?? "";
      const ch = marks.charAt(0);
      const closeRe = new RegExp(`^ {0,3}${ch === "`" ? "`" : "~"}{${String(marks.length)},}[ \\t]*$`);
      const body: string[] = [];
      i += 1;
      while (i < lines.length && !closeRe.test(lines[i] ?? "")) {
        body.push(lines[i] ?? "");
        i += 1;
      }
      i += 1; // the closing fence (or past the end for an unclosed one)
      const pre = doc.createElement("pre");
      pre.className = "wx-srv-md-code";
      const code = doc.createElement("code");
      if (lang !== "") code.dataset["lang"] = lang;
      code.textContent = body.join("\n");
      pre.appendChild(code);
      container.appendChild(pre);
      continue;
    }

    const heading = HEADING_RE.exec(line);
    if (heading !== null) {
      const level = (heading[1] ?? "#").length;
      const h = doc.createElement(`h${String(Math.min(level + 3, 6))}` as "h4" | "h5" | "h6");
      h.className = `wx-srv-md-heading wx-srv-md-h${String(level)}`;
      appendInline(h, heading[2] ?? "", ctx);
      container.appendChild(h);
      i += 1;
      continue;
    }

    if (HR_RE.test(line)) {
      const hr = doc.createElement("hr");
      hr.className = "wx-srv-md-hr";
      container.appendChild(hr);
      i += 1;
      continue;
    }

    if (QUOTE_RE.test(line) && quoteDepth < MAX_QUOTE_DEPTH) {
      const inner: string[] = [];
      while (i < lines.length) {
        const q = lines[i] ?? "";
        if (QUOTE_RE.test(q)) {
          inner.push(q.replace(/^ {0,3}> ?/, ""));
        } else if (!isBlank(q) && inner.length > 0 && !interruptsParagraph(q) && !isBlank(inner[inner.length - 1] ?? "")) {
          inner.push(q); // lazy continuation
        } else break;
        i += 1;
      }
      const bq = doc.createElement("blockquote");
      bq.className = "wx-srv-md-quote";
      parseBlocks(bq, inner, quoteDepth + 1, listDepth, ctx);
      container.appendChild(bq);
      continue;
    }

    if (isTableStart(lines, i)) {
      i = renderTable(container, lines, i, ctx);
      continue;
    }

    if (listMatch(line) !== null && listDepth < MAX_LIST_DEPTH) {
      i = renderList(container, lines, i, quoteDepth, listDepth, ctx);
      continue;
    }

    // Paragraph: runs until a blank line or a block that may interrupt it.
    const para: string[] = [line];
    i += 1;
    while (i < lines.length) {
      const next = lines[i] ?? "";
      if (isBlank(next)) break;
      if (interruptsParagraph(next) && !(listDepth >= MAX_LIST_DEPTH && listMatch(next) !== null)) {
        if (!(QUOTE_RE.test(next) && quoteDepth >= MAX_QUOTE_DEPTH)) break;
      }
      para.push(next);
      i += 1;
    }
    const p = doc.createElement("p");
    p.className = "wx-srv-md-p";
    appendInline(p, para.join("\n"), ctx);
    container.appendChild(p);
  }
}

/** Renders `source` as Markdown into `container` (appending). Never uses innerHTML. */
export function renderServerMarkdownInto(
  container: HTMLElement,
  source: string,
  documentRef: Document = container.ownerDocument,
): void {
  const text = source.replace(/\r\n?/g, "\n");
  const ctx: BlockCtx = { doc: documentRef, inline: { doc: documentRef, failed: new Set<string>() } };
  parseBlocks(container, text.split("\n"), 0, 0, ctx);
}
