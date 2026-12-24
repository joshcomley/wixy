// Replying to part of a message: selecting words in a bubble offers a small bar with Reply and Copy.
//
// With a mouse, dragging over the words is enough. On a touch screen holding a message opens its
// menu, so its words cannot be selected by holding; the menu's "Select text" turns that on for one
// message (`begin`). There, tapping a word picks it and tapping another extends to it, and the
// phone's own hold-and-drag selection works as well.

import type { Message } from "./api/messages";
import { quoteRangeOf, type QuoteRange } from "./quoteRange";

export const SELECTING_CLASS = "wx-srv-bubble-selecting";
const TEXT_SELECTOR = ".wx-srv-bubble-text";
const BUBBLE_SELECTOR = ".wx-srv-bubble[data-message-seq]";
const TAP_MOVE_PX = 10;
const TAP_MAX_MS = 300;
const BAR_GAP_PX = 8;

export interface QuoteSelectDeps {
  /** The bubbles whose words can be quoted live in here. */
  readonly root: HTMLElement;
  /** Where the bar goes; it is placed over the chat, so it never moves anything. */
  readonly host: HTMLElement;
  readonly win: Window;
  readonly document: Document;
  readonly messageFor: (seq: number) => Message | undefined;
  readonly onReply: (message: Message, quote: QuoteRange | null) => void;
  /** Keeps the chat still while someone is selecting; returns the release. */
  readonly hold: () => () => void;
}

export interface QuoteSelect {
  /** The selected part of this message, or null when nothing in it (or all of it) is selected. */
  quoteIn(seq: number): QuoteRange | null;
  /** Lets this message's words be selected by touch, until Reply, Done or `reset`. */
  begin(bubble: HTMLElement): void;
  /** The bubble is going away: forget it if it was the one in use. */
  released(bubble: HTMLElement): void;
  /** Ends selecting and drops the selection. */
  reset(): void;
  teardown(): void;
}

interface Selected {
  readonly message: Message;
  readonly quote: QuoteRange;
  readonly range: Range;
  readonly whole: boolean;
}

export function mountQuoteSelect(deps: QuoteSelectDeps): QuoteSelect {
  const { root, host, win, document: doc } = deps;

  const bar = doc.createElement("div");
  bar.className = "wx-srv-quote-select";
  bar.setAttribute("role", "toolbar");
  bar.setAttribute("aria-label", "Selected text");
  bar.hidden = true;
  const hint = doc.createElement("span");
  hint.className = "wx-srv-quote-select-hint";
  hint.textContent = "Tap the first word, then the last";
  const button = (label: string, name: string): HTMLButtonElement => {
    const el = doc.createElement("button");
    el.type = "button";
    el.className = `wx-srv-quote-select-${name}`;
    el.textContent = label;
    el.dataset["srvGestureBoundary"] = "";
    bar.appendChild(el);
    return el;
  };
  bar.appendChild(hint);
  const replyButton = button("Reply", "reply");
  const copyButton = button("Copy", "copy");
  const doneButton = button("Done", "done");
  host.appendChild(bar);

  let active: HTMLElement | null = null;
  let release: (() => void) | null = null;
  /** The first of the two tapped words, waiting for the second. */
  let firstWord: Range | null = null;
  let press: { readonly x: number; readonly y: number; readonly at: number } | null = null;

  function bubbleOf(node: Node): HTMLElement | null {
    const element = node instanceof Element ? node : node.parentElement;
    return element?.closest<HTMLElement>(BUBBLE_SELECTOR) ?? null;
  }

  function selected(): Selected | null {
    const selection = doc.getSelection();
    if (selection === null || selection.rangeCount === 0 || selection.isCollapsed) return null;
    const range = selection.getRangeAt(0);
    const bubble = bubbleOf(range.startContainer);
    if (bubble === null || bubble !== bubbleOf(range.endContainer) || !root.contains(bubble)) return null;
    const message = deps.messageFor(Number(bubble.dataset["messageSeq"]));
    const container = bubble.querySelector(TEXT_SELECTOR);
    if (message === undefined || message.text === null || container === null || !range.intersectsNode(container)) return null;
    const words = range.cloneRange();
    if (!container.contains(words.startContainer)) words.setStart(container, 0);
    if (!container.contains(words.endContainer)) words.setEnd(container, container.childNodes.length);
    const quote = quoteRangeOf(words, container, message.text);
    const whole = words.toString().trim() === (container.textContent ?? "").trim();
    return quote === null ? null : { message, quote, range: words, whole };
  }

  function partOnly(found: Selected): QuoteRange | null {
    return found.whole ? null : found.quote;
  }

  function refresh(): void {
    const found = selected();
    if (found !== null && active === null) release ??= deps.hold();
    if (found === null && active === null) endHold();
    bar.hidden = found === null && active === null;
    hint.hidden = found !== null;
    replyButton.hidden = found === null;
    copyButton.hidden = found === null;
    doneButton.hidden = active === null;
    bar.classList.toggle("wx-srv-quote-select-docked", active !== null);
    if (!bar.hidden) place(found);
  }

  /** Beside the selected words for a mouse. While selecting by touch it stays at the bottom of the
   * chat (CSS), clear of the phone's own handles and menu. */
  function place(found: Selected | null): void {
    bar.style.removeProperty("left");
    bar.style.removeProperty("top");
    if (active !== null || found === null || typeof found.range.getBoundingClientRect !== "function") return;
    const words = found.range.getBoundingClientRect();
    const area = host.getBoundingClientRect();
    const size = bar.getBoundingClientRect();
    const below = words.bottom + BAR_GAP_PX;
    const top = below + size.height <= area.bottom ? below : words.top - BAR_GAP_PX - size.height;
    const clamp = (value: number, max: number): number => Math.max(BAR_GAP_PX, Math.min(value, max));
    bar.style.left = `${clamp(words.left - area.left, area.width - size.width - BAR_GAP_PX)}px`;
    bar.style.top = `${clamp(top - area.top, area.height - size.height - BAR_GAP_PX)}px`;
  }

  function endHold(): void {
    release?.();
    release = null;
  }

  function endSelecting(): void {
    if (active !== null) {
      active.classList.remove(SELECTING_CLASS);
      active.querySelector<HTMLElement>(TEXT_SELECTOR)?.removeAttribute("data-srv-gesture-exempt");
      active = null;
    }
    firstWord = null;
    press = null;
    endHold();
  }

  function reset(): void {
    const mine = selected() !== null || active !== null;
    endSelecting();
    if (mine) doc.getSelection()?.removeAllRanges();
    refresh();
  }

  // -- Tapping words --------------------------------------------------------

  function wordAt(x: number, y: number): Range | null {
    let node: Node | null = null;
    let offset = 0;
    if (typeof doc.caretPositionFromPoint === "function") {
      const caret = doc.caretPositionFromPoint(x, y);
      node = caret?.offsetNode ?? null;
      offset = caret?.offset ?? 0;
    } else if (typeof doc.caretRangeFromPoint === "function") {
      const caret = doc.caretRangeFromPoint(x, y);
      node = caret?.startContainer ?? null;
      offset = caret?.startOffset ?? 0;
    }
    if (!(node instanceof Text) || active?.querySelector(TEXT_SELECTOR)?.contains(node) !== true) return null;
    const text = node.data;
    let start = offset;
    let end = offset;
    while (start > 0 && /\S/.test(text.charAt(start - 1))) start -= 1;
    while (end < text.length && /\S/.test(text.charAt(end))) end += 1;
    if (start === end) return null;
    const range = doc.createRange();
    range.setStart(node, start);
    range.setEnd(node, end);
    return range;
  }

  function onPointerDown(event: PointerEvent): void {
    press = null;
    if (active === null || !(event.target instanceof Node)) return;
    if (active.querySelector(TEXT_SELECTOR)?.contains(event.target) !== true) return;
    // The phone's own selection has replaced the tapped word since: the next tap starts afresh.
    const selection = doc.getSelection();
    if (firstWord !== null && selection !== null && !selection.isCollapsed) {
      if (selection.toString() !== firstWord.toString()) firstWord = null;
    }
    press = { x: event.clientX, y: event.clientY, at: win.performance.now() };
  }

  function onClick(event: MouseEvent): void {
    if (active === null || !(event.target instanceof Node)) return;
    if (active.querySelector(TEXT_SELECTOR)?.contains(event.target) !== true) return;
    event.preventDefault(); // a link inside the message is being selected, not followed
    event.stopPropagation();
    const down = press;
    press = null;
    if (down === null) return;
    const moved = Math.hypot(event.clientX - down.x, event.clientY - down.y) > TAP_MOVE_PX;
    if (moved || win.performance.now() - down.at > TAP_MAX_MS) return; // the browser's own selecting
    const word = wordAt(event.clientX, event.clientY);
    if (word === null) return;
    const from = firstWord;
    let picked = word;
    if (from !== null && from.startContainer.isConnected) {
      picked = word.cloneRange();
      if (from.compareBoundaryPoints(Range.START_TO_START, word) < 0) {
        picked.setStart(from.startContainer, from.startOffset);
      } else {
        picked.setEnd(from.endContainer, from.endOffset);
      }
      firstWord = null;
    } else {
      firstWord = word.cloneRange();
    }
    const selection = doc.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(picked);
    refresh();
  }

  // -- The bar --------------------------------------------------------------

  // Pressing a button must not drop the selection it is about to use.
  bar.addEventListener("pointerdown", (event) => event.preventDefault());
  bar.addEventListener("mousedown", (event) => event.preventDefault());
  replyButton.addEventListener("click", () => {
    const found = selected();
    if (found === null) return;
    const quote = partOnly(found);
    reset();
    deps.onReply(found.message, quote);
  });
  copyButton.addEventListener("click", () => {
    const found = selected();
    if (found === null) return;
    const selection = doc.getSelection()!;
    const original = selection.getRangeAt(0);
    const clipped = found.range.compareBoundaryPoints(Range.START_TO_START, original) !== 0 ||
      found.range.compareBoundaryPoints(Range.END_TO_END, original) !== 0;
    // The browser preserves the visual line breaks for a selection already inside the message text.
    const text = (clipped ? found.range.toString() : selection.toString()).trim();
    const clipboard = win.navigator.clipboard as Clipboard | undefined;
    const failed = (): void => {
      copyButton.textContent = "Couldn't copy";
      win.setTimeout(() => (copyButton.textContent = "Copy"), 2_000);
    };
    if (clipboard === undefined) failed();
    else void clipboard.writeText(text).then(reset, failed);
  });
  doneButton.addEventListener("click", reset);

  doc.addEventListener("selectionchange", refresh);
  root.addEventListener("pointerdown", onPointerDown);
  root.addEventListener("click", onClick, true);

  return {
    quoteIn(seq) {
      const found = selected();
      return found !== null && found.message.seq === seq ? partOnly(found) : null;
    },
    begin(bubble) {
      reset();
      active = bubble;
      bubble.classList.add(SELECTING_CLASS);
      // Two quick taps on neighbouring words are two words, not the double-tap that locks the chat.
      bubble.querySelector<HTMLElement>(TEXT_SELECTOR)?.setAttribute("data-srv-gesture-exempt", "");
      release = deps.hold();
      refresh();
    },
    released(bubble) {
      if (active === bubble) reset();
    },
    reset,
    teardown() {
      reset();
      doc.removeEventListener("selectionchange", refresh);
      root.removeEventListener("pointerdown", onPointerDown);
      root.removeEventListener("click", onClick, true);
      bar.remove();
    },
  };
}
