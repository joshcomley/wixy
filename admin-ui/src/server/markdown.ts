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
const MAX_TABLE_COLUMNS = 1000; // The browser clamps a cell's colSpan to this limit.

const ESCAPABLE = "\\`*_~[]()#+-.!|>";
const BARE_URL_RE = /https?:\/\/[^\s<>"']+/iy;
const HTTP_URL_RE = /^https?:\/\/[^\s<>"'\u0000-\u001f]+$/i;
const WINDOWS_PATH_PREFIX_RE = /(?:[a-z]:\\|\\\\[^\\\s<>:"'/|?*]+\\)/iy;
const WINDOWS_PATH_TAIL_RE = /[^\s<>:"/|?*`]*/y;
const ALNUM_RE = /[\p{L}\p{N}]/u;

const FENCE_RE = /^ {0,3}(`{3,}(?!`)|~{3,}(?!~))(?=[^`]*$)[ \t]*([^\s`]*)/;
const HEADING_RE = /^ {0,3}(#{1,6})(?:[ \t]+([\s\S]*))?$/;
const HR_RE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const QUOTE_RE = /^ {0,3}>/;
const LIST_RE = /^([ \t]*)([-*+]|\d{1,9}[.)])[ \t]+(\S.*)$/;
const TABLE_DIVIDER_RE = /^:?-+:?$/;

class SourceText {
  constructor(
    readonly text: string,
    readonly positions: readonly number[] | null = null,
    readonly end = 0,
  ) {}

  slice(start: number, end = this.text.length): SourceText {
    return new SourceText(this.text.slice(start, end), this.positions?.slice(start, end) ?? null,
      this.positions?.[end] ?? this.end);
  }

  trim(): SourceText {
    return this.slice(this.text.length - this.text.trimStart().length, this.text.trimEnd().length);
  }
}

const EMPTY_TEXT = new SourceText("");
const sourcePositions = new WeakMap<Text, readonly number[]>();

/** UTF-16 offsets into a Markdown text node's original message. */
export function markdownSourcePositions(node: Text): readonly number[] | undefined {
  return sourcePositions.get(node);
}

function appendText(container: HTMLElement, source: SourceText): void {
  if (source.text === "") return;
  const node = container.ownerDocument.createTextNode(source.text);
  if (source.positions !== null) sourcePositions.set(node, source.positions);
  container.appendChild(node);
}

function joinLines(lines: readonly SourceText[]): SourceText {
  const text = lines.map((line) => line.text).join("\n");
  if (!lines.some((line) => line.positions !== null)) return new SourceText(text);
  const positions = lines.flatMap((line, i) =>
    i + 1 === lines.length ? line.positions ?? [] : [...line.positions ?? [], line.positions === null ? -1 : line.end],
  );
  return new SourceText(text, positions, lines.at(-1)?.end);
}

function sourceLines(source: string, mapSource: boolean): SourceText[] {
  let offset = 0;
  const lines = source.split(/(\r\n?|\n)/);
  const result: SourceText[] = [];
  for (let i = 0; i < lines.length; i += 2) {
    const line = lines[i] ?? "";
    const end = offset + line.length;
    const positions = mapSource ? Array.from({ length: line.length }, (_, j) => offset + j) : null;
    result.push(new SourceText(line, positions, end));
    offset = end + (lines[i + 1]?.length ?? 0);
  }
  return result;
}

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

function indentEnd(line: string, width: number): number {
  let w = 0;
  let i = 0;
  while (i < line.length && w < width) {
    const ch = line[i];
    if (ch === " ") w += 1;
    else if (ch === "\t") w += 4;
    else break;
    i += 1;
  }
  return i;
}

/** True when `line` starts a block that may interrupt a paragraph. */
function interruptsParagraph(line: string): boolean {
  if (FENCE_RE.test(line)) return true;
  if (HR_RE.test(line)) return true;
  if (QUOTE_RE.test(line)) return true;
  if (HEADING_RE.test(line)) return true;
  const l = listMatch(line);
  if (l !== null && (!l.ordered || /^1[.)]$/.test(l.marker))) return true;
  return false;
}

// ---------------------------------------------------------------------------------------------
// Inline
// ---------------------------------------------------------------------------------------------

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

/** Index matching backtick runs in one pass, including openers with an escaped first tick. */
function indexCodeClosers(s: string): Map<number, number> {
  const closers = new Map<number, number>();
  const nextRun = new Map<number, number>();
  let end = s.length;
  while (end > 0) {
    const last = s.lastIndexOf("`", end - 1);
    if (last === -1) break;
    let start = last;
    while (start > 0 && s.charAt(start - 1) === "`") start -= 1;
    const length = last - start + 1;
    const close = nextRun.get(length);
    if (close !== undefined) closers.set(start, close);
    if (length > 1 && s.charAt(start - 1) === "\\") {
      const escapedClose = nextRun.get(length - 1);
      if (escapedClose !== undefined) closers.set(start + 1, escapedClose);
    }
    nextRun.set(length, start);
    end = start;
  }
  return closers;
}

type ResolvedLink = { close: number; dest: ParsedDest };

/** Position of the closer of an emphasis-style delimiter, or -1. */
function findCloser(
  s: string,
  from: number,
  ch: string,
  n: number,
  codeClosers: ReadonlyMap<number, number>,
  linkCache: Map<number, ResolvedLink | null> | null,
): number {
  let j = from;
  while (j < s.length) {
    const c = s.charAt(j);
    if (c === "\\") {
      j += 2;
      continue;
    }
    if (c === "`") {
      const len = runLength(s, j);
      j = (codeClosers.get(j) ?? j) + len;
      continue;
    }
    if (c === "[" && linkCache !== null) {
      const link = resolveLinkAt(s, j, codeClosers, linkCache);
      if (link !== null) {
        j = link.dest.end;
        continue;
      }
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
  return -1;
}

/** Index of the `]` matching the `[` at `open`, or -1. */
function findLabelEnd(s: string, open: number, codeClosers: ReadonlyMap<number, number> | null): number {
  let depth = 0;
  const limit = Math.min(s.length, open + MAX_LABEL_SCAN);
  for (let j = open; j < limit; j += 1) {
    const c = s.charAt(j);
    if (c === "\\") {
      j += 1;
    } else if (c === "`" && codeClosers !== null) {
      const end = codeClosers.get(j);
      let next = j + 1;
      while (next < limit && s.charAt(next) === "`") next += 1;
      if (end !== undefined && end >= limit) return -1;
      j = (end !== undefined ? end + next - j : next) - 1;
    } else if (c === "[") {
      depth += 1;
    } else if (c === "]") {
      depth -= 1;
      if (depth === 0) return j;
    }
  }
  return -1;
}

function resolveLinkAt(
  s: string,
  open: number,
  codeClosers: ReadonlyMap<number, number>,
  cache?: Map<number, ResolvedLink | null>,
): ResolvedLink | null {
  const cached = cache?.get(open);
  if (cached !== undefined) return cached;
  for (const closers of [codeClosers, null]) {
    const close = findLabelEnd(s, open, closers);
    if (close !== -1 && s.charAt(close + 1) === "(") {
      const dest = parseDest(s, close + 1);
      if (dest !== null) {
        const resolved = { close, dest };
        cache?.set(open, resolved);
        return resolved;
      }
    }
  }
  cache?.set(open, null);
  return null;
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

function readWindowsPath(s: string, start: number): string | undefined {
  const first = s.charAt(start);
  const quoted = first === '"' || first === "'";
  WINDOWS_PATH_PREFIX_RE.lastIndex = start + Number(quoted);
  if (!WINDOWS_PATH_PREFIX_RE.test(s)) return undefined;
  if (quoted) {
    const close = s.indexOf(first, WINDOWS_PATH_PREFIX_RE.lastIndex);
    if (close === -1 || s.slice(start, close).includes("\n")) return undefined;
    return s.slice(start, close + 1);
  }
  WINDOWS_PATH_TAIL_RE.lastIndex = WINDOWS_PATH_PREFIX_RE.lastIndex;
  WINDOWS_PATH_TAIL_RE.test(s);
  return s.slice(start, WINDOWS_PATH_TAIL_RE.lastIndex);
}

/** Splits a bare-URL match into the link and the sentence punctuation that trails it. */
function peelUrl(raw: string): { url: string; trailing: string } {
  let end = raw.length;
  let imbalance: { parens: number; brackets: number } | null = null;
  while (end > 0) {
    const last = raw.charAt(end - 1);
    if (last === ")" || last === "]") {
      if (imbalance === null) {
        imbalance = { parens: 0, brackets: 0 };
        for (const ch of raw) {
          if (ch === ")") imbalance.parens += 1;
          else if (ch === "(") imbalance.parens -= 1;
          else if (ch === "]") imbalance.brackets += 1;
          else if (ch === "[") imbalance.brackets -= 1;
        }
      }
      const kind = last === ")" ? "parens" : "brackets";
      if (imbalance[kind] <= 0) break;
      imbalance[kind] -= 1;
    } else if (!".,!?;:'\"".includes(last)) {
      break;
    }
    end -= 1;
  }
  return { url: raw.slice(0, end), trailing: raw.slice(end) };
}

function renderInline(
  container: HTMLElement,
  source: SourceText,
  doc: Document,
  depth: number,
  inLink: boolean,
): void {
  const s = source.text;
  const codeClosers = indexCodeClosers(s);
  const linkCache = new Map<number, ResolvedLink | null>();
  // A failed search describes only this string, never a parent or a nested label.
  const failed = new Set<string>();
  let buf = "";
  let positions: number[] | null = source.positions === null ? null : [];
  const add = (start: number, end: number): void => {
    buf += s.slice(start, end);
    if (positions === null || source.positions === null) return;
    for (let j = start; j < end; j += 1) positions.push(source.positions[j]!);
  };
  const flush = (): void => {
    appendText(container, new SourceText(buf, positions));
    buf = "";
    if (positions !== null) positions = [];
  };
  const wrap = (tag: "em" | "strong" | "del", cls: string, inner: SourceText): HTMLElement => {
    const node = doc.createElement(tag);
    node.className = cls;
    renderInline(node, inner, doc, depth + 1, inLink);
    return node;
  };

  let i = 0;
  while (i < s.length) {
    const c = s.charAt(i);

    if (!isAlnumAt(s, i - 1)) {
      const path = readWindowsPath(s, i);
      if (path !== undefined) {
        add(i, i + path.length);
        i += path.length;
        continue;
      }
    }

    if (c === "\\" && i + 1 < s.length && ESCAPABLE.includes(s.charAt(i + 1))) {
      add(i + 1, i + 2);
      i += 2;
      continue;
    }

    if (c === "`") {
      const n = runLength(s, i);
      const end = codeClosers.get(i);
      if (end === undefined) {
        add(i, i + n);
        i += n;
        continue;
      }
      let code = source.slice(i + n, end);
      if (code.text.length > 2 && code.text.startsWith(" ") && code.text.endsWith(" ") && code.text.trim() !== "") {
        code = code.slice(1, -1);
      }
      flush();
      const node = doc.createElement("code");
      node.className = "wx-srv-md-inline-code";
      appendText(node, code);
      container.appendChild(node);
      i = end + n;
      continue;
    }

    if ((c === "h" || c === "H") && !inLink && !isAlnumAt(s, i - 1)) {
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
          appendText(a, source.slice(i, i + url.length));
          container.appendChild(a);
          add(i + url.length, i + url.length + trailing.length);
          i += m[0].length;
          continue;
        }
      }
    }

    if (c === "[" && depth < MAX_INLINE_DEPTH) {
      const resolved = resolveLinkAt(s, i, codeClosers, linkCache);
      if (resolved !== null) {
        const { close, dest } = resolved;
        const label = s.slice(i + 1, close);
        if (!inLink && HTTP_URL_RE.test(dest.url) && label.trim() !== "") {
          flush();
          const a = doc.createElement("a");
          a.href = dest.url;
          a.rel = "noopener noreferrer";
          a.target = "_blank";
          if (dest.title !== null && dest.title !== "") a.title = dest.title;
          renderInline(a, source.slice(i + 1, close), doc, depth + 1, true);
          container.appendChild(a);
        } else {
          // A refused scheme (javascript:, data:, ...) or a relative target stays literal text.
          add(i, dest.end);
        }
        i = dest.end;
        continue;
      }
      add(i, i + 1);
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
        const key = c + String(n);
        const closerLinks = depth + 1 < MAX_INLINE_DEPTH ? linkCache : null;
        const closer = failed.has(key) ? -1 : findCloser(s, i + n, c, n, codeClosers, closerLinks);
        if (closer !== -1) {
          const inner = source.slice(i + n, closer);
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
        failed.add(key);
      }
      add(i, i + run);
      i += run;
      continue;
    }

    add(i, i + 1);
    i += 1;
  }
  flush();
}

// ---------------------------------------------------------------------------------------------
// Blocks
// ---------------------------------------------------------------------------------------------

interface BlockCtx {
  doc: Document;
}

function appendInline(container: HTMLElement, text: SourceText, ctx: BlockCtx): void {
  renderInline(container, text, ctx.doc, 0, false);
}

function splitRow(line: SourceText): SourceText[] {
  let row = line.trim();
  if (row.text.startsWith("|")) row = row.slice(1);
  if (row.text.endsWith("|") && !row.text.endsWith("\\|")) row = row.slice(0, row.text.length - 1);
  const s = row.text;
  const codeClosers = indexCodeClosers(s);
  const cells: SourceText[] = [];
  let cur = "";
  let positions: number[] | null = row.positions === null ? null : [];
  const add = (start: number, end: number): void => {
    cur += s.slice(start, end);
    if (positions === null || row.positions === null) return;
    for (let j = start; j < end; j += 1) positions.push(row.positions[j]!);
  };
  let i = 0;
  while (i < s.length) {
    const c = s.charAt(i);
    if (c === "\\" && s.charAt(i + 1) === "|") {
      add(i, i + 2);
      i += 2;
    } else if (c === "`") {
      const n = runLength(s, i);
      const end = codeClosers.get(i);
      if (end === undefined) {
        add(i, i + n);
        i += n;
      } else {
        // Table parsing unescapes pipes even inside inline code.
        const stop = end + n;
        while (i < stop) {
          if (s.charAt(i) === "\\" && s.charAt(i + 1) === "|") i += 1;
          add(i, i + 1);
          i += 1;
        }
      }
    } else if (c === "|") {
      cells.push(new SourceText(cur, positions).trim());
      cur = "";
      if (positions !== null) positions = [];
      i += 1;
    } else {
      add(i, i + 1);
      i += 1;
    }
  }
  cells.push(new SourceText(cur, positions).trim());
  return cells;
}

function isTableStart(lines: SourceText[], i: number): boolean {
  const head = lines[i];
  const delim = lines[i + 1];
  if (head === undefined || delim === undefined) return false;
  if (!head.text.includes("|") || !delim.text.includes("-")) return false;
  const dividers = splitRow(delim);
  if (!dividers.every((cell) => TABLE_DIVIDER_RE.test(cell.text))) return false;
  const columns = splitRow(head).length;
  return columns <= MAX_TABLE_COLUMNS && columns === dividers.length;
}

function renderTable(container: HTMLElement, lines: SourceText[], start: number, ctx: BlockCtx): number {
  const doc = ctx.doc;
  const head = splitRow(lines[start] ?? EMPTY_TEXT);
  const aligns = splitRow(lines[start + 1] ?? EMPTY_TEXT).map(({ text: d }) => {
    const left = d.startsWith(":");
    const right = d.endsWith(":");
    return left && right ? "center" : right ? "right" : left ? "left" : "";
  });
  const wrapEl = doc.createElement("div");
  wrapEl.className = "wx-srv-md-table-wrap";
  const table = doc.createElement("table");
  table.className = "wx-srv-md-table";
  const makeRow = (cells: SourceText[], tag: "th" | "td"): HTMLTableRowElement => {
    const tr = doc.createElement("tr");
    const count = Math.min(cells.length, head.length);
    for (let c = 0; c < count; c += 1) {
      const cell = doc.createElement(tag);
      const align = aligns[c] ?? "";
      cell.className = align === "" ? "wx-srv-md-cell" : `wx-srv-md-cell wx-srv-md-align-${align}`;
      appendInline(cell, cells[c] ?? EMPTY_TEXT, ctx);
      tr.appendChild(cell);
    }
    if (count < head.length) {
      const padding = doc.createElement("td");
      padding.className = "wx-srv-md-cell";
      padding.colSpan = head.length - count;
      tr.appendChild(padding);
    }
    return tr;
  };
  const thead = doc.createElement("thead");
  thead.appendChild(makeRow(head, "th"));
  table.appendChild(thead);
  const tbody = doc.createElement("tbody");
  let i = start + 2;
  while (i < lines.length) {
    const line = lines[i] ?? EMPTY_TEXT;
    if (isBlank(line.text) || interruptsParagraph(line.text) || listMatch(line.text) !== null) break;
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
  lines: SourceText[],
  start: number,
  quoteDepth: number,
  listDepth: number,
  ctx: BlockCtx,
): number {
  const doc = ctx.doc;
  const first = listMatch(lines[start]?.text ?? "");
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
    const head = lines[i] ?? EMPTY_TEXT;
    const m = listMatch(head.text);
    if (!isSibling(m)) break;
    const itemLines = [head.slice(head.text.length - m.content.length)];
    let childStripIndent = m.contentIndent;
    i += 1;
    while (i < lines.length) {
      const current = lines[i] ?? EMPTY_TEXT;
      const line = current.text;
      if (isBlank(line)) {
        let j = i;
        while (j < lines.length && isBlank(lines[j]?.text ?? "")) j += 1;
        const next = lines[j]?.text;
        if (next !== undefined) {
          const nested = listMatch(next);
          if (nested !== null && nested.indent - base >= 2) {
            childStripIndent = Math.min(childStripIndent, nested.indent);
          }
        }
        if (next !== undefined && indentWidth(next) >= childStripIndent) {
          for (let k = i; k < j; k += 1) {
            const blank = lines[k] ?? EMPTY_TEXT;
            itemLines.push(blank.slice(blank.text.length));
          }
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
        itemLines.push(current.slice(indentEnd(line, childStripIndent)));
        i += 1;
        continue;
      }
      if (nested !== null) {
        break;
      }
      if (interruptsParagraph(line)) break;
      itemLines.push(current.slice(line.length - line.trimStart().length));
      i += 1;
    }
    list.appendChild(renderItem(itemLines, quoteDepth, listDepth, ctx));
  }
  container.appendChild(list);
  return i;
}

function renderItem(itemLines: SourceText[], quoteDepth: number, listDepth: number, ctx: BlockCtx): HTMLElement {
  const doc = ctx.doc;
  const li = doc.createElement("li");
  li.className = "wx-srv-md-li";
  const firstLine = itemLines[0]?.text ?? "";
  if (interruptsParagraph(firstLine) || listMatch(firstLine) !== null || isTableStart(itemLines, 0)) {
    parseBlocks(li, itemLines, quoteDepth, listDepth + 1, ctx);
    return li;
  }
  let headEnd = 1;
  while (headEnd < itemLines.length) {
    const line = itemLines[headEnd]?.text ?? "";
    if (isBlank(line) || listMatch(line) !== null || interruptsParagraph(line)) break;
    headEnd += 1;
  }
  let headText = joinLines(itemLines.slice(0, headEnd));
  const task = /^\[([ xX])\][ \t]+(?=\S)/.exec(headText.text);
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
  lines: SourceText[],
  quoteDepth: number,
  listDepth: number,
  ctx: BlockCtx,
): void {
  const doc = ctx.doc;
  let i = 0;
  let blankLines: SourceText[] = [];
  let atStart = true;
  let lastParagraph = null as HTMLElement | null;
  while (i < lines.length) {
    const current = lines[i] ?? EMPTY_TEXT;
    const line = current.text;
    if (isBlank(line)) {
      blankLines.push(current);
      i += 1;
      continue;
    }
    const pendingBlanks = blankLines;
    const wasAtStart = atStart;
    const prevParagraph: HTMLElement | null = lastParagraph;
    blankLines = [];
    atStart = false;
    lastParagraph = null;

    const fence = FENCE_RE.exec(line);
    if (fence !== null) {
      const marks = fence[1] ?? "```";
      const lang = fence[2] ?? "";
      const ch = marks.charAt(0);
      const closeRe = new RegExp(`^ {0,3}${ch === "`" ? "`" : "~"}{${String(marks.length)},}[ \\t]*$`);
      const body: SourceText[] = [];
      i += 1;
      while (i < lines.length && !closeRe.test(lines[i]?.text ?? "")) {
        body.push(lines[i] ?? EMPTY_TEXT);
        i += 1;
      }
      i += 1; // the closing fence (or past the end for an unclosed one)
      const pre = doc.createElement("pre");
      pre.className = "wx-srv-md-code";
      const code = doc.createElement("code");
      if (lang !== "") code.dataset["lang"] = lang;
      appendText(code, joinLines(body));
      pre.appendChild(code);
      container.appendChild(pre);
      continue;
    }

    const heading = HEADING_RE.exec(line);
    if (heading !== null) {
      const level = (heading[1] ?? "#").length;
      const h = doc.createElement(`h${String(Math.min(level + 3, 6))}` as "h4" | "h5" | "h6");
      h.className = `wx-srv-md-heading wx-srv-md-h${String(level)}`;
      const content = heading[2] ?? "";
      const text = content.trimEnd().replace(/(?:^|[ \t])#+$/, "").trimEnd();
      const start = line.length - content.length;
      appendInline(h, current.slice(start, start + text.length), ctx);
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
      const inner: SourceText[] = [];
      while (i < lines.length) {
        const quoted = lines[i] ?? EMPTY_TEXT;
        const q = quoted.text;
        const marker = /^ {0,3}> ?/.exec(q);
        if (marker !== null) {
          inner.push(quoted.slice(marker[0].length));
        } else if (!isBlank(q) && inner.length > 0 && !interruptsParagraph(q) && !isBlank(inner.at(-1)?.text ?? "")) {
          inner.push(quoted); // lazy continuation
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
    const para = [current];
    i += 1;
    while (i < lines.length) {
      const continuation = lines[i] ?? EMPTY_TEXT;
      const next = continuation.text;
      if (isBlank(next)) break;
      if (interruptsParagraph(next) && !(listDepth >= MAX_LIST_DEPTH && listMatch(next) !== null)) {
        if (!(QUOTE_RE.test(next) && quoteDepth >= MAX_QUOTE_DEPTH)) break;
      }
      para.push(continuation);
      i += 1;
    }
    if (prevParagraph !== null) {
      appendText(prevParagraph, joinLines([EMPTY_TEXT, ...pendingBlanks, EMPTY_TEXT]));
      appendInline(prevParagraph, joinLines(para), ctx);
      lastParagraph = prevParagraph;
      continue;
    }
    const p = doc.createElement("p");
    p.className = "wx-srv-md-p";
    if (wasAtStart && pendingBlanks.length > 0) {
      appendText(p, joinLines([...pendingBlanks, EMPTY_TEXT]));
    }
    appendInline(p, joinLines(para), ctx);
    container.appendChild(p);
    lastParagraph = p;
  }
  if (blankLines.length > 0) {
    if (lastParagraph !== null) {
      appendText(lastParagraph, joinLines([EMPTY_TEXT, ...blankLines]));
    } else if (container.childNodes.length === 0) {
      appendText(container, joinLines(blankLines));
    }
  }
}

/** Renders `source` as Markdown into `container` (appending).
 * Enable `mapSource` for bubbles that support partial quotes. */
export function renderServerMarkdownInto(
  container: HTMLElement,
  source: string,
  documentRef: Document = container.ownerDocument,
  mapSource = false,
): void {
  const ctx: BlockCtx = { doc: documentRef };
  parseBlocks(container, sourceLines(source, mapSource), 0, 0, ctx);
}
