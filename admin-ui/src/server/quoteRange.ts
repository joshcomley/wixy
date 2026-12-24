// Turns a stretch of a message selected on screen into positions in the message's own text, for a
// reply that quotes only that part. The reply stores the positions, never the words (Inv 51).
//
// What is on screen is the message with its Markdown drawn, so `**bold**` shows as "bold". The
// text nodes are matched back to the message in order: almost every one appears in it verbatim, and
// one that does not (an escaped character, a wrapped quote line) is matched character by character.

/** Part of a message's text as `[start, end)` in Unicode code points, the unit the server counts in. */
export interface QuoteRange {
  readonly start: number;
  readonly end: number;
}

interface Piece {
  readonly node: Text;
  /** Where each UTF-16 unit of the node sits in the source, or -1 for one that is not in it. */
  readonly at: readonly number[];
}

/** After a link's label the source holds `](address)`, which is not on screen: step over it, or a
 * short word after the link could be found inside the address. */
function skipLinkTarget(source: string, from: number, link: Element): number {
  const href = link.getAttribute("href") ?? "";
  const opened = /^[*_~`]*\]\([ \t]*/.exec(source.slice(from, from + 64));
  if (href === "" || opened === null) return from;
  const address = from + opened[0].length;
  if (!source.startsWith(href, address)) return from;
  const close = source.indexOf(")", address + href.length);
  return close === -1 ? from : close + 1;
}

function mapText(container: Element, source: string): Piece[] {
  const walker = container.ownerDocument.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  const pieces: Piece[] = [];
  let cursor = 0;
  let link: Element | null = null;
  for (let node = walker.nextNode() as Text | null; node !== null; node = walker.nextNode() as Text | null) {
    const inLink = node.parentElement?.closest("a") ?? null;
    if (link !== null && inLink !== link) cursor = skipLinkTarget(source, cursor, link);
    link = inLink;
    const at: number[] = [];
    // Line by line: a line's own text is unbroken in the source even where the start of the next
    // one (a quote's "> ", a list's indent) is not on screen.
    for (const line of node.data.split(/(\n)/)) {
      if (line === "") continue;
      const whole = source.indexOf(line, cursor);
      if (whole !== -1) {
        for (let i = 0; i < line.length; i += 1) at.push(whole + i);
        cursor = whole + line.length;
        continue;
      }
      for (let i = 0; i < line.length; i += 1) {
        const found = source.indexOf(line.charAt(i), cursor);
        at.push(found);
        if (found !== -1) cursor = found + 1;
      }
    }
    pieces.push({ node, at });
  }
  return pieces;
}

/** The part of `source` that `range` covers inside `container` (the element `source` was rendered
 * into), without the blank space around it. Null when it covers no words. */
export function quoteRangeOf(range: Range, container: Element, source: string): QuoteRange | null {
  if (range.collapsed || !range.intersectsNode(container)) return null;
  let start = -1;
  let end = -1;
  for (const { node, at } of mapText(container, source)) {
    if (!range.intersectsNode(node)) continue;
    const from = node === range.startContainer ? range.startOffset : 0;
    const to = node === range.endContainer ? range.endOffset : node.length;
    for (let i = from; i < to; i += 1) {
      const position = at[i] ?? -1;
      if (position === -1) continue;
      if (start === -1) start = position;
      end = position + 1;
    }
  }
  if (start === -1) return null;
  while (start < end && /\s/.test(source.charAt(start))) start += 1;
  while (end > start && /\s/.test(source.charAt(end - 1))) end -= 1;
  if (start === end) return null;
  return { start: codePoints(source.slice(0, start)), end: codePoints(source.slice(0, end)) };
}

/** Whether `quote` is the whole message, which is an ordinary reply. */
export function coversWholeText(quote: QuoteRange, source: string): boolean {
  return sliceQuote(source, quote).trim() === source.trim();
}

export function sliceQuote(source: string, quote: QuoteRange): string {
  return Array.from(source).slice(quote.start, quote.end).join("");
}

function codePoints(text: string): number {
  return Array.from(text).length;
}
