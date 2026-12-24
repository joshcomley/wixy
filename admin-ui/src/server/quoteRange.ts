// Turns a stretch of a message selected on screen into positions in the message's own text, for a
// reply that quotes only that part. The reply stores the positions, never the words (Inv 51).

import { markdownSourcePositions } from "./markdown";

/** Part of a message's text as `[start, end)` in Unicode code points, the unit the server counts in. */
export interface QuoteRange {
  readonly start: number;
  readonly end: number;
}

/** The part of `source` that `range` covers inside `container` (the element `source` was rendered
 * into), without the blank space around it. Null when it covers no words. */
export function quoteRangeOf(range: Range, container: Element, source: string): QuoteRange | null {
  if (range.collapsed || !range.intersectsNode(container)) return null;
  let start = -1;
  let end = -1;
  const walker = container.ownerDocument.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode() as Text | null; node !== null; node = walker.nextNode() as Text | null) {
    const at = markdownSourcePositions(node);
    if (at === undefined || !range.intersectsNode(node)) continue;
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

export function sliceQuote(source: string, quote: QuoteRange): string {
  return Array.from(source).slice(quote.start, quote.end).join("");
}

function codePoints(text: string): number {
  return Array.from(text).length;
}
