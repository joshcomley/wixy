import { afterEach, describe, expect, it, vi } from "vitest";
import { mountMessageActions } from "../src/server/messageActions";
import { REACTION_EMOJIS, reactionLabel } from "../src/server/reactions";
import type { Message } from "../src/server/api/messages";

function message(text: string | null): Message {
  return {
    seq: 1,
    clientId: "client-1234",
    sender: "Purdy",
    text,
    attachments: [],
    reactions: [],
    createdAt: 1_800_000_000,
    replyTo: null,
  };
}

function mount(text: string | null, isReacted: (message: Message, emoji: string) => boolean = () => false) {
  const bubble = document.createElement("div");
  document.body.appendChild(bubble);
  const onDelete = vi.fn(async () => {});
  const onReact = vi.fn();
  const onReply = vi.fn();
  const controller = mountMessageActions({
    message: message(text),
    bubble,
    win: window,
    onDelete,
    onReact,
    isReacted,
    onReply,
  });
  return { bubble, controller, onDelete, onReact, onReply };
}

async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

describe("Server message action menu proof", () => {
  const clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, "clipboard");

  afterEach(() => {
    if (clipboardDescriptor === undefined) Reflect.deleteProperty(navigator, "clipboard");
    else Object.defineProperty(navigator, "clipboard", clipboardDescriptor);
    document.body.innerHTML = "";
  });

  it("opens on desktop contextmenu and exposes Delete and Copy actions for text", () => {
    const { bubble, controller, onDelete } = mount("hello from Purdy");
    bubble.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));

    const menu = bubble.querySelector<HTMLElement>(".wx-srv-message-actions");
    expect(menu?.hidden).toBe(false);
    expect(menu?.querySelector('[role="menuitem"][class*="delete"]')?.textContent).toBe("Delete for everyone");
    expect(menu?.querySelector('[role="menuitem"][class*="copy"]')?.textContent).toBe("Copy text");
    expect(onDelete).not.toHaveBeenCalled();
    controller.teardown();
  });

  it("round 2 ruling item 10 §(4): Reply is the FIRST item, above Copy text", () => {
    const { bubble, controller, onReply } = mount("hello from Purdy");
    bubble.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));

    const list = bubble.querySelector<HTMLElement>(".wx-srv-message-actions-list");
    const items = list ? Array.from(list.children) : [];
    expect(items[0]?.textContent).toBe("Reply");
    expect(items[0]?.getAttribute("role")).toBe("menuitem");

    const replyIndex = items.findIndex((el) => el.textContent === "Reply");
    const copyIndex = items.findIndex((el) => el.textContent === "Copy text");
    expect(replyIndex).toBeLessThan(copyIndex);

    items[0]?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(onReply).toHaveBeenCalledTimes(1);
    expect(bubble.querySelector<HTMLElement>(".wx-srv-message-actions")?.hidden).toBe(true); // closes the menu
    controller.teardown();
  });

  it("Reply appears on a media-only message too (no text)", () => {
    const { bubble, onReply } = mount(null);
    bubble.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    const reply = bubble.querySelector<HTMLButtonElement>(".wx-srv-message-action-reply");
    expect(reply?.textContent).toBe("Reply");
    reply?.click();
    expect(onReply).toHaveBeenCalledTimes(1);
  });

  it("copies exact text and closes the action menu", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    const { bubble, controller } = mount("exact message text\nwith a second line");
    bubble.querySelector<HTMLButtonElement>(".wx-srv-message-actions-trigger")?.click();
    bubble.querySelector<HTMLButtonElement>(".wx-srv-message-action-copy")?.click();
    await flush();

    expect(writeText).toHaveBeenCalledWith("exact message text\nwith a second line");
    expect(bubble.querySelector<HTMLElement>(".wx-srv-message-actions")?.hidden).toBe(true);
    controller.teardown();
  });

  it("fits the menu again when a clipboard error makes it taller", () => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
    const viewport = Object.assign(new EventTarget(), { offsetLeft: 0, offsetTop: 0, width: 390, height: 400 });
    const original = Object.getOwnPropertyDescriptor(window, "visualViewport");
    Object.defineProperty(window, "visualViewport", { configurable: true, value: viewport });
    const { bubble, controller } = mount("hello");
    try {
      const menu = bubble.querySelector<HTMLElement>(".wx-srv-message-actions")!;
      const error = bubble.querySelector<HTMLElement>(".wx-srv-message-action-error")!;
      bubble.getBoundingClientRect = () => new DOMRect(10, 130, 300, 40);
      menu.getBoundingClientRect = () => new DOMRect(0, 0, 280, error.hidden ? 160 : 240);
      bubble.querySelector<HTMLButtonElement>(".wx-srv-message-actions-trigger")!.click();
      expect(menu.style.maxHeight).toBe("");
      bubble.querySelector<HTMLButtonElement>(".wx-srv-message-action-copy")!.click();
      expect(menu.style.maxHeight).toBe("214px");
    } finally {
      controller.teardown();
      if (original === undefined) Reflect.deleteProperty(window, "visualViewport");
      else Object.defineProperty(window, "visualViewport", original);
    }
  });

  it("omits Copy for media-only messages and shows clipboard failure", async () => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: vi.fn(async () => { throw new Error("denied"); }) },
    });
    const media = mount(null);
    media.bubble.querySelector<HTMLButtonElement>(".wx-srv-message-actions-trigger")?.click();
    expect(media.bubble.querySelector(".wx-srv-message-action-copy")).toBeNull();
    media.controller.teardown();

    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: vi.fn(async () => { throw new Error("denied"); }) },
    });
    const text = mount("copy will fail");
    text.bubble.querySelector<HTMLButtonElement>(".wx-srv-message-actions-trigger")?.click();
    text.bubble.querySelector<HTMLButtonElement>(".wx-srv-message-action-copy")?.click();
    await flush();
    const error = text.bubble.querySelector<HTMLElement>(".wx-srv-message-action-error");
    expect(error?.hidden).toBe(false);
    expect(error?.textContent).toBe("Couldn't copy the message.");
    text.controller.teardown();
  });
});

describe("Server message action menu: the reaction row", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("puts Reply first (round 2 ruling item 10 §(4)), then the six reactions in list order, as gesture-boundary menu checkboxes", () => {
    const { bubble, controller } = mount("hello");
    bubble.querySelector<HTMLButtonElement>(".wx-srv-message-actions-trigger")?.click();

    const list = bubble.querySelector<HTMLElement>(".wx-srv-message-actions-list")!;
    expect(list.firstElementChild).toBe(bubble.querySelector(".wx-srv-message-action-reply"));
    expect(list.children[1]).toBe(bubble.querySelector(".wx-srv-message-reactions-picker"));
    const buttons = [...bubble.querySelectorAll<HTMLButtonElement>(".wx-srv-message-react")];
    expect(buttons.map((b) => b.textContent)).toEqual([...REACTION_EMOJIS]);
    for (const button of buttons) {
      expect(button.getAttribute("role")).toBe("menuitemcheckbox");
      expect(button.getAttribute("aria-label")).toBe(reactionLabel(button.textContent ?? ""));
      // Opened by the tap that opened this menu: a causal flow, so a gesture boundary (R3 v1.5.2).
      expect(button.hasAttribute("data-srv-gesture-boundary")).toBe(true);
    }
    controller.teardown();
  });

  it("tapping an emoji reports it for that message and closes the menu", () => {
    const { bubble, controller, onReact } = mount("hello");
    bubble.querySelector<HTMLButtonElement>(".wx-srv-message-actions-trigger")?.click();
    [...bubble.querySelectorAll<HTMLButtonElement>(".wx-srv-message-react")]
      .find((button) => button.dataset["reaction"] === "\u{1F602}")
      ?.click();

    expect(onReact).toHaveBeenCalledTimes(1);
    expect(onReact).toHaveBeenCalledWith(expect.objectContaining({ seq: 1 }), "\u{1F602}");
    expect(bubble.querySelector<HTMLElement>(".wx-srv-message-actions")?.hidden).toBe(true);
    controller.teardown();
  });

  it("marks the emoji the reader already holds as checked", () => {
    const { bubble, controller } = mount("hello", (_message, emoji) => emoji === "\u{1F64F}");
    const states = [...bubble.querySelectorAll<HTMLButtonElement>(".wx-srv-message-react")].map((b) => [
      b.textContent,
      b.getAttribute("aria-checked"),
    ]);
    expect(states).toEqual(REACTION_EMOJIS.map((emoji) => [emoji, String(emoji === "\u{1F64F}")]));
    controller.teardown();
  });

  it("update() refreshes the checked state without closing an open menu", () => {
    let held = false;
    const { bubble, controller } = mount("hello", () => held);
    bubble.querySelector<HTMLButtonElement>(".wx-srv-message-actions-trigger")?.click();
    held = true;
    controller.update({ ...message("hello"), reactions: [{ emoji: "\u{1F44D}", count: 1, senders: ["Josh"] }] });

    expect(bubble.querySelector<HTMLElement>(".wx-srv-message-actions")?.hidden).toBe(false);
    expect(bubble.querySelector(".wx-srv-message-react")?.getAttribute("aria-checked")).toBe("true");
    controller.teardown();
  });

  it("is hidden along with the other actions while the delete confirmation shows", () => {
    const { bubble, controller } = mount("hello");
    bubble.querySelector<HTMLButtonElement>(".wx-srv-message-actions-trigger")?.click();
    bubble.querySelector<HTMLButtonElement>(".wx-srv-message-action-delete")?.click();

    expect(bubble.querySelector<HTMLElement>(".wx-srv-message-actions-list")?.hidden).toBe(true);
    controller.teardown();
  });

  it("marks variantable emojis with data-has-variants affordance", () => {
    const { bubble, controller } = mount("hello");
    bubble.querySelector<HTMLButtonElement>(".wx-srv-message-actions-trigger")?.click();

    const buttons = [...bubble.querySelectorAll<HTMLButtonElement>(".wx-srv-message-react")];
    const thumbsUp = buttons.find((b) => b.dataset["reaction"] === "👍");
    const heart = buttons.find((b) => b.dataset["reaction"] === "❤️");
    const pray = buttons.find((b) => b.dataset["reaction"] === "🙏");
    const joy = buttons.find((b) => b.dataset["reaction"] === "😂");
    const care = buttons.find((b) => b.dataset["reaction"] === "🥰");
    const celebrate = buttons.find((b) => b.dataset["reaction"] === "🎉");

    expect(thumbsUp?.dataset["hasVariants"]).toBe("true");
    expect(heart?.dataset["hasVariants"]).toBe("true");
    expect(pray?.dataset["hasVariants"]).toBe("true");
    expect(joy?.dataset["hasVariants"]).toBeUndefined();
    expect(care?.dataset["hasVariants"]).toBeUndefined();
    expect(celebrate?.dataset["hasVariants"]).toBeUndefined();

    controller.teardown();
  });

  it("opens variants bar on contextmenu/long-press, selecting heart variant updates default and calls onReact", () => {
    localStorage.clear();
    const { bubble, controller, onReact } = mount("hello");
    bubble.querySelector<HTMLButtonElement>(".wx-srv-message-actions-trigger")?.click();

    const heart = [...bubble.querySelectorAll<HTMLButtonElement>(".wx-srv-message-react")].find(
      (b) => b.dataset["reaction"] === "❤️",
    );
    expect(heart).not.toBeNull();
    heart?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));

    const bar = bubble.querySelector<HTMLElement>(".wx-srv-reaction-variants-bar");
    expect(bar).not.toBeNull();
    const blueHeart = [...bubble.querySelectorAll<HTMLButtonElement>(".wx-srv-reaction-variant-item")].find(
      (b) => b.dataset["reaction"] === "💙",
    );
    expect(blueHeart).not.toBeUndefined();
    blueHeart?.click();

    expect(onReact).toHaveBeenCalledWith(expect.objectContaining({ seq: 1 }), "💙");
    expect(localStorage.getItem("wx_srv_default_heart")).toBe("💙");
    controller.teardown();

    // Opening again uses the persisted default heart
    const next = mount("hello");
    next.bubble.querySelector<HTMLButtonElement>(".wx-srv-message-actions-trigger")?.click();
    const newHeartBtn = [...next.bubble.querySelectorAll<HTMLButtonElement>(".wx-srv-message-react")].find(
      (b) => b.dataset["reaction"] === "💙",
    );
    expect(newHeartBtn?.textContent).toBe("💙");
    expect(newHeartBtn?.getAttribute("aria-label")).toBe("Blue heart");
    next.controller.teardown();
  });

  it("ellipsis button opens full emoji selection picker and selecting emoji reacts and adds to recents", () => {
    localStorage.clear();
    const { bubble, controller, onReact } = mount("hello");
    bubble.querySelector<HTMLButtonElement>(".wx-srv-message-actions-trigger")?.click();

    const moreBtn = bubble.querySelector<HTMLButtonElement>(".wx-srv-message-react-more");
    expect(moreBtn).not.toBeNull();
    moreBtn?.click();

    const fullPicker = bubble.querySelector<HTMLElement>(".wx-srv-emoji-picker");
    expect(fullPicker?.hidden).toBe(false);
    expect(bubble.querySelector<HTMLElement>(".wx-srv-message-actions-list")?.hidden).toBe(true);

    const searchInput = bubble.querySelector<HTMLInputElement>(".wx-srv-emoji-search");
    expect(searchInput).not.toBeNull();
    searchInput!.value = "rocket";
    searchInput!.dispatchEvent(new Event("input", { bubbles: true }));

    const rocket = [...bubble.querySelectorAll<HTMLButtonElement>(".wx-srv-emoji-item")].find(
      (b) => b.dataset["reaction"] === "🚀",
    );
    expect(rocket).not.toBeUndefined();
    rocket?.click();

    expect(onReact).toHaveBeenCalledWith(expect.objectContaining({ seq: 1 }), "🚀");
    expect(bubble.querySelector<HTMLElement>(".wx-srv-message-actions")?.hidden).toBe(true);
    controller.teardown();
  });


  it("displays recent emojis outside the main list underneath the static list", () => {
    localStorage.clear();
    localStorage.setItem("wx_srv_recent_reactions", JSON.stringify(["🚀", "🍕"]));

    const { bubble, controller, onReact } = mount("hello");
    bubble.querySelector<HTMLButtonElement>(".wx-srv-message-actions-trigger")?.click();

    const recentsRow = bubble.querySelector<HTMLElement>(".wx-srv-message-reactions-recents");
    expect(recentsRow?.hidden).toBe(false);

    const recentButtons = recentsRow?.querySelectorAll<HTMLButtonElement>(".wx-srv-message-react-recent");
    expect(recentButtons?.length).toBe(2);
    expect(recentButtons?.[0]?.textContent).toBe("🚀");
    expect(recentButtons?.[1]?.textContent).toBe("🍕");

    recentButtons?.[0]?.click();
    expect(onReact).toHaveBeenCalledWith(expect.objectContaining({ seq: 1 }), "🚀");
    controller.teardown();
  });

  it("clicking outside of the action popup closes it", async () => {
    const { bubble, controller } = mount("hello");
    bubble.querySelector<HTMLButtonElement>(".wx-srv-message-actions-trigger")?.click();

    const menu = bubble.querySelector<HTMLElement>(".wx-srv-message-actions");
    expect(menu?.hidden).toBe(false);

    // Wait past the debounce window for the opening touch
    await new Promise((r) => setTimeout(r, 220));

    // Click outside on the document body
    document.body.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    expect(menu?.hidden).toBe(true);

    controller.teardown();
  });

  it("clicking the backdrop or outside of the emoji search popup closes it", async () => {
    const { bubble, controller } = mount("hello");
    bubble.querySelector<HTMLButtonElement>(".wx-srv-message-actions-trigger")?.click();

    const moreBtn = bubble.querySelector<HTMLButtonElement>(".wx-srv-message-react-more");
    moreBtn?.click();

    const fullPicker = bubble.querySelector<HTMLElement>(".wx-srv-emoji-picker");
    const backdrop = bubble.querySelector<HTMLElement>(".wx-srv-emoji-picker-backdrop");
    expect(fullPicker?.hidden).toBe(false);
    expect(backdrop?.hidden).toBe(false);

    await new Promise((r) => setTimeout(r, 220));

    // Clicking the backdrop closes the popup
    backdrop?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(bubble.querySelector<HTMLElement>(".wx-srv-message-actions")?.hidden).toBe(true);
    expect(backdrop?.hidden).toBe(true);

    controller.teardown();
  });

  it("back button in emoji search popup returns to actions list", () => {
    const { bubble, controller } = mount("hello");
    bubble.querySelector<HTMLButtonElement>(".wx-srv-message-actions-trigger")?.click();

    const moreBtn = bubble.querySelector<HTMLButtonElement>(".wx-srv-message-react-more");
    moreBtn?.click();

    const fullPicker = bubble.querySelector<HTMLElement>(".wx-srv-emoji-picker");
    const backdrop = bubble.querySelector<HTMLElement>(".wx-srv-emoji-picker-backdrop");
    const actionsList = bubble.querySelector<HTMLElement>(".wx-srv-message-actions-list");

    expect(fullPicker?.hidden).toBe(false);
    expect(backdrop?.hidden).toBe(false);
    expect(actionsList?.hidden).toBe(true);

    // Click back button
    const backBtn = bubble.querySelector<HTMLButtonElement>(".wx-srv-emoji-picker-back");
    backBtn?.click();

    expect(fullPicker?.hidden).toBe(true);
    expect(backdrop?.hidden).toBe(true);
    expect(actionsList?.hidden).toBe(false);

    controller.teardown();
  });

  it("variant bar shifts when anchored near left edge so it stays bounded", () => {
    const { bubble, controller } = mount("hello");
    bubble.querySelector<HTMLButtonElement>(".wx-srv-message-actions-trigger")?.click();

    const heartBtn = [...bubble.querySelectorAll<HTMLButtonElement>(".wx-srv-message-react")].find(
      (b) => b.dataset["reaction"] === "❤️",
    );
    expect(heartBtn).not.toBeUndefined();

    // Mock getBoundingClientRect on elements to simulate heart button near screen left
    const origGetBoundingClientRect = Element.prototype.getBoundingClientRect;
    try {
      Element.prototype.getBoundingClientRect = function () {
        if (this.classList.contains("wx-srv-reaction-variants-bar")) {
          // Simulate bar extending off left at -50px
          return { left: -50, right: 170, top: 100, bottom: 150, width: 220, height: 50, x: -50, y: 100, toJSON: () => {} };
        }
        return { left: 10, right: 46, top: 150, bottom: 186, width: 36, height: 36, x: 10, y: 150, toJSON: () => {} };
      };

      heartBtn?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
      const bar = bubble.querySelector<HTMLElement>(".wx-srv-reaction-variants-bar");
      expect(bar).not.toBeNull();
      // Should have shifted right: shiftX = 8 - (-50) = 58px
      expect(bar?.style.transform).toBe("translateX(calc(-50% + 58px))");
    } finally {
      Element.prototype.getBoundingClientRect = origGetBoundingClientRect;
    }

    controller.teardown();
  });
});


describe("Server message action menu: opened by holding a message", () => {
  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = "";
  });

  function touch(target: Element, type: string, pointerId = 1, isPrimary = pointerId === 1): void {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: 40, clientY: 60 });
    Object.defineProperty(event, "pointerType", { value: "touch" });
    Object.defineProperty(event, "pointerId", { value: pointerId });
    Object.defineProperty(event, "isPrimary", { value: isPrimary });
    target.dispatchEvent(event);
  }

  it("keeps the action menu armed until the opening pointer ends", () => {
    vi.useFakeTimers();
    const { bubble, controller, onReply } = mount("hello");
    const menu = bubble.querySelector<HTMLElement>(".wx-srv-message-actions")!;
    touch(bubble, "pointerdown");
    vi.advanceTimersByTime(500);
    touch(document.body, "pointerup", 2);
    expect(menu.classList.contains("wx-srv-message-actions-arming")).toBe(true);
    menu.querySelector<HTMLButtonElement>(".wx-srv-message-action-reply")!.click();
    expect(onReply).not.toHaveBeenCalled();
    touch(bubble, "pointerup");
    expect(menu.classList.contains("wx-srv-message-actions-arming")).toBe(false);
    controller.teardown();
  });

  it("ignores a second finger holding another message while the menu is armed", () => {
    vi.useFakeTimers();
    const first = mount("first message");
    const second = mount("second message");
    try {
      touch(first.bubble, "pointerdown");
      vi.advanceTimersByTime(500);
      touch(second.bubble, "pointerdown", 2);
      vi.advanceTimersByTime(500);
      const secondMenu = second.bubble.querySelector<HTMLElement>(".wx-srv-message-actions")!;
      expect(secondMenu.hidden).toBe(true);
      touch(second.bubble, "contextmenu", 2);
      expect(secondMenu.hidden).toBe(true);
      expect(first.bubble.querySelector(".wx-srv-message-actions-arming")).not.toBeNull();
      touch(second.bubble, "pointerup", 2);
      touch(first.bubble, "pointerup");
      first.controller.close();
      // A browser's own long press: a touch `contextmenu`, which never says it is primary.
      touch(second.bubble, "contextmenu", 2);
      expect(secondMenu.hidden).toBe(false);
    } finally {
      second.controller.teardown();
      first.controller.teardown();
    }
  });

  it("recovers when the browser never reports the opening finger lifting", () => {
    vi.useFakeTimers();
    const { bubble, controller } = mount("hello");
    const menu = bubble.querySelector<HTMLElement>(".wx-srv-message-actions")!;
    touch(bubble, "pointerdown");
    vi.advanceTimersByTime(500);
    vi.advanceTimersByTime(300);
    touch(document.body, "pointerdown", 2); // a second finger changes nothing
    expect(menu.hidden).toBe(false);
    touch(document.body, "pointerdown", 3, true); // a new first finger: the old one has gone
    expect(menu.hidden).toBe(true);
    touch(bubble, "pointerdown", 4, true);
    vi.advanceTimersByTime(500);
    expect(menu.hidden).toBe(false);
    controller.teardown();
  });

  it("cancels a pending long press when the menu controller is closed", () => {
    vi.useFakeTimers();
    const { bubble, controller } = mount("hello");
    const menu = bubble.querySelector<HTMLElement>(".wx-srv-message-actions")!;
    touch(bubble, "pointerdown");
    controller.close();
    vi.advanceTimersByTime(500);
    expect(menu.hidden).toBe(true);
    expect(bubble.classList.contains("wx-srv-message-actions-open")).toBe(false);
    controller.teardown();
  });

  it("repositions the action menu when only the visual viewport shrinks", () => {
    const viewport = Object.assign(new EventTarget(), { offsetLeft: 0, offsetTop: 0, width: 390, height: 600 });
    const original = Object.getOwnPropertyDescriptor(window, "visualViewport");
    Object.defineProperty(window, "visualViewport", { configurable: true, value: viewport });
    const { bubble, controller } = mount("hello");
    try {
      const menu = bubble.querySelector<HTMLElement>(".wx-srv-message-actions")!;
      bubble.getBoundingClientRect = () => new DOMRect(10, 260, 300, 50);
      menu.getBoundingClientRect = () => new DOMRect(0, 0, 280, 120);
      bubble.querySelector<HTMLButtonElement>(".wx-srv-message-actions-trigger")!.click();
      expect(menu.style.top).toBe("318px");

      viewport.height = 350;
      viewport.dispatchEvent(new Event("resize"));
      expect(menu.style.top).toBe("132px");
    } finally {
      controller.teardown();
      if (original === undefined) Reflect.deleteProperty(window, "visualViewport");
      else Object.defineProperty(window, "visualViewport", original);
    }
  });

  it("cannot be pressed until the finger that opened it lifts, and lifting it leaves the menu open", () => {
    vi.useFakeTimers();
    const { bubble, controller } = mount("hello");
    const menu = bubble.querySelector<HTMLElement>(".wx-srv-message-actions")!;
    touch(bubble, "pointerdown");
    vi.advanceTimersByTime(500);
    expect(menu.hidden).toBe(false);
    expect(menu.classList.contains("wx-srv-message-actions-arming")).toBe(true);
    touch(bubble, "contextmenu"); // the browser's own long press arriving second
    vi.advanceTimersByTime(300);

    touch(bubble, "pointerup");
    bubble.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(menu.classList.contains("wx-srv-message-actions-arming")).toBe(false);
    expect(menu.hidden).toBe(false);
    controller.teardown();
  });

  it("never scrolls the chat, and holds it still until it closes", () => {
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    const release = vi.fn();
    const bubble = document.createElement("div");
    document.body.appendChild(bubble);
    const controller = mountMessageActions({
      message: message("hello"), bubble, win: window, onDelete: vi.fn(async () => {}), onReact: vi.fn(),
      isReacted: () => false, onReply: vi.fn(), holdScroll: () => release,
    });
    bubble.querySelector<HTMLButtonElement>(".wx-srv-message-actions-trigger")!.click();
    bubble.querySelector<HTMLButtonElement>(".wx-srv-message-action-info")!.click();
    expect(scrollIntoView).not.toHaveBeenCalled();
    expect(release).not.toHaveBeenCalled();
    controller.close();
    expect(release).toHaveBeenCalledTimes(1);
    controller.teardown();
  });

  it("Reply quotes the words that were selected when it opened, and says so", () => {
    const onReply = vi.fn();
    const onSelectText = vi.fn();
    const bubble = document.createElement("div");
    document.body.appendChild(bubble);
    const controller = mountMessageActions({
      message: message("hello there"), bubble, win: window, onDelete: vi.fn(async () => {}), onReact: vi.fn(),
      isReacted: () => false, onReply, selectedQuote: () => ({ start: 0, end: 5 }), onSelectText,
    });
    const trigger = bubble.querySelector<HTMLButtonElement>(".wx-srv-message-actions-trigger")!;
    trigger.click();
    const reply = bubble.querySelector<HTMLButtonElement>(".wx-srv-message-action-reply")!;
    expect(reply.textContent).toBe("Reply to selection");
    reply.click();
    expect(onReply).toHaveBeenCalledWith(expect.objectContaining({ seq: 1 }), { start: 0, end: 5 });

    trigger.click();
    bubble.querySelector<HTMLButtonElement>(".wx-srv-message-action-select")!.click();
    expect(onSelectText).toHaveBeenCalledWith(bubble);
    expect(bubble.querySelector<HTMLElement>(".wx-srv-message-actions")!.hidden).toBe(true);
    controller.teardown();
  });
});
