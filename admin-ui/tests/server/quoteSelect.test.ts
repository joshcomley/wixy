import { afterEach, describe, expect, it, vi } from "vitest";
import type { Message } from "../../src/server/api/messages";
import { isExcludedTapTarget } from "../../src/server/gestures";
import { renderServerMarkdownInto } from "../../src/server/markdown";
import { mountQuoteSelect } from "../../src/server/quoteSelect";

const MESSAGE: Message = {
  seq: 7,
  clientId: "client-7777",
  sender: "Purdy",
  text: "meet at noon by the pier",
  attachments: [],
  reactions: [],
  createdAt: 0,
  replyTo: null,
};

function mount(source = MESSAGE.text ?? "") {
  const message = { ...MESSAGE, text: source };
  const host = document.createElement("div");
  const root = document.createElement("div");
  const bubble = document.createElement("div");
  bubble.className = "wx-srv-bubble";
  bubble.dataset["messageSeq"] = "7";
  const words = document.createElement("div");
  words.className = "wx-srv-bubble-text";
  renderServerMarkdownInto(words, source, document, true);
  bubble.appendChild(words);
  root.appendChild(bubble);
  host.appendChild(root);
  document.body.appendChild(host);
  const onReply = vi.fn();
  const release = vi.fn();
  const hold = vi.fn(() => release);
  const select = mountQuoteSelect({
    root,
    host,
    win: window,
    document,
    messageFor: (seq) => (seq === 7 ? message : undefined),
    onReply,
    hold,
  });
  const bar = host.querySelector<HTMLElement>(".wx-srv-quote-select")!;
  const text = words.querySelector("p")!.firstChild as Text;
  const pick = (from: number, to: number): void => {
    const range = document.createRange();
    range.setStart(text, from);
    range.setEnd(text, to);
    document.getSelection()!.removeAllRanges();
    document.getSelection()!.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
  };
  /** A tap whose caret lands at `offset` in the text. */
  const tap = (offset: number): void => {
    const caret = document.createRange();
    caret.setStart(text, offset);
    (document as { caretRangeFromPoint?: unknown }).caretRangeFromPoint = () => caret;
    words.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, clientX: 5, clientY: 5 }));
    words.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, clientX: 5, clientY: 5 }));
  };
  return { bubble, words, select, bar, onReply, hold, release, pick, tap };
}

describe("replying to selected words", () => {
  afterEach(() => {
    document.getSelection()?.removeAllRanges();
    Reflect.deleteProperty(document, "caretRangeFromPoint");
    document.body.innerHTML = "";
  });

  it("offers Reply for selected words, quotes them, and keeps the chat still meanwhile", () => {
    const { select, bar, onReply, hold, release, pick } = mount();
    expect(bar.hidden).toBe(true);
    pick(8, 12);
    expect(bar.hidden).toBe(false);
    expect(select.quoteIn(7)).toEqual({ start: 8, end: 12 });
    expect(select.quoteIn(8)).toBeNull();
    expect(hold).toHaveBeenCalledTimes(1);

    bar.querySelector<HTMLButtonElement>(".wx-srv-quote-select-reply")!.click();
    expect(onReply).toHaveBeenCalledWith(MESSAGE, { start: 8, end: 12 });
    expect(bar.hidden).toBe(true);
    expect(release).toHaveBeenCalledTimes(1);
    expect(document.getSelection()!.isCollapsed).toBe(true);
    select.teardown();
  });

  it("treats selecting the whole message as an ordinary reply", () => {
    const { select, bar, onReply, pick } = mount();
    pick(0, MESSAGE.text!.length);
    expect(select.quoteIn(7)).toBeNull();
    bar.querySelector<HTMLButtonElement>(".wx-srv-quote-select-reply")!.click();
    expect(onReply).toHaveBeenCalledWith(MESSAGE, null);
    select.teardown();
  });

  it("treats selecting all visible words in a formatted message as an ordinary reply", () => {
    const { words, select, bar, onReply } = mount("**one two**");
    const range = document.createRange();
    range.selectNodeContents(words.querySelector("strong")!);
    document.getSelection()!.removeAllRanges();
    document.getSelection()!.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
    expect(select.quoteIn(7)).toBeNull();
    bar.querySelector<HTMLButtonElement>(".wx-srv-quote-select-reply")!.click();
    expect(onReply).toHaveBeenCalledWith(expect.objectContaining({ text: "**one two**" }), null);
    select.teardown();
  });

  it("copies the visible selected text across a Markdown link", async () => {
    const { words, bar, select } = mount("before [the page](https://example.test/hidden) after this");
    const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    try {
      const range = document.createRange();
      range.setStart(words.querySelector("a")!.firstChild!, 4);
      range.setEnd(words.querySelector("p")!.lastChild!, 6);
      document.getSelection()!.removeAllRanges();
      document.getSelection()!.addRange(range);
      document.dispatchEvent(new Event("selectionchange"));
      bar.querySelector<HTMLButtonElement>(".wx-srv-quote-select-copy")!.click();
      expect(writeText).toHaveBeenCalledWith("page after");
      await Promise.resolve();
    } finally {
      select.teardown();
      if (clipboard === undefined) Reflect.deleteProperty(navigator, "clipboard");
      else Object.defineProperty(navigator, "clipboard", clipboard);
    }
  });

  it("Select text: one tap picks a word, a second extends to it in either direction", () => {
    const { bubble, words, select, bar, tap } = mount();
    select.begin(bubble);
    expect(bar.querySelector<HTMLElement>(".wx-srv-quote-select-hint")!.hidden).toBe(false);
    expect(isExcludedTapTarget(words)).toBe(true); // two quick taps must not lock the chat
    tap(9);
    expect(select.quoteIn(7)).toEqual({ start: 8, end: 12 });
    tap(1);
    expect(select.quoteIn(7)).toEqual({ start: 0, end: 12 });
    tap(21); // a third tap starts again
    expect(select.quoteIn(7)).toEqual({ start: 20, end: 24 });

    bar.querySelector<HTMLButtonElement>(".wx-srv-quote-select-done")!.click();
    expect(bar.hidden).toBe(true);
    expect(bubble.className).toBe("wx-srv-bubble");
    expect(isExcludedTapTarget(words)).toBe(false);
    select.teardown();
  });

  it("lets go when the message is removed or the chat locks", () => {
    const { bubble, select, bar, release } = mount();
    select.begin(bubble);
    select.released(document.createElement("div"));
    expect(bar.hidden).toBe(false);
    select.released(bubble);
    expect(bar.hidden).toBe(true);
    expect(release).toHaveBeenCalledTimes(1);
    select.teardown();
  });
});
