import type { Message } from "./api/messages";
import {
  REACTION_EMOJIS,
  reactionLabel,
  hasVariants,
  getVariants,
  getDefaultHeartEmoji,
  setDefaultHeartEmoji,
  isMainListReaction,
  getRecentReactions,
  addRecentReaction,
  HEART_VARIANTS,
} from "./reactions";
import { EMOJI_CATEGORIES, searchEmojis } from "./emojiData";
import { messageInfoRows } from "./messageInfo";
import { placeMenu, type Box } from "./menuPlacement";
import type { QuoteRange } from "./quoteRange";
import { SELECTING_CLASS } from "./quoteSelect";

const LONG_PRESS_MS = 500;
const LONG_PRESS_MOVE_PX = 10;
const VARIANT_LONG_PRESS_MS = 350;
/** The menu while the finger that opened it is still down. */
const ARMING_CLASS = "wx-srv-message-actions-arming";
/** The menu when there is not room for all of it. */
const SCROLLING_CLASS = "wx-srv-message-actions-scrolling";

export interface MessageActionsDeps {
  readonly message: Message;
  readonly bubble: HTMLElement;
  readonly win: Window;
  readonly document?: Document;
  readonly onDelete: (message: Message) => Promise<void>;
  /** The reader tapped an emoji in the menu's reaction row (the thread decides whether
   * that adds or removes their reaction). */
  readonly onReact: (message: Message, emoji: string) => void;
  /** Whether the reader currently holds `emoji` on `message` — drives each emoji's checked state. */
  readonly isReacted: (message: Message, emoji: string) => boolean;
  /** Round 2 ruling item 10 §(4): "Reply" is the FIRST item, above "Copy
   * text", on every confirmed message — text or media, mine or theirs. `quote` is the part of the
   * text that was selected when the menu opened, or null for the whole message. */
  readonly onReply: (message: Message, quote: QuoteRange | null) => void;
  /** The part of this message's text selected right now, or null. */
  readonly selectedQuote?: (message: Message) => QuoteRange | null;
  /** "Select text": let the words of this message be selected by touch. */
  readonly onSelectText?: (bubble: HTMLElement) => void;
  /** Keeps the chat still while the menu is open; returns the release. */
  readonly holdScroll?: () => () => void;
}

export interface MessageActionsController {
  close(): void;
  /** The message changed in place (a reaction landed): refresh the emoji row without
   * closing an open menu. */
  update(message: Message): void;
  teardown(): void;
}

/** Adds the desktop menu and touch long-press action sheet to one message bubble. */
export function mountMessageActions(deps: MessageActionsDeps): MessageActionsController {
  const { bubble, win } = deps;
  let message = deps.message;
  const documentRef = deps.document ?? document;
  const trigger = documentRef.createElement("button");
  trigger.type = "button";
  trigger.className = "wx-srv-message-actions-trigger";
  trigger.textContent = "⋯";
  trigger.setAttribute("aria-label", "Message actions");
  trigger.setAttribute("aria-haspopup", "menu");
  trigger.setAttribute("aria-expanded", "false");
  trigger.dataset["srvGestureBoundary"] = "";

  const menu = documentRef.createElement("div");
  menu.className = "wx-srv-message-actions";
  menu.setAttribute("role", "menu");
  menu.hidden = true;

  const actions = documentRef.createElement("div");
  actions.className = "wx-srv-message-actions-list";
  const confirmation = documentRef.createElement("div");
  confirmation.className = "wx-srv-message-delete-confirm";
  confirmation.hidden = true;

  const infoPane = documentRef.createElement("div");
  infoPane.className = "wx-srv-message-info";
  infoPane.hidden = true;
  const infoList = documentRef.createElement("dl");
  infoList.className = "wx-srv-message-info-list";
  const infoBack = documentRef.createElement("button");
  infoBack.type = "button";
  infoBack.className = "wx-srv-message-info-back";
  infoBack.textContent = "Back";
  infoBack.dataset["srvGestureBoundary"] = "";
  infoBack.addEventListener("click", () => {
    infoPane.hidden = true;
    actions.hidden = false;
    place();
  });
  infoPane.append(infoList, infoBack);

  function renderInfo(): void {
    infoList.replaceChildren();
    for (const row of messageInfoRows(message)) {
      const label = documentRef.createElement("dt");
      label.textContent = row.label;
      const value = documentRef.createElement("dd");
      value.textContent = row.value;
      infoList.append(label, value);
    }
  }

  const copyError = documentRef.createElement("p");
  copyError.className = "wx-srv-message-action-error";
  copyError.hidden = true;
  let deleteButton: HTMLButtonElement | null = null;

  // The reaction container. Holds the static row, the recents row underneath, and variant popups.
  const picker = documentRef.createElement("div");
  picker.className = "wx-srv-message-reactions-picker";
  picker.setAttribute("role", "group");
  picker.setAttribute("aria-label", "React to this message");

  const staticRow = documentRef.createElement("div");
  staticRow.className = "wx-srv-message-reactions-static";

  const recentsRow = documentRef.createElement("div");
  recentsRow.className = "wx-srv-message-reactions-recents";
  recentsRow.setAttribute("role", "group");
  recentsRow.setAttribute("aria-label", "Recently used reactions");
  recentsRow.hidden = true;

  picker.append(staticRow, recentsRow);

  const pickerButtons: HTMLButtonElement[] = [];
  const recentsButtons: HTMLButtonElement[] = [];
  let heartButton: HTMLButtonElement | null = null;
  let activeVariantsBar: HTMLElement | null = null;

  function closeVariantsBar(): void {
    if (activeVariantsBar !== null) {
      activeVariantsBar.remove();
      activeVariantsBar = null;
    }
  }

  function syncHeartButton(): void {
    if (heartButton === null) return;
    const currentHeart = getDefaultHeartEmoji();
    heartButton.dataset["reaction"] = currentHeart;
    heartButton.textContent = currentHeart;
    heartButton.setAttribute("aria-label", reactionLabel(currentHeart));
  }

  function openVariantsBar(anchorButton: HTMLButtonElement, baseEmoji: string): void {
    closeVariantsBar();
    const variants = getVariants(baseEmoji);
    if (variants.length === 0) return;

    const bar = documentRef.createElement("div");
    bar.className = "wx-srv-reaction-variants-bar";
    bar.setAttribute("role", "menu");
    bar.setAttribute("aria-label", "Emoji variants");
    bar.dataset["srvGestureBoundary"] = "";

    for (const variant of variants) {
      const vBtn = documentRef.createElement("button");
      vBtn.type = "button";
      vBtn.className = "wx-srv-reaction-variant-item";
      vBtn.setAttribute("role", "menuitem");
      vBtn.setAttribute("aria-label", reactionLabel(variant));
      vBtn.dataset["reaction"] = variant;
      vBtn.dataset["srvGestureBoundary"] = "";
      vBtn.textContent = variant;

      vBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        closeVariantsBar();
        if ((HEART_VARIANTS as readonly string[]).includes(variant)) {
          setDefaultHeartEmoji(variant);
          syncHeartButton();
        } else if (!isMainListReaction(variant)) {
          addRecentReaction(variant);
          refreshRecents();
        }
        deps.onReact(message, variant);
        close();
      });

      bar.appendChild(vBtn);
    }

    anchorButton.appendChild(bar);
    activeVariantsBar = bar;

    try {
      const rect = bar.getBoundingClientRect();
      const viewportWidth = win.innerWidth || documentRef.documentElement?.clientWidth || 360;
      let shiftX = 0;
      if (rect.left < 8) {
        shiftX = 8 - rect.left;
      } else if (rect.right > viewportWidth - 8) {
        shiftX = (viewportWidth - 8) - rect.right;
      }
      if (shiftX !== 0) {
        bar.style.transform = `translateX(calc(-50% + ${shiftX}px))`;
      }
      if (rect.top < 8) {
        bar.style.bottom = "auto";
        bar.style.top = "calc(100% + 4px)";
      }
    } catch {
      // In non-DOM / test environments
    }
  }

  for (const emoji of REACTION_EMOJIS) {
    const button = documentRef.createElement("button");
    button.type = "button";
    button.className = "wx-srv-message-react";
    const initialGlyph = emoji === "❤️" ? getDefaultHeartEmoji() : emoji;
    if (emoji === "❤️") heartButton = button;

    button.dataset["reaction"] = initialGlyph;
    button.textContent = initialGlyph;
    button.setAttribute("role", "menuitemcheckbox");
    button.setAttribute("aria-label", reactionLabel(initialGlyph));
    button.dataset["srvGestureBoundary"] = "";

    if (hasVariants(emoji)) {
      button.dataset["hasVariants"] = "true";
      let vTimer: number | null = null;
      let vStart: { x: number; y: number } | null = null;
      let vLongPressed = false;

      const clearVTimer = (): void => {
        if (vTimer !== null) win.clearTimeout(vTimer);
        vTimer = null;
        vStart = null;
      };

      button.addEventListener("pointerdown", (event: PointerEvent) => {
        clearVTimer();
        vLongPressed = false;
        vStart = { x: event.clientX, y: event.clientY };
        vTimer = win.setTimeout(() => {
          vLongPressed = true;
          clearVTimer();
          openVariantsBar(button, emoji);
        }, VARIANT_LONG_PRESS_MS);
      });

      button.addEventListener("pointermove", (event: PointerEvent) => {
        if (vStart === null) return;
        if (Math.hypot(event.clientX - vStart.x, event.clientY - vStart.y) > LONG_PRESS_MOVE_PX) {
          clearVTimer();
        }
      });

      button.addEventListener("pointerup", clearVTimer);
      button.addEventListener("pointercancel", clearVTimer);

      button.addEventListener("contextmenu", (event) => {
        event.preventDefault();
        event.stopPropagation();
        openVariantsBar(button, emoji);
      });

      button.addEventListener("click", (event) => {
        if (vLongPressed) {
          vLongPressed = false;
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        const activeReaction = button.dataset["reaction"] ?? emoji;
        deps.onReact(message, activeReaction);
        close();
      });
    } else {
      button.addEventListener("click", () => {
        deps.onReact(message, emoji);
        close();
      });
    }

    pickerButtons.push(button);
    staticRow.appendChild(button);
  }

  // Trailing ellipsis button to open full emoji selection
  const moreButton = documentRef.createElement("button");
  moreButton.type = "button";
  moreButton.className = "wx-srv-message-react-more";
  moreButton.textContent = "⋯";
  moreButton.setAttribute("role", "button");
  moreButton.setAttribute("aria-label", "Choose from full selection of emojis");
  moreButton.setAttribute("title", "All emojis");
  moreButton.dataset["srvGestureBoundary"] = "";
  moreButton.addEventListener("click", () => {
    openFullPicker();
  });
  staticRow.appendChild(moreButton);

  function refreshRecents(): void {
    recentsRow.innerHTML = "";
    recentsButtons.length = 0;
    const currentHeart = getDefaultHeartEmoji();
    const recents = getRecentReactions().filter((e) => !isMainListReaction(e, currentHeart));
    if (recents.length === 0) {
      recentsRow.hidden = true;
      return;
    }
    recentsRow.hidden = false;
    for (const emoji of recents) {
      const button = documentRef.createElement("button");
      button.type = "button";
      button.className = "wx-srv-message-react wx-srv-message-react-recent";
      button.dataset["reaction"] = emoji;
      button.textContent = emoji;
      button.setAttribute("role", "menuitemcheckbox");
      button.setAttribute("aria-label", reactionLabel(emoji));
      button.dataset["srvGestureBoundary"] = "";
      button.addEventListener("click", () => {
        deps.onReact(message, emoji);
        addRecentReaction(emoji);
        close();
      });
      recentsButtons.push(button);
      recentsRow.appendChild(button);
    }
    syncPicker();
  }

  function syncPicker(): void {
    for (const button of [...pickerButtons, ...recentsButtons]) {
      const reacted = deps.isReacted(message, button.dataset["reaction"] ?? "");
      button.setAttribute("aria-checked", String(reacted));
      button.classList.toggle("wx-srv-message-react-on", reacted);
    }
  }
  syncPicker();
  refreshRecents();

  // Full emoji picker backdrop and view (centered popup on the chat view)
  const backdrop = documentRef.createElement("div");
  backdrop.className = "wx-srv-emoji-picker-backdrop";
  backdrop.hidden = true;
  backdrop.dataset["srvGestureBoundary"] = "";

  const fullPicker = documentRef.createElement("div");
  fullPicker.className = "wx-srv-emoji-picker";
  fullPicker.setAttribute("role", "dialog");
  fullPicker.setAttribute("aria-label", "Emoji picker");
  fullPicker.hidden = true;
  fullPicker.dataset["srvGestureBoundary"] = "";

  const pickerHeader = documentRef.createElement("div");
  pickerHeader.className = "wx-srv-emoji-picker-header";

  const backBtn = documentRef.createElement("button");
  backBtn.type = "button";
  backBtn.className = "wx-srv-emoji-picker-back";
  backBtn.textContent = "←";
  backBtn.setAttribute("aria-label", "Back to actions");
  backBtn.dataset["srvGestureBoundary"] = "";
  backBtn.addEventListener("click", () => {
    closeFullPicker();
  });

  const searchInput = documentRef.createElement("input");
  searchInput.type = "search";
  searchInput.className = "wx-srv-emoji-search";
  searchInput.placeholder = "Search emojis…";
  searchInput.setAttribute("aria-label", "Search emojis");
  searchInput.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      close();
    }
  });

  const closeBtn = documentRef.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "wx-srv-emoji-picker-close";
  closeBtn.textContent = "✕";
  closeBtn.setAttribute("aria-label", "Close emoji picker");
  closeBtn.setAttribute("title", "Close");
  closeBtn.dataset["srvGestureBoundary"] = "";
  closeBtn.addEventListener("click", close);

  pickerHeader.append(backBtn, searchInput, closeBtn);

  const categoryTabs = documentRef.createElement("div");
  categoryTabs.className = "wx-srv-emoji-categories";

  const emojiGrid = documentRef.createElement("div");
  emojiGrid.className = "wx-srv-emoji-grid";
  emojiGrid.setAttribute("role", "grid");

  function renderGrid(items: readonly { readonly emoji: string; readonly name: string }[]): void {
    emojiGrid.innerHTML = "";
    for (const item of items) {
      const itemBtn = documentRef.createElement("button");
      itemBtn.type = "button";
      itemBtn.className = "wx-srv-emoji-item";
      itemBtn.textContent = item.emoji;
      itemBtn.setAttribute("role", "gridcell");
      itemBtn.setAttribute("aria-label", item.name);
      itemBtn.setAttribute("title", item.name);
      itemBtn.dataset["reaction"] = item.emoji;
      itemBtn.dataset["srvGestureBoundary"] = "";
      itemBtn.addEventListener("click", () => {
        deps.onReact(message, item.emoji);
        if (!isMainListReaction(item.emoji, getDefaultHeartEmoji())) {
          addRecentReaction(item.emoji);
          refreshRecents();
        }
        close();
      });
      emojiGrid.appendChild(itemBtn);
    }
  }

  let activeCatId = EMOJI_CATEGORIES[0]?.id ?? "";
  for (const cat of EMOJI_CATEGORIES) {
    const tabBtn = documentRef.createElement("button");
    tabBtn.type = "button";
    tabBtn.className = "wx-srv-emoji-category-tab";
    tabBtn.textContent = cat.icon;
    tabBtn.setAttribute("aria-label", cat.name);
    tabBtn.setAttribute("title", cat.name);
    tabBtn.dataset["srvGestureBoundary"] = "";
    tabBtn.addEventListener("click", () => {
      activeCatId = cat.id;
      searchInput.value = "";
      renderGrid(cat.emojis);
    });
    categoryTabs.appendChild(tabBtn);
  }

  searchInput.addEventListener("input", () => {
    const query = searchInput.value.trim();
    if (query) {
      renderGrid(searchEmojis(query));
    } else {
      const cat = EMOJI_CATEGORIES.find((c) => c.id === activeCatId) ?? EMOJI_CATEGORIES[0]!;
      renderGrid(cat.emojis);
    }
  });

  backdrop.addEventListener("pointerdown", (e) => {
    if (e.target === backdrop) close();
  });
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) close();
  });

  fullPicker.append(pickerHeader, categoryTabs, emojiGrid);
  backdrop.appendChild(fullPicker);
  menu.appendChild(backdrop);

  function openFullPicker(): void {
    menu.classList.add("wx-srv-message-actions-picker-open");
    actions.hidden = true;
    backdrop.hidden = false;
    fullPicker.hidden = false;
    searchInput.value = "";
    activeCatId = EMOJI_CATEGORIES[0]?.id ?? "";
    renderGrid(EMOJI_CATEGORIES[0]?.emojis ?? []);
    win.setTimeout(() => searchInput.focus(), 50);
  }

  function closeFullPicker(): void {
    menu.classList.remove("wx-srv-message-actions-picker-open");
    fullPicker.hidden = true;
    backdrop.hidden = true;
    actions.hidden = false;
    place();
  }

  function close(): void {
    endTouch();
    bubbleLongPressed = false;
    menu.classList.remove("wx-srv-message-actions-picker-open");
    menu.hidden = true;
    confirmation.hidden = true;
    infoPane.hidden = true;
    copyError.hidden = true;
    actions.hidden = false;
    fullPicker.hidden = true;
    backdrop.hidden = true;
    closeVariantsBar();
    detachOutsideListener();
    documentRef.defaultView?.removeEventListener("resize", place);
    win.visualViewport?.removeEventListener("resize", place);
    win.visualViewport?.removeEventListener("scroll", place);
    documentRef.removeEventListener("scroll", onScroll, true);
    trigger.setAttribute("aria-expanded", "false");
    bubble.classList.remove("wx-srv-message-actions-open");
    menu.classList.remove(ARMING_CLASS);
    releaseScroll?.();
    releaseScroll = null;
  }

  let releaseScroll: (() => void) | null = null;
  /** Where the press that opened the menu landed; null when the button or a key opened it. */
  let openedAt: { readonly x: number; readonly y: number } | null = null;
  /** The part of the message selected when the menu opened. */
  let quote: QuoteRange | null = null;

  function open(at: { readonly x: number; readonly y: number } | null): void {
    if (!menu.hidden) return; // a long press can arrive twice: our own timer and the browser's
    // Another message's menu is waiting for the finger that opened it, so this is a second finger.
    // (`isPrimary` cannot tell: it is always false on a `contextmenu`.)
    if (documentRef.querySelector(`.${ARMING_CLASS}`) !== null) return;
    openedAt = at;
    quote = deps.selectedQuote?.(message) ?? null;
    reply.textContent = quote === null ? "Reply" : "Reply to selection";
    syncHeartButton();
    refreshRecents();
    releaseScroll = deps.holdScroll?.() ?? null;
    menu.hidden = false;
    trigger.setAttribute("aria-expanded", "true");
    bubble.classList.add("wx-srv-message-actions-open");
    // The finger that opened the menu is still down: nothing in it may react until it lifts.
    if (touchPointer !== null) menu.classList.add(ARMING_CLASS);
    attachOutsideListener();
    place();
    documentRef.defaultView?.addEventListener("resize", place);
    win.visualViewport?.addEventListener("resize", place);
    win.visualViewport?.addEventListener("scroll", place);
    documentRef.addEventListener("scroll", onScroll, true);
  }

  /** The chat was scrolled, or the keyboard came or went: the menu stays with its message. */
  function onScroll(event: Event): void {
    if (event.target instanceof Node && menu.contains(event.target)) return;
    place();
  }

  /** Puts the menu beside the message (menuPlacement.ts). It is `position: fixed`, so neither
   * opening it nor swapping its contents moves or scrolls the chat. */
  function place(): void {
    if (menu.hidden || !fullPicker.hidden) return;
    const view = win.visualViewport ?? null;
    menu.classList.remove(SCROLLING_CLASS);
    menu.style.maxHeight = "";
    menu.style.maxWidth = view === null ? "" : `${Math.max(0, view.width - 16)}px`;
    menu.style.left = "0px";
    menu.style.top = "0px";
    // Measured at 0,0: an ancestor that anchors fixed children shows up as an offset here.
    const origin = menu.getBoundingClientRect();
    const seen = bubble.closest(".wx-srv-thread")?.getBoundingClientRect();
    const viewTop = view?.offsetTop ?? 0;
    const viewLeft = view?.offsetLeft ?? 0;
    const area: Box = {
      left: viewLeft,
      // Below the chat's header, whose lock button must stay reachable.
      top: Math.max(viewTop, seen?.top ?? viewTop),
      right: viewLeft + (view?.width ?? win.innerWidth),
      bottom: viewTop + (view?.height ?? win.innerHeight),
    };
    const box = bubble.getBoundingClientRect();
    const placement = placeMenu({
      area,
      message: {
        left: box.left,
        right: box.right,
        top: box.top,
        bottom: Math.min(box.bottom, seen?.bottom ?? box.bottom),
      },
      press: openedAt,
      menu: { width: origin.width, height: origin.height },
      align: bubble.classList.contains("wx-srv-bubble-mine") ? "right" : "left",
    });
    menu.style.left = `${placement.left - origin.left}px`;
    menu.style.top = `${placement.top - origin.top}px`;
    if (placement.maxHeight !== null) {
      menu.classList.add(SCROLLING_CLASS);
      menu.style.maxHeight = `${placement.maxHeight}px`;
    }
  }

  // Round 2 ruling item 10 §(4): Reply is the FIRST item in the menu.
  const reply = documentRef.createElement("button");
  reply.type = "button";
  reply.className = "wx-srv-message-action-reply";
  reply.textContent = "Reply";
  reply.setAttribute("role", "menuitem");
  reply.addEventListener("click", () => {
    close();
    deps.onReply(message, quote);
  });
  actions.appendChild(reply);
  if (message.text !== null && message.text !== "" && deps.onSelectText !== undefined) {
    const select = documentRef.createElement("button");
    select.type = "button";
    select.className = "wx-srv-message-action-select";
    select.textContent = "Select text";
    select.setAttribute("role", "menuitem");
    select.dataset["srvGestureBoundary"] = "";
    select.addEventListener("click", () => {
      close();
      deps.onSelectText?.(bubble);
    });
    actions.appendChild(select);
  }
  actions.appendChild(picker);

  if (message.text !== null && message.text !== "") {
    const copy = documentRef.createElement("button");
    copy.type = "button";
    copy.className = "wx-srv-message-action-copy";
    copy.textContent = "Copy text";
    copy.setAttribute("role", "menuitem");
    const showCopyError = (text: string): void => {
      if (menu.hidden) return;
      copyError.textContent = text;
      copyError.hidden = false;
      place();
    };
    copy.addEventListener("click", () => {
      const clipboard = win.navigator.clipboard;
      if (clipboard === undefined) {
        showCopyError("Copying isn't available on this device.");
        return;
      }
      void clipboard.writeText(message.text ?? "").then(close).catch(() => {
        showCopyError("Couldn't copy the message.");
      });
    });
    actions.appendChild(copy);
  }

  const info = documentRef.createElement("button");
  info.type = "button";
  info.className = "wx-srv-message-action-info";
  info.textContent = "Message info";
  info.setAttribute("role", "menuitem");
  info.dataset["srvGestureBoundary"] = "";
  info.addEventListener("click", () => {
    renderInfo();
    actions.hidden = true;
    infoPane.hidden = false;
    place();
    infoBack.focus({ preventScroll: true });
  });
  actions.appendChild(info);

  const remove = documentRef.createElement("button");
  remove.type = "button";
  remove.className = "wx-srv-message-action-delete";
  remove.textContent = "Delete for everyone";
  remove.setAttribute("role", "menuitem");
  remove.dataset["srvGestureBoundary"] = "";
  remove.addEventListener("click", () => {
    actions.hidden = true;
    confirmation.hidden = false;
    place();
    deleteButton?.focus({ preventScroll: true });
  });
  actions.appendChild(remove);

  const cancel = documentRef.createElement("button");
  cancel.type = "button";
  cancel.className = "wx-srv-message-action-cancel";
  cancel.textContent = "Cancel";
  cancel.setAttribute("role", "menuitem");
  cancel.addEventListener("click", close);
  actions.appendChild(cancel);

  const question = documentRef.createElement("p");
  question.textContent = "Delete this message for everyone?";
  const confirmButtons = documentRef.createElement("div");
  confirmButtons.className = "wx-srv-message-delete-buttons";
  const confirmDeleteButton = documentRef.createElement("button");
  deleteButton = confirmDeleteButton;
  confirmDeleteButton.type = "button";
  confirmDeleteButton.className = "wx-srv-message-delete-confirm-button";
  confirmDeleteButton.textContent = "Delete";
  confirmDeleteButton.addEventListener("click", () => {
    confirmDeleteButton.disabled = true;
    void deps.onDelete(message).finally(() => {
      confirmDeleteButton.disabled = false;
    });
  });
  const cancelDelete = documentRef.createElement("button");
  cancelDelete.type = "button";
  cancelDelete.className = "wx-srv-message-delete-cancel";
  cancelDelete.textContent = "Cancel";
  cancelDelete.addEventListener("click", close);
  confirmButtons.append(confirmDeleteButton, cancelDelete);
  confirmation.append(question, confirmButtons);
  menu.append(actions, confirmation, infoPane, copyError);

  trigger.addEventListener("click", () => {
    if (menu.hidden) open(null);
    else close();
  });
  // Pressing the button or the menu must not drop the words selected in the message.
  trigger.addEventListener("mousedown", (event) => event.preventDefault());

  let outsideListenerActive = false;
  let justOpenedTime = 0;

  function onOutsideEvent(event: Event): void {
    if (menu.hidden && fullPicker.hidden && backdrop.hidden) return;
    if (menu.classList.contains(ARMING_CLASS)) {
      if (event.type !== "pointerdown" || !openingFingerGone(event as PointerEvent)) return;
      endTouch();
      bubbleLongPressed = false;
      menu.classList.remove(ARMING_CLASS);
    }
    if (Date.now() - justOpenedTime < 200) return;
    // The click some browsers send when the finger that opened the menu lifts.
    if (event.type === "click" && bubbleLongPressed) return;

    const target = event.target;
    if (!(target instanceof Node)) return;

    if (!backdrop.hidden && !fullPicker.hidden) {
      if (fullPicker.contains(target)) {
        return;
      }
      close();
      return;
    }

    if (activeVariantsBar !== null) {
      if (activeVariantsBar.contains(target)) {
        return;
      }
      closeVariantsBar();
      if (menu.contains(target) || trigger.contains(target)) {
        return;
      }
    }

    if (menu.contains(target) || trigger.contains(target)) {
      return;
    }

    close();
  }

  function attachOutsideListener(): void {
    if (outsideListenerActive) return;
    outsideListenerActive = true;
    justOpenedTime = Date.now();
    documentRef.addEventListener("pointerdown", onOutsideEvent, true);
    documentRef.addEventListener("click", onOutsideEvent, true);
  }

  function detachOutsideListener(): void {
    if (!outsideListenerActive) return;
    outsideListenerActive = false;
    documentRef.removeEventListener("pointerdown", onOutsideEvent, true);
    documentRef.removeEventListener("click", onOutsideEvent, true);
  }

  const onContextMenu = (event: MouseEvent): void => {
    if (bubble.classList.contains(SELECTING_CLASS)) return; // the phone's own word selection
    event.preventDefault();
    const { clientX: x, clientY: y } = event;
    open(x === 0 && y === 0 ? null : { x, y }); // the keyboard's menu key has no position
  };
  bubble.addEventListener("contextmenu", onContextMenu);

  let pressTimer: number | null = null;
  let pressStart: { readonly x: number; readonly y: number } | null = null;
  let bubbleLongPressed = false;
  /** A finger is on the message right now. */
  let touchPointer: number | null = null;

  function clearPress(): void {
    if (pressTimer !== null) win.clearTimeout(pressTimer);
    pressTimer = null;
    pressStart = null;
  }
  /** The browser never reported the held finger lifting: a new first finger, or the same one
   * landing again, means it did. Without this the message would ignore every later hold. */
  function openingFingerGone(event: PointerEvent): boolean {
    return event.pointerType === "touch" && (event.isPrimary || event.pointerId === touchPointer);
  }
  const onPointerDown = (event: PointerEvent): void => {
    if (event.pointerType !== "touch" || bubble.classList.contains(SELECTING_CLASS)) return;
    if (touchPointer !== null && !openingFingerGone(event)) return; // a second finger
    touchPointer = event.pointerId;
    documentRef.addEventListener("pointerup", onPointerEnd, true);
    documentRef.addEventListener("pointercancel", onPointerEnd, true);
    const target = event.target;
    if (target instanceof Element && target.closest("button, a, audio, video")) return;
    clearPress();
    pressStart = { x: event.clientX, y: event.clientY };
    const at = pressStart;
    pressTimer = win.setTimeout(() => {
      pressTimer = null;
      pressStart = null;
      bubbleLongPressed = true;
      open(at);
    }, LONG_PRESS_MS);
  };
  const onPointerMove = (event: PointerEvent): void => {
    if (pressStart === null || event.pointerId !== touchPointer) return;
    if (Math.hypot(event.clientX - pressStart.x, event.clientY - pressStart.y) > LONG_PRESS_MOVE_PX) {
      clearPress();
    }
  };
  function endTouch(): void {
    touchPointer = null;
    clearPress();
    documentRef.removeEventListener("pointerup", onPointerEnd, true);
    documentRef.removeEventListener("pointercancel", onPointerEnd, true);
  }
  function onPointerEnd(event: PointerEvent): void {
    if (event.pointerId !== touchPointer) return;
    endTouch();
    menu.classList.remove(ARMING_CLASS);
    if (event.type === "pointercancel") {
      bubbleLongPressed = false;
    } else if (bubbleLongPressed) {
      win.setTimeout(() => {
        bubbleLongPressed = false;
      }, 100);
    }
  }

  bubble.addEventListener("pointerdown", onPointerDown);
  bubble.addEventListener("pointermove", onPointerMove);

  const onBubbleClick = (event: MouseEvent): void => {
    const inMenu = event.target instanceof Node && menu.contains(event.target);
    if (menu.classList.contains(ARMING_CLASS)) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (bubbleLongPressed) {
      bubbleLongPressed = false;
      if (inMenu) return;
      event.preventDefault();
      event.stopPropagation();
    }
  };
  bubble.addEventListener("click", onBubbleClick, true);

  trigger.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      if (activeVariantsBar !== null) {
        closeVariantsBar();
        return;
      }
      if (!fullPicker.hidden) {
        closeFullPicker();
        return;
      }
      close();
    }
  });
  bubble.append(trigger, menu);

  return {
    close,
    update(next: Message): void {
      message = next;
      syncPicker();
      if (!infoPane.hidden) {
        renderInfo();
        place();
      }
    },
    teardown(): void {
      close();
      bubble.removeEventListener("contextmenu", onContextMenu);
      bubble.removeEventListener("pointerdown", onPointerDown);
      bubble.removeEventListener("pointermove", onPointerMove);
      bubble.removeEventListener("click", onBubbleClick, true);
    },
  };
}
