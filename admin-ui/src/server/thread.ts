// The server chat's header, message thread (day separators, own/other
// alignment, history paging, optimistic echo) and composer — spec/server-
// chat/00-brief.md §10 P5b. Reuses the AI chat's own shared thread-scroll and
// lightbox extraction (P5a) and its generalized composer, so this view's
// scroll/jump-pill/composer behavior matches the AI chat's exactly. Layout
// mirrors the Inv 24 corollary: a flex column, the thread is the only scroll
// region, the composer is pinned by layout.

import { createMutualReveal } from "./mutualReveal";
import { makeSlip, paintPair } from "./mutualView";
import type { ChatComposer, ComposerDraft } from "../chatComposer";
import { mountChatComposer } from "../chatComposer";
import { mountChatThreadScroll, type ChatThreadScroll } from "../chatThreadScroll";
import { senderHue } from "./senderHue";
import { mountLightbox, type Lightbox } from "../lightbox";
import {
  ServerErasureOutcomeUnknownError,
  ServerLockedError,
  ServerWipeAbandonedError,
  ServerWipeNotCommittedError,
} from "./api/http";
import {
  ReactionRequestError,
  deleteMessage,
  getHistory,
  type HistoryPage,
  getUsage,
  parseWyrRefKind,
  sendCanvasMessage,
  sendMessage,
  type SendMessageInput,
  sendViewOnceMessage,
  type SendCanvasResult,
  type SendViewOnceResult,
  setReaction,
  retryAttachment,
  transcribeAttachment,
  wipeChat,
  type Message,
  type ReplyTo,
  type TranscribeAnswer,
} from "./api/messages";
import { mountTeasePreview, type TeasePreviewHandle } from "./teasePreview";
import { createGiftController, isGift } from "./gift";
import { createGoodnightController, type GoodnightController } from "./goodnight";
import { mountViewOnceViewer, type ViewOnceViewerHandle } from "./viewOnceViewer";
import {
  completeUnsentUpload,
  createServerLiveUploader,
  discardUpload,
  listUnsentUploads,
  uploadServerAttachment,
  type UnsentUpload,
} from "./api/uploads";
import type { LiveVoiceUploader } from "./liveUpload";
import { differOnlyInLiveOrTranscript, patchLiveVoiceBlocks } from "./liveVoice/bubble";
import { createLiveVoiceHub, type LiveVoiceHub } from "./liveVoice/hub";
import { createVoiceModeMenu, type VoiceMode, type VoiceModeMenu } from "./liveVoice/modeMenu";
import { createUnsentVoiceCards } from "./unsentVoice";
import { formatVoiceTime } from "./voiceTime";
import { mountDrawingLayer, type DrawingLayer } from "./drawingLayer";
import { answerWyr, createWyrRound, getWyrRound, revealWyr, voteWyr } from "./api/wyr";
import { createWyrCards, type WyrCards } from "./wyrCard";
import { createWyrControls, type WyrControls } from "./wyrControls";
import { createGallery, type GalleryView } from "./gallery";
import { createLinksView, type LinksView } from "./linksView";
import { applySearchMarks, clearSearchMarks } from "./searchMarks";
import { createSearchView, type RevealOutcome, type SearchView } from "./searchView";
import { createDownloadMarkStore } from "./galleryMark";
import { createGameTabs, type GameKey, type GameTabs } from "./gameTabs";
import { createGameFloat, type GameFloat } from "./gameFloat";
import { createItemChat, type ItemChat } from "./itemChat";
import { createWyrGame, type WyrGame } from "./wyrGame";
import { createWyrModel, type WyrModel } from "./wyrModel";
import { createWyrTopics, type WyrTopicsView } from "./wyrTopics";
import {
  createAdventure,
  decideAdventure,
  getAdventure,
  getAdventureSettings,
  postAdventureLive,
  putAdventureSettings,
  retryAdventurePack,
  spinAdventure,
  stopAdventure,
} from "./adventure/api";
import { createAdventureCards, type AdventureCards } from "./adventure/adventureCard";
import { createAdventureGame, type AdventureGame } from "./adventure/adventureGame";
import { createHolidayBank, type HolidayBank } from "./adventure/holidayBank";
import { createAdventureModel, type AdventureModel } from "./adventure/model";
import { loadWorld } from "./adventure/world";
import {
  abandonCookout,
  bankCookoutConcept,
  CLASSIC_MODE_ID,
  createCookout,
  getCookout,
  getCookoutOptions,
  getRoundPhotos,
  joinCookout,
  linkRecipePhoto,
  luckyCookout,
  markCooked,
  chaosCookout,
  vetoCookout,
  starCookout,
  wildcardCookout,
  voteCookout,
  proposeSwap,
  chooseSwap,
  cancelSwap,
  rateRecipe,
  searchIngredients,
  parseCookoutSummary,
  pickCookout,
  retryCookoutConcepts,
  retryCookoutPictures,
  retryCookoutRecipe,
  skipCookout,
  type ConceptId,
  type CookoutOptions,
  type ModeOption,
} from "./cookout/api";
import { createCookoutCards, type CookoutCards } from "./cookout/cookoutCard";
import { createCookoutGame, type CookoutGame } from "./cookout/cookoutGame";
import { createCanvasPane, type CanvasPane } from "./canvasPane";
import { createCookoutModel, type CookoutModel } from "./cookout/model";
import { createRecipeBook, type RecipeBook } from "./cookout/recipeBook";
import { CookoutStartError, createCookoutStartSheet, type CookoutStartSheet, type StartChoices, type StartPreset } from "./cookout/startSheet";
import type { ServerIdentity } from "./identity";
import { renderServerMarkdownInto } from "./markdown";
import { mountMessageActions, type MessageActionsController } from "./messageActions";
import { createVoiceInbox } from "./voiceInbox";
import { FRY_GIF_URL, GifFetchError, fetchGifFile, findGifLinks, removeGifLinks } from "./gifLink";
import { disposeAttachmentMedia, patchMediaUrls, renderAttachments, type RetryResult } from "./mediaRender";
import { reactionLabel, reactionOrder } from "./reactions";
import {
  createVoiceRecorder,
  LIVE_SLICE_MS,
  VOICE_SLICE_MS,
  type VoiceGap,
  type VoiceMicStatus,
  type VoiceRecorder,
} from "./recorder";
import { emojiOnlyCount } from "./emojiOnly";
import type { QuoteRange } from "./quoteRange";
import { mountQuoteSelect, type QuoteSelect } from "./quoteSelect";
import { renderReplyQuoteContent, replyToFromMessage } from "./replyTo";
import type { ServerStreamEvent } from "./stream";
import {
  isTranscribableVoice,
  patchTranscriptBlocks,
  refreshTranscriptBlocks,
  type TranscriptionContext,
} from "./transcript";
import type { LockHooks, ServerSession } from "./types";
import { UPLOAD_GENERIC_FAILURE_MESSAGE, UploadError, isDefinitiveUploadRejection } from "./upload";

const HISTORY_PAGE_SIZE = 50;
const MIN_VOICE_DURATION_MS = 1_000;
/** A pending echo unmatched by a real message this long is dropped rather
 * than kept forever — mirrors the AI chat's own ECHO_EXPIRY_MS. */
const ECHO_EXPIRY_MS = 30_000;
const DELETE_FADE_MS = 160;
/** How long a "couldn't update the reaction" line stays under its message. */
const REACTION_ERROR_MS = 5_000;
/** Backoff for reconciling an unconfirmed wipe against history: 1 s, 2 s, 4 s … capped. */
const WIPE_RECONCILE_BASE_DELAY_MS = 1_000;
const WIPE_RECONCILE_MAX_DELAY_MS = 15_000;
/** Paging back to a message a game opens (`ensureMessageLoaded`) uses a larger page than ordinary
 * history scrolling. A quote's original is fetched by its neighbourhood instead (`showMessage`). */
const SCROLL_TO_ORIGINAL_PAGE_SIZE = 100;
/** Going to a search result not on screen: this many messages, half either side of it. */
const JUMP_PAGE_SIZE = 50;
/** §(4): "highlights it for about 1.5 s." */
const SCROLL_TO_ORIGINAL_HIGHLIGHT_MS = 1_500;
/** Longest a jump to a message (a quote's original, an unheard note) holds the thread still while
 * it scrolls, if the browser never says the scroll ended (`scrollend` is missing, or nothing moved). */
const REVEAL_HOLD_MAX_MS = 1_200;
const REVEAL_SMOOTH_MAX_SCREENS = 3;
/** The height from the thread's top that the date strip takes (`.wx-srv-day-strip`'s `top` and
 * its pill, in chat.css). Fixed: it must not differ between the strip showing and not, or a
 * separator passing under it would flip the answer on alternate scroll events. */
const DAY_STRIP_BAND_PX = 36;
/** Audit F2: when a sibling load owns the single history-load slot, retry
 * after a real macrotask, not just `await Promise.resolve()` — a microtask-only
 * yield never lets the in-flight fetch (a network macrotask) get a turn to
 * resolve, so `historyLoading` never clears and the loop spins forever. */
const SCROLL_TO_ORIGINAL_RETRY_MS = 50;

export interface ViewOnceDraftSettings {
  enabled: boolean;
  durationS: 2 | 5 | 30 | null;
  tease: boolean;
}

export interface ServerThreadDeps {
  identity: ServerIdentity;
  hooks: LockHooks;
  win: Window;
  onSettings: () => void;
  onHistoryRetry?: () => void;
  document?: Document;
  fileViewOnceSettings?: WeakMap<File, ViewOnceDraftSettings>;
  /** Fetches GIFs (keyboard GIF links and the bundled Fry GIF). Defaults to `win.fetch`. */
  fetch?: typeof fetch;
  /** The page's live-voice listener hub (spec/server-chat/07). Defaults to the real one; tests inject a fake. */
  liveVoiceHub?: LiveVoiceHub;
}

export interface ServerThreadView {
  readonly element: HTMLElement;
  mountCallControls(controls: HTMLElement): void;
  isMicBusy(): boolean;
  setCallBusy(busy: boolean): void;
  /** A call needs the screen (ringing, connecting, connected, or a failure to read): the header, where
   * its controls live, stays visible in a game tab while true (Inv 55). */
  setCallLive(live: boolean): void;
  /** Loads the newest history page, and on reattach refreshes every loaded
   * page so signed media URLs use the new session's expiry. Returns the
   * newest cursor. Throws `ServerLockedError` on a 401, letting the caller
   * lock; other failures are shown in-thread with a retry affordance. */
  attach(session: ServerSession): Promise<number | null>;
  readonly voiceCursor: number | null;
  /** Detaches from the DOM's interactive bits for a lock: closes the
   * lightbox and settings-sheet host, but keeps every message, the draft
   * text, and the scroll/echo state in memory for the next `attach`. */
  detach(): void;
  handleStreamEvent(event: ServerStreamEvent): void;
  wipe(onOutcomeUnknown?: () => void): Promise<boolean>;
  /** Updates the header's name chip — called after the settings sheet (or
   * the first-unlock name prompt) commits a new name. */
  refreshNameChip(): void;
  teardown(): void;
}

interface PendingEcho {
  readonly clientId: string;
  readonly text: string | null;
  readonly hasAttachments: boolean;
  readonly sentAt: number;
  readonly replyTo: ReplyTo | null;
  /** The game chat this message was sent into (a would-you-rather round's anchor seq). */
  readonly wyrSeq?: number;
}

/** The composer's current reply target (round 2 ruling item 10 §(4)) — part
 * of the composer draft, so `takeServerDraft`/`restoreServerDraft` carry it
 * exactly like the text and staged attachments. */
interface PendingReplyTarget {
  readonly seq: number;
  /** A wipe invalidates captured drafts even after the individual deleted-seq set is cleared. */
  readonly generation: number;
  /** The part of its text being quoted, or null for all of it. */
  readonly range: QuoteRange | null;
  readonly quote: ReplyTo;
}

/** What a send carries for its reply target: nothing at all for an ordinary message. */
function replySendFields(target: PendingReplyTarget | null): Pick<SendMessageInput, "replyToSeq" | "replyQuote"> {
  if (target === null) return {};
  return { replyToSeq: target.seq, ...(target.range !== null ? { replyQuote: target.range } : {}) };
}

function startOfLocalDay(epochS: number): number {
  const date = new Date(epochS * 1000);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

function formatDaySeparator(epochS: number, now: Date): string {
  const day = startOfLocalDay(epochS);
  const today = startOfLocalDay(now.getTime() / 1000);
  const oneDayMs = 86_400_000;
  if (day === today) return "Today";
  if (day === today - oneDayMs) return "Yesterday";
  return new Date(epochS * 1000).toLocaleDateString(undefined, {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: day < today - 300 * oneDayMs ? "numeric" : undefined,
  });
}

/** True when two versions of a message differ at most in their reactions and/or their
 * (server-resolved-fresh-on-every-read) `replyTo` — so the bubble can be patched in place
 * instead of rebuilt. A rebuild disposes the bubble's media, and neither a reaction nor a
 * reply-target update (the target's own delete/wipe, or its attachment finishing processing)
 * must ever cut off a voice note or video someone is playing. `replyTo` is deliberately NOT
 * compared here: the caller (`renderThreadList`) always calls `patchQuote` alongside
 * `patchReactions` on this branch, so a `replyTo` change is still reflected (audit F3/F4) —
 * it just never forces a full rebuild on its own. The attachments are compared whole,
 * including their signed URLs: fresh URLs (a new unlock token) mean a rebuild. */
function sameExceptReactions(a: Message, b: Message): boolean {
  return (
    a.seq === b.seq &&
    a.clientId === b.clientId &&
    a.sender === b.sender &&
    a.text === b.text &&
    a.createdAt === b.createdAt &&
    JSON.stringify(a.attachments) === JSON.stringify(b.attachments)
  );
}

function formatTime(epochS: number): string {
  return new Date(epochS * 1000).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

export function mountServerThread(deps: ServerThreadDeps): ServerThreadView {
  const { identity, hooks, win } = deps;
  const documentRef = deps.document ?? document;
  const fetchImpl: typeof fetch = deps.fetch ?? ((input, init) => win.fetch(input, init));
  const now = (): number => Date.now();
  // One listener socket per page for every live voice note on screen (spec/server-chat/07 §6.2).
  const liveVoiceHub: LiveVoiceHub = deps.liveVoiceHub ?? createLiveVoiceHub({
    win,
    getLabel: () => identity.getName() ?? "Device",
    lockNow: () => hooks.lockNow("unauthorized"),
  });

  const element = documentRef.createElement("div");
  element.className = "wx-srv-thread-view";

  // -- Header ------------------------------------------------------------

  const header = documentRef.createElement("div");
  header.className = "wx-srv-thread-header";
  const title = documentRef.createElement("span");
  title.className = "wx-srv-thread-title";
  title.textContent = "Server";
  const nameChip = documentRef.createElement("span");
  nameChip.className = "wx-srv-name-chip";
  const settingsButton = documentRef.createElement("button");
  settingsButton.type = "button";
  settingsButton.className = "wx-srv-settings-button";
  settingsButton.dataset["srvGestureBoundary"] = "";
  settingsButton.textContent = "⚙";
  settingsButton.title = "Settings";
  settingsButton.setAttribute("aria-label", "Settings");
  settingsButton.setAttribute("data-srv-gesture-boundary", "");
  settingsButton.addEventListener("click", () => deps.onSettings());
  let drawingLayer: DrawingLayer;
  const panicButton = documentRef.createElement("button");
  panicButton.type = "button";
  panicButton.className = "wx-srv-panic-button";
  panicButton.textContent = "✕";
  panicButton.setAttribute("aria-label", "Close");
  panicButton.addEventListener("click", () => {
    if (drawingLayer?.isPenOn()) {
      drawingLayer.abandon();
    } else {
      hooks.lockNow("panic");
    }
  });
  const moreButton = documentRef.createElement("button");
  moreButton.type = "button";
  moreButton.className = "wx-srv-more-button";
  moreButton.textContent = "+";
  moreButton.title = "More";
  moreButton.setAttribute("aria-label", "More");
  moreButton.setAttribute("aria-haspopup", "menu");
  moreButton.setAttribute("aria-expanded", "false");
  moreButton.setAttribute("data-srv-gesture-boundary", "");
  const moreMenu = documentRef.createElement("div");
  moreMenu.className = "wx-srv-more-menu";
  moreMenu.setAttribute("role", "menu");
  moreMenu.hidden = true;
  const searchItem = documentRef.createElement("button");
  searchItem.type = "button";
  searchItem.className = "wx-srv-more-item wx-srv-more-search";
  searchItem.setAttribute("role", "menuitem");
  searchItem.setAttribute("data-srv-gesture-boundary", "");
  const searchItemTitle = documentRef.createElement("span");
  searchItemTitle.className = "wx-srv-more-item-title";
  searchItemTitle.textContent = "Search";
  const searchItemHint = documentRef.createElement("span");
  searchItemHint.className = "wx-srv-more-item-hint";
  searchItemHint.textContent = "Find a message and go to it";
  searchItem.append(searchItemTitle, searchItemHint);
  const galleryItem = documentRef.createElement("button");
  galleryItem.type = "button";
  galleryItem.className = "wx-srv-more-item wx-srv-more-gallery";
  galleryItem.setAttribute("role", "menuitem");
  galleryItem.setAttribute("data-srv-gesture-boundary", "");
  const galleryItemTitle = documentRef.createElement("span");
  galleryItemTitle.className = "wx-srv-more-item-title";
  galleryItemTitle.textContent = "Gallery";
  const galleryItemHint = documentRef.createElement("span");
  galleryItemHint.className = "wx-srv-more-item-hint";
  galleryItemHint.textContent = "Every photo and video, with downloads";
  galleryItem.append(galleryItemTitle, galleryItemHint);
  moreMenu.appendChild(galleryItem);
  moreMenu.appendChild(searchItem);
  const linksItem = documentRef.createElement("button");
  linksItem.type = "button";
  linksItem.className = "wx-srv-more-item wx-srv-more-links";
  linksItem.setAttribute("role", "menuitem");
  linksItem.setAttribute("data-srv-gesture-boundary", "");
  const linksItemTitle = documentRef.createElement("span");
  linksItemTitle.className = "wx-srv-more-item-title";
  linksItemTitle.textContent = "Links";
  const linksItemHint = documentRef.createElement("span");
  linksItemHint.className = "wx-srv-more-item-hint";
  linksItemHint.textContent = "Only the messages with web links in";
  linksItem.append(linksItemTitle, linksItemHint);
  moreMenu.appendChild(linksItem);
  const canvasItem = documentRef.createElement("button");
  canvasItem.type = "button";
  canvasItem.className = "wx-srv-more-item wx-srv-more-canvas";
  canvasItem.setAttribute("role", "menuitem");
  canvasItem.setAttribute("data-srv-gesture-boundary", "");
  const canvasItemTitle = documentRef.createElement("span");
  canvasItemTitle.className = "wx-srv-more-item-title";
  canvasItemTitle.textContent = "Canvas";
  const canvasItemHint = documentRef.createElement("span");
  canvasItemHint.className = "wx-srv-more-item-hint";
  canvasItemHint.textContent = "Add a blank space to draw on";
  canvasItem.append(canvasItemTitle, canvasItemHint);
  moreMenu.appendChild(canvasItem);
  const mutualItem = documentRef.createElement("button");
  mutualItem.type = "button";
  mutualItem.className = "wx-srv-more-item wx-srv-more-mutual";
  mutualItem.setAttribute("role", "menuitem");
  mutualItem.dataset["srvGestureBoundary"] = "";
  const mutualTitle = documentRef.createElement("span");
  mutualTitle.className = "wx-srv-more-item-title";
  mutualTitle.textContent = "Mutual reveal";
  const mutualHint = documentRef.createElement("span");
  mutualHint.className = "wx-srv-more-item-hint";
  mutualHint.textContent = "Seal two answers, open together";
  mutualItem.append(mutualTitle, mutualHint);
  moreMenu.appendChild(mutualItem);
  const wyrItem = documentRef.createElement("button");
  wyrItem.type = "button";
  wyrItem.className = "wx-srv-more-item wx-srv-more-wyr";
  wyrItem.setAttribute("role", "menuitem");
  wyrItem.setAttribute("data-srv-gesture-boundary", "");
  const wyrItemTitle = documentRef.createElement("span");
  wyrItemTitle.className = "wx-srv-more-item-title";
  wyrItemTitle.textContent = "Would you rather?";
  const wyrItemHint = documentRef.createElement("span");
  wyrItemHint.className = "wx-srv-more-item-hint";
  wyrItemHint.textContent = "Pick one, guess theirs, reveal together";
  wyrItem.append(wyrItemTitle, wyrItemHint);
  moreMenu.appendChild(wyrItem);
  const adventureItem = documentRef.createElement("button");
  adventureItem.type = "button";
  adventureItem.className = "wx-srv-more-item wx-srv-more-adventure";
  adventureItem.setAttribute("role", "menuitem");
  adventureItem.setAttribute("data-srv-gesture-boundary", "");
  const adventureItemTitle = documentRef.createElement("span");
  adventureItemTitle.className = "wx-srv-more-item-title";
  adventureItemTitle.textContent = "Adventure Time";
  const adventureItemHint = documentRef.createElement("span");
  adventureItemHint.className = "wx-srv-more-item-hint";
  adventureItemHint.textContent = "Spin the globe, find your next holiday";
  adventureItem.append(adventureItemTitle, adventureItemHint);
  moreMenu.appendChild(adventureItem);
  const bankItem = documentRef.createElement("button");
  bankItem.type = "button";
  bankItem.className = "wx-srv-more-item wx-srv-more-bank";
  bankItem.setAttribute("role", "menuitem");
  bankItem.setAttribute("data-srv-gesture-boundary", "");
  const bankItemTitle = documentRef.createElement("span");
  bankItemTitle.className = "wx-srv-more-item-title";
  bankItemTitle.textContent = "Holiday bank";
  const bankItemHint = documentRef.createElement("span");
  bankItemHint.className = "wx-srv-more-item-hint";
  bankItemHint.textContent = "Places you've saved";
  bankItem.append(bankItemTitle, bankItemHint);
  moreMenu.appendChild(bankItem);
  const cookoutItem = documentRef.createElement("button");
  cookoutItem.type = "button";
  cookoutItem.className = "wx-srv-more-item wx-srv-more-cookout";
  cookoutItem.setAttribute("role", "menuitem");
  cookoutItem.setAttribute("data-srv-gesture-boundary", "");
  const cookoutItemTitle = documentRef.createElement("span");
  cookoutItemTitle.className = "wx-srv-more-item-title";
  cookoutItemTitle.textContent = "Cookout";
  const cookoutItemHint = documentRef.createElement("span");
  cookoutItemHint.className = "wx-srv-more-item-hint";
  cookoutItemHint.textContent = "Pick 10 ingredients, see what the chef invents";
  cookoutItem.append(cookoutItemTitle, cookoutItemHint);
  moreMenu.appendChild(cookoutItem);
  const recipeBookItem = documentRef.createElement("button");
  recipeBookItem.type = "button";
  recipeBookItem.className = "wx-srv-more-item wx-srv-more-recipes";
  recipeBookItem.setAttribute("role", "menuitem");
  recipeBookItem.setAttribute("data-srv-gesture-boundary", "");
  const recipeBookItemTitle = documentRef.createElement("span");
  recipeBookItemTitle.className = "wx-srv-more-item-title";
  recipeBookItemTitle.textContent = "Recipe book";
  const recipeBookItemHint = documentRef.createElement("span");
  recipeBookItemHint.className = "wx-srv-more-item-hint";
  recipeBookItemHint.textContent = "Dishes you've banked together";
  recipeBookItem.append(recipeBookItemTitle, recipeBookItemHint);
  moreMenu.appendChild(recipeBookItem);
  const topicsItem = documentRef.createElement("button");
  topicsItem.type = "button";
  topicsItem.className = "wx-srv-more-item wx-srv-more-topics";
  topicsItem.setAttribute("role", "menuitem");
  topicsItem.setAttribute("data-srv-gesture-boundary", "");
  const topicsItemTitle = documentRef.createElement("span");
  topicsItemTitle.className = "wx-srv-more-item-title";
  topicsItemTitle.textContent = "Game topics";
  const topicsItemHint = documentRef.createElement("span");
  topicsItemHint.className = "wx-srv-more-item-hint";
  topicsItemHint.textContent = "Choose what Would you rather asks about";
  topicsItem.append(topicsItemTitle, topicsItemHint);
  moreMenu.appendChild(topicsItem);
  const fryItem = documentRef.createElement("button");
  fryItem.type = "button";
  fryItem.className = "wx-srv-more-item wx-srv-more-fry";
  fryItem.setAttribute("role", "menuitem");
  fryItem.setAttribute("data-srv-gesture-boundary", "");
  const fryItemTitle = documentRef.createElement("span");
  fryItemTitle.className = "wx-srv-more-item-title";
  fryItemTitle.textContent = "Fry";
  const fryItemHint = documentRef.createElement("span");
  fryItemHint.className = "wx-srv-more-item-hint";
  fryItemHint.textContent = "Hmmmmmm";
  fryItem.append(fryItemTitle, fryItemHint);
  moreMenu.appendChild(fryItem);

  function closeMoreMenu(): void {
    if (moreMenu.hidden) return;
    moreMenu.hidden = true;
    moreButton.setAttribute("aria-expanded", "false");
    documentRef.removeEventListener("pointerdown", onPointerOutsideMore, true);
  }
  function onPointerOutsideMore(event: Event): void {
    const target = event.target;
    if (target instanceof Node && (moreMenu.contains(target) || moreButton.contains(target))) return;
    closeMoreMenu();
  }
  function openMoreMenu(): void {
    moreMenu.hidden = false;
    moreMenu.style.top = `${header.offsetHeight}px`;
    moreButton.setAttribute("aria-expanded", "true");
    documentRef.addEventListener("pointerdown", onPointerOutsideMore, true);
  }
  moreButton.addEventListener("click", () => (moreMenu.hidden ? openMoreMenu() : closeMoreMenu()));
  searchItem.addEventListener("click", () => {
    closeMoreMenu();
    search.open(header.offsetHeight);
  });
  galleryItem.addEventListener("click", () => {
    closeMoreMenu();
    gallery.open(header.offsetHeight);
  });
  linksItem.addEventListener("click", () => {
    closeMoreMenu();
    links.open(header.offsetHeight);
  });
  canvasItem.addEventListener("click", () => {
    closeMoreMenu();
    void addCanvas();
  });
  topicsItem.addEventListener("click", () => {
    closeMoreMenu();
    wyrTopics.open(header.offsetHeight);
  });
  wyrItem.addEventListener("click", () => {
    closeMoreMenu();
    void addWyrRound();
  });
  adventureItem.addEventListener("click", () => {
    closeMoreMenu();
    void addAdventure();
  });
  bankItem.addEventListener("click", () => {
    closeMoreMenu();
    holidayBank.open(header.offsetHeight);
  });
  cookoutItem.addEventListener("click", () => {
    closeMoreMenu();
    openCookoutStart({});
  });
  recipeBookItem.addEventListener("click", () => {
    closeMoreMenu();
    recipeBook.open(header.offsetHeight);
  });
  fryItem.addEventListener("click", () => {
    closeMoreMenu();
    if (currentSession === null) return;
    composer.setError(null);
    composer.stageFromSource("GIF", (signal) => fetchGifFile(FRY_GIF_URL, signal, fetchImpl), () => {
      composer.setError("Couldn't attach the Fry GIF. Try again.");
    });
  });

  header.append(title, nameChip, moreButton, settingsButton, panicButton);
  element.appendChild(header);

  function refreshNameChip(): void {
    nameChip.textContent = identity.getName() ?? "";
  }
  refreshNameChip();

  // -- Thread + composer ---------------------------------------------------

  const threadWrap = documentRef.createElement("div");
  threadWrap.className = "wx-srv-thread-wrap";
  const thread = documentRef.createElement("div");
  thread.className = "wx-srv-thread";
  const sentinel = documentRef.createElement("div");
  sentinel.className = "wx-srv-thread-sentinel";
  const historyErrorRow = documentRef.createElement("div");
  historyErrorRow.className = "wx-srv-history-error";
  historyErrorRow.hidden = true;
  const retryButton = documentRef.createElement("button");
  retryButton.type = "button";
  retryButton.textContent = "Retry";
  const historyErrorText = documentRef.createElement("span");
  historyErrorRow.append(historyErrorText, retryButton);
  const messageList = documentRef.createElement("div");
  messageList.className = "wx-srv-message-list";
  // The message list's own positioned wrapper: the pen's drawing layer lives in here beside the
  // list (never inside it — `renderThreadList` owns every child of the list), so drawings move
  // with the list and are positioned relative to it (spec/server-chat/07-live-drawing.md §1).
  const threadContent = documentRef.createElement("div");
  threadContent.className = "wx-srv-thread-content";
  threadContent.appendChild(messageList);
  // Only in a detached view (`revealSearchResult`): reaching it loads the next newer page.
  const newerSentinel = documentRef.createElement("div");
  newerSentinel.className = "wx-srv-thread-sentinel wx-srv-thread-sentinel-newer";
  newerSentinel.hidden = true;
  thread.append(sentinel, historyErrorRow, threadContent, newerSentinel);
  const jumpPill = documentRef.createElement("button");
  jumpPill.type = "button";
  jumpPill.className = "wx-srv-jump-pill";
  jumpPill.textContent = "↓ New messages";
  jumpPill.hidden = true;
  // The date strip: which day you are looking at, kept at the top of the chat once you have
  // scrolled back before today (`syncDayStrip`). The day separators themselves scroll away.
  const dayStrip = documentRef.createElement("div");
  dayStrip.className = "wx-srv-day-strip";
  dayStrip.hidden = true;
  const dayStripLabel = documentRef.createElement("span");
  dayStrip.appendChild(dayStripLabel);
  threadWrap.append(thread, jumpPill, dayStrip);
  element.appendChild(threadWrap);

  // The good-night scene: a live arrival from the other person saying good night (decided in
  // handleStreamEvent below) fades the chat to a pixel-art night; see spec/server-chat/goodnight-scene.md.
  const goodnight: GoodnightController = createGoodnightController({
    win,
    document: documentRef,
    hooks,
    view: element,
    threadWrap,
  });

  const threadScroll: ChatThreadScroll = mountChatThreadScroll(thread, jumpPill);

  // -- The pen (spec/server-chat/07-live-drawing.md) ---------------------------------------
  // Declared before the message state below exists, so its callbacks read that state lazily.
  drawingLayer = mountDrawingLayer({
    document: documentRef,
    win,
    hooks,
    identity,
    thread,
    threadWrap,
    content: threadContent,
    column: messageList,
    anchors: () => drawingAnchors(),
    anchorElement: (seq) => drawingAnchorElement(seq),
    canvasSurface: (seq) => drawingAnchorElement(seq)?.querySelector<HTMLElement>(".wx-srv-canvas-surface") ?? null,
    holdScroll: () => threadScroll.hold(),
    adoptScrollPosition: () => threadScroll.adoptPosition(),
    onRemoteContent: () => threadScroll.afterContentChange(false),
    onPenChange: (penOn) => {
      settingsButton.hidden = penOn;
    },
  });
  // §5: the Pen button lives in the chat HEADER (a third composer control pushed the text box
  // under its 120px floor on a 360px phone, decisions/00169); its toolbar sits under the header.
  header.insertBefore(drawingLayer.penButton, settingsButton);
  header.insertBefore(drawingLayer.undoButton, settingsButton);
  header.insertBefore(drawingLayer.redoButton, settingsButton);
  element.insertBefore(drawingLayer.toolbar, threadWrap);
  const lightbox: Lightbox = mountLightbox();
  let currentSession: ServerSession | null = null;
  let refreshEpoch = 0;
  let refreshSucceeded = false;
  let historyRefresh: Promise<number | null> | null = null;
  // A silent token renewal keeps this visit alive. A lock ends it.
  let detachEpoch = 0;
  const gift = createGiftController(
    documentRef, () => identity.getName(), () => currentSession, () => hooks.lockNow("unauthorized"),
  );
  // Would-you-rather: the model holds each round's viewer-filtered view; the cards draw it.
  const wyrModel: WyrModel = createWyrModel({
    session: () => currentSession,
    viewer: () => identity.getName(),
    fetchRound: (session, seq, viewer) => getWyrRound(session, seq, viewer),
    onChange: (seq) => {
      patchWyr(seq);
      gameTabs.refresh();
    },
    setTimeout: (fn, ms) => win.setTimeout(fn, ms),
    clearTimeout: (id) => win.clearTimeout(id),
  });
  function wyrSession(): ServerSession {
    if (currentSession === null) throw new ServerLockedError();
    return currentSession;
  }
  // The shared game frame — the tab bar (`gameTabs.ts`) and the per-item chat (`itemChat.ts`) —
  // and the WYR pane that plugs into it (`wyrGame.ts`) are created once the composer exists
  // (the pop-up item chat re-parents it). Earlier code only calls into the tabs after that.
  let gameTabs: GameTabs;
  let gameFloat: GameFloat;
  /** The Canvas tab (decisions/00206): a canvas is drawn on there, full screen, with its own pen. */
  let canvasPane: CanvasPane;
  let gameMounted = false;
  /** The chat a message sent right now belongs to: the quick reply's while it is open, else the frame's
   * (the open game's item, the pop-up's item, or null for the main chat). */
  function chatTargetNow(): number | null {
    const quick = gameFloat.quickTarget();
    return quick !== undefined ? quick : gameTabs.chatTarget();
  }
  const wyrControls: WyrControls = createWyrControls({
    model: wyrModel,
    document: documentRef,
    viewer: () => identity.getName(),
    vote: (seq, vote) => voteWyr(wyrSession(), seq, { sender: identity.getName() ?? "", vote }),
    answer: (seq, choice, guess) =>
      answerWyr(wyrSession(), seq, { sender: identity.getName() ?? "", choice, guess }),
    reveal: (seq) => revealWyr(wyrSession(), seq, { sender: identity.getName() ?? "" }),
    redraw: (seq) => {
      patchWyr(seq);
      gameTabs.refresh();
    },
    afterChange: () => threadScroll.afterContentChange(false),
  });
  const wyrCards: WyrCards = createWyrCards({
    model: wyrModel,
    document: documentRef,
    openGame: (seq) => gameTabs.open("wyr", seq),
    openLightbox: (src, alt) => lightbox.open(src, alt),
  });
  // Adventure Time (workspace 00056): the model holds each round's view and the server's clock; the
  // card draws it in the main chat and the pane (created with the other games below) plays it.
  const adventureModel: AdventureModel = createAdventureModel({
    session: () => currentSession,
    fetchRound: (session, seq) => getAdventure(session, seq),
    onChange: (seq) => {
      patchAdventure(seq);
      gameTabs.refresh();
    },
    setTimeout: (fn, ms) => win.setTimeout(fn, ms),
    clearTimeout: (id) => win.clearTimeout(id),
  });
  const adventureCards: AdventureCards = createAdventureCards({
    model: adventureModel,
    document: documentRef,
    openGame: (seq) => gameTabs.open("adventure", seq),
    loadWorld: () => loadWorld(),
  });
  // Cookout (workspace 00058): the model holds each round's viewer-filtered view (a Blind round shows
  // each person only their own side); the card draws it in the main chat and the pane plays it.
  const cookoutModel: CookoutModel = createCookoutModel({
    session: () => currentSession,
    viewer: () => identity.getName(),
    fetchRound: (session, seq, viewer) => getCookout(session, seq, viewer),
    onChange: (seq) => {
      patchCookout(seq);
      gameTabs.refresh();
    },
    setTimeout: (fn, ms) => win.setTimeout(fn, ms),
    clearTimeout: (id) => win.clearTimeout(id),
  });
  const cookoutCards: CookoutCards = createCookoutCards({
    model: cookoutModel,
    document: documentRef,
    openGame: (seq) => gameTabs.open("cookout", seq),
    // A game mode's numbers for a card whose round is not read yet (09c §6.4), from the cached options.
    modeOption: (id) => cookoutModeOptions?.find((mode) => mode.id === id) ?? null,
  });
  let voiceRecorder: VoiceRecorder | null = null;
  let callBusy = false;
  let composer: ChatComposer;
  const voiceDurations = new WeakMap<File, number>();
  const fileViewOnceSettings = deps.fileViewOnceSettings ?? new WeakMap<File, ViewOnceDraftSettings>();
  let activeViewOnceViewer: ViewOnceViewerHandle | null = null;
  let pendingVoiceNote:
    | {
        readonly file: File;
        /** Replaced only when a live note's upload could not be finished and the whole recording
         * goes out as a new message. */
        clientId: string;
        attachmentId: string | null;
        readonly replyTo: PendingReplyTarget | null;
        /** The game chat this note was recorded for (a round's anchor seq), fixed when recording
         * stopped — like its reply target — so an upload, a retry or a re-send after an unlock
         * can never move it to the other chat. The ONE exception: if that round has been deleted
         * (the server answers 404) the recording is kept and goes to the main chat instead. */
        wyrSeq: number | null;
        /** The live upload this recording was streamed to while it was made, until it either
         * completed (then `attachmentId` is set) or failed for good and was deleted. */
        live: LiveVoiceUploader | null;
        /** A live voice note (spec/server-chat/07) whose message went out when recording began:
         * `finish()` then only completes the upload, and nothing is posted again. */
        liveMessage: Message | null;
        /** The microphone dropouts of the finished recording, sent with it. */
        readonly gaps: readonly VoiceGap[];
      }
    | null = null;
  let voiceSendBusy = false;
  /** The live upload of the recording in progress (spec/server-chat/06 §2.3). */
  let liveUploader: LiveVoiceUploader | null = null;

  // -- Live voice notes: the sender (spec/server-chat/07 §1, §6.1) ----------------------------
  /** What the next recording is: a voice note, or a live voice note others hear as it is made.
   * Chosen by long-pressing the mic and kept in memory only, for the life of the page (never in
   * browser storage, per the round-2 ruling). */
  let voiceMode: VoiceMode = "voice";
  /** The recording in progress is a live one. */
  let recordingLive = false;
  let recordingMimeType = "audio/webm";
  /** One live voice note being recorded: its message, sent the moment the server opened it. */
  interface LiveSend {
    readonly clientId: string;
    /** The reply target and game chat, fixed when recording began (the message goes out then). */
    readonly replyTo: PendingReplyTarget | null;
    wyrSeq: number | null;
    /** The message, once it has been sent. */
    message: Message | null;
    /** The person threw the note away (or it was too short): a message still in flight is deleted. */
    cancelled: boolean;
    /** Slices kept only until the init is answered, so a refused live note (409 `too_many_live`)
     * can carry on as a normal recording without losing them. `null` once not needed. */
    slices: Array<{ readonly blob: Blob; readonly index: number; readonly elapsedMs: number }> | null;
  }
  let liveSend: LiveSend | null = null;
  const LIVE_MESSAGE_RETRY_MS = [1_000, 2_000, 4_000] as const;

  const MIC_LINE_ICON =
    '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="23"/><line x1="8" y1="23" x2="16" y2="23"/></svg>';
  // Recording and paused states stop and send immediately.
  const SEND_LINE_ICON =
    '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>';
  const PAUSE_LINE_ICON =
    '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>';
  const RESUME_LINE_ICON =
    '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="5 3 19 12 5 21 5 3"/></svg>';
  // Keep the icon-only Cancel button named for assistive technology and tooltips.
  const CANCEL_LINE_ICON =
    '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';

  const recordButton = documentRef.createElement("button");
  recordButton.type = "button";
  recordButton.className = "wx-srv-record-button";
  recordButton.innerHTML = MIC_LINE_ICON;
  recordButton.title = "Record a voice note";
  recordButton.setAttribute("aria-label", "Record a voice note");
  const cancelRecordingButton = documentRef.createElement("button");
  cancelRecordingButton.type = "button";
  cancelRecordingButton.className = "wx-srv-record-cancel";
  cancelRecordingButton.innerHTML = CANCEL_LINE_ICON;
  cancelRecordingButton.title = "Cancel recording";
  cancelRecordingButton.setAttribute("aria-label", "Cancel recording");
  cancelRecordingButton.hidden = true;
  const pauseRecordingButton = documentRef.createElement("button");
  pauseRecordingButton.type = "button";
  pauseRecordingButton.className = "wx-srv-record-pause";
  pauseRecordingButton.innerHTML = PAUSE_LINE_ICON;
  pauseRecordingButton.title = "Pause recording";
  pauseRecordingButton.setAttribute("aria-label", "Pause recording");
  pauseRecordingButton.hidden = true;
  const recordingStatus = documentRef.createElement("span");
  recordingStatus.className = "wx-srv-record-status";
  recordingStatus.hidden = true;
  recordingStatus.setAttribute("role", "status");
  recordingStatus.setAttribute("aria-live", "polite");
  const voiceSendSpinner = documentRef.createElement("span");
  voiceSendSpinner.className = "wx-srv-voice-send-spinner";
  voiceSendSpinner.setAttribute("aria-hidden", "true");
  const retryVoiceButton = documentRef.createElement("button");
  retryVoiceButton.type = "button";
  retryVoiceButton.className = "wx-srv-retry-voice-button";
  retryVoiceButton.textContent = "Retry voice note";
  retryVoiceButton.hidden = true;
  // No aria-label: the visible text IS the accessible name (WCAG 2.5.3 label in name).
  const discardVoiceButton = documentRef.createElement("button");
  discardVoiceButton.type = "button";
  discardVoiceButton.className = "wx-srv-discard-voice-button";
  discardVoiceButton.textContent = "Discard";
  discardVoiceButton.hidden = true;
  discardVoiceButton.setAttribute("aria-label", "Discard voice note");
  // Their own row under the composer's error line, shown only while there is a failed
  // note to act on: in the input row they would squeeze the text field to nothing on a
  // phone.
  const voiceFailureRow = documentRef.createElement("div");
  voiceFailureRow.className = "wx-srv-voice-failure-row";
  voiceFailureRow.hidden = true;
  voiceFailureRow.append(retryVoiceButton, discardVoiceButton);

  // A live note may already have been heard, so its Cancel becomes "Delete for everyone", behind
  // a confirm (spec/server-chat/07 §1). The recording carries on while the question is open.
  const TRASH_LINE_ICON =
    '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>';
  const liveDeleteConfirm = documentRef.createElement("div");
  liveDeleteConfirm.className = "wx-srv-live-delete-confirm";
  liveDeleteConfirm.hidden = true;
  liveDeleteConfirm.setAttribute("role", "alertdialog");
  liveDeleteConfirm.setAttribute("aria-label", "Delete live voice note for everyone");
  liveDeleteConfirm.setAttribute("data-srv-gesture-boundary", "");
  const liveDeleteQuestion = documentRef.createElement("p");
  liveDeleteQuestion.className = "wx-srv-live-delete-question";
  liveDeleteQuestion.textContent = "Delete this live voice note for everyone? They may already have heard part of it.";
  const liveDeleteYes = documentRef.createElement("button");
  liveDeleteYes.type = "button";
  liveDeleteYes.className = "wx-srv-live-delete-yes";
  liveDeleteYes.textContent = "Delete for everyone";
  const liveDeleteNo = documentRef.createElement("button");
  liveDeleteNo.type = "button";
  liveDeleteNo.className = "wx-srv-live-delete-no";
  liveDeleteNo.textContent = "Keep recording";
  const liveDeleteButtons = documentRef.createElement("div");
  liveDeleteButtons.className = "wx-srv-live-delete-buttons";
  liveDeleteButtons.append(liveDeleteYes, liveDeleteNo);
  liveDeleteConfirm.append(liveDeleteQuestion, liveDeleteButtons);
  // A short neutral line about what happened to a live note (refused, or cut short and re-sent).
  const liveNotice = documentRef.createElement("p");
  liveNotice.className = "wx-srv-live-notice";
  liveNotice.hidden = true;
  liveNotice.setAttribute("role", "status");
  function showLiveNotice(text: string | null): void {
    liveNotice.textContent = text ?? "";
    liveNotice.hidden = text === null;
  }
  // The microphone cut out during a recording: stays, with a summary, until the note is sent,
  // discarded or a new recording starts.
  const micGapBanner = documentRef.createElement("p");
  micGapBanner.className = "wx-srv-mic-gap-banner";
  micGapBanner.hidden = true;
  micGapBanner.setAttribute("role", "status");
  micGapBanner.setAttribute("aria-live", "polite");
  const micLevel = documentRef.createElement("span");
  micLevel.className = "wx-srv-mic-level";
  micLevel.setAttribute("aria-hidden", "true");
  function clearMicBanner(): void {
    micGapBanner.hidden = true;
    micGapBanner.textContent = "";
    micGapBanner.classList.remove("wx-srv-mic-gap-banner--cutout");
    micLevel.style.setProperty("--wx-srv-mic-level", "0");
    micLevel.classList.remove("wx-srv-mic-level--cutout");
  }
  function showMicStatus(status: VoiceMicStatus, finished = false): void {
    micLevel.style.setProperty("--wx-srv-mic-level", status.level.toFixed(2));
    micLevel.classList.toggle("wx-srv-mic-level--cutout", status.cutout);
    const gaps = status.gaps;
    const last = gaps[gaps.length - 1];
    if (last === undefined) {
      micGapBanner.hidden = true;
      micGapBanner.textContent = "";
      return;
    }
    const lostS = gaps.reduce((total, [startMs, endMs]) => total + Math.max(1, Math.round((endMs - startMs) / 1000)), 0);
    const paused = voiceRecorder?.state === "paused";
    let text: string;
    if (status.cutout) {
      text = gaps.length === 1
        ? `Microphone cut out at ${formatVoiceTime(last[0])} — reconnecting…`
        : `Microphone cut out again at ${formatVoiceTime(last[0])} — reconnecting… (${gaps.length} gaps)`;
    } else {
      text = gaps.length === 1
        ? `Microphone cut out at ${formatVoiceTime(last[0])} (${lostS}s gap)`
        : `Microphone cut out ${gaps.length} times (${lostS}s lost)`;
      if (!finished) text += paused ? " — reconnected, paused" : " — reconnected & recording";
    }
    if (micGapBanner.textContent !== text) micGapBanner.textContent = text;
    micGapBanner.classList.toggle("wx-srv-mic-gap-banner--cutout", status.cutout);
    micGapBanner.hidden = false;
  }
  // Long-press the mic to choose Voice note or Live voice note (spec/server-chat/07 §1).
  const modeMenu: VoiceModeMenu = createVoiceModeMenu({
    document: documentRef,
    win,
    button: recordButton,
    getMode: () => voiceMode,
    setMode: (mode) => {
      voiceMode = mode;
      updateRecorderUi();
    },
    isBusy: () => callBusy || voiceSendBusy || pendingVoiceNote !== null || (voiceRecorder?.state ?? "idle") !== "idle",
  });

  // Operator report (round 2): the original entry point was a ~20px "①" badge in the corner of
  // a 56px thumbnail chip, and its picker was appended INSIDE that chip — a box with
  // `overflow: hidden` — so the picker rendered completely invisible every time (clipped out of
  // existence, not merely small). A proper full-size composer-bar button, and a sheet positioned
  // `fixed` to the viewport (never clipped by any ancestor), replace both problems at once.
  const viewOnceButton = documentRef.createElement("button");
  viewOnceButton.type = "button";
  viewOnceButton.className = "wx-srv-view-once-toggle-button";
  viewOnceButton.disabled = true;
  viewOnceButton.setAttribute("aria-label", "View once settings");
  // Condition #5 (Architect ratification, decisions/00169): the button opens a new surface (the
  // sheet) under the finger, so it is a gesture boundary like the other surface-opening controls
  // in this file (e.g. settingsButton, tapButton).
  viewOnceButton.setAttribute("data-srv-gesture-boundary", "");

  /** The file with a sticky, currently-active view-once flag, if any. Condition #3: "the choice
   * stays on the file it was made for" — staging a further file never moves it; it is cleared
   * only when THIS specific file is removed. Kept separate from `viewOnceTargetFile` (what the
   * button/sheet currently point at), which falls back to "most recently staged eligible file"
   * when nothing is flagged. */
  let viewOnceEnabledFile: File | null = null;
  let viewOnceTargetFile: File | null = null;
  let viewOncePickerEl: HTMLElement | null = null;
  /** The sheet's live Tease preview while Tease is ticked (one at most; the sheet is modal). */
  let teasePreviewHandle: TeasePreviewHandle | null = null;
  /** Populated by `renderChipPreview` on every chip render; read back to show "the one file it
   * targets" (condition #1) in the sheet without minting a second object URL per file. */
  const filePreviewUrls = new WeakMap<File, string>();
  /** The small status marker drawn inside each staged chip's own box (condition #4), keyed by
   * file so a duration pick can update it in place without waiting for the next chip re-render. */
  const chipMarkerByFile = new WeakMap<File, HTMLElement>();

  function updateChipMarker(file: File): void {
    const marker = chipMarkerByFile.get(file);
    if (!marker) return;
    const settings = fileViewOnceSettings.get(file);
    if (settings?.enabled) {
      marker.hidden = false;
      marker.textContent = settings.durationS !== null ? `⏱ ${settings.durationS}s` : "⏱ ∞";
    } else {
      marker.hidden = true;
      marker.textContent = "";
    }
  }

  function updateViewOnceButtonLabel(): void {
    const settings = viewOnceTargetFile !== null ? fileViewOnceSettings.get(viewOnceTargetFile) : undefined;
    if (settings?.enabled) {
      viewOnceButton.classList.add("wx-srv-view-once-toggle-active");
      viewOnceButton.textContent = settings.durationS !== null
        ? `⏱ View once · ${settings.durationS}s`
        : "⏱ View once · ∞";
      viewOnceButton.title = "Change or turn off view-once for this attachment";
    } else {
      viewOnceButton.classList.remove("wx-srv-view-once-toggle-active");
      viewOnceButton.textContent = "⏱ View once";
      viewOnceButton.title = viewOnceTargetFile === null
        ? "Attach a photo or video to send it so it disappears after one view"
        : "Send this photo or video so it disappears after one view";
    }
  }

  function closeViewOncePicker(): void {
    teasePreviewHandle?.destroy();
    teasePreviewHandle = null;
    viewOncePickerEl?.remove();
    viewOncePickerEl = null;
  }

  /** Recomputes what the button/sheet currently target from the live staged-file list, and
   * applies condition #3's sticky-target rule. Called both from `onChipsRendered` (the staged
   * set itself changed) and right after the sheet edits `viewOnceEnabledFile` (the staged set is
   * unchanged, but which file is "the enabled one" just did). */
  function recomputeViewOnceTarget(stagedFiles: readonly File[]): void {
    // A transition to a FULLY EMPTY staged list is ambiguous by construction: it is either a
    // genuine "the user removed the last chip", or `takeServerDraft()` lifting the draft away to
    // send it — `sendViewOnceDraft` is about to read this exact File's `enabled` flag moments
    // later, from the File object it already captured, regardless of what the button shows. The
    // button itself has nothing left to apply to either way, so it always disables here, but
    // WITHOUT touching `viewOnceEnabledFile`/`fileViewOnceSettings` — that flag must survive an
    // empty transition untouched so a failed send's restore can bring the button back correctly.
    if (stagedFiles.length === 0) {
      if (viewOnceTargetFile !== null) closeViewOncePicker();
      viewOnceTargetFile = null;
      viewOnceButton.disabled = true;
      updateViewOnceButtonLabel();
      return;
    }

    // Condition #3: "the choice stays on the file it was made for." Only clear the sticky flag
    // when that specific file is absent from this NON-EMPTY staged list (the user removed just
    // that one chip; others remain) — never merely because the list changed shape.
    if (viewOnceEnabledFile !== null && !stagedFiles.includes(viewOnceEnabledFile)) {
      fileViewOnceSettings.delete(viewOnceEnabledFile);
      viewOnceEnabledFile = null;
    }

    const eligible = stagedFiles.filter(
      (file) => file.type.startsWith("image/") || file.type.startsWith("video/"),
    );
    const target = viewOnceEnabledFile ?? (eligible.length > 0 ? eligible[eligible.length - 1]! : null);
    if (target !== viewOnceTargetFile) {
      closeViewOncePicker();
      viewOnceTargetFile = target;
    }
    // Condition #2: always visible so its position never jumps; disabled (never hidden) when
    // there is nothing staged to apply it to.
    viewOnceButton.disabled = target === null || !viewOnceAllowed();
    updateViewOnceButtonLabel();
  }

  /** View-once is a private, one-shot photo mechanic of the MAIN chat: it has no game-chat form
   * (the card's chat would show a caption with no picture), so it is not offered while the game
   * chat is the target — and `send()` refuses a view-once draft there (see below). */
  function viewOnceAllowed(): boolean {
    return !gameMounted || chatTargetNow() === null;
  }

  function openViewOncePicker(): void {
    const file = viewOnceTargetFile;
    if (file === null) return;
    if (viewOncePickerEl !== null) {
      closeViewOncePicker();
      return;
    }

    let settings = fileViewOnceSettings.get(file);
    if (!settings) {
      settings = { enabled: false, durationS: 5, tease: false };
      fileViewOnceSettings.set(file, settings);
    }
    const isImage = file.type.startsWith("image/");

    const sheet = documentRef.createElement("div");
    sheet.className = "wx-srv-view-once-sheet";

    const header = documentRef.createElement("div");
    header.className = "wx-srv-view-once-sheet-header";

    // Condition #1: "the sheet shows the one file it targets" — no doubt which staged
    // attachment it applies to when several are staged. Reuses the same preview URL the chip
    // itself renders from (captured in `renderChipPreview`), never mints a second one.
    const previewUrl = filePreviewUrls.get(file);
    if (previewUrl !== undefined) {
      const thumbWrap = documentRef.createElement("div");
      thumbWrap.className = "wx-srv-view-once-sheet-thumb";
      if (isImage) {
        const img = documentRef.createElement("img");
        img.src = previewUrl;
        img.alt = "";
        thumbWrap.appendChild(img);
      } else {
        const video = documentRef.createElement("video");
        video.src = previewUrl;
        video.muted = true;
        video.playsInline = true;
        video.preload = "metadata";
        thumbWrap.appendChild(video);
      }
      header.appendChild(thumbWrap);
    }

    const titleWrap = documentRef.createElement("div");
    titleWrap.className = "wx-srv-view-once-sheet-titlewrap";
    const title = documentRef.createElement("div");
    title.className = "wx-srv-view-once-picker-title";
    title.textContent = "View once";
    const fileName = documentRef.createElement("div");
    fileName.className = "wx-srv-view-once-sheet-filename";
    fileName.textContent = file.name;
    titleWrap.append(title, fileName);
    header.appendChild(titleWrap);

    const closeBtn = documentRef.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "wx-srv-view-once-sheet-close";
    closeBtn.textContent = "✕";
    closeBtn.setAttribute("aria-label", "Close");
    closeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      closeViewOncePicker();
    });
    header.appendChild(closeBtn);
    sheet.appendChild(header);

    const durationsWrap = documentRef.createElement("div");
    durationsWrap.className = "wx-srv-view-once-durations";

    const durations: Array<{ label: string; val: 2 | 5 | 30 | null }> = [
      { label: "2 s", val: 2 },
      { label: "5 s", val: 5 },
      { label: "30 s", val: 30 },
      { label: "No limit", val: null },
    ];

    for (const d of durations) {
      const btn = documentRef.createElement("button");
      btn.type = "button";
      btn.className = "wx-srv-view-once-dur-btn";
      btn.textContent = d.label;
      if (settings.enabled && settings.durationS === d.val) btn.classList.add("active");

      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        settings!.enabled = true;
        settings!.durationS = d.val;
        fileViewOnceSettings.set(file, settings!);
        viewOnceEnabledFile = file;
        updateChipMarker(file);
        recomputeViewOnceTarget(composer.stagedAttachments().map((a) => a.file));
        closeViewOncePicker();
      });
      durationsWrap.appendChild(btn);
    }
    sheet.appendChild(durationsWrap);

    if (isImage) {
      const teaseLabel = documentRef.createElement("label");
      teaseLabel.className = "wx-srv-view-once-tease-label";
      const checkbox = documentRef.createElement("input");
      checkbox.type = "checkbox";
      checkbox.checked = settings.tease;
      teaseLabel.append(checkbox, documentRef.createTextNode("Tease"));
      sheet.appendChild(teaseLabel);

      // The sender sees the real moving cut-out on their own photo while Tease is ticked, so it
      // is not a surprise. The preview draws with the recipient viewer's own renderer.
      const previewSlot = documentRef.createElement("div");
      previewSlot.className = "wx-srv-tease-preview-slot";
      sheet.appendChild(previewSlot);
      const syncTeasePreview = (): void => {
        teasePreviewHandle?.destroy();
        teasePreviewHandle = null;
        if (checkbox.checked && previewUrl !== undefined) {
          teasePreviewHandle = mountTeasePreview({ doc: documentRef, win, imageUrl: previewUrl });
          previewSlot.appendChild(teasePreviewHandle.element);
        }
      };
      checkbox.addEventListener("change", () => {
        settings!.tease = checkbox.checked;
        fileViewOnceSettings.set(file, settings!);
        syncTeasePreview();
      });
      syncTeasePreview();
    }

    // Condition #4: "the sheet offers 'Send normally' to clear the choice" — only shown once
    // there is something to clear.
    const sendNormallyBtn = documentRef.createElement("button");
    sendNormallyBtn.type = "button";
    sendNormallyBtn.className = "wx-srv-view-once-send-normally";
    sendNormallyBtn.textContent = "Send normally";
    sendNormallyBtn.hidden = !settings.enabled;
    sendNormallyBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      settings!.enabled = false;
      fileViewOnceSettings.set(file, settings!);
      viewOnceEnabledFile = null;
      updateChipMarker(file);
      recomputeViewOnceTarget(composer.stagedAttachments().map((a) => a.file));
      closeViewOncePicker();
    });
    sheet.appendChild(sendNormallyBtn);

    const note = documentRef.createElement("div");
    note.className = "wx-srv-view-once-note";
    note.textContent = "It disappears once they open it. They could still take a screenshot.";
    sheet.appendChild(note);

    sheet.addEventListener("click", (e) => e.stopPropagation());

    const backdrop = documentRef.createElement("div");
    backdrop.className = "wx-srv-view-once-sheet-backdrop";
    backdrop.addEventListener("click", () => closeViewOncePicker());
    backdrop.appendChild(sheet);

    documentRef.body.appendChild(backdrop);
    viewOncePickerEl = backdrop;
  }

  viewOnceButton.addEventListener("click", (evt) => {
    evt.stopPropagation();
    openViewOncePicker();
  });

  // m:ss, and h:mm:ss from one hour up: a note can now run for four hours.
  const formatRecordingTime = formatVoiceTime;

  function updateRecorderUi(elapsedMs = voiceRecorder?.elapsedMs ?? 0): void {
    const state = voiceRecorder?.state ?? "idle";
    const isRecordingOrPaused = state === "recording" || state === "paused";
    const active = state !== "idle";
    const recordingRowActive = active || voiceSendBusy;
    cancelRecordingButton.hidden = !recordingRowActive;
    cancelRecordingButton.disabled = voiceSendBusy;
    pauseRecordingButton.disabled = voiceSendBusy;
    // A live note that listeners may already be hearing cannot just be cancelled (spec 07 §1).
    const deleteForEveryoneOffered = recordingLive && liveSend?.message != null && isRecordingOrPaused;
    cancelRecordingButton.innerHTML = deleteForEveryoneOffered ? TRASH_LINE_ICON : CANCEL_LINE_ICON;
    cancelRecordingButton.title = deleteForEveryoneOffered ? "Delete for everyone" : "Cancel recording";
    cancelRecordingButton.setAttribute("aria-label", deleteForEveryoneOffered ? "Delete for everyone" : "Cancel recording");
    cancelRecordingButton.classList.toggle("wx-srv-record-cancel--delete", deleteForEveryoneOffered);
    if (!isRecordingOrPaused) liveDeleteConfirm.hidden = true;
    const liveRow = recordingLive && isRecordingOrPaused;
    recordButton.disabled = callBusy || voiceSendBusy || pendingVoiceNote !== null
      || state === "starting" || state === "stopping";

    const textarea = composer?.element?.querySelector<HTMLTextAreaElement>(".wx-chat-composer-input");
    const sendButton = composer?.element?.querySelector<HTMLButtonElement>(".wx-chat-send-button");
    const attachButton = composer?.element?.querySelector<HTMLButtonElement>(".wx-chat-attach-button");
    const inputRow = composer?.element?.querySelector<HTMLElement>(".wx-chatc-input-row");

    if (textarea !== null && textarea !== undefined) textarea.hidden = recordingRowActive;
    if (sendButton !== null && sendButton !== undefined) sendButton.hidden = recordingRowActive;
    if (attachButton !== null && attachButton !== undefined) attachButton.hidden = recordingRowActive;
    viewOnceButton.hidden = recordingRowActive;

    inputRow?.classList.toggle("wx-srv-recording-row", recordingRowActive);
    inputRow?.classList.toggle("wx-srv-sending", voiceSendBusy);
    composer?.element?.classList.toggle("wx-srv-recording-row", recordingRowActive);
    // Blue indicates the button's stop-and-send action in these two states.
    recordButton.classList.toggle("wx-srv-record-button--send", isRecordingOrPaused);
    // In live mode the idle mic carries a red LIVE dot and a red tint (spec 07 §1).
    const liveIdle = voiceMode === "live" && !active && !voiceSendBusy;
    recordButton.classList.toggle("wx-srv-record-button--live", liveIdle);
    inputRow?.classList.toggle("wx-srv-recording-live", liveRow);
    function setRecordingStatus(text: string, live = false): void {
      recordingStatus.classList.toggle("wx-srv-record-status--live", live);
      if (!live) {
        recordingStatus.textContent = text;
        return;
      }
      const dot = documentRef.createElement("span");
      dot.className = "wx-srv-live-dot";
      dot.setAttribute("aria-hidden", "true");
      const label = documentRef.createElement("span");
      label.textContent = text;
      recordingStatus.replaceChildren(dot, label);
    }

    if (state === "recording") {
      recordButton.innerHTML = SEND_LINE_ICON;
      recordButton.title = recordingLive ? "Stop live voice note" : "Stop and send recording";
      recordButton.setAttribute("aria-label", recordingLive ? "Stop live voice note" : "Stop and send recording");
      recordingStatus.hidden = false;
      setRecordingStatus(
        recordingLive ? `LIVE · ${formatRecordingTime(elapsedMs)}` : `Recording ${formatRecordingTime(elapsedMs)}`,
        recordingLive,
      );
      recordingStatus.appendChild(micLevel);
      pauseRecordingButton.hidden = !(voiceRecorder?.supportsPause ?? true);
      pauseRecordingButton.innerHTML = PAUSE_LINE_ICON;
      pauseRecordingButton.title = "Pause recording";
      pauseRecordingButton.setAttribute("aria-label", "Pause recording");
    } else if (state === "paused") {
      recordButton.innerHTML = SEND_LINE_ICON;
      recordButton.title = recordingLive ? "Stop live voice note" : "Stop and send recording";
      recordButton.setAttribute("aria-label", recordingLive ? "Stop live voice note" : "Stop and send recording");
      recordingStatus.hidden = false;
      setRecordingStatus(
        recordingLive ? `LIVE · Paused ${formatRecordingTime(elapsedMs)}` : `Paused ${formatRecordingTime(elapsedMs)}`,
        recordingLive,
      );
      pauseRecordingButton.hidden = !(voiceRecorder?.supportsPause ?? true);
      pauseRecordingButton.innerHTML = RESUME_LINE_ICON;
      pauseRecordingButton.title = "Resume recording";
      pauseRecordingButton.setAttribute("aria-label", "Resume recording");
    } else if (state === "starting") {
      recordButton.innerHTML = MIC_LINE_ICON;
      recordButton.title = "Waiting for microphone";
      recordButton.setAttribute("aria-label", "Waiting for microphone");
      recordingStatus.hidden = false;
      recordingStatus.textContent = "Waiting for microphone…";
      pauseRecordingButton.hidden = true;
    } else if (state === "stopping") {
      recordButton.innerHTML = MIC_LINE_ICON;
      recordButton.title = "Saving voice note";
      recordButton.setAttribute("aria-label", "Saving voice note");
      recordingStatus.hidden = false;
      recordingStatus.textContent = "Saving voice note…";
      pauseRecordingButton.hidden = true;
    } else if (voiceSendBusy) {
      recordButton.innerHTML = SEND_LINE_ICON;
      recordButton.title = "Sending voice note";
      recordButton.setAttribute("aria-label", "Sending voice note");
      recordingStatus.hidden = false;
      recordingStatus.replaceChildren(voiceSendSpinner);
      recordingStatus.setAttribute("aria-label", "Sending voice note");
      pauseRecordingButton.hidden = !(voiceRecorder?.supportsPause ?? true);
      pauseRecordingButton.innerHTML = PAUSE_LINE_ICON;
      pauseRecordingButton.title = "Pause recording";
      pauseRecordingButton.setAttribute("aria-label", "Pause recording");
    } else {
      recordButton.innerHTML = MIC_LINE_ICON;
      const idleLabel = voiceMode === "live" ? "Record a live voice note" : "Record a voice note";
      recordButton.title = `${idleLabel} (press and hold to change)`;
      recordButton.setAttribute("aria-label", idleLabel);
      recordButton.setAttribute(
        "aria-description",
        "Press and hold, or press the up or down arrow key, to choose a voice note or a live voice note.",
      );
      recordingStatus.hidden = true;
      recordingStatus.removeAttribute("aria-label");
      recordingStatus.textContent = "";
      pauseRecordingButton.hidden = true;
    }
  }

  function waitMs(milliseconds: number): Promise<void> {
    return new Promise((resolve) => {
      win.setTimeout(resolve, milliseconds);
    });
  }

  /** A live voice note was refused (409 `too_many_live`): carry on as an ordinary recording,
   * with the slices so far handed to an ordinary live upload so nothing is lost. */
  function continueAsNormalRecording(send: LiveSend): void {
    const slices = send.slices ?? [];
    send.slices = null;
    liveSend = null;
    recordingLive = false;
    if (send.replyTo !== null) setPendingReply(send.replyTo);
    showLiveNotice("Two live voice notes are already going in this chat, so this one is a normal voice note.");
    const normal = createServerLiveUploader(() => currentSession, {
      mimeType: recordingMimeType,
      deviceId: identity.getDeviceId(),
      onLocked: () => hooks.lockNow("unauthorized"),
      getGaps: () => voiceRecorder?.gaps ?? [],
    });
    for (const slice of slices) normal.push(slice.blob, slice.index, slice.elapsedMs);
    liveUploader = normal;
    updateRecorderUi();
  }

  /** Send the live note's message at once, with the attachment the server created (spec 07 §6.1).
   * A message that cannot be sent is not lost: the stop path sends it (same `clientId`). */
  async function postLiveMessage(send: LiveSend, attachmentId: string): Promise<void> {
    for (let attempt = 0; ; attempt += 1) {
      const session = currentSession;
      if (session === null) return;
      const requestGeneration = contentGeneration;
      let result: Awaited<ReturnType<typeof sendMessage>>;
      try {
        result = await sendMessage(session, {
          clientId: send.clientId,
          sender: identity.getName() ?? "",
          deviceId: identity.getDeviceId(),
          text: null,
          attachmentIds: [attachmentId],
          ...replySendFields(send.replyTo),
          ...(send.wyrSeq !== null ? { wyrSeq: send.wyrSeq } : {}),
        });
      } catch (error) {
        if (error instanceof ServerLockedError) hooks.lockNow("unauthorized");
        return;
      }
      if (result.ok) {
        // The chat was wiped meanwhile. Whether the note went before or after the wipe, it must stay
        // deletable, but the words it quoted are gone and only the stream may show it.
        const wiped = requestGeneration !== contentGeneration;
        const message = wiped ? { ...result.message, replyTo: null } : result.message;
        if (send.cancelled) {
          // The person threw the note away while this was in flight: nobody should keep it.
          void deleteForEveryone(message);
          return;
        }
        send.message = message;
        if (wiped) {
          updateRecorderUi();
          return;
        }
        addConfirmed(result.message);
        renderThreadList();
        gameFloat.noteSent(result.message.wyrRef ?? null);
        updateRecorderUi();
        return;
      }
      if (result.kind === "rejected" && result.status === 404 && send.wyrSeq !== null) {
        // The game round it was recorded for is gone: the main chat instead.
        send.wyrSeq = null;
        continue;
      }
      if (result.kind !== "unavailable" || attempt >= LIVE_MESSAGE_RETRY_MS.length) return;
      await waitMs(LIVE_MESSAGE_RETRY_MS[attempt] ?? 4_000);
      if (send.cancelled) return;
    }
  }

  /** Recording began in live mode: the server has been asked to open a listened-to upload; once
   * it has, the message goes out immediately so the others see (and can listen to) it. */
  function beginLiveSend(uploader: LiveVoiceUploader): void {
    const send: LiveSend = {
      clientId: cryptoRandomId(win),
      replyTo: pendingReply,
      wyrSeq: chatTargetNow(),
      message: null,
      cancelled: false,
      slices: [],
    };
    setPendingReply(null);
    liveSend = send;
    void (async () => {
      const result = await uploader.opened();
      if (liveSend !== send || liveUploader !== uploader) return;
      if (result.kind === "too_many_live") {
        continueAsNormalRecording(send);
        return;
      }
      send.slices = null;
      if (result.kind !== "opened" || result.attachment === null) {
        // No live note could be opened: this becomes an ordinary voice note when recording stops
        // (the kept recording is uploaded whole).
        liveSend = null;
        recordingLive = false;
        if (send.replyTo !== null) setPendingReply(send.replyTo);
        updateRecorderUi();
        return;
      }
      await postLiveMessage(send, result.attachment.id);
    })();
  }

  function createRecorder(): VoiceRecorder {
    return createVoiceRecorder({
      hooks,
      sliceMs: () => (voiceMode === "live" ? LIVE_SLICE_MS : VOICE_SLICE_MS),
      flushOnPause: () => recordingLive,
      onTimer: (elapsedMs) => updateRecorderUi(elapsedMs),
      onMicStatus: showMicStatus,
      onStart: ({ mimeType }) => {
        // The recording is uploaded while it is made. A server that refuses a live upload just
        // means this note goes the ordinary way at stop (the kept recording is uploaded whole).
        void liveUploader?.cancel();
        liveSend = null;
        showLiveNotice(null);
        clearMicBanner();
        recordingLive = voiceMode === "live";
        recordingMimeType = mimeType.split(";")[0] || "audio/webm";
        liveUploader = createServerLiveUploader(() => currentSession, {
          mimeType: recordingMimeType,
          deviceId: identity.getDeviceId(),
          ...(recordingLive ? { listen: true } : {}),
          onLocked: () => hooks.lockNow("unauthorized"),
          getGaps: () => voiceRecorder?.gaps ?? [],
        });
        if (recordingLive) beginLiveSend(liveUploader);
        updateRecorderUi();
      },
      onSlice: (blob, index, elapsedMs) => {
        liveSend?.slices?.push({ blob, index, elapsedMs });
        liveUploader?.push(blob, index, elapsedMs);
      },
      onStop: (recording) => {
        const live = liveUploader;
        liveUploader = null;
        const send = liveSend;
        liveSend = null;
        recordingLive = false;
        if (recording.durationMs < MIN_VOICE_DURATION_MS) {
          if (send !== null) send.cancelled = true;
          if (send?.message != null) {
            // Nobody can have heard a second of it, but it is in the chat: take it out.
            live?.abandon();
            void deleteForEveryone(send.message);
          } else {
            void live?.cancel();
          }
          composer.setError("Too short. Record for at least one second.");
          clearMicBanner();
          updateRecorderUi();
          return;
        }
        const gaps = recording.gaps ?? [];
        showMicStatus({ cutout: false, gaps, level: 0 }, true);
        // MediaRecorder may add codec parameters (for example
        // `audio/webm;codecs=opus`), while §5.5's declared-MIME allowlist is
        // the container type (`audio/webm`). The bytes are still sniffed and
        // decoded by the server's processing pipeline.
        const mimeType = recording.mimeType.split(";")[0] || "audio/webm";
        const extension = mimeType.includes("mp4") ? "m4a" : mimeType.includes("ogg") ? "ogg" : "webm";
        const file = new File([recording.blob], `voice-note.${extension}`, { type: mimeType });
        voiceDurations.set(file, recording.durationMs / 1000);
        // §(4): "A voice note captures the reply target at the moment
        // recording stops: the note becomes a reply and the bar clears." A live note's message
        // went out when recording began, so it keeps the target it captured then.
        const capturedReplyTo = send !== null ? send.replyTo : pendingReply;
        if (send === null) setPendingReply(null);
        pendingVoiceNote = {
          file,
          // The live message's own clientId, so a retry can never post a second message for it.
          clientId: send?.clientId ?? cryptoRandomId(win),
          attachmentId: null,
          replyTo: capturedReplyTo,
          wyrSeq: send !== null ? send.wyrSeq : chatTargetNow(),
          live,
          liveMessage: send?.message ?? null,
          gaps,
        };
        void sendVoiceNote();
        updateRecorderUi();
      },
      onCancel: () => {
        // The person threw the recording away: so does the server (best effort). A lock is not
        // this — `detach` has already abandoned the live upload, to be offered back as unsent.
        const live = liveUploader;
        liveUploader = null;
        const send = liveSend;
        liveSend = null;
        recordingLive = false;
        clearMicBanner();
        if (send !== null) send.cancelled = true;
        if (send?.message != null) {
          // A live note that went out is deleted for everyone: the normal message delete ends the
          // server's decoder, closes the listeners and removes the upload (spec 07 §6.1).
          live?.abandon();
          void deleteForEveryone(send.message);
        } else {
          void live?.cancel();
        }
        updateRecorderUi();
      },
      onError: () => {
        composer.setError("Microphone access failed. Check the browser permission and try again.");
        updateRecorderUi();
      },
    });
  }

  function activeRecorder(): VoiceRecorder {
    voiceRecorder ??= createRecorder();
    return voiceRecorder;
  }

  recordButton.addEventListener("click", () => {
    // The press that opened the mode menu must not also start a recording.
    if (modeMenu.consumeClickSuppression()) return;
    if (modeMenu.isOpen()) {
      modeMenu.close();
      return;
    }
    if (callBusy) return;
    if (currentSession === null) return;
    const recorder = activeRecorder();
    if (recorder.state === "idle") {
      composer.setError(null);
      const started = recorder.start();
      updateRecorderUi();
      void started.finally(() => updateRecorderUi());
    } else if (recorder.state === "recording" || recorder.state === "paused") {
      recorder.stop();
      updateRecorderUi();
    }
  });
  pauseRecordingButton.addEventListener("click", () => {
    const recorder = activeRecorder();
    if (recorder.state === "recording") {
      recorder.pause();
      // Listeners are told (the bubble says "Paused") and the server stops its silence clock.
      if (recordingLive) liveUploader?.setLiveState("paused");
      updateRecorderUi();
    } else if (recorder.state === "paused") {
      if (recordingLive) liveUploader?.setLiveState("recording");
      recorder.resume();
      updateRecorderUi();
    }
  });
  cancelRecordingButton.addEventListener("click", () => {
    if (recordingLive && liveSend?.message != null) {
      // Others may already have heard part of it: ask before deleting it for everyone.
      liveDeleteConfirm.hidden = false;
      liveDeleteYes.focus();
      return;
    }
    voiceRecorder?.cancel();
    updateRecorderUi();
  });
  liveDeleteYes.addEventListener("click", () => {
    liveDeleteConfirm.hidden = true;
    voiceRecorder?.cancel();
    updateRecorderUi();
  });
  liveDeleteNo.addEventListener("click", () => {
    liveDeleteConfirm.hidden = true;
    cancelRecordingButton.focus();
  });

  composer = mountChatComposer({
    mode: "composer",
    placeholder: "Message…",
    submitLabel: "Send",
    win,
    acceptFile: (file) => file.type.startsWith("image/") || file.type.startsWith("video/"),
    onFilePickerOpen: () => hooks.suspend("filePicker"),
    onChipsRendered: (stagedFiles) => recomputeViewOnceTarget(stagedFiles),
    // Sending never disables, blurs or resizes the input (operator report, round 2): the box is
    // cleared at once by `takeDraft()` and the draft comes back on a failed send.
    keepInputLive: true,
    promoteToFullWidthOnMultiline: true,
    onTextInput: (text) => takeGifLinks(text),
    extraButtons: [recordButton, cancelRecordingButton, pauseRecordingButton, recordingStatus, viewOnceButton],
    renderChipPreview: (file, previewUrl) => {
      filePreviewUrls.set(file, previewUrl);
      const wrapper = documentRef.createElement("div");
      wrapper.className = "wx-srv-attachment-chip-inner";
      if (file.type.startsWith("image/")) {
        const thumb = documentRef.createElement("img");
        thumb.className = "wx-chat-attachment-thumb";
        thumb.src = previewUrl;
        thumb.alt = "";
        wrapper.appendChild(thumb);
      } else {
        const label = documentRef.createElement("span");
        label.className = "wx-srv-attachment-chip-label";
        label.textContent = file.type.startsWith("audio/") ? "🎤 Voice note" : "🎞 Video";
        wrapper.appendChild(label);
      }
      // Condition #4: a small, non-interactive marker drawn INSIDE the chip's own 56x56px box
      // (unlike the original bug, this is a status badge, not a popup — no clipping concern).
      const marker = documentRef.createElement("span");
      marker.className = "wx-srv-view-once-chip-marker";
      marker.hidden = true;
      wrapper.appendChild(marker);
      chipMarkerByFile.set(file, marker);
      updateChipMarker(file);
      return wrapper;
    },
    upload: async (file, context) => {
      const session = currentSession;
      if (session === null) throw new Error("Unlock Server before adding media.");
      const kind = file.type.startsWith("audio/") ? "voice" : file.type.startsWith("video/") ? "video" : "photo";
      const durationS = voiceDurations.get(file);
      try {
        const attachment = await uploadServerAttachment(file, kind, session, {
          signal: context.signal,
          ...(durationS === undefined ? {} : { durationS }),
          onProgress: context.onProgress,
        });
        return { attachmentId: attachment.id, width: attachment.width, height: attachment.height };
      } catch (error) {
        if (error instanceof ServerLockedError) hooks.lockNow("unauthorized");
        throw error;
      }
    },
    onSubmit: () => send(),
  });
  composer.setAttachmentsSupported(true);

  /** GIF links that could not be attached: put back in the text, they are left alone after
   * that so editing the message never re-tries (and re-fails) them on every keystroke. */
  const unattachableGifLinks = new Set<string>();

  /** A keyboard's GIF picker inserts a link (decisions/00180): lift each GIF link out of the
   * text and attach the GIF itself. A link that cannot be fetched goes back into the text. */
  function takeGifLinks(text: string): void {
    if (currentSession === null) return;
    const matches = findGifLinks(text).filter((match) => !unattachableGifLinks.has(match.url));
    if (matches.length === 0) return;
    const remaining = removeGifLinks(text, matches);
    composer.setText(remaining.text, remaining.caret);
    composer.setError(null);
    for (const match of matches) {
      composer.stageFromSource("GIF", (signal) => fetchGifFile(match.url, signal, fetchImpl), (error) => {
        unattachableGifLinks.add(match.url);
        const current = composer.text();
        composer.setText(current === "" ? match.url : `${current} ${match.url}`);
        const reason = error instanceof GifFetchError ? `${error.message} ` : "";
        composer.setError(`${reason}The link was left in your message instead.`);
      });
    }
  }

  const attachButton = composer.element.querySelector<HTMLButtonElement>(".wx-chat-attach-button");
  if (attachButton !== null) {
    attachButton.title = "Attach a photo or video";
    attachButton.setAttribute("aria-label", "Attach a photo or video");
  }
  composer.element.appendChild(voiceFailureRow);
  composer.element.appendChild(liveDeleteConfirm);
  composer.element.appendChild(liveNotice);
  composer.element.appendChild(micGapBanner);

  // -- Reply bar (round 2 ruling item 10 §(4)) ------------------------------
  // Above the input row. Hidden by default (mount/hide, not append/remove —
  // matches the jump pill's and history-error row's own convention in this
  // file), so cancelling never disturbs layout beyond a plain [hidden] flip.

  const replyBar = documentRef.createElement("div");
  replyBar.className = "wx-srv-reply-bar";
  replyBar.hidden = true;
  const replyBarLabel = documentRef.createElement("span");
  replyBarLabel.className = "wx-srv-reply-bar-label";
  const replyBarQuote = documentRef.createElement("div");
  replyBarQuote.className = "wx-srv-reply-bar-quote";
  const replyBarCancel = documentRef.createElement("button");
  replyBarCancel.type = "button";
  replyBarCancel.className = "wx-srv-reply-bar-cancel";
  replyBarCancel.textContent = "✕";
  replyBarCancel.setAttribute("aria-label", "Cancel reply");
  replyBarCancel.addEventListener("click", () => setPendingReply(null));
  replyBar.append(replyBarLabel, replyBarQuote, replyBarCancel);

  // -- Unsent voice notes (spec/server-chat/06 §2.3) ---------------------------------------
  // A recording uploaded live but never sent (a crash, a killed tab, a lock) is offered back to
  // this device as a card next to the composer: Send or Discard, never sent on its own.
  /** What a card has already done, so a Send that failed AFTER completing the upload retries
   * from the message, never completing twice (the upload is gone once it has completed). */
  const unsentProgress = new Map<string, { attachmentId: string; clientId: string }>();
  const unsentCards = createUnsentVoiceCards({
    document: documentRef,
    send: (entry) => sendUnsentVoiceNote(entry),
    discard: (entry) => discardUnsentVoiceNote(entry),
  });

  async function sendUnsentVoiceNote(entry: UnsentUpload): Promise<void> {
    const session = currentSession;
    if (session === null) throw new Error("Unlock the chat to send this voice note.");
    let progress = unsentProgress.get(entry.uploadId);
    try {
      if (progress === undefined) {
        const attachment = await completeUnsentUpload(session, entry.uploadId);
        progress = { attachmentId: attachment.id, clientId: cryptoRandomId(win) };
        unsentProgress.set(entry.uploadId, progress);
      }
      const known = progress;
      const sendSession = currentSession;
      if (sendSession === null) throw new Error("Unlock the chat to send this voice note.");
      const post = (wyrSeq: number | null): ReturnType<typeof sendMessage> =>
        sendMessage(sendSession, {
          clientId: known.clientId,
          sender: identity.getName() ?? "",
          deviceId: identity.getDeviceId(),
          text: null,
          attachmentIds: [known.attachmentId],
          ...(wyrSeq !== null ? { wyrSeq } : {}),
        });
      const target = chatTargetNow();
      let result = await post(target);
      if (!result.ok && result.kind === "rejected" && result.status === 404 && target !== null) {
        // The game round it would have gone to is gone: send it to the main chat instead.
        result = await post(null);
      }
      if (!result.ok) {
        throw new Error(result.kind === "invalid" || result.kind === "rejected"
          ? "The server couldn't accept this voice note. You can discard it."
          : "Couldn't send. Try again.");
      }
      unsentProgress.delete(entry.uploadId);
      addConfirmed(result.message);
      renderThreadList();
      gameFloat.noteSent(result.message.wyrRef ?? null);
    } catch (error) {
      if (error instanceof ServerLockedError) {
        hooks.lockNow("unauthorized");
        throw new Error("The chat locked. Unlock it and try again.");
      }
      if (error instanceof UploadError) {
        throw new Error(error.status === 404 || error.status === 409
          ? "This voice note is no longer on the server. You can discard it."
          : "Couldn't send. Try again.");
      }
      throw error instanceof Error && error.message !== "" ? error : new Error("Couldn't send. Try again.");
    }
  }

  async function discardUnsentVoiceNote(entry: UnsentUpload): Promise<void> {
    const session = currentSession;
    if (session === null) throw new Error("Unlock the chat to discard this voice note.");
    try {
      await discardUpload(session, entry.uploadId);
      unsentProgress.delete(entry.uploadId);
    } catch (error) {
      if (error instanceof ServerLockedError) {
        hooks.lockNow("unauthorized");
        throw new Error("The chat locked. Unlock it and try again.");
      }
      throw new Error("Couldn't discard. Try again.");
    }
  }

  /** Ask the server which voice notes of this device were never sent and show a card for each.
   * An older server (404) or any failure shows nothing: this is a convenience, never a blocker. */
  async function refreshUnsentVoiceNotes(session: ServerSession): Promise<void> {
    try {
      const entries = await listUnsentUploads(session, identity.getDeviceId());
      if (currentSession !== session) return;
      // This device's own recording in progress (paused longer than the server's quiet window)
      // or a note still being sent is not "unsent".
      const mine = new Set<string>();
      const recordingId = liveUploader?.uploadId;
      if (recordingId) mine.add(recordingId);
      const pendingId = pendingVoiceNote?.live?.uploadId;
      if (pendingId) mine.add(pendingId);
      unsentCards.setEntries(entries.filter((entry) => !mine.has(entry.uploadId)));
    } catch (error) {
      if (error instanceof ServerLockedError) hooks.lockNow("unauthorized");
    }
  }

  const mutual = createMutualReveal(documentRef, identity, () => currentSession,
    () => hooks.lockNow("unauthorized"), seq => deletedSeqs.has(seq));
  let animateMutual: number | null = null;
  mutualItem.onclick = () => {
    closeMoreMenu();
    mutual.open();
  };
  element.appendChild(mutual.host);
  element.appendChild(replyBar);
  element.appendChild(unsentCards.element);
  element.appendChild(composer.element);

  // -- The game frame: tabs + per-item chat, and the would-you-rather pane (workspace 00045) ----
  // The tab bar sits under the composer; the active game's pane takes the thread's place; the
  // pop-up item chat borrows the ONE composer (voice notes, attachments and all). Every game
  // registers with the same `gameTabs` and embeds a strip of the same `itemChat`, so an
  // improvement to the per-item chat reaches every game (spec/server-chat/08-adventure-time.md §5.1).
  let savedThreadScrollTop = 0;
  let threadHiddenForGame = false;
  /**
   * The Adventure pane is in the chat only while its game is open (one game at a time, so at most one
   * game pane besides Would you rather's): no idle canvas, WebGL layer or hidden controls sit in a chat
   * that is not playing it. Called on every layout change, which every open, offer, close and reset makes.
   */
  function syncAdventurePane(): void {
    const open = gameTabs.seqOf("adventure") !== null;
    if (open && adventureGame.pane.parentElement === null) game.pane.after(adventureGame.pane);
    else if (!open && adventureGame.pane.parentElement !== null) adventureGame.pane.remove();
  }
  /** The Cookout pane follows the same rule: in the chat only while its game is open, so a chat that is
   * not cooking carries no hidden second game pane (and `.wx-srv-game` still means the one open game). */
  function syncCookoutPane(): void {
    const open = gameTabs.seqOf("cookout") !== null;
    if (open && cookoutGame.pane.parentElement === null) game.pane.after(cookoutGame.pane);
    else if (!open && cookoutGame.pane.parentElement !== null) cookoutGame.pane.remove();
  }
  /** The Canvas pane follows the same rule: in the chat only while a canvas is open in its tab. */
  function syncCanvasPane(): void {
    const open = gameTabs.seqOf("canvas") !== null;
    if (open && canvasPane.pane.parentElement === null) game.pane.after(canvasPane.pane);
    else if (!open && canvasPane.pane.parentElement !== null) canvasPane.pane.remove();
  }
  function applyGameLayout(): void {
    if (gameMounted) {
      syncAdventurePane();
      syncCookoutPane();
      syncCanvasPane();
    }
    recomputeViewOnceTarget(composer.stagedAttachments().map((a) => a.file));
    const inGame = gameTabs.activeTab() !== "chat";
    element.classList.toggle("wx-srv-in-game", inGame);
    gameFloat.sync();
    if (inGame && !threadHiddenForGame) {
      if (drawingLayer.isPenOn()) drawingLayer.abandon();
      savedThreadScrollTop = thread.scrollTop;
      threadWrap.hidden = true;
      threadHiddenForGame = true;
      if (!unheardOpen) stopReading();
    } else if (!inGame && threadHiddenForGame) {
      threadWrap.hidden = false;
      threadHiddenForGame = false;
      thread.scrollTop = savedThreadScrollTop;
      threadScroll.afterContentChange(false);
      drawingLayer.relayout();
      // A hidden thread has no transcript geometry. Restoring the same scroll
      // position may produce no scroll event to restart the visibility check.
      if (!unheardOpen) updateUnheard();
    }
  }
  /** Puts the ONE ordinary composer into `host` (the pop-up or the quick reply), or home (`null`). */
  function mountComposerAt(host: HTMLElement | null): void {
    if (host !== null) host.appendChild(composer.element);
    else element.insertBefore(composer.element, gameTabs.tabBar);
  }
  const itemChat: ItemChat = createItemChat({
    document: documentRef,
    gameMessages: (seq) =>
      Array.from(confirmedBySeq.values())
        .filter((m) => m.wyrRef === seq)
        .sort((a, b) => a.seq - b.seq),
    gameEchoes: (seq) =>
      pendingEchoes
        .filter((e) => e.wyrSeq === seq && !confirmedClientIds.has(e.clientId))
        .map((e) => ({ clientId: e.clientId, text: e.text })),
    renderBubble: (message) => renderBubble(message, identity.isMine(message.sender), true),
    disposeBubble: (bubble) => disposeAttachmentMedia(bubble),
    mountComposer: mountComposerAt,
    onLayoutChange: applyGameLayout,
    afterChange: () => threadScroll.afterContentChange(false),
  });
  gameTabs = createGameTabs({
    document: documentRef,
    itemChat,
    onLayoutChange: applyGameLayout,
    onRefresh: () => gameFloat.sync(),
  });
  gameFloat = createGameFloat({
    document: documentRef,
    win,
    itemChat,
    tabs: gameTabs,
    mountComposer: mountComposerAt,
    isRecording: () => voiceRecorder !== null && voiceRecorder.state !== "idle",
    tabBar: gameTabs.tabBar,
    host: element,
  });
  canvasPane = createCanvasPane({
    document: documentRef,
    win,
    hooks,
    identity,
    tabs: gameTabs,
    float: gameFloat,
    canvasMessage: (seq) => {
      const message = confirmedBySeq.get(seq);
      return message !== undefined && message.canvas === true ? message : undefined;
    },
  });
  const game: WyrGame = createWyrGame({
    document: documentRef,
    model: wyrModel,
    controls: wyrControls,
    tabs: gameTabs,
    float: gameFloat,
    roundMessage: (seq) => confirmedBySeq.get(seq),
    startNextRound: () => void addWyrRound(),
    openTopics: () => wyrTopics.open(header.offsetHeight),
    afterChange: () => threadScroll.afterContentChange(false),
    openLightbox: (src, alt) => lightbox.open(src, alt),
  });
  function adventureSession(): ServerSession {
    if (currentSession === null) throw new ServerLockedError();
    return currentSession;
  }
  const adventureGame: AdventureGame = createAdventureGame({
    document: documentRef,
    win,
    model: adventureModel,
    tabs: gameTabs,
    float: gameFloat,
    hooks,
    api: {
      spin: (seq, input) => spinAdventure(adventureSession(), seq, { sender: identity.getName() ?? "", ...input }),
      stop: (seq, input) => stopAdventure(adventureSession(), seq, { sender: identity.getName() ?? "", ...input }),
      decide: (seq, decision) => decideAdventure(adventureSession(), seq, { sender: identity.getName() ?? "", decision }),
      retryPack: (seq) => retryAdventurePack(adventureSession(), seq, { sender: identity.getName() ?? "" }),
      getSettings: () => getAdventureSettings(adventureSession()),
      putSettings: (includeAdvised) => putAdventureSettings(adventureSession(), includeAdvised),
      postLive: async (frame) => {
        // The live trail is lossy: a send that cannot be made is simply a missed frame, and a 401
        // is the chat's lock like any other call's.
        if (currentSession === null) return { kind: "failed" };
        try {
          return await postAdventureLive(currentSession, frame);
        } catch (error) {
          return error instanceof ServerLockedError ? "locked" : { kind: "failed" };
        }
      },
    },
    loadWorld: () => loadWorld(),
    roundMessage: (seq) => confirmedBySeq.get(seq),
    viewer: () => identity.getName(),
    partner: () => partnerName,
    startNextRound: () => void addAdventure(),
    openBank: () => holidayBank.open(header.offsetHeight),
    afterChange: () => threadScroll.afterContentChange(false),
  });
  function cookoutSession(): ServerSession {
    if (currentSession === null) throw new ServerLockedError();
    return currentSession;
  }
  const cookoutGame: CookoutGame = createCookoutGame({
    document: documentRef,
    model: cookoutModel,
    tabs: gameTabs,
    itemChat,
    float: gameFloat,
    hooks,
    api: {
      join: (seq) => joinCookout(cookoutSession(), seq, { sender: identity.getName() ?? "" }),
      skip: (seq, input) => skipCookout(cookoutSession(), seq, { sender: identity.getName() ?? "", ...input }),
      pick: (seq, input) => pickCookout(cookoutSession(), seq, { sender: identity.getName() ?? "", ...input }),
      abandon: (seq) => abandonCookout(cookoutSession(), seq, { sender: identity.getName() ?? "" }),
      retryConcepts: (seq, generation) => retryCookoutConcepts(cookoutSession(), seq, { sender: identity.getName() ?? "", generation }),
      retryPictures: (seq, generation) => retryCookoutPictures(cookoutSession(), seq, { sender: identity.getName() ?? "", generation }),
      bank: (seq, conceptId, moveId, generation) =>
        bankCookoutConcept(cookoutSession(), seq, conceptId, { sender: identity.getName() ?? "", moveId, generation }),
      retryRecipe: (seq, conceptId, generation) =>
        retryCookoutRecipe(cookoutSession(), seq, conceptId, { sender: identity.getName() ?? "", generation }),
      lucky: (seq, input) => luckyCookout(cookoutSession(), seq, { sender: identity.getName() ?? "", ...input }),
      chaos: (seq, input) => chaosCookout(cookoutSession(), seq, { sender: identity.getName() ?? "", ...input }),
      veto: (seq, input) => vetoCookout(cookoutSession(), seq, { sender: identity.getName() ?? "", ...input }),
      star: (seq, ingredientId) => starCookout(cookoutSession(), seq, { sender: identity.getName() ?? "", ingredientId }),
      wildcard: (seq, moveId, lift) => wildcardCookout(cookoutSession(), seq, { sender: identity.getName() ?? "", moveId, lift }),
      vote: (seq, generation, conceptId) => voteCookout(cookoutSession(), seq, { sender: identity.getName() ?? "", generation, conceptId }),
      proposeSwap: (seq, moveId, ingredientId) =>
        proposeSwap(cookoutSession(), seq, { sender: identity.getName() ?? "", moveId, ingredientId }),
      chooseSwap: (seq, moveId, ingredientId) => chooseSwap(cookoutSession(), seq, { sender: identity.getName() ?? "", moveId, ingredientId }),
      cancelSwap: (seq) => cancelSwap(cookoutSession(), seq, { sender: identity.getName() ?? "" }),
      markCooked: (seq, generation, conceptId, cooked) =>
        markCooked(cookoutSession(), seq, generation, conceptId, { sender: identity.getName() ?? "", cooked }),
      rate: (seq, generation, conceptId, rating) =>
        rateRecipe(cookoutSession(), seq, generation, conceptId, { sender: identity.getName() ?? "", rating }),
      linkPhoto: (seq, generation, conceptId, messageSeq, attachmentId) =>
        linkRecipePhoto(cookoutSession(), seq, generation, conceptId, { sender: identity.getName() ?? "", messageSeq, attachmentId }),
      photos: (seq) => getRoundPhotos(cookoutSession(), seq, identity.getName() ?? ""),
    },
    roundMessage: (seq) => confirmedBySeq.get(seq),
    partner: () => partnerName,
    openStartSheet: (preset) => openCookoutStart(preset),
    openBook: () => recipeBook.open(header.offsetHeight),
    openLightbox: (src, alt) => lightbox.open(src, alt),
    afterChange: () => threadScroll.afterContentChange(false),
    newId: () => cryptoRandomId(win),
    loadOptions: () => loadCookoutOptions(),
  });
  // The start sheet (Open / Blind and the optional twists, then Start Cookout): from the ... menu, the
  // pane's New and the encore buttons. `GET /cookout/options` is read once per unlock (cleared on every
  // lock and wipe with `cookoutOptions = null`).
  let cookoutOptions: Promise<CookoutOptions | null> | null = null;
  /** The game modes of the last options read, for the cards (null until one succeeded this unlock). */
  let cookoutModeOptions: readonly ModeOption[] | null = null;
  /** A card of a non-Classic round asked for the options once this unlock (09c §6.4). */
  let cookoutModesAsked = false;
  /** The `clientId` of a Cookout start whose answer was lost (its round may still arrive on the stream). */
  let lostCookoutStart: string | null = null;
  function loadCookoutOptions(): Promise<CookoutOptions | null> {
    const session = currentSession;
    if (session === null) return Promise.resolve(null);
    if (cookoutOptions === null) {
      const asked = getCookoutOptions(session).catch((error: unknown) => {
        if (error instanceof ServerLockedError) hooks.lockNow("unauthorized");
        return null;
      });
      cookoutOptions = asked;
      // A failed read is not cached: the next open asks again.
      void asked.then((options) => {
        if (options === null && cookoutOptions === asked) cookoutOptions = null;
        if (options !== null && cookoutOptions === asked) {
          cookoutModeOptions = options.modes;
          // Cards drawn without their mode's numbers can have them now.
          for (const message of confirmedBySeq.values()) {
            const summary = parseCookoutSummary(message.cookout);
            if (summary !== null && summary.mode !== CLASSIC_MODE_ID) patchCookout(message.seq);
          }
        }
      });
    }
    return cookoutOptions;
  }

  /** A non-Classic round's card needs its mode's numbers: read the options once (the read is shared with the
   * start sheet's, so at most one is ever in flight). */
  function askCookoutModes(messages: readonly Message[]): void {
    if (cookoutModesAsked || cookoutModeOptions !== null) return;
    const modeRound = messages.some((message) => {
      const summary = parseCookoutSummary(message.cookout);
      return summary !== null && summary.mode !== CLASSIC_MODE_ID;
    });
    if (!modeRound) return;
    cookoutModesAsked = true;
    void loadCookoutOptions();
  }
  const cookoutStart: CookoutStartSheet = createCookoutStartSheet({
    document: documentRef,
    start: (choices, clientId) => addCookout(choices, clientId),
    loadOptions: () => loadCookoutOptions(),
    async search(q, mode) {
      const session = currentSession;
      if (session === null) return { ok: false, kind: "unavailable" };
      try {
        return await searchIngredients(session, q, mode);
      } catch (error) {
        if (error instanceof ServerLockedError) hooks.lockNow("unauthorized");
        return { ok: false, kind: "unavailable" };
      }
    },
    newId: () => cryptoRandomId(win),
  });
  gameMounted = true;
  threadWrap.after(game.pane);
  element.appendChild(gameTabs.tabBar);
  element.appendChild(itemChat.popup);
  element.appendChild(gameFloat.quick);

  /** Lock / wipe / teardown: forget every game and close the pop-up chat. The pop-up goes first
   * (the composer is back in the thread); the tabs go last because their reset tells the thread
   * to give itself back — a hidden thread must return (decisions/00184, audit round 3 F3). */
  function resetGames(): void {
    gameFloat.reset();
    itemChat.reset();
    gameTabs.reset();
    cookoutGame.forgetAll();
    seenAnchor.wyr = 0;
    seenAnchor.adventure = 0;
    seenAnchor.cookout = 0;
    seenAnchor.canvas = 0;
    canvasBaseline = false;
  }

  /** The other person's display name, as the latest message from anyone else shows it (the two
   * players are the only senders, bar the system's own empty one). */
  let partnerName: string | null = null;
  let partnerSeq = 0;
  /** The newest game anchor of each game this tab has already considered offering: a game tab is
   * offered once per NEW round, never again for one already seen — with one game at a time, an
   * older unfinished round of one game must not keep pushing out the other game's tab. */
  const seenAnchor: Record<GameKey, number> = { wyr: 0, adventure: 0, cookout: 0, canvas: 0 };
  /** False until the first message batch after an unlock has been seen: the canvases already in the
   * chat then are history, not new, and none of them is offered as a tab (decisions/00206). */
  let canvasBaseline = false;

  /** The game chat a message sent now belongs to — `{}` for the main chat. */
  function wyrSendFields(): { wyrSeq?: number } {
    const target = chatTargetNow();
    return target === null ? {} : { wyrSeq: target };
  }

  // -- State ---------------------------------------------------------------

  let historyLoaded = false;
  let historyLoading = false;
  let hasMoreHistory = false;
  /** Set while the chat shows a stretch of old history gone to from Search, cut off from the newest
   * messages by a gap neither side has loaded. Messages at or below `high` are on screen; those from
   * `mainFloor` up (the newest messages, still arriving) are held but not shown. Everything else
   * in the thread already copes with only part of the history being loaded. */
  let detachedView: { high: number; readonly mainFloor: number } | null = null;
  /** Bumped by each search jump and by whatever cancels one: only the newest may change the chat. */
  let revealToken = 0;
  let jumpPillDetached = false;
  const confirmedBySeq = new Map<number, Message>();
  const deletedSeqs = new Set<number>();
  const confirmedClientIds = new Set<string>();
  const inFlightDeletes = new Set<number>();
  const deleteEventsDuringRequest = new Set<number>();
  const deleteFadeTimers = new Map<number, number>();
  const messageActionControllers = new Map<number, MessageActionsController>();
  const quoteSelect: QuoteSelect = mountQuoteSelect({
    root: messageList,
    host: threadWrap,
    win,
    document: documentRef,
    messageFor: (seq) => confirmedBySeq.get(seq),
    onReply: startReply,
    hold: () => threadScroll.hold(),
  });
  /** Reaction requests in flight, keyed by `<seq>|<emoji>`: the state that was asked for. */
  const pendingReactions = new Map<
    string,
    { readonly seq: number; readonly emoji: string; readonly reacted: boolean }
  >();
  const reactionErrors = new Map<number, string>();
  const reactionErrorTimers = new Map<number, number>();
  const renderedMessages = new Map<number, { readonly message: Message; readonly element: HTMLElement }>();

  /** The bubbles a drawing may anchor to (§1): confirmed messages on screen, oldest first — never
   * an optimistic echo (it has no seq yet) and never a bubble fading out after a delete. */
  function drawingAnchors(): Array<{ readonly seq: number; readonly element: HTMLElement }> {
    const anchors: Array<{ readonly seq: number; readonly element: HTMLElement }> = [];
    for (const [seq, rendered] of renderedMessages) {
      if (confirmedBySeq.has(seq) && rendered.element.isConnected) anchors.push({ seq, element: rendered.element });
    }
    return anchors.sort((a, b) => a.seq - b.seq);
  }

  function drawingAnchorElement(seq: number): HTMLElement | null {
    const rendered = renderedMessages.get(seq);
    return rendered !== undefined && confirmedBySeq.has(seq) && rendered.element.isConnected
      ? rendered.element
      : null;
  }

  // -- Unheard voice notes ---------------------------------------------------------------
  function receivedNote(message: Message): boolean {
    return message.sender !== "" && !identity.isMine(message.sender) && !message.viewOnce;
  }
  const voiceInbox = createVoiceInbox(win, updateUnheard, () => hooks.lockNow("unauthorized"), receivedNote);

  function messageIsUnheard(message: Message): boolean {
    if (!receivedNote(message)) return false;
    if (message.createdAt < voiceInbox.since()) return false;
    return message.attachments.some(
      (attachment) => attachment.kind === "voice" && attachment.status === "ready" && !voiceInbox.isHeard(attachment.id),
    );
  }

  function unheardMessages(): Message[] {
    return Array.from(confirmedBySeq.values())
      .filter(messageIsUnheard)
      .sort((a, b) => a.seq - b.seq);
  }

  function markHeard(attachmentId: string): void {
    for (const message of confirmedBySeq.values()) {
      if (!message.attachments.some((a) => a.kind === "voice" && a.id === attachmentId)) continue;
      if (receivedNote(message)) voiceInbox.mark([attachmentId]);
      return;
    }
  }

  function dismissNotes(messages: readonly Message[]): void {
    for (const message of messages) {
      const item = unheardItems.get(message.seq);
      if (item) item.reading = false;
    }
    voiceInbox.mark(messages.flatMap((message) => message.attachments
      .filter((a) => a.kind === "voice" && a.status === "ready")
      .map((a) => a.id)));
    updateUnheard();
  }

  const unheardTab = documentRef.createElement("button");
  unheardTab.type = "button";
  unheardTab.className = "wx-srv-unheard-tab";
  unheardTab.setAttribute("data-srv-gesture-boundary", "");
  unheardTab.hidden = true;
  threadWrap.appendChild(unheardTab);

  // Going to each unheard note IN the chat (its context: what "thank you" was thanking): "Go to
  // message" in the list closes it and scrolls there, and this bar, floating at the bottom of the
  // thread just above the composer, steps to the previous / next unheard note in place. Its buttons
  // are tapped in quick succession on purpose, so they never count toward the double-tap lock (R3);
  // Escape and the ✕ panic button still lock at once.
  const unheardNav = documentRef.createElement("div");
  unheardNav.className = "wx-srv-unheard-nav";
  unheardNav.hidden = true;
  unheardNav.setAttribute("role", "toolbar");
  unheardNav.setAttribute("aria-label", "Unread voice notes");
  unheardNav.setAttribute("data-srv-gesture-exempt", "");
  function unheardNavButton(className: string, text: string, label: string): HTMLButtonElement {
    const button = documentRef.createElement("button");
    button.type = "button";
    button.className = className;
    button.textContent = text;
    button.setAttribute("aria-label", label);
    return button;
  }
  const unheardPrev = unheardNavButton("wx-srv-unheard-prev", "\u2039 Previous", "Previous unread voice note");
  const unheardPos = documentRef.createElement("span");
  unheardPos.className = "wx-srv-unheard-pos";
  unheardPos.setAttribute("aria-live", "polite");
  const unheardNext = unheardNavButton("wx-srv-unheard-next", "Next \u203a", "Next unread voice note");
  // Never just "Close": to a screen reader that is the panic \u2715, which locks the chat.
  const unheardNavClose = unheardNavButton("wx-srv-unheard-nav-close", "\u2715", "Close the voice notes bar");
  unheardNav.append(unheardPrev, unheardPos, unheardNext, unheardNavClose);
  threadWrap.appendChild(unheardNav);
  /** The unheard note the bar is at (it may have been listened to since), or null: no bar. */
  let unheardNavSeq: number | null = null;

  const unheardView = documentRef.createElement("div");
  unheardView.className = "wx-srv-unheard-view";
  unheardView.hidden = true;
  unheardView.setAttribute("role", "dialog");
  unheardView.setAttribute("aria-label", "Unread voice notes");
  const unheardBar = documentRef.createElement("div");
  unheardBar.className = "wx-srv-unheard-bar";
  const unheardTitle = documentRef.createElement("span");
  unheardTitle.className = "wx-srv-unheard-title";
  unheardTitle.textContent = "Unread voice notes";
  const unheardClose = documentRef.createElement("button");
  unheardClose.type = "button";
  unheardClose.className = "wx-srv-unheard-close";
  unheardClose.textContent = "Back to chat";
  const dismissAll = documentRef.createElement("button");
  dismissAll.type = "button";
  dismissAll.className = "wx-srv-unheard-dismiss-all";
  dismissAll.textContent = "Dismiss all";
  dismissAll.setAttribute("data-srv-gesture-exempt", "");
  dismissAll.addEventListener("click", () => dismissNotes(Array.from(unheardItems.values(), (item) => item.message)));
  unheardBar.append(unheardTitle, dismissAll, unheardClose);
  const unheardList = documentRef.createElement("div");
  unheardList.className = "wx-srv-unheard-list";
  const unheardEmpty = documentRef.createElement("p");
  unheardEmpty.className = "wx-srv-unheard-empty";
  unheardEmpty.textContent = "No unread voice notes.";
  unheardView.append(unheardBar, unheardList, unheardEmpty);
  // Under the header, so the panic ✕ and the lock gestures stay reachable.
  element.appendChild(unheardView);

  // The media gallery (workspace 00046) opens from the ⋯ menu over the thread, like the unread
  // voice-notes list: under the header, closed by every lock (`detach`/`teardown` below).
  const gallery: GalleryView = createGallery({
    document: documentRef,
    win,
    hooks,
    getSession: () => currentSession,
    mark: createDownloadMarkStore(win),
    fetch: fetchImpl,
  });
  element.appendChild(gallery.element);

  // The Links view (workspace 00052): only the messages with web links in, from the server's
  // stored link index. Same bubbles as the thread (embedded form), same lock behaviour.
  const links: LinksView = createLinksView({
    document: documentRef,
    hooks,
    getSession: () => currentSession,
    renderBubble: (message) => renderBubble(message, identity.isMine(message.sender), true),
    disposeMedia: (root) => disposeAttachmentMedia(root),
  });
  element.appendChild(links.element);

  // Search (decisions/00208): find a message, then see it where it sits in the chat. Same lock
  // behaviour as the Links view, and the bar shares the unread voice notes bar's place.
  const search: SearchView = createSearchView({
    document: documentRef,
    win,
    hooks,
    getSession: () => currentSession,
    senderLabel: (sender) => (identity.isMine(sender) ? "You" : sender),
    reveal: revealSearchResult,
    clearReveal: () => {
      revealToken += 1;
      clearSearchMarks(win);
    },
    onNavChange: () => {
      if (search.navActive()) closeUnheardNav();
      syncBottomBarRoom();
      updateUnheard();
    },
  });
  element.appendChild(search.element);
  threadWrap.appendChild(search.nav);

  // The Holiday bank (workspace 00056): every banked Adventure Time trip, a tap opens it in the game.
  const holidayBank: HolidayBank = createHolidayBank({
    document: documentRef,
    hooks,
    getSession: () => currentSession,
    openTrip: (seq) => void openAdventureTrip(seq),
  });
  element.appendChild(holidayBank.element);

  // The Recipe book (workspace 00058): every banked Cookout dish, a tap opens its full recipe in the game.
  const recipeBook: RecipeBook = createRecipeBook({
    document: documentRef,
    hooks,
    getSession: () => currentSession,
    openRecipe: (seq, conceptId, generation) => void openCookoutRecipe(seq, conceptId, generation),
    openEncore: (encore) => openCookoutStart({ encore }),
  });
  element.appendChild(recipeBook.element);
  element.appendChild(cookoutStart.element);

  // The game's topic picker (workspace 00052): opened from the ⋯ menu and from the game tab.
  const wyrTopics: WyrTopicsView = createWyrTopics({
    document: documentRef,
    hooks,
    getSession: () => currentSession,
  });
  element.appendChild(wyrTopics.element);
  element.appendChild(moreMenu);

  /** Notes shown in the open view. A note you finish listening to leaves the list as soon as it
   * stops playing (it must not vanish from under you mid-playback); Dismiss removes one at once. */
  const unheardItems = new Map<number, { message: Message; element: HTMLElement; reading?: boolean }>();
  let unheardOpen = false;

  function refreshUnheardEmpty(): void {
    unheardEmpty.hidden = unheardItems.size > 0;
  }

  function removeUnheardItem(seq: number): void {
    const item = unheardItems.get(seq);
    if (item === undefined) return;
    disposeAttachmentMedia(item.element);
    item.element.remove();
    unheardItems.delete(seq);
    refreshUnheardEmpty();
  }

  function buildUnheardItem(message: Message): HTMLElement {
    const item = documentRef.createElement("div");
    item.className = "wx-srv-unheard-item";
    item.dataset["messageSeq"] = String(message.seq);
    const bubble = renderBubble(message, false, true);
    const dismiss = documentRef.createElement("button");
    dismiss.type = "button";
    dismiss.className = "wx-srv-unheard-dismiss";
    dismiss.textContent = "Dismiss";
    dismiss.title = "Dismiss — stop counting this voice note as unread";
    dismiss.addEventListener("click", () => dismissNotes([message]));
    const goto = documentRef.createElement("button");
    goto.type = "button";
    goto.className = "wx-srv-unheard-goto";
    goto.textContent = "Go to message";
    goto.title = "Close this list and show this voice note in the chat";
    // It closes this view and moves the chat under the finger.
    goto.setAttribute("data-srv-gesture-boundary", "");
    goto.addEventListener("click", () => goToUnheard(message.seq));
    const actions = documentRef.createElement("div");
    actions.className = "wx-srv-unheard-actions";
    actions.append(goto, dismiss);
    item.append(bubble, actions);
    return item;
  }

  function addUnheardItem(message: Message): void {
    const element = buildUnheardItem(message);
    unheardItems.set(message.seq, { message, element });
    unheardList.appendChild(element);
    refreshUnheardEmpty();
  }

  function patchVoiceInPlace(root: HTMLElement, previous: Message, next: Message, reading = false): boolean {
    const players = root.querySelectorAll<HTMLMediaElement>("audio, video");
    const hasPlaybackPosition = Array.from(players).some((player) =>
      !player.paused || (!player.ended && player.currentTime > 0)
    );
    // A lightbox can still be open after the last player pauses.
    if (!reading && !hasPlaybackPosition && !next.attachments.some((a) => a.kind === "photo")) return false;
    if (!next.attachments.some((a) => a.kind === "voice")) return false;
    if (!next.attachments.every((a) => a.status === "ready" && (a.kind === "photo" ? a.urls.full : a.urls.play))) return false;
    // The same update may also contain new reactions, a refreshed quote or
    // a transcript. The caller patches reactions and the quote in both views.
    const stableFields = (message: Message) => ({
      ...message, reactions: [], replyTo: null,
      attachments: message.attachments.map((a) => ({ ...a, urls: {} })),
    });
    if (!differOnlyInLiveOrTranscript(stableFields(previous), stableFields(next))) return false;
    patchMediaUrls(root, next.attachments);
    patchTranscriptBlocks(root, next.attachments);
    return true;
  }

  /** Keeps the open view current: new arrivals appended, deleted notes dropped, a transcript
   * change patched in place (rebuilding would cut off a note that is playing). */
  function syncUnheardView(unheard: readonly Message[]): void {
    if (!unheardOpen) return;
    for (const message of unheard) {
      if (!unheardItems.has(message.seq)) addUnheardItem(message);
    }
    for (const [seq, item] of Array.from(unheardItems)) {
      const current = confirmedBySeq.get(seq);
      if (current === undefined) {
        removeUnheardItem(seq);
        continue;
      }
      if (!messageIsUnheard(current)) {
        // Listened to (or transcribed): leave the list live, but never cut a note off while it is
        // still playing — wait for it to stop, then re-run this sync.
        const players = item.element.querySelectorAll<HTMLMediaElement>("audio, video");
        const playing = Array.from(players).some((player) => !player.paused);
        if (item.reading) {
          const viewport = unheardList.getBoundingClientRect();
          item.reading = Array.from(item.element.querySelectorAll(".wx-srv-transcript-text")).some((text) => {
            const box = text.getBoundingClientRect();
            return box.bottom > viewport.top && box.top < viewport.bottom;
          });
        }
        if (!playing && !item.reading) {
          removeUnheardItem(seq);
          continue;
        } else if (playing && !item.element.hasAttribute("data-leaving")) {
          item.element.setAttribute("data-leaving", "");
          const leave = (): void => updateUnheard();
          // A message can contain several players. One can resume while a
          // second is still keeping this item in the list.
          for (const player of players) {
            player.addEventListener("ended", leave);
            player.addEventListener("pause", leave);
          }
        }
      }
      // Retained copies still need in-place updates, especially removal of
      // a deleted quote while the listener is playing or reading the note.
      if (current !== item.message) {
        if (differOnlyInLiveOrTranscript(item.message, current)) {
          patchTranscriptBlocks(item.element, current.attachments);
          patchLiveVoiceBlocks(item.element, current.attachments);
          item.message = current;
        } else if (sameExceptReactions(item.message, current) ||
                   patchVoiceInPlace(item.element, item.message, current, item.reading)) {
          const reactions = item.element.querySelector<HTMLElement>(".wx-srv-reactions");
          if (reactions) fillReactions(reactions, current);
          const bubble = item.element.querySelector<HTMLElement>(".wx-srv-bubble");
          if (bubble) patchBubbleQuote(bubble, current);
          item.message = current;
        } else {
          const replacement = buildUnheardItem(current);
          disposeAttachmentMedia(item.element);
          item.element.replaceWith(replacement);
          unheardItems.set(seq, { message: current, element: replacement });
        }
      }
    }
  }

  // An existing transcript may already be expanded. Give the reader a moment
  // after scrolling stops. Receiving a transcript in the background, or having
  // the text covered by another view, is not a read.
  let readTimer: number | null = null;
  let visibleSince = new Map<string, number>();
  function stopReading(): void {
    if (readTimer !== null) win.clearTimeout(readTimer);
    readTimer = null;
    visibleSince.clear();
  }

  function hasWords(attachment: Message["attachments"][number]): boolean {
    const transcript = attachment.transcript;
    return attachment.kind === "voice" && attachment.status === "ready" &&
      (transcript?.status === "done" || transcript?.status === "failed") &&
      Boolean(transcript.text?.trim()) && !voiceInbox.isHeard(attachment.id);
  }

  function watchTranscripts(unheard: readonly Message[]): void {
    if (readTimer !== null) win.clearTimeout(readTimer);
    readTimer = null;
    const previous = visibleSince;
    visibleSince = new Map();
    if (currentSession === null || documentRef.hidden || !documentRef.elementFromPoint) return;
    const candidates = unheard.filter((message) => message.attachments.some(hasWords));
    if (!candidates.length) return;
    const viewport = (unheardOpen ? unheardList : thread).getBoundingClientRect();
    const ids: string[] = [];
    const now = Date.now();
    let delay = Infinity;
    for (const message of candidates) {
      const bubble = (unheardOpen ? unheardItems : renderedMessages).get(message.seq)?.element;
      if (!bubble || !receivedNote(message)) continue;
      for (const text of bubble.querySelectorAll<HTMLElement>(".wx-srv-transcript-text")) {
        const id = text.closest<HTMLElement>(".wx-srv-transcript")?.dataset["attachmentId"];
        if (!id || !message.attachments.some((a) => a.id === id && hasWords(a))) continue;
        const box = text.getBoundingClientRect();
        const top = Math.max(box.top, viewport.top);
        const bottom = Math.min(box.bottom, viewport.bottom);
        if (bottom - top < Math.min(16, box.height) || !box.height) continue;
        const hit = documentRef.elementFromPoint(box.left + box.width / 2, (top + bottom) / 2);
        if (!hit || !text.contains(hit)) {
          // A sheet can uncover the same paragraph without scrolling or a message update.
          delay = Math.min(delay, 1000);
          continue;
        }
        const start = previous.get(id) ?? now;
        const remaining = 1000 - (now - start);
        if (remaining > 0) {
          visibleSince.set(id, start);
          delay = Math.min(delay, remaining);
          continue;
        }
        ids.push(id);
        // Keep the paragraph in place until it scrolls away. Removing
        // it here could expose and mark the next note without a scroll.
        const item = unheardOpen ? unheardItems.get(message.seq) : undefined;
        if (item) item.reading = true;
      }
    }
    if (Number.isFinite(delay)) {
      readTimer = win.setTimeout(() => watchTranscripts(unheardMessages()), delay);
    }
    voiceInbox.mark(ids);
  }

  function updateUnheard(): void {
    const unheard = unheardMessages();
    const topY = thread.getBoundingClientRect().top;
    const scrolledOff = unheard.some((message) => {
      const element = renderedMessages.get(message.seq)?.element;
      return element !== undefined && element.getBoundingClientRect().bottom < topY;
    });
    unheardTab.hidden = unheardOpen || unheardNavSeq !== null || search.navActive() || !scrolledOff;
    if (!unheardTab.hidden) {
      unheardTab.textContent = `${unheard.length} unread voice note${unheard.length === 1 ? "" : "s"}`;
    }
    syncUnheardView(unheard);
    dismissAll.hidden = unheard.length === 0 && !Array.from(unheardItems.values()).some((item) => item.reading);
    syncUnheardNav(unheard);
    watchTranscripts(unheard);
  }

  /** The unheard notes before and after `seq`, oldest first (`seq` itself may be heard by now). */
  function unheardNeighbours(unheard: readonly Message[], seq: number): { prev: number | null; next: number | null } {
    let prev: number | null = null;
    let next: number | null = null;
    for (const message of unheard) {
      if (message.seq < seq) prev = message.seq;
      else if (message.seq > seq && next === null) next = message.seq;
    }
    return { prev, next };
  }

  /** Redraws the bar: where it is among the unheard notes, and Previous / Next only where there is
   * one to go to. It goes once nothing is left unheard. */
  function syncUnheardNav(unheard: readonly Message[]): void {
    if (unheardNavSeq !== null && unheard.length === 0) unheardNavSeq = null;
    const at = unheardNavSeq;
    syncBottomBarRoom();
    if (at === null) {
      unheardNav.hidden = true;
      return;
    }
    const { prev, next } = unheardNeighbours(unheard, at);
    const index = unheard.findIndex((message) => message.seq === at);
    const plural = unheard.length === 1 ? "" : "s";
    unheardPos.textContent =
      index >= 0 ? `${index + 1} of ${unheard.length} unread voice note${plural}` : `${unheard.length} more unread voice note${plural}`;
    unheardPrev.hidden = prev === null;
    unheardNext.hidden = next === null;
    unheardNav.hidden = false;
  }

  /** A bar floating over the bottom of the thread makes room for itself, so the newest message can
   * still be read, and moves the jump pill above it. */
  function syncBottomBarRoom(): void {
    threadWrap.classList.toggle("wx-srv-thread-wrap-bottom-bar", search.navActive() || unheardNavSeq !== null);
  }

  /** Shows the unheard note `seq` in the chat, in context: scrolled to and highlighted. */
  function goToUnheard(seq: number): void {
    search.reset();
    closeUnheardView();
    unheardNavSeq = seq;
    syncBottomBarRoom();
    if (!renderedMessages.has(seq) && detachedView !== null) {
      leaveDetachedView();
      renderThreadList(false);
    }
    const rendered = renderedMessages.get(seq);
    if (rendered !== undefined) revealMessage(rendered.element);
    updateUnheard();
  }

  function stepUnheard(direction: "prev" | "next"): void {
    if (unheardNavSeq === null) return;
    const target = unheardNeighbours(unheardMessages(), unheardNavSeq)[direction];
    if (target !== null) goToUnheard(target);
  }

  function closeUnheardNav(): void {
    unheardNavSeq = null;
    unheardNav.hidden = true;
  }

  function openUnheardView(): void {
    if (unheardOpen) return;
    unheardOpen = true;
    unheardView.hidden = false;
    unheardView.style.top = `${header.offsetHeight}px`;
    for (const message of unheardMessages()) addUnheardItem(message);
    refreshUnheardEmpty();
    updateUnheard();
  }

  function closeUnheardView(): void {
    if (!unheardOpen) return;
    unheardOpen = false;
    disposeAttachmentMedia(unheardList);
    unheardList.replaceChildren();
    unheardItems.clear();
    unheardView.hidden = true;
    updateUnheard();
  }

  unheardTab.addEventListener("click", openUnheardView);
  unheardClose.addEventListener("click", closeUnheardView);
  unheardPrev.addEventListener("click", () => stepUnheard("prev"));
  unheardNext.addEventListener("click", () => stepUnheard("next"));
  unheardNavClose.addEventListener("click", () => {
    closeUnheardNav();
    updateUnheard();
  });
  function restartReading(event: Event): void {
    // The thread may scroll to follow incoming messages behind the open list.
    if (event.type === "scroll" && event.currentTarget !== (unheardOpen ? unheardList : thread)) return;
    stopReading();
    updateUnheard();
  }
  thread.addEventListener("scroll", restartReading, { passive: true });
  unheardList.addEventListener("scroll", restartReading, { passive: true });
  documentRef.addEventListener("visibilitychange", restartReading);
  // The keyboard or a growing composer can change the visible area without
  // moving scrollTop. Offscreen paragraphs have no outstanding read timer.
  const Resize = (win as unknown as { ResizeObserver?: typeof ResizeObserver }).ResizeObserver;
  const readViewport = Resize && new Resize((entries) => {
    const active = unheardOpen ? unheardList : thread;
    if (currentSession !== null && entries.some((entry) => entry.target === active)) updateUnheard();
  });
  readViewport?.observe(thread);
  readViewport?.observe(unheardList);
  thread.addEventListener("scroll", syncDayStrip, { passive: true });
  thread.addEventListener("scroll", syncDetachedChrome, { passive: true });
  // After the shared scroller's own handler has scrolled to the end of what is on screen.
  jumpPill.addEventListener("click", () => {
    if (detachedView !== null) goToLatest();
  });

  // -- Opt-in voice-note transcription (spec/server-chat/05-voice-transcription.md) ------
  // `transcriptionAvailable` mirrors `GET /usage`'s flag (cmd's private mode is live); the
  // Transcribe control is hidden until the server says so. Hide/Show is a per-device choice
  // kept in memory only.
  let transcriptionAvailable = false;
  let transcriptionProbe: AbortController | null = null;
  let transcriptionTimeout: number | null = null;
  let transcriptionRetry: number | null = null;
  let transcriptionOwner = 0;
  const hiddenTranscripts = new Set<string>();
  const transcription: TranscriptionContext = {
    available: () => transcriptionAvailable,
    request: requestTranscription,
    markUnavailable(): void {
      stopTranscriptionProbe();
      if (currentSession !== null) void refreshTranscriptionAvailability(currentSession, transcriptionOwner);
    },
    isHidden: (attachmentId) => hiddenTranscripts.has(attachmentId),
    setHidden(attachmentId, hidden): void {
      // Either toggle is an explicit interaction with an existing transcript.
      markHeard(attachmentId);
      if (hidden) hiddenTranscripts.add(attachmentId);
      else hiddenTranscripts.delete(attachmentId);
    },
  };

  async function requestTranscription(
    attachmentId: string,
    options?: { retranscribe?: boolean },
  ): Promise<TranscribeAnswer> {
    const session = currentSession;
    if (session === null) return { kind: "failed" };
    // Asking for the words is "dealing with" the note: it stops counting as unheard.
    markHeard(attachmentId);
    try {
      return options !== undefined
        ? await transcribeAttachment(session, attachmentId, options)
        : await transcribeAttachment(session, attachmentId);
    } catch (error) {
      if (session === currentSession && error instanceof ServerLockedError) hooks.lockNow("unauthorized");
      return { kind: "failed" };
    }
  }

  function stopTranscriptionProbe(resetAvailability = true): void {
    transcriptionOwner++;
    transcriptionProbe?.abort();
    transcriptionProbe = null;
    if (transcriptionTimeout !== null) win.clearTimeout(transcriptionTimeout);
    transcriptionTimeout = null;
    if (transcriptionRetry !== null) win.clearTimeout(transcriptionRetry);
    transcriptionRetry = null;
    if (resetAvailability) {
      transcriptionAvailable = false;
      refreshTranscriptBlocks(messageList);
    }
  }
  function retryTranscriptionProbe(session: ServerSession, owner: number): void {
    if (currentSession !== session || owner !== transcriptionOwner || transcriptionRetry !== null) return;
    transcriptionRetry = win.setTimeout(() => {
      transcriptionRetry = null;
      void refreshTranscriptionAvailability(session, owner);
    }, 15_000);
  }
  async function refreshTranscriptionAvailability(session: ServerSession, owner: number): Promise<void> {
    if (currentSession !== session || owner !== transcriptionOwner || transcriptionProbe !== null) return;
    const controller = new AbortController();
    transcriptionProbe = controller;
    const timeout = win.setTimeout(() => controller.abort(), 5_000);
    transcriptionTimeout = timeout;
    try {
      const usage = await getUsage(session, controller.signal);
      const available = usage.transcriptionAvailable === true;
      if (currentSession !== session || owner !== transcriptionOwner || controller.signal.aborted) return;
      transcriptionAvailable = available;
      refreshTranscriptBlocks(messageList);
    } catch (error) {
      if (currentSession === session && owner === transcriptionOwner && error instanceof ServerLockedError) {
        hooks.lockNow("unauthorized");
      }
    } finally {
      win.clearTimeout(timeout);
      if (transcriptionTimeout === timeout) transcriptionTimeout = null;
      if (transcriptionProbe === controller) transcriptionProbe = null;
      if (currentSession === session && owner === transcriptionOwner && !transcriptionAvailable) {
        retryTranscriptionProbe(session, owner);
      }
    }
  }
  const daySeparators = new Map<number, HTMLElement>();
  /** The days in the thread, oldest first: the order of their separators on screen. */
  let daysInOrder: number[] = [];
  const renderedEchoes = new Map<string, { readonly echo: PendingEcho; readonly element: HTMLElement }>();
  let emptyState: HTMLElement | null = null;
  let pendingEchoes: PendingEcho[] = [];
  let echoCounter = 0;
  let pendingClientId: string | null = null;
  let pendingVoCompanionClientId: string | null = null;
  let pendingVoMessageClientId: string | null = null;
  let contentGeneration = 0;
  let contentRevision = 0;
  let latestKnownMessageSeq = 0;
  let pendingReply: PendingReplyTarget | null = null;
  /** Bumped by a lock (detach), a wipe, or another scroll-to-original tap —
   * §(4): "Abort on a lock, a wipe or another tap." */
  let scrollToOriginalGeneration = 0;

  function setPendingReply(target: PendingReplyTarget | null): void {
    if (target !== null && (target.generation !== contentGeneration || deletedSeqs.has(target.seq))) return;
    const wasStuck = threadScroll.stuck;
    pendingReply = target;
    if (target === null) {
      replyBar.hidden = true;
      // Audit F8: hiding the bar isn't erasure — every cancel path
      // (message_deleted, a reattach whose target is gone, a wipe, a failed
      // send restore) must leave no DOM node containing the target's words,
      // not merely one the CSS currently hides.
      replyBarLabel.textContent = "";
      replyBarQuote.replaceChildren();
    } else {
      replyBarLabel.textContent = `Replying to ${identity.isMine(target.quote.sender) ? "You" : target.quote.sender}`;
      replyBarQuote.replaceChildren(
        renderReplyQuoteContent(target.quote, { isMine: identity.isMine, document: documentRef }),
      );
      replyBar.hidden = false;
    }
    // §(4): "If the thread is at the bottom when the bar appears or
    // disappears, it stays at the bottom." `afterContentChange(false)` never
    // reveals the jump pill — this is a layout shift, not new content.
    threadScroll.afterContentChange(false);
  }

  function startReply(target: Message, range: QuoteRange | null): void {
    quoteSelect.reset();
    setPendingReply({ seq: target.seq, generation: contentGeneration, range, quote: replyToFromMessage(target, range) });
    composer.focus();
  }

  function addConfirmed(incoming: Message): void {
    if (deletedSeqs.has(incoming.seq)) return;
    // During a blue/green swap this page can briefly talk to a server that predates
    // reactions; its messages carry no `reactions`. Read that as "none", not a crash.
    let message = Array.isArray(incoming.reactions) ? incoming : { ...incoming, reactions: [] };
    // Audit F5: a message whose `replyTo` still points at a seq THIS client already
    // knows is deleted must not resurrect that target's words — the server's own
    // copy is correct (it resolves the quote fresh from the live row), but a page
    // read before the delete and RECEIVED after it, or a failed-delete/failed-send
    // restore of a stale in-memory snapshot, can carry the pre-delete quote here.
    if (message.replyTo !== null && deletedSeqs.has(message.replyTo.seq)) {
      message = { ...message, replyTo: null };
    }
    confirmedBySeq.set(message.seq, message);
    gift.observe(message);
    if (message.sender !== "" && !identity.isMine(message.sender) && message.seq > partnerSeq) {
      partnerSeq = message.seq;
      partnerName = message.sender;
    }
    latestKnownMessageSeq = Math.max(latestKnownMessageSeq, message.seq);
    confirmedClientIds.add(message.clientId);
    contentRevision += 1;
  }

  /** A failed voice note stays pending so it can be retried (same `clientId`, and the same
   * uploaded attachment once it has one) — and can always be thrown away. */
  function setVoiceRetryOffered(offered: boolean): void {
    retryVoiceButton.hidden = !offered;
    discardVoiceButton.hidden = !offered;
    voiceFailureRow.hidden = !offered;
  }

  function offerVoiceRetry(): void {
    setVoiceRetryOffered(true);
  }

  /** Drops the pending voice note for good and frees the recorder, so the owner is never
   * stuck behind a note that cannot be sent (F17). If it had uploaded, that attachment is
   * left for the server's janitor to reap: the client only holds the attachment id, and
   * the cancel route takes the upload id. */
  function discardPendingVoiceNote(message: string | null): void {
    const focusWasInRow = voiceFailureRow.contains(documentRef.activeElement);
    // A live upload still on the server (the send never got as far as completing it) goes too.
    void pendingVoiceNote?.live?.cancel();
    pendingVoiceNote = null;
    clearMicBanner();
    setVoiceRetryOffered(false);
    composer.setError(message);
    updateRecorderUi();
    // Hiding the focused button would drop focus to the top of the page.
    if (focusWasInRow) recordButton.focus();
  }

  async function sendVoiceNote(): Promise<void> {
    const pending = pendingVoiceNote;
    const session = currentSession;
    if (pending === null || session === null || voiceSendBusy) return;
    voiceSendBusy = true;
    if (detachedView !== null) goToLatest();
    const focusWasInRow = voiceFailureRow.contains(documentRef.activeElement);
    retryVoiceButton.disabled = true;
    setVoiceRetryOffered(false);
    composer.setError(null);
    updateRecorderUi();
    try {
      if (pending.attachmentId === null && pending.live !== null) {
        // Throws ServerLockedError if the session died: the note stays pending and the next
        // unlock calls this again, carrying on where the live upload stopped.
        const listened = pending.live.listening === true;
        const completed = await pending.live.finish(pending.gaps);
        pending.live = null;
        if (completed !== null) {
          pending.attachmentId = completed.id;
          if (pending.liveMessage !== null) {
            // A live note: its message went out when recording began and now holds the finished
            // attachment (the server follows with message_updated). Nothing more to send.
            if (pendingVoiceNote === pending) {
              pendingVoiceNote = null;
              clearMicBanner();
            }
            return;
          }
        } else if (listened) {
          // The live upload could not be finished (the connection was lost for good, or the
          // server had already ended the note): what listeners heard stays, and the whole kept
          // recording is sent once more as a NEW voice note, so no audio is lost. (A new
          // clientId: the live message must not be mistaken for this one.)
          pending.clientId = cryptoRandomId(win);
          if (pending.liveMessage !== null) {
            showLiveNotice("The live voice note was cut short, so the whole recording was sent again as a new voice note.");
            pending.liveMessage = null;
          }
        }
        // Otherwise the live upload failed for good and is already deleted: upload the kept recording.
      }
      if (pending.attachmentId === null) {
        const durationS = voiceDurations.get(pending.file);
        const attachment = await uploadServerAttachment(
          pending.file,
          "voice",
          session,
          {
            ...(durationS === undefined ? {} : { durationS }),
            ...(pending.gaps.length > 0 ? { gaps: pending.gaps } : {}),
          },
        );
        pending.attachmentId = attachment.id;
      }
      const sendSession = currentSession;
      if (sendSession === null) return;
      const attachmentId = pending.attachmentId;
      let requestGeneration = contentGeneration;
      const post = (): ReturnType<typeof sendMessage> =>
        sendMessage(sendSession, {
          clientId: pending.clientId,
          sender: identity.getName() ?? "",
          deviceId: identity.getDeviceId(),
          text: null,
          attachmentIds: [attachmentId],
          // §(4): "Its retries keep it (same clientId)" — the reply target
          // captured when recording stopped, independent of whatever the
          // composer bar shows now.
          ...replySendFields(pending.replyTo),
          ...(pending.wyrSeq !== null ? { wyrSeq: pending.wyrSeq } : {}),
        });
      let result = await post();
      if (!result.ok && result.kind === "rejected" && result.status === 404 && pending.wyrSeq !== null) {
        // The round this note was recorded for no longer exists (deleted or wiped while the note
        // uploaded, or before a retry). The 404 means nothing was created, and the recording is the
        // person's own: keep it and send it to the main chat rather than throwing it away (a text
        // message in the same race is simply restored). Same clientId — nothing was stored.
        pending.wyrSeq = null;
        requestGeneration = contentGeneration;
        result = await post();
      }
      if (!result.ok) {
        if (result.kind === "invalid" || result.kind === "rejected") {
          // The server judged this exact note (the attachment failed processing, or was
          // reaped) and will judge it the same way again: a retry can never succeed.
          discardPendingVoiceNote("The server couldn't accept that voice note, so it was discarded. Record it again.");
          return;
        }
        composer.setError("Couldn't send voice note. Try again.");
        offerVoiceRetry();
        return;
      }
      if (pendingVoiceNote !== pending) return;
      pendingVoiceNote = null;
      clearMicBanner();
      if (requestGeneration !== contentGeneration) return;
      addConfirmed(result.message);
      renderThreadList();
      gameFloat.noteSent(result.message.wyrRef ?? null);
    } catch (error) {
      if (error instanceof ServerLockedError) {
        hooks.lockNow("unauthorized");
      } else if (error instanceof UploadError && isDefinitiveUploadRejection(error)) {
        const reason = error.message === UPLOAD_GENERIC_FAILURE_MESSAGE
          ? "The server couldn't accept that voice note."
          : error.message;
        discardPendingVoiceNote(`${reason} The voice note was discarded — record it again.`);
      } else {
        composer.setError(error instanceof Error && error.message !== ""
          ? `Couldn't send voice note: ${error.message}`
          : "Couldn't send voice note. Try again.");
        offerVoiceRetry();
      }
    } finally {
      voiceSendBusy = false;
      retryVoiceButton.disabled = false;
      if (pendingVoiceNote === null) recordingStatus.hidden = true;
      else if (retryVoiceButton.hidden) recordingStatus.hidden = true;
      updateRecorderUi();
      // Sending hid the Retry the user had focused. Put focus back where it still makes
      // sense: on Retry if it failed again, otherwise on the (now free) mic.
      if (focusWasInRow) {
        if (!retryVoiceButton.hidden) retryVoiceButton.focus();
        else recordButton.focus();
      }
    }
  }

  retryVoiceButton.addEventListener("click", () => void sendVoiceNote());
  discardVoiceButton.addEventListener("click", () => {
    if (voiceSendBusy) return;
    discardPendingVoiceNote(null);
  });

  function teardownMessageActions(seq: number): void {
    const element = renderedMessages.get(seq)?.element;
    if (element !== undefined) quoteSelect.released(element);
    messageActionControllers.get(seq)?.teardown();
    messageActionControllers.delete(seq);
  }

  async function retryFailedAttachment(attachmentId: string): Promise<RetryResult> {
    const session = currentSession;
    if (session === null) return { kind: "failed" };
    try {
      return await retryAttachment(session, attachmentId);
    } catch (error) {
      if (error instanceof ServerLockedError) hooks.lockNow("unauthorized");
      return { kind: "failed" };
    }
  }

  function renderAttachmentsFor(message: Message, timeElement?: HTMLElement): HTMLElement | null {
    if (message.attachments.length === 0) return null;
    return renderAttachments(message.attachments, {
      hooks,
      openLightbox: (src, alt) => lightbox.open(src, alt),
      refreshLightbox: lightbox.refreshSource,
      transcription,
      onVoiceListened: (attachmentId) => markHeard(attachmentId),
      retryAttachment: retryFailedAttachment,
      liveVoice: liveVoiceHub,
      ownMessage: identity.isMine(message.sender),
      document: documentRef,
      win,
    }, timeElement);
  }

  // -- Reactions ---------------------------------------------------------

  function reactionKey(seq: number, emoji: string): string {
    return `${seq}|${emoji}`;
  }

  function reactedByMe(message: Message, emoji: string): boolean {
    return message.reactions.some(
      (reaction) =>
        reaction.emoji === emoji && reaction.senders.some((sender) => identity.isMine(sender)),
    );
  }

  interface ReactionChip {
    readonly emoji: string;
    readonly count: number;
    readonly senders: readonly string[];
    readonly mine: boolean;
  }

  /** Rebuilds one bubble's reactions row from its message. Only this row changes: the rest of
   * the bubble (and any media playing in it) is left alone. */
  function fillReactions(container: HTMLElement, message: Message): void {
    container.replaceChildren();
    const chips: ReactionChip[] = message.reactions.map((reaction) => ({
      emoji: reaction.emoji,
      count: reaction.count,
      senders: reaction.senders,
      mine: reactedByMe(message, reaction.emoji),
    }));
    // A reaction being ADDED shows at once as a dimmed chip, before the server has answered.
    for (const pending of pendingReactions.values()) {
      if (pending.seq !== message.seq || !pending.reacted) continue;
      if (!chips.some((chip) => chip.emoji === pending.emoji)) {
        chips.push({ emoji: pending.emoji, count: 1, senders: [], mine: true });
      }
    }
    chips.sort((a, b) => reactionOrder(a.emoji) - reactionOrder(b.emoji));

    for (const chip of chips) {
      const pending = pendingReactions.has(reactionKey(message.seq, chip.emoji));
      const button = documentRef.createElement("button");
      button.type = "button";
      button.className = "wx-srv-reaction-chip";
      button.classList.toggle("wx-srv-reaction-mine", chip.mine);
      button.classList.toggle("wx-srv-reaction-pending", pending);
      button.dataset["reaction"] = chip.emoji;
      button.setAttribute("aria-pressed", String(chip.mine));
      if (pending) {
        button.setAttribute("aria-busy", "true");
        button.disabled = true;
      }
      button.title = chip.senders.join(", ");
      button.setAttribute(
        "aria-label",
        `${reactionLabel(chip.emoji)}, ${chip.count} ${chip.count === 1 ? "reaction" : "reactions"}` +
          `${chip.mine ? ", including yours. Tap to remove yours" : ". Tap to add yours"}`,
      );
      const glyph = documentRef.createElement("span");
      glyph.className = "wx-srv-reaction-emoji";
      glyph.setAttribute("aria-hidden", "true");
      glyph.textContent = chip.emoji;
      const count = documentRef.createElement("span");
      count.className = "wx-srv-reaction-count";
      count.setAttribute("aria-hidden", "true");
      count.textContent = String(chip.count);
      button.append(glyph, count);
      button.addEventListener("click", () => void toggleReaction(message.seq, chip.emoji));
      container.appendChild(button);
    }

    const errorText = reactionErrors.get(message.seq);
    if (errorText !== undefined) {
      const line = documentRef.createElement("p");
      line.className = "wx-srv-reaction-error";
      line.setAttribute("role", "status");
      line.textContent = errorText;
      container.appendChild(line);
    }
    container.hidden = container.childElementCount === 0;
  }

  function patchReactions(seq: number): void {
    const rendered = renderedMessages.get(seq);
    if (rendered === undefined) return;
    const container = rendered.element.querySelector<HTMLElement>(".wx-srv-reactions");
    if (container !== null) fillReactions(container, rendered.message);
  }

  /** Audit F3/F4: `sameExceptReactions` ignores `replyTo` on purpose (a reply's
   * OWN target never changes), but the "safe patch, keep the bubble" path it
   * gates must still reflect the target's CURRENT state — resolved fresh by the
   * server on every read — or a target deleted/wiped while this bubble was kept
   * in place (its own text/attachments unchanged) keeps showing the deleted
   * quote forever, and a target's attachment finishing processing never gains
   * its thumbnail. Never rebuilds the bubble — same media-cutoff trap as
   * reactions. */
  function patchQuote(seq: number): void {
    const rendered = renderedMessages.get(seq);
    if (rendered === undefined) return;
    patchBubbleQuote(rendered.element, rendered.message);
  }

  function patchBubbleQuote(bubble: HTMLElement, message: Message): void {
    const existing = bubble.querySelector<HTMLButtonElement>(".wx-srv-quote");
    const replyTo = message.replyTo;
    if (replyTo === null) {
      existing?.remove();
      return;
    }
    const next = renderReplyQuoteButton(replyTo);
    if (existing !== null) {
      existing.replaceWith(next);
    } else {
      bubble.insertBefore(next, bubble.firstChild);
    }
  }

  function setReactionError(seq: number, text: string): void {
    reactionErrors.set(seq, text);
    const previous = reactionErrorTimers.get(seq);
    if (previous !== undefined) win.clearTimeout(previous);
    reactionErrorTimers.set(
      seq,
      win.setTimeout(() => {
        reactionErrorTimers.delete(seq);
        reactionErrors.delete(seq);
        patchReactions(seq);
        threadScroll.afterContentChange(false);
      }, REACTION_ERROR_MS),
    );
  }

  function clearReactionError(seq: number): void {
    const timer = reactionErrorTimers.get(seq);
    if (timer !== undefined) win.clearTimeout(timer);
    reactionErrorTimers.delete(seq);
    reactionErrors.delete(seq);
  }

  async function toggleReaction(seq: number, emoji: string): Promise<void> {
    const session = currentSession;
    const name = identity.getName();
    const message = confirmedBySeq.get(seq);
    if (session === null || name === null || message === undefined) return;
    const key = reactionKey(seq, emoji);
    if (pendingReactions.has(key)) return;

    const reacted = !reactedByMe(message, emoji);
    const requestGeneration = contentGeneration;
    const startRevision = contentRevision;
    clearReactionError(seq);
    pendingReactions.set(key, { seq, emoji, reacted });
    patchReactions(seq);
    threadScroll.afterContentChange(false);
    try {
      const updated = await setReaction(session, seq, { emoji, sender: name, reacted });
      // The stream is the single ordered source of truth. The response is applied only when no
      // newer message state arrived while the request was out (contentRevision unchanged) and
      // the chat wasn't wiped meanwhile — otherwise it could overwrite fresher state, or bring
      // a wiped message back. When it is skipped, the stream's own frame supplies the state.
      if (requestGeneration === contentGeneration && startRevision === contentRevision) {
        addConfirmed(updated);
        renderThreadList(false);
      }
    } catch (error) {
      if (error instanceof ServerLockedError) {
        hooks.lockNow("unauthorized");
      } else if (requestGeneration === contentGeneration) {
        setReactionError(
          seq,
          error instanceof ReactionRequestError && error.status === 404
            ? "That message was deleted."
            : "Couldn't update the reaction. Try again.",
        );
      }
    } finally {
      pendingReactions.delete(key);
      patchReactions(seq);
      threadScroll.afterContentChange(false);
    }
  }

  // -- Reply quotes --------------------------------------------------------

  function replyQuoteDisplayName(sender: string): string {
    return identity.isMine(sender) ? "You" : sender;
  }

  /** §(4): a `<button>` whose accessible name reads like "Show the original
   * message from <name>"; tapping it scrolls to the original (fetching
   * backwards to find it if needed). It carries `data-srv-gesture-boundary`
   * — its tap makes a different control (the original) appear under the
   * finger, so a double-tap on a quote never locks either. */
  function renderReplyQuoteButton(replyTo: ReplyTo): HTMLButtonElement {
    const button = documentRef.createElement("button");
    button.type = "button";
    button.className = "wx-srv-quote";
    button.dataset["srvGestureBoundary"] = "";
    button.setAttribute(
      "aria-label",
      `Show the original message from ${replyQuoteDisplayName(replyTo.sender)}`,
    );
    button.appendChild(
      renderReplyQuoteContent(replyTo, { isMine: identity.isMine, document: documentRef }),
    );
    button.addEventListener("click", () => void scrollToOriginal(replyTo.seq, button));
    return button;
  }

  /** Adds a canvas message and opens it in the Canvas tab, where it is drawn on full screen; the
   * thread keeps it as the record of when it was started (decisions/00206). */
  async function addCanvas(): Promise<void> {
    const session = currentSession;
    if (session === null) return;
    const requestGeneration = contentGeneration;
    let result: SendCanvasResult;
    try {
      result = await sendCanvasMessage(session, {
        clientId: cryptoRandomId(win),
        sender: identity.getName() ?? "",
        deviceId: identity.getDeviceId(),
      });
    } catch (error) {
      if (error instanceof ServerLockedError) hooks.lockNow("unauthorized");
      return;
    }
    if (requestGeneration !== contentGeneration || currentSession === null) return;
    if (!result.ok) {
      composer.setError(
        result.kind === "unsupported"
          ? "Canvases aren't available yet \u2014 try again in a moment."
          : "Couldn't add a canvas \u2014 try again.",
      );
      return;
    }
    addConfirmed(result.message);
    renderThreadList();
    goToLatest();
    // It is drawn on in its own tab (decisions/00206); the chat keeps it as the record.
    gameTabs.open("canvas", result.message.seq);
  }

  /** Starts a would-you-rather round: the server picks the question and paints the two
   * pictures in the background; the card appears at once and the pictures fill in. */
  async function addWyrRound(): Promise<void> {
    const session = currentSession;
    if (session === null) return;
    const requestGeneration = contentGeneration;
    let result: Awaited<ReturnType<typeof createWyrRound>>;
    try {
      result = await createWyrRound(session, {
        clientId: cryptoRandomId(win),
        sender: identity.getName() ?? "",
        deviceId: identity.getDeviceId(),
      });
    } catch (error) {
      if (error instanceof ServerLockedError) hooks.lockNow("unauthorized");
      return;
    }
    if (requestGeneration !== contentGeneration || currentSession === null) return;
    if (!result.ok) {
      composer.setError(
        result.kind === "unsupported"
          ? "The game isn't available yet — try again in a moment."
          : "Couldn't start a round — try again.",
      );
      return;
    }
    addConfirmed(result.message);
    renderThreadList();
    goToLatest();
    // The game opens in its own tab (and pops the next round's card into the main chat).
    gameTabs.open("wyr", result.message.seq);
  }

  /** Starts an Adventure Time round: the server abandons the unfinished ones and the anchor
   * message appears at once; the starter lands in the Adventure tab (the other person is OFFERED
   * it, with a dot, by `syncGames`). */
  async function addAdventure(): Promise<void> {
    const session = currentSession;
    if (session === null) return;
    const requestGeneration = contentGeneration;
    let result: Awaited<ReturnType<typeof createAdventure>>;
    try {
      result = await createAdventure(session, {
        clientId: cryptoRandomId(win),
        sender: identity.getName() ?? "",
        deviceId: identity.getDeviceId(),
      });
    } catch (error) {
      if (error instanceof ServerLockedError) hooks.lockNow("unauthorized");
      return;
    }
    if (requestGeneration !== contentGeneration || currentSession === null) return;
    if (!result.ok) {
      composer.setError(
        result.kind === "unsupported"
          ? "Adventure Time isn't available yet — try again in a moment."
          : result.kind === "game_unavailable"
            ? "Adventure Time has no places left to visit."
            : "Couldn't start an adventure — try again.",
      );
      return;
    }
    addConfirmed(result.message);
    renderThreadList();
    goToLatest();
    gameTabs.open("adventure", result.message.seq);
  }

  /** Starts a Cookout round from the start sheet: the server abandons an unfinished one and the anchor
   * message appears at once; the starter lands in the Cookout tab and takes Turn 1 (the other person is
   * OFFERED it, with a dot, by `syncGames`). Throws with the words to show when it could not start, so the
   * sheet stays open with them; a lock closes everything instead. */
  async function addCookout(choices: StartChoices, clientId: string): Promise<void> {
    const session = currentSession;
    if (session === null) return;
    const requestGeneration = contentGeneration;
    // A new start supersedes any earlier lost one: its round, landing later, must not close this sheet.
    lostCookoutStart = null;
    let result: Awaited<ReturnType<typeof createCookout>>;
    const create = (): ReturnType<typeof createCookout> =>
      // Only the twists actually chosen go on the wire: a twist-free start is the core request exactly.
      createCookout(session, {
        clientId,
        sender: identity.getName() ?? "",
        deviceId: identity.getDeviceId(),
        blind: choices.blind,
        // A Classic start sends no `mode`: the request is the core one exactly (09c A.3).
        ...(choices.mode === CLASSIC_MODE_ID ? {} : { mode: choices.mode }),
        ...(choices.style === null ? {} : { style: choices.style }),
        ...(choices.challenge === null ? {} : { challenge: choices.challenge }),
        ...(choices.wildcard ? { wildcard: true } : {}),
        ...(choices.stars ? { stars: true } : {}),
        ...(choices.fridgeSeedId === null ? {} : { fridgeSeedId: choices.fridgeSeedId }),
        ...(choices.encore === null ? {} : { encore: choices.encore }),
      });
    try {
      result = await create();
      // A lost answer (a timeout under load, a dropped connection) does not mean no round: the start is
      // idempotent on `clientId`, so the round the stream already brought is this start's, and a replay is
      // answered with the round the server made rather than a second one. A real refusal is not replayed.
      if (!result.ok && result.kind === "lost" && requestGeneration === contentGeneration) {
        const arrived = ownCookout(clientId);
        result = arrived !== undefined ? { ok: true, message: arrived } : await create();
      }
    } catch (error) {
      if (error instanceof ServerLockedError) hooks.lockNow("unauthorized");
      return;
    }
    if (requestGeneration !== contentGeneration || currentSession === null) return;
    // Still lost: the round may yet arrive on the stream, and then the starter lands in it (`landLostCookout`).
    lostCookoutStart = !result.ok && result.kind === "lost" ? clientId : null;
    if (!result.ok) {
      // A game mode switched off meanwhile (09c §6.1): the cached options listed it, so they are read again.
      const modeGone = result.kind === "game_unavailable" && choices.mode !== CLASSIC_MODE_ID;
      if (modeGone) cookoutOptions = null;
      // The failure's kind rides along: the sheet words a mode encore's refusal itself (09c §2.5).
      throw new CookoutStartError(
        result.kind,
        result.kind === "unsupported"
          ? "Cookout isn't available yet — try again in a moment."
          : modeGone
            ? "That game isn't available right now"
            : result.kind === "game_unavailable"
            ? "Cookout isn't available on this server right now."
            : result.kind === "invalid"
              ? "The kitchen can't start with those twists — change a choice and try again."
              : "Couldn't start a Cookout — try again.",
      );
    }
    addConfirmed(result.message);
    renderThreadList();
    goToLatest();
    gameTabs.open("cookout", result.message.seq);
  }

  /** Opens the start sheet afresh: an earlier start's lost round no longer belongs to it. */
  function openCookoutStart(preset: StartPreset): void {
    lostCookoutStart = null;
    cookoutStart.open(preset, header.offsetHeight);
  }

  /** The Cookout round a start with this `clientId` made, if it has reached this device. */
  function ownCookout(clientId: string): Message | undefined {
    for (const message of confirmedBySeq.values()) {
      if (message.clientId === clientId && parseCookoutSummary(message.cookout) !== null) return message;
    }
    return undefined;
  }

  /** A start whose answer never came: when its round arrives on the stream while the sheet still shows the
   * failure, the sheet closes and the starter lands in the round, exactly as a start that was answered. */
  function landLostCookout(): void {
    if (lostCookoutStart === null) return;
    const arrived = ownCookout(lostCookoutStart);
    if (arrived === undefined) return;
    lostCookoutStart = null;
    if (!cookoutStart.isOpen()) return;
    cookoutStart.close();
    gameTabs.open("cookout", arrived.seq);
  }

  /** The Recipe book's tap: open that round's dish in the Cookout tab, loading its message first. */
  async function openCookoutRecipe(seq: number, conceptId: ConceptId, generation: number): Promise<void> {
    if (await ensureMessageLoaded(seq)) {
      cookoutGame.openRecipe(seq, conceptId, generation);
      return;
    }
    if (currentSession !== null) composer.setError("Couldn't open that recipe — try again.");
  }

  /** Pages older history in until the message `seq` is loaded (a banked trip may be months back),
   * so its card, its chat and its round are all there when its tab opens. */
  async function ensureMessageLoaded(seq: number): Promise<boolean> {
    // Paging older from a detached view can't reach a message in the gap above it.
    if (!confirmedBySeq.has(seq) && detachedView !== null) {
      leaveDetachedView();
      renderThreadList(false);
    }
    const generation = contentGeneration;
    while (!confirmedBySeq.has(seq)) {
      if (currentSession === null || generation !== contentGeneration || !hasMoreHistory) return false;
      const result = await loadOlderPage(SCROLL_TO_ORIGINAL_PAGE_SIZE);
      if (generation !== contentGeneration || currentSession === null || detachedView !== null) return false;
      if (result === "loaded") continue;
      if (result === "blocked") {
        await new Promise<void>((resolve) => win.setTimeout(resolve, SCROLL_TO_ORIGINAL_RETRY_MS));
        continue;
      }
      return false;
    }
    return true;
  }

  /** The Holiday bank's tap: open that trip in the Adventure tab, loading its message first. */
  async function openAdventureTrip(seq: number): Promise<void> {
    if (await ensureMessageLoaded(seq)) {
      gameTabs.open("adventure", seq);
      return;
    }
    if (currentSession !== null) composer.setError("Couldn't open that trip — try again.");
  }

  /**
   * Keeps the game tabs in step with the thread. A round someone ELSE started (or the newest
   * unfinished one at load) is OFFERED as a tab; a closed or vanished round leaves it. With one game
   * at a time a game tab is offered once per NEW round — an older unfinished round of one game must
   * not keep pushing the other game's tab out — and when both games have a new round in the same
   * batch (a first load) the newer anchor is the one offered.
   */
  function syncGames(messages: readonly Message[]): void {
    let newestWyr: Message | undefined;
    let newestAdventure: Message | undefined;
    let newestCookout: Message | undefined;
    for (const m of messages) {
      if (m.wyr !== undefined && m.wyr !== null) newestWyr = m;
      if (m.adventure !== undefined && m.adventure !== null) newestAdventure = m;
      if (parseCookoutSummary(m.cookout) !== null) newestCookout = m;
    }
    const offers: Array<{ readonly key: GameKey; readonly seq: number }> = [];
    if (newestWyr !== undefined && newestWyr.wyr !== undefined && newestWyr.wyr !== null && newestWyr.seq > seenAnchor.wyr) {
      seenAnchor.wyr = newestWyr.seq;
      const active = newestWyr.wyr.state !== "revealed" && newestWyr.wyr.state !== "skipped";
      const current = gameTabs.seqOf("wyr");
      if (newestWyr.seq !== current && (active || (current !== null && newestWyr.seq > current))) {
        offers.push({ key: "wyr", seq: newestWyr.seq });
      }
    }
    if (
      newestAdventure !== undefined &&
      newestAdventure.adventure !== undefined &&
      newestAdventure.adventure !== null &&
      newestAdventure.seq > seenAnchor.adventure
    ) {
      seenAnchor.adventure = newestAdventure.seq;
      const state = newestAdventure.adventure.state;
      const active = state !== "banked" && state !== "rejected" && state !== "abandoned";
      const current = gameTabs.seqOf("adventure");
      if (newestAdventure.seq !== current && (active || (current !== null && newestAdventure.seq > current))) {
        offers.push({ key: "adventure", seq: newestAdventure.seq });
      }
    }
    const cookoutSummary = newestCookout === undefined ? null : parseCookoutSummary(newestCookout.cookout);
    if (newestCookout !== undefined && cookoutSummary !== null && newestCookout.seq > seenAnchor.cookout) {
      seenAnchor.cookout = newestCookout.seq;
      // Still being picked, or the chef still at work: worth a tab with a dot.
      const active =
        cookoutSummary.state === "picking" || (cookoutSummary.state === "finished" && cookoutSummary.concepts === "pending");
      const current = gameTabs.seqOf("cookout");
      if (newestCookout.seq !== current && (active || (current !== null && newestCookout.seq > current))) {
        offers.push({ key: "cookout", seq: newestCookout.seq });
      }
    }
    // A canvas started on another screen (the other person's, or this person's other device) is
    // offered as the Canvas tab (decisions/00206). The canvases already in the chat when it loads
    // are history and are never offered, and a canvas never pushes out a game that is on screen right
    // now: it waits in the chat, where its Open button opens it.
    let newestCanvas = 0;
    for (const m of messages) if (m.canvas === true && m.seq > newestCanvas) newestCanvas = m.seq;
    if (!canvasBaseline) {
      if (historyLoaded) {
        seenAnchor.canvas = Math.max(seenAnchor.canvas, newestCanvas);
        canvasBaseline = true;
      }
    } else if (newestCanvas > seenAnchor.canvas) {
      seenAnchor.canvas = newestCanvas;
      const showing = gameTabs.activeTab();
      if (newestCanvas !== gameTabs.seqOf("canvas") && (showing === "chat" || showing === "canvas")) {
        offers.push({ key: "canvas", seq: newestCanvas });
      }
    }
    const newest = offers.reduce<(typeof offers)[number] | undefined>((a, b) => (a === undefined || b.seq > a.seq ? b : a), undefined);
    if (newest !== undefined) gameTabs.offer(newest.key, newest.seq);
    gameTabs.refresh();
  }

  /** The tag a game-chat message wears in the main chat — the name of the game its anchor
   * message (`wyrRef`) belongs to — or null when it is not a game's chat. The server says which
   * game (`wyrRefKind`, resolved at read time, so it is right even when the anchor is older than
   * the loaded history); an older server does not, and the anchor message itself is asked. */
  function gameLabelFor(anchorSeq: number, rawKind?: unknown): string | null {
    const kind = parseWyrRefKind(rawKind);
    if (kind === "cookout") return "Cookout";
    if (kind === "adventure") return "Adventure";
    if (kind === "wyr") return "WYR";
    const anchor = confirmedBySeq.get(anchorSeq);
    if (anchor === undefined) {
      // The anchor is older than the loaded history (or already gone) and the server did not say:
      // would-you-rather was the only game when this tag began, so keep its answer.
      return "WYR";
    }
    if (anchor.adventure !== undefined && anchor.adventure !== null) return "Adventure";
    if (parseCookoutSummary(anchor.cookout) !== null) return "Cookout";
    if (anchor.wyr !== undefined && anchor.wyr !== null) return "WYR";
    return null;
  }

  /** Redraws one Cookout's main-chat card in place (no bubble rebuild). */
  function patchCookout(seq: number): void {
    const rendered = renderedMessages.get(seq);
    if (rendered === undefined) return;
    const container = rendered.element.querySelector<HTMLElement>(".wx-srv-ck-mcard");
    if (container === null) return;
    cookoutCards.render(container, rendered.message);
    threadScroll.afterContentChange(false);
  }

  /** Redraws one adventure's main-chat card in place (no bubble rebuild). */
  function patchAdventure(seq: number): void {
    const rendered = renderedMessages.get(seq);
    if (rendered === undefined) return;
    const container = rendered.element.querySelector<HTMLElement>(".wx-srv-adv-mcard");
    if (container === null) return;
    adventureCards.render(container, rendered.message);
    threadScroll.afterContentChange(false);
  }

  /** Redraws one round's card in place (no bubble rebuild). */
  function patchWyr(seq: number): void {
    const rendered = renderedMessages.get(seq);
    if (rendered === undefined) return;
    const container = rendered.element.querySelector<HTMLElement>(".wx-srv-wyr-card");
    if (container === null) return;
    wyrCards.render(container, rendered.message);
    threadScroll.afterContentChange(false);
  }

  function renderBubble(message: Message, mine: boolean, embedded = false): HTMLElement {
    const bubble = documentRef.createElement("div");
    bubble.className = `wx-srv-bubble ${mine ? "wx-srv-bubble-mine" : "wx-srv-bubble-theirs"}`;
    bubble.dataset["messageSeq"] = String(message.seq);
    if (message.replyTo !== null) {
      bubble.appendChild(renderReplyQuoteButton(message.replyTo));
    }
    if (!mine) {
      const sender = documentRef.createElement("span");
      sender.className = "wx-srv-bubble-sender";
      sender.textContent = message.sender;
      bubble.appendChild(sender);
      // A muted per-name hue (chat.css) so several other members read apart.
      bubble.style.setProperty("--wx-sender-hue", String(senderHue(message.sender)));
      bubble.classList.add("wx-srv-bubble-hued");
    }
    if (typeof message.wyrRef === "number") {
      // Sent in a game item's chat (a would-you-rather round, ...): a small tag names the game and
      // keeps the context in the thread.
      const label = gameLabelFor(message.wyrRef, message.wyrRefKind);
      if (label !== null) {
        const tag = documentRef.createElement("span");
        // The WYR tag keeps its original class too: styles and e2e select on it.
        tag.className = label === "WYR" ? "wx-srv-bubble-gametag wx-srv-bubble-wyrtag" : "wx-srv-bubble-gametag";
        tag.dataset["game"] = label === "WYR" ? "wyr" : label === "Cookout" ? "cookout" : "adventure";
        tag.textContent = label;
        bubble.appendChild(tag);
      }
    }
    const time = documentRef.createElement("span");
    time.className = "wx-srv-bubble-time";
    time.textContent = formatTime(message.createdAt);

    let hasTranscribableVoice = false;
    if (message.mutual?.answers) {
      const result = makeSlip(documentRef, true);
      paintPair(result, message.mutual, !embedded && message.seq === animateMutual);
      bubble.classList.add("wx-srv-bubble-mutual");
      bubble.appendChild(result);
    } else if (message.wyr !== undefined && message.wyr !== null) {
      bubble.classList.add("wx-srv-bubble-wyr");
      bubble.appendChild(wyrCards.create(message));
    } else if (message.adventure !== undefined && message.adventure !== null) {
      bubble.classList.add("wx-srv-bubble-adv");
      bubble.appendChild(adventureCards.create(message));
    } else if (parseCookoutSummary(message.cookout) !== null) {
      bubble.classList.add("wx-srv-bubble-ck");
      bubble.appendChild(cookoutCards.create(message));
    } else if (message.canvas === true) {
      bubble.classList.add("wx-srv-bubble-canvas");
      // The chat keeps the canvas as the record of when it was started, drawing and all; it is drawn
      // on in the Canvas tab, which Open brings up (decisions/00206). The drawing is placed by the
      // surface, so this row above it never moves it.
      const head = documentRef.createElement("div");
      head.className = "wx-srv-canvas-bubble-head";
      const open = documentRef.createElement("button");
      open.type = "button";
      open.className = "wx-srv-canvas-open";
      open.textContent = "Open";
      open.setAttribute("aria-label", "Open this canvas");
      open.setAttribute("data-srv-gesture-boundary", "");
      const seq = message.seq;
      open.addEventListener("click", () => gameTabs.open("canvas", seq));
      head.appendChild(open);
      const surface = documentRef.createElement("div");
      surface.className = "wx-srv-canvas-surface";
      surface.setAttribute("role", "img");
      surface.setAttribute("aria-label", "Canvas");
      bubble.append(head, surface);
    } else if (message.viewOnce) {
      const isVideo = message.attachments[0]?.kind === "video";
      const kindLabel = isVideo ? "video" : "photo";
      const durationS = message.viewOnce.durationS;
      const durationPart = durationS !== null ? ` · ${durationS} s` : "";

      if (mine) {
        const card = documentRef.createElement("div");
        card.className = "wx-srv-view-once-sender-card";
        card.textContent = `View-once ${kindLabel}${durationPart} · Not opened yet`;
        bubble.appendChild(card);
      } else {
        const card = documentRef.createElement("div");
        card.className = "wx-srv-view-once-recipient-card";

        const header = documentRef.createElement("div");
        header.className = "wx-srv-view-once-card-header";

        const icon = documentRef.createElement("span");
        icon.className = "wx-srv-view-once-card-icon";
        icon.textContent = isVideo ? "🎞" : "📷";

        const title = documentRef.createElement("span");
        title.className = "wx-srv-view-once-card-title";
        title.textContent = isVideo ? "Video" : "Photo";

        const sub = documentRef.createElement("span");
        sub.className = "wx-srv-view-once-card-sub";
        sub.textContent = durationS !== null ? `View once · ${durationS} s` : "View once";

        header.append(icon, title, sub);

        if (message.viewOnce.tease) {
          const badge = documentRef.createElement("span");
          badge.className = "wx-srv-view-once-tease-badge";
          badge.textContent = "Tease";
          header.appendChild(badge);
        }

        const tapButton = documentRef.createElement("button");
        tapButton.type = "button";
        tapButton.className = "wx-srv-view-once-tap-btn";
        tapButton.setAttribute("data-srv-gesture-boundary", "");
        tapButton.textContent = "Tap to view";
        tapButton.addEventListener("click", () => {
          if (activeViewOnceViewer !== null) {
            activeViewOnceViewer.close();
          }
          activeViewOnceViewer = mountViewOnceViewer({
            session: () => currentSession,
            seq: message.seq,
            hooks,
            identity,
            win,
            document: documentRef,
            onClose: () => {
              activeViewOnceViewer = null;
            },
          });
          documentRef.body.appendChild(activeViewOnceViewer.element);
        });

        const warning = documentRef.createElement("div");
        warning.className = "wx-srv-view-once-card-warning";
        warning.textContent = "Opening it uses it up.";

        card.append(header, tapButton, warning);
        bubble.appendChild(card);
      }
    } else {
      const giftButton = embedded ? null : gift.button(message);
      if (giftButton) {
        bubble.appendChild(giftButton);
      } else if (message.text !== null && message.text !== "") {
        const textEl = documentRef.createElement("div");
        textEl.className = messageTextClass(message.text, message.attachments.length === 0);
        renderServerMarkdownInto(textEl, message.text, documentRef, true);
        bubble.appendChild(textEl);
      }

      hasTranscribableVoice = transcription !== undefined && message.attachments.some((a) => isTranscribableVoice(a));
      const attachmentsEl = renderAttachmentsFor(message, hasTranscribableVoice ? time : undefined);
      if (attachmentsEl !== null) bubble.appendChild(attachmentsEl);
    }

    const reactionsEl = documentRef.createElement("div");
    reactionsEl.className = "wx-srv-reactions";
    fillReactions(reactionsEl, message);
    bubble.appendChild(reactionsEl);

    if (!hasTranscribableVoice) {
      bubble.appendChild(time);
    }
    // The unheard-notes view shows copies of bubbles; only the thread's own one owns the menu.
    if (embedded) return bubble;
    messageActionControllers.set(
      message.seq,
      mountMessageActions({
        message,
        bubble,
        win,
        document: documentRef,
        onDelete: deleteForEveryone,
        onReact: (target, emoji) => void toggleReaction(target.seq, emoji),
        isReacted: reactedByMe,
        onReply: startReply,
        selectedQuote: (target) => quoteSelect.quoteIn(target.seq),
        onSelectText: (target) => quoteSelect.begin(target),
        holdScroll: () => threadScroll.hold(),
      }),
    );
    return bubble;
  }

  /** One emoji on its own is drawn large and two or three medium; in or beside anything else
   * (words, a photo) an emoji stays the size of the text. */
  function messageTextClass(text: string, alone: boolean): string {
    const count = alone ? emojiOnlyCount(text) : 0;
    if (count === 0) return "wx-srv-bubble-text";
    return `wx-srv-bubble-text ${count === 1 ? "wx-srv-emoji-one" : "wx-srv-emoji-few"}`;
  }

  function renderEchoBubble(echo: PendingEcho): HTMLElement {
    const bubble = documentRef.createElement("div");
    bubble.className = "wx-srv-bubble wx-srv-bubble-mine wx-srv-echo";
    if (echo.replyTo !== null) {
      const quote = documentRef.createElement("div");
      quote.className = "wx-srv-quote";
      quote.appendChild(
        renderReplyQuoteContent(echo.replyTo, { isMine: identity.isMine, document: documentRef }),
      );
      bubble.appendChild(quote);
    }
    if (echo.text !== null && echo.text !== "") {
      const textEl = documentRef.createElement("div");
      textEl.className = messageTextClass(echo.text, !echo.hasAttachments);
      renderServerMarkdownInto(textEl, echo.text, documentRef);
      bubble.appendChild(textEl);
    }
    const time = documentRef.createElement("span");
    time.className = "wx-srv-bubble-time";
    time.textContent = "sending…";
    bubble.appendChild(time);
    return bubble;
  }

  /** Shows the day at the top of the chat in the strip, unless that is today, or that day's own
   * separator is right there saying the same thing. The separators are in day order, so the one in
   * charge is found by bisecting rather than by measuring every day in a long chat. */
  function syncDayStrip(): void {
    const top = thread.getBoundingClientRect().top;
    const stripBottom = top + DAY_STRIP_BAND_PX;
    let low = 0;
    let high = daysInOrder.length - 1;
    let current: number | null = null;
    while (low <= high) {
      const middle = (low + high) >> 1;
      const day = daysInOrder[middle];
      const separator = day === undefined ? undefined : daySeparators.get(day);
      if (day === undefined || separator === undefined) break;
      if (separator.getBoundingClientRect().top <= stripBottom) {
        current = day;
        low = middle + 1;
      } else {
        high = middle - 1;
      }
    }
    const label = current === null ? "Today" : formatDaySeparator(current / 1000, new Date());
    const ownSeparator = current === null ? undefined : daySeparators.get(current);
    const separatorShowing = ownSeparator !== undefined && ownSeparator.getBoundingClientRect().bottom > top;
    if (label === "Today" || separatorShowing) {
      dayStrip.hidden = true;
      return;
    }
    dayStripLabel.textContent = label;
    dayStrip.hidden = false;
  }

  function renderThreadList(revealPillIfNotStuck = false): void {
    const nowMs = now();
    pendingEchoes = pendingEchoes.filter((e) => nowMs - e.sentAt < ECHO_EXPIRY_MS);
    const allMessages = Array.from(confirmedBySeq.values()).sort((a, b) => a.seq - b.seq);
    const view = detachedView;
    const messages = allMessages.filter((message) =>
      message.mutual?.answers !== null && (view === null || message.seq <= view.high));
    const visibleEchoes =
      view === null ? pendingEchoes.filter((echo) => !confirmedClientIds.has(echo.clientId)) : [];
    const desiredNodes: HTMLElement[] = [];
    const activeDays = new Set<number>();
    const nowDate = new Date();

    for (const message of messages) {
      const day = startOfLocalDay(message.createdAt);
      if (!activeDays.has(day)) {
        activeDays.add(day);
        let separator = daySeparators.get(day);
        if (separator === undefined) {
          separator = documentRef.createElement("div");
          separator.className = "wx-srv-day-separator";
          separator.appendChild(documentRef.createElement("span"));
          daySeparators.set(day, separator);
        }
        const label = separator.querySelector("span");
        if (label !== null) label.textContent = formatDaySeparator(message.createdAt, nowDate);
        desiredNodes.push(separator);
      }

      let rendered = renderedMessages.get(message.seq);
      if (
        rendered !== undefined &&
        rendered.message !== message &&
        differOnlyInLiveOrTranscript(rendered.message, message)
      ) {
        // Only a transcript (or a live note's status / pause state) changed: patch it in place.
        // Rebuilding the bubble would dispose the `<audio>` and cut off a voice note that is
        // playing right now, or the live stream someone is listening to.
        patchTranscriptBlocks(rendered.element, message.attachments);
        patchLiveVoiceBlocks(rendered.element, message.attachments);
        rendered = { message, element: rendered.element };
        renderedMessages.set(message.seq, rendered);
      }
      if (
        rendered !== undefined &&
        rendered.message !== message &&
        (sameExceptReactions(rendered.message, message) ||
          patchVoiceInPlace(rendered.element, rendered.message, message))
      ) {
        // Reactions and/or the reply quote changed: keep the bubble node, its media and any open menu.
        rendered = { message, element: rendered.element };
        renderedMessages.set(message.seq, rendered);
        messageActionControllers.get(message.seq)?.update(message);
        patchReactions(message.seq);
        patchQuote(message.seq);
        if (message.wyr !== undefined && message.wyr !== null) patchWyr(message.seq);
        if (message.adventure !== undefined && message.adventure !== null) patchAdventure(message.seq);
        if (parseCookoutSummary(message.cookout) !== null) patchCookout(message.seq);
      }
      if (rendered !== undefined && rendered.message !== message) {
        teardownMessageActions(message.seq);
        disposeAttachmentMedia(rendered.element);
        rendered.element.remove();
        rendered = undefined;
      }
      if (rendered === undefined) {
        rendered = { message, element: renderBubble(message, identity.isMine(message.sender)) };
        renderedMessages.set(message.seq, rendered);
      }
      desiredNodes.push(rendered.element);
    }

    daysInOrder = Array.from(activeDays);
    const visibleSeqs = new Set(messages.map((message) => message.seq));
    for (const [seq, rendered] of renderedMessages) {
      if (!visibleSeqs.has(seq)) {
        teardownMessageActions(seq);
        disposeAttachmentMedia(rendered.element);
        rendered.element.remove();
        renderedMessages.delete(seq);
      }
    }
    for (const [day, separator] of daySeparators) {
      if (!activeDays.has(day)) {
        separator.remove();
        daySeparators.delete(day);
      }
    }

    const visibleEchoIds = new Set<string>();
    for (const echo of visibleEchoes) {
      visibleEchoIds.add(echo.clientId);
      let rendered = renderedEchoes.get(echo.clientId);
      if (rendered === undefined || rendered.echo !== echo) {
        rendered?.element.remove();
        rendered = { echo, element: renderEchoBubble(echo) };
        renderedEchoes.set(echo.clientId, rendered);
      }
      desiredNodes.push(rendered.element);
    }
    for (const [clientId, rendered] of renderedEchoes) {
      if (!visibleEchoIds.has(clientId)) {
        rendered.element.remove();
        renderedEchoes.delete(clientId);
      }
    }

    if (messages.length === 0 && visibleEchoes.length === 0) {
      if (emptyState === null) {
        emptyState = documentRef.createElement("p");
        emptyState.className = "wx-srv-thread-empty";
        emptyState.textContent = "No messages yet — say hello below.";
      }
      desiredNodes.push(emptyState);
    } else if (emptyState !== null) {
      emptyState.remove();
      emptyState = null;
    }

    // Reuse unchanged message nodes so ordinary incoming messages do not
    // pause/reset media already playing elsewhere in the thread.
    let current = messageList.firstChild;
    for (const node of desiredNodes) {
      if (node === current) {
        current = current.nextSibling;
      } else {
        messageList.insertBefore(node, current);
      }
    }
    while (current !== null) {
      const next = current.nextSibling;
      messageList.removeChild(current);
      current = next;
    }
    // Drawings follow their anchors (positions re-read from the new layout before the scroll
    // decision below, which must see a drawing that extends past the last bubble), fetch
    // what a message's `drawings` summary says is new, and drop those of vanished messages.
    // Every held message: being off screen for now is not being deleted, which is what a missing
    // anchor means to the drawing layer, and it would throw away strokes still being sent.
    drawingLayer.syncMessages(allMessages);
    canvasPane.sync();
    wyrModel.observe(allMessages);
    adventureModel.observe(allMessages);
    cookoutModel.observe(allMessages);
    askCookoutModes(messages);
    // The old stretch is history, never a new game to offer. Paging older could already bring one
    // in, but a single tap on a search result shouldn't retire the game on screen.
    syncGames(view === null ? allMessages : allMessages.filter((message) => message.seq > view.high));
    landLostCookout();
    gameFloat.reconcile((seq) => confirmedBySeq.has(seq));
    // The end of a detached view is not the end of the chat: nothing may pull the reader along it.
    if (view !== null) threadScroll.unstick();
    threadScroll.afterContentChange(revealPillIfNotStuck);
    syncDetachedChrome();
    updateUnheard();
    syncDayStrip();
  }

  async function deleteForEveryone(message: Message): Promise<void> {
    const session = currentSession;
    if (session === null) return;
    const requestGeneration = contentGeneration;
    contentRevision += 1;
    deletedSeqs.add(message.seq);
    inFlightDeletes.add(message.seq);
    confirmedBySeq.delete(message.seq);
    gift.close(message.seq);
    links.messageDeleted(message.seq);
    search.messageDeleted(message.seq);
    // spec 07 §6: its drawings go with it at once, in place (a failed delete restores the
    // message, and its summary brings them back).
    drawingLayer.messageDeleted(message.seq);
    canvasPane.messageDeleted(message.seq);
    const bubble = messageList.querySelector<HTMLElement>(
      `[data-message-seq="${message.seq}"]`,
    );
    if (bubble === null) {
      renderThreadList(false);
    } else {
      bubble.classList.add("wx-srv-bubble-deleting");
      messageActionControllers.get(message.seq)?.close();
      deleteFadeTimers.set(
        message.seq,
        win.setTimeout(() => {
          deleteFadeTimers.delete(message.seq);
          if (!confirmedBySeq.has(message.seq)) renderThreadList(false);
        }, DELETE_FADE_MS),
      );
    }
    try {
      await deleteMessage(session, message.seq);
    } catch (error) {
      const deleteArrived = deleteEventsDuringRequest.has(message.seq);
      if (!deleteArrived && requestGeneration === contentGeneration) {
        deletedSeqs.delete(message.seq);
        const fadeTimer = deleteFadeTimers.get(message.seq);
        if (fadeTimer !== undefined) win.clearTimeout(fadeTimer);
        deleteFadeTimers.delete(message.seq);
        if (belongsInHeldRange(message.seq)) addConfirmed(message);
        search.messageChanged(message);
        renderThreadList(false);
        const restored = messageList.querySelector<HTMLElement>(
          `[data-message-seq="${message.seq}"]`,
        );
        if (restored !== null) {
          const errorLine = documentRef.createElement("span");
          errorLine.className = "wx-srv-message-delete-error";
          errorLine.textContent = error instanceof ServerErasureOutcomeUnknownError
            ? "Couldn't confirm the delete — try again"
            : "Couldn't delete message. Try again.";
          restored.appendChild(errorLine);
        }
      }
      if (error instanceof ServerLockedError) hooks.lockNow("unauthorized");
    } finally {
      inFlightDeletes.delete(message.seq);
      deleteEventsDuringRequest.delete(message.seq);
    }
  }

  function clearAfterWipe(): void {
    mutual.reset();
    gift.close();
    goodnight.stop();
    if (activeViewOnceViewer !== null) {
      activeViewOnceViewer.close();
      activeViewOnceViewer = null;
    }
    // spec 07 §5/§6: a wipe ends any drawing session and takes every drawing with it.
    drawingLayer.wiped();
    canvasPane.wiped();
    wyrModel.reset();
    adventureModel.reset();
    cookoutModel.reset();
    resetGames();
    holidayBank.close();
    recipeBook.close();
    cookoutStart.close();
    cookoutOptions = null;
    cookoutModeOptions = null;
    cookoutModesAsked = false;
    lostCookoutStart = null;
    partnerName = null;
    partnerSeq = 0;
    contentGeneration += 1;
    contentRevision += 1;
    scrollToOriginalGeneration += 1; // §(4): a wipe aborts any in-flight scroll-to-original
    for (const timer of deleteFadeTimers.values()) win.clearTimeout(timer);
    deleteFadeTimers.clear();
    for (const timer of reactionErrorTimers.values()) win.clearTimeout(timer);
    reactionErrorTimers.clear();
    reactionErrors.clear();
    confirmedBySeq.clear();
    detachedView = null;
    links.close();
    search.reset();
    wyrTopics.close();
    deletedSeqs.clear();
    confirmedClientIds.clear();
    pendingEchoes = [];
    pendingClientId = null;
    pendingVoCompanionClientId = null;
    pendingVoMessageClientId = null;
    hasMoreHistory = false;
    // §(4): a wipe cancels the pending reply, same as ✕, a send, or the
    // target's own deletion.
    setPendingReply(null);
    renderThreadList(false);
  }

  async function getAllHistory(session: ServerSession): Promise<readonly Message[]> {
    const messages: Message[] = [];
    let before: number | undefined;
    while (true) {
      const page = await getHistory(
        session,
        before === undefined ? { limit: HISTORY_PAGE_SIZE } : { before, limit: HISTORY_PAGE_SIZE },
      );
      if (session === currentSession) voiceInbox.include(page);
      messages.push(...page.messages);
      if (!page.hasMore || page.messages.length === 0) return messages;
      const nextBefore = Math.min(...page.messages.map((message) => message.seq));
      if (nextBefore === before) return messages;
      before = nextBefore;
    }
  }

  /** The one unconfirmed-wipe reconciliation that may be running (F16). `end` settles it
   * from outside: the stream's `wiped` event proves it committed; a lock or teardown
   * abandons it. */
  interface WipeReconcile {
    end(reason: "committed" | "abandoned"): void;
  }
  let pendingWipeReconcile: WipeReconcile | null = null;

  function endWipeReconcile(reason: "committed" | "abandoned"): void {
    pendingWipeReconcile?.end(reason);
  }

  /** A wipe whose request timed out or dropped may or may not have committed, and a wipe
   * is never re-POSTed (it would delete anything sent since). So the thread reconciles
   * against the server's history instead — and keeps doing so, with backoff, until it gets
   * a definite answer: history with nothing at or before the wipe boundary means it
   * committed, history that still holds older messages means it did not, and the stream's
   * `wiped` event settles it either way. It gives up only when the chat locks or is torn
   * down. Resolves `true` (committed; the caller polls the erasure) or rejects with
   * `ServerWipeNotCommittedError` / `ServerLockedError` / `ServerWipeAbandonedError`,
   * which is what lets the settings sheet leave its "checking" state for good. */
  function reconcileUnknownWipe(
    session: ServerSession,
    wipeBoundarySeq: number,
    boundaryKnown: boolean,
  ): Promise<boolean> {
    endWipeReconcile("abandoned");
    return new Promise<boolean>((resolve, reject) => {
      let finished = false;
      let attempts = 0;
      let timer: number | null = null;

      const finish = (settle: () => void): void => {
        if (finished) return;
        finished = true;
        if (timer !== null) win.clearTimeout(timer);
        timer = null;
        if (pendingWipeReconcile === handle) pendingWipeReconcile = null;
        settle();
      };
      const handle: WipeReconcile = {
        end: (reason) =>
          finish(reason === "committed" ? () => resolve(true) : () => reject(new ServerWipeAbandonedError())),
      };
      pendingWipeReconcile = handle;

      const attempt = async (): Promise<void> => {
        timer = null;
        if (finished) return;
        let history: readonly Message[];
        try {
          history = await getAllHistory(session);
        } catch (error) {
          if (finished) return;
          if (error instanceof ServerLockedError) {
            finish(() => reject(error));
            return;
          }
          const delayMs = Math.min(WIPE_RECONCILE_BASE_DELAY_MS * 2 ** attempts, WIPE_RECONCILE_MAX_DELAY_MS);
          attempts += 1;
          timer = win.setTimeout(() => void attempt(), delayMs);
          return;
        }
        if (finished) return;

        // The boundary is the newest message seq the client KNEW about. If the history never
        // loaded, that is 0 and "nothing at or before it" is vacuously true, so a wipe that
        // never committed would be reported as deleted while messages remain. With an
        // unknown boundary the only safe proof of a commit is an EMPTY history (L3).
        const notCommitted = boundaryKnown
          ? history.some((message) => message.seq <= wipeBoundarySeq)
          : history.length > 0;
        if (notCommitted) {
          for (const message of history) addConfirmed(message);
          hasMoreHistory = false;
          renderThreadList(false);
          finish(() => reject(new ServerWipeNotCommittedError()));
          return;
        }

        const messagesArrivingDuringReconciliation = Array.from(confirmedBySeq.values())
          .filter((message) => message.seq > wipeBoundarySeq);
        clearAfterWipe();
        for (const message of messagesArrivingDuringReconciliation) addConfirmed(message);
        for (const message of history) addConfirmed(message);
        historyLoaded = true;
        hasMoreHistory = false;
        renderThreadList(false);
        finish(() => resolve(true));
      };
      void attempt();
    });
  }

  async function wipe(onOutcomeUnknown?: () => void): Promise<boolean> {
    const session = currentSession;
    if (session === null) throw new Error("The server chat is locked.");
    const requestGeneration = contentGeneration;
    const wipeBoundarySeq = latestKnownMessageSeq;
    const boundaryKnown = historyLoaded;
    let erasurePending: boolean;
    try {
      erasurePending = await wipeChat(session);
    } catch (error) {
      if (error instanceof ServerErasureOutcomeUnknownError) {
        onOutcomeUnknown?.();
        return reconcileUnknownWipe(session, wipeBoundarySeq, boundaryKnown);
      }
      throw error;
    }
    const reconcileWithoutClearing = requestGeneration !== contentGeneration;
    if (!reconcileWithoutClearing) clearAfterWipe();
    const refreshGeneration = contentGeneration;
    const refreshRevision = contentRevision;
    // Reconciliation is deliberately detached from this promise: a pending
    // scrub must reach the settings sheet immediately so it can show 202 status
    // and poll /usage without waiting on another history request.
    void getHistory(session, { limit: HISTORY_PAGE_SIZE })
      .then((page) => {
        if (
          currentSession !== session
          || refreshGeneration !== contentGeneration
          || refreshRevision !== contentRevision
        ) return;
        if (reconcileWithoutClearing) clearAfterWipe();
        voiceInbox.include(page);
        for (const message of page.messages) addConfirmed(message);
        hasMoreHistory = page.hasMore;
        renderThreadList(false);
      })
      .catch((error: unknown) => {
        if (error instanceof ServerLockedError) hooks.lockNow("unauthorized");
      });
    return erasurePending;
  }

  // -- History paging --------------------------------------------------------

  let observer: IntersectionObserver | null = null;

  function oldestLoadedSeq(): number | null {
    let oldest: number | null = null;
    for (const seq of confirmedBySeq.keys()) {
      if (oldest === null || seq < oldest) oldest = seq;
    }
    return oldest;
  }

  // A page from before a renewal may omit a read already covered by the new
  // stream cursor. Finish the snapshot first, then reissue any crossed page.
  async function getPagedHistory(
    options: Parameters<typeof getHistory>[1],
    wanted: () => boolean,
  ): Promise<HistoryPage | null> {
    const visit = detachEpoch;
    while (visit === detachEpoch && currentSession !== null && wanted()) {
      if (historyRefresh !== null) {
        await historyRefresh;
        continue;
      }
      const epoch = refreshEpoch;
      try {
        const page = await getHistory(currentSession, options);
        if (epoch === refreshEpoch) return visit === detachEpoch && wanted() ? page : null;
      } catch (error) {
        // The superseded token may have expired before the old page arrived.
        // Only retry on an actual renewal, never loop on a current failure.
        if (epoch === refreshEpoch) throw error;
      }
    }
    return null;
  }

  /** `"blocked"` — a DIFFERENT load (ordinary scroll paging, or a sibling `ensureMessageLoaded`
   * run) is already in flight — is distinct from `"exhausted"` (`hasMoreHistory` is false) so a
   * caller racing another load can tell them apart: worth retrying vs. genuinely nothing more to
   * page. `limit` defaults to the ordinary scroll-driven page size; `ensureMessageLoaded` passes
   * its own larger one. */
  async function loadOlderPage(
    limit: number = HISTORY_PAGE_SIZE,
  ): Promise<"loaded" | "blocked" | "exhausted" | "error"> {
    if (currentSession === null) return "error";
    if (historyLoading) return "blocked";
    if (!hasMoreHistory) return "exhausted";
    const requestGeneration = contentGeneration;
    const requestView = detachedView;
    const before = oldestLoadedSeq();
    historyLoading = true;
    try {
      // Nothing held but more to come: the newest messages were left out of a view and gone since.
      // A page for a view since left would land beside the newest messages, hiding the gap for good.
      const page = await getPagedHistory(
        before === null ? { limit } : { before, limit },
        () => requestGeneration === contentGeneration && detachedView === requestView,
      );
      if (!page) return "error";
      const wasStuck = threadScroll.stuck && detachedView === null;
      const prevScrollHeight = thread.scrollHeight;
      const prevScrollTop = thread.scrollTop;
      voiceInbox.include(page);
      for (const message of page.messages) addConfirmed(message);
      hasMoreHistory = page.hasMore;
      renderThreadList(false);
      if (!wasStuck) {
        // Prepending older content must never visually jump the viewport —
        // restore the same distance from the (now-taller) top.
        thread.scrollTop = prevScrollTop + (thread.scrollHeight - prevScrollHeight);
      }
      return "loaded";
    } catch {
      // Best-effort — the sentinel simply becomes visible again on the next
      // scroll-near-top and retries.
      return "error";
    } finally {
      historyLoading = false;
    }
  }

  /** §(2)'s client mechanism for erasure, and §(4)'s "not found" fallback for
   * a scroll-to-original that never finds its target: remove the quote
   * element IN PLACE from every loaded bubble and pending echo that quotes
   * `seq`, and cancel the composer's pending reply if it targets `seq`.
   * Never re-renders a whole bubble — the same voice/video cut-off trap as
   * reactions. */
  function removeQuotesTargeting(seq: number): void {
    // The held copies as well as the bubbles: a detached view tears bubbles down and rebuilds them
    // from these, which must not bring the deleted words back.
    for (const [heldSeq, held] of confirmedBySeq) {
      if (held.replyTo?.seq === seq) confirmedBySeq.set(heldSeq, { ...held, replyTo: null });
    }
    for (const rendered of renderedMessages.values()) {
      if (rendered.message.replyTo?.seq === seq) {
        rendered.element.querySelector(".wx-srv-quote")?.remove();
      }
    }
    for (const rendered of renderedEchoes.values()) {
      if (rendered.echo.replyTo?.seq === seq) {
        rendered.element.querySelector(".wx-srv-quote")?.remove();
      }
    }
    pendingEchoes = pendingEchoes.map((echo) => {
      if (echo.replyTo?.seq !== seq) return echo;
      const cleared = { ...echo, replyTo: null };
      const shown = renderedEchoes.get(echo.clientId);
      if (shown !== undefined) renderedEchoes.set(echo.clientId, { echo: cleared, element: shown.element });
      return cleared;
    });
    if (pendingReply?.seq === seq) setPendingReply(null);
  }

  /** §(4), decisions/00208: tapping a quote scrolls to the original, shown in its own neighbourhood
   * if it isn't on screen (the quote shows busy meanwhile). The server saying it is gone means it was
   * deleted meanwhile: remove the quote. Aborts on a lock, a wipe, or another tap — all three bump
   * `scrollToOriginalGeneration`. */
  async function scrollToOriginal(seq: number, button: HTMLButtonElement): Promise<void> {
    scrollToOriginalGeneration += 1;
    const generation = scrollToOriginalGeneration;
    const wasOnScreen = renderedMessages.has(seq);
    button.classList.add("wx-srv-quote-busy");
    button.setAttribute("aria-busy", "true");
    try {
      // Any original not on screen is shown in its own neighbourhood, one request however old it is
      // (decisions/00208). Only the server saying it is gone removes the quote; a network or auth
      // failure leaves it alone, since the original may well still exist (audit F6).
      // A quote tapped in a game's pop-up: go to the original visibly, not behind the game.
      if (gameTabs.activeTab() !== "chat") gameTabs.showTab("chat");
      if (!renderedMessages.has(seq)) {
        revealToken += 1;
        const outcome = await showMessage(seq, () => generation === scrollToOriginalGeneration);
        if (generation !== scrollToOriginalGeneration) return;
        if (outcome === "gone") removeQuotesTargeting(seq);
        if (outcome !== "shown") return;
      }
      const rendered = renderedMessages.get(seq);
      if (rendered !== undefined) revealMessage(rendered.element, !wasOnScreen);
    } finally {
      button.classList.remove("wx-srv-quote-busy");
      button.removeAttribute("aria-busy");
    }
  }

  /** Leaves the stretch of old history on screen (`detachedView`), forgetting it: the loaded
   * messages are contiguous again, with older ones still to page in. The caller renders. */
  function leaveDetachedView(): void {
    if (detachedView === null) return;
    const { mainFloor } = detachedView;
    for (const seq of Array.from(confirmedBySeq.keys())) {
      if (seq < mainFloor) confirmedBySeq.delete(seq);
    }
    detachedView = null;
    hasMoreHistory = true;
    contentRevision += 1;
  }

  /** Whether a message not held could be taken in without leaving a hole in what is held. */
  function belongsInHeldRange(seq: number): boolean {
    const oldest = oldestLoadedSeq();
    if (oldest === null) return true;
    if (seq < oldest) return false;
    return detachedView === null || seq <= detachedView.high || seq >= detachedView.mainFloor;
  }

  /** The newest messages, from wherever the reader is. From a game's tab the thread isn't showing,
   * and a game opened from the old stretch needs that stretch: the view is left from the chat. */
  function goToLatest(): void {
    if (detachedView !== null) {
      if (gameTabs.activeTab() !== "chat") return;
      revealToken += 1;
      scrollToOriginalGeneration += 1;
      leaveDetachedView();
      renderThreadList(false);
      // Everything newer has been deleted since: the page that fills the chat again.
      if (confirmedBySeq.size === 0) void loadOlderPage();
    }
    threadScroll.scrollToBottom();
  }

  /** The pill and the lower sentinel follow the view: a detached view always offers the way back. */
  function syncDetachedChrome(): void {
    const detached = detachedView !== null;
    newerSentinel.hidden = !detached;
    if (detached) {
      jumpPill.textContent = "\u2193 Latest messages";
      jumpPill.hidden = false;
    } else if (jumpPillDetached) {
      jumpPill.textContent = "\u2193 New messages";
      jumpPill.hidden = true;
    }
    jumpPillDetached = detached;
  }

  /** Scrolled to the end of a detached view: the next newer page. Meeting the newest messages
   * joins the two, and the chat is simply the chat again. */
  async function loadNewerPage(): Promise<void> {
    const view = detachedView;
    const session = currentSession;
    if (view === null || session === null || historyLoading) return;
    const requestGeneration = contentGeneration;
    historyLoading = true;
    try {
      const page = await getHistory(session, { after: view.high, limit: HISTORY_PAGE_SIZE });
      if (requestGeneration !== contentGeneration || detachedView !== view) return;
      voiceInbox.include(page);
      for (const message of page.messages) addConfirmed(message);
      const newest = page.messages[page.messages.length - 1]?.seq ?? view.high;
      if (page.hasNewer !== true || newest >= view.mainFloor) detachedView = null;
      else view.high = newest;
      // The reader is at the end of what was on screen, so reads as stuck to the bottom. Joining
      // must not carry them to the very end, past everything just loaded.
      threadScroll.unstick();
      renderThreadList(false);
    } catch {
      // Best-effort, like paging older: the sentinel fires again on the next scroll to the end.
    } finally {
      historyLoading = false;
    }
  }

  /** Makes sure `seq` is on screen. One not on screen is shown in its own neighbourhood, one request
   * however old it is, rather than building every message between here and there: at this chat's
   * size that was over 565,000 page elements and took 5 seconds on a fast desktop, far longer on a
   * phone (decisions/00208). `stillWanted` going false stops it changing anything. */
  async function showMessage(seq: number, stillWanted: () => boolean): Promise<RevealOutcome> {
    const generation = contentGeneration;
    const wanted = (): boolean => stillWanted() && generation === contentGeneration && currentSession !== null;
    if (renderedMessages.has(seq)) return "shown";
    if (confirmedBySeq.has(seq)) {
      leaveDetachedView();
      renderThreadList(false);
      return renderedMessages.has(seq) ? "shown" : "gone";
    }
    if (deletedSeqs.has(seq)) return "gone";
    while (historyLoading) {
      await new Promise<void>((resolve) => win.setTimeout(resolve, SCROLL_TO_ORIGINAL_RETRY_MS));
      if (!wanted()) return "cancelled";
    }
    historyLoading = true;
    try {
      const page = await getPagedHistory({ around: seq, limit: JUMP_PAGE_SIZE }, wanted);
      if (!page) return "cancelled";
      // Deleted while the request was out: before anything changes, or the page would land beside
      // the newest messages and hide the gap.
      if (deletedSeqs.has(seq) || !page.messages.some((message) => message.seq === seq)) return "gone";
      const mainFloor = detachedView?.mainFloor ?? oldestLoadedSeq() ?? Number.POSITIVE_INFINITY;
      leaveDetachedView();
      voiceInbox.include(page);
      for (const message of page.messages) addConfirmed(message);
      const newest = page.messages[page.messages.length - 1]?.seq ?? seq;
      detachedView = page.hasNewer === true && newest < mainFloor ? { high: newest, mainFloor } : null;
      hasMoreHistory = page.hasMore;
      renderThreadList(false);
    } catch {
      return wanted() ? "failed" : "cancelled";
    } finally {
      historyLoading = false;
    }
    return renderedMessages.has(seq) ? "shown" : "gone";
  }

  /** Goes to a search result. The newest request wins; anything that closes the search, leaves the
   * view or locks the chat cancels it. */
  async function revealSearchResult(seq: number, matched: readonly string[]): Promise<RevealOutcome> {
    scrollToOriginalGeneration += 1;
    revealToken += 1;
    const token = revealToken;
    // During a live call the menu is reachable from a game's tab, where the thread isn't showing.
    if (gameTabs.activeTab() !== "chat") gameTabs.showTab("chat");
    const wasOnScreen = renderedMessages.has(seq);
    const outcome = await showMessage(seq, () => token === revealToken);
    if (outcome !== "shown") return outcome;
    const rendered = renderedMessages.get(seq);
    if (rendered === undefined) return "gone";
    revealMessage(rendered.element, !wasOnScreen);
    applySearchMarks(win, rendered.element, matched);
    return "shown";
  }

  /** Scrolls a bubble to the middle of the thread and highlights it for a moment (§(4)): a quote's
   * original, an unheard voice note gone to from its list, or a search result. A long way off it
   * goes straight there: a smooth scroll past months of chat is only slow, and janky. */
  function revealMessage(targetElement: HTMLElement, instant = false): void {
    const threadBox = thread.getBoundingClientRect();
    const farAway =
      Math.abs(targetElement.getBoundingClientRect().top - threadBox.top) > REVEAL_SMOOTH_MAX_SCREENS * threadBox.height;
    const prefersReducedMotion =
      instant || farAway || (win.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ?? false);
    // Hold the thread while the jump scrolls: until it ends, the thread still reads as stuck to the
    // bottom, and a message arriving meanwhile snapped it straight back there, undoing the jump
    // (measured: 3 of 10 runs of the unheard-notes e2e). The scroll's own events then leave it
    // un-stuck where it landed.
    const release = threadScroll.hold();
    let timer: number | null = null;
    const done = (): void => {
      thread.removeEventListener("scrollend", done);
      if (timer !== null) win.clearTimeout(timer);
      timer = null;
      release();
    };
    thread.addEventListener("scrollend", done);
    timer = win.setTimeout(done, REVEAL_HOLD_MAX_MS);
    targetElement.scrollIntoView({
      behavior: prefersReducedMotion ? "auto" : "smooth",
      block: "center",
    });
    targetElement.classList.add("wx-srv-bubble-highlighted");
    win.setTimeout(() => {
      targetElement.classList.remove("wx-srv-bubble-highlighted");
    }, SCROLL_TO_ORIGINAL_HIGHLIGHT_MS);
  }

  function ensureObserver(): void {
    if (observer !== null) return;
    const Ctor = (win as unknown as { IntersectionObserver?: typeof IntersectionObserver })
      .IntersectionObserver;
    if (Ctor === undefined) return; // no-op in an environment without it (e.g. a bare unit test)
    observer = new Ctor(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          if (entry.target === newerSentinel) void loadNewerPage();
          else void loadOlderPage();
        }
      },
      { root: thread },
    );
    observer.observe(sentinel);
    observer.observe(newerSentinel);
  }

  // -- Send / echo reconciliation ---------------------------------------------

  /** §(4): "the reply target is part of the composer draft." A thin wrapper
   * around `chatComposer.ts`'s own (frozen, shared-with-the-AI-chat)
   * `takeDraft`/`restoreDraft`/`discardDraft` — only server chat uses
   * `keepInputLive`'s draft mechanism at all, so the reply target is carried
   * alongside it here rather than widening that shared component's type. */
  interface ServerComposerDraft {
    readonly base: ComposerDraft;
    readonly replyTo: PendingReplyTarget | null;
  }

  function takeServerDraft(): ServerComposerDraft {
    const base = composer.takeDraft();
    const replyTo = pendingReply;
    setPendingReply(null);
    return { base, replyTo };
  }

  function restoreServerDraft(draft: ServerComposerDraft): void {
    composer.restoreDraft(draft.base);
    // Never clobber a different reply the owner picked while the failed
    // send was in flight. Audit F5: nor resurrect a reply bar for a target
    // that was deleted while the send was in flight.
    if (draft.replyTo !== null && pendingReply === null && !deletedSeqs.has(draft.replyTo.seq)) {
      setPendingReply(draft.replyTo);
    }
  }

  function discardServerDraft(draft: ServerComposerDraft): void {
    composer.discardDraft(draft.base);
    pendingVoCompanionClientId = null;
    pendingVoMessageClientId = null;
  }

  function sendViewOnceDraft(
    session: ServerSession,
    draft: ServerComposerDraft,
    voIndex: number,
    requestGeneration: number,
  ): void {
    if (detachedView !== null) goToLatest();
    const text = draft.base.text;
    const voStaged = draft.base.staged[voIndex]!;
    const voSettings = fileViewOnceSettings.get(voStaged.file)!;
    const voAttachmentId = voStaged.attachmentId;
    if (!voAttachmentId) {
      restoreServerDraft(draft);
      return;
    }

    const otherStaged = draft.base.staged.filter((_, idx) => idx !== voIndex);
    if (otherStaged.some((s) => fileViewOnceSettings.get(s.file)?.enabled)) {
      restoreServerDraft(draft);
      composer.setError("Cannot send multiple view-once items at once.");
      return;
    }
    const hasOther = text !== "" || otherStaged.length > 0;

    composer.setBusy(true);
    const submitBtn = composer.element.querySelector<HTMLButtonElement>(".wx-chat-send-button");
    const originalSubmitText = submitBtn?.textContent ?? "Send";

    function resetSubmitBtn(): void {
      if (submitBtn) {
        submitBtn.textContent = originalSubmitText;
        submitBtn.disabled = false;
      }
    }

    void (async () => {
      if (hasOther) {
        pendingVoCompanionClientId ??= cryptoRandomId(win);
        const ordClientId = pendingVoCompanionClientId;
        const ordReplyTo = draft.replyTo;
        const ordWyr = wyrSendFields();
        const echo: PendingEcho = {
          clientId: ordClientId,
          text: text === "" ? null : text,
          hasAttachments: otherStaged.some((attachment) => attachment.attachmentId !== null),
          sentAt: now(),
          replyTo: ordReplyTo?.quote ?? null,
          ...ordWyr,
        };
        pendingEchoes.push(echo);
        contentRevision += 1;
        goToLatest();
        renderThreadList();

        try {
          const ordResult = await sendMessage(session, {
            clientId: ordClientId,
            sender: identity.getName() ?? "",
            deviceId: identity.getDeviceId(),
            text: text === "" ? null : text,
            attachmentIds: otherStaged.map((s) => s.attachmentId!).filter(Boolean),
            ...replySendFields(ordReplyTo),
            ...ordWyr,
          });
          if (ordResult.ok) {
            pendingEchoes = pendingEchoes.filter((e) => e.clientId !== ordClientId);
            if (requestGeneration === contentGeneration) {
              addConfirmed(ordResult.message);
              renderThreadList();
              gameFloat.noteSent(ordResult.message.wyrRef ?? null);
            }
            pendingVoCompanionClientId = null;
          } else {
            pendingEchoes = pendingEchoes.filter((e) => e.clientId !== ordClientId);
            renderThreadList();
            resetSubmitBtn();
            composer.setBusy(false);
            restoreServerDraft(draft);
            composer.setError(ordResult.kind === "invalid" ? ordResult.detail : "Couldn't send — retry.");
            return;
          }
        } catch (error) {
          pendingEchoes = pendingEchoes.filter((e) => e.clientId !== ordClientId);
          renderThreadList();
          resetSubmitBtn();
          composer.setBusy(false);
          restoreServerDraft(draft);
          if (error instanceof ServerLockedError) {
            hooks.lockNow("unauthorized");
            return;
          }
          composer.setError(error instanceof Error ? error.message : "Couldn't send — retry.");
          return;
        }
      }

      const failedDraftToRestore: ServerComposerDraft = hasOther
        ? {
            base: {
              text: "",
              attachmentIds: voAttachmentId ? [voAttachmentId] : [],
              staged: [voStaged],
            },
            replyTo: null,
          }
        : draft;

      if (submitBtn) {
        submitBtn.textContent = "Preparing…";
        submitBtn.disabled = true;
      }
      pendingVoMessageClientId ??= cryptoRandomId(win);
      const voClientId = pendingVoMessageClientId;
      const voReply = hasOther ? null : draft.replyTo;

      const maxWaitMs = 60_000;
      const pollStart = now();

      while (true) {
        if (requestGeneration !== contentGeneration || currentSession === null) {
          resetSubmitBtn();
          composer.setBusy(false);
          restoreServerDraft(failedDraftToRestore);
          return;
        }

        if (now() - pollStart > maxWaitMs) {
          resetSubmitBtn();
          composer.setBusy(false);
          restoreServerDraft(failedDraftToRestore);
          composer.setError("Still preparing — try again in a moment.");
          return;
        }

        let voResult: SendViewOnceResult;
        try {
          voResult = await sendViewOnceMessage(session, {
            clientId: voClientId,
            sender: identity.getName() ?? "",
            deviceId: identity.getDeviceId(),
            attachmentId: voAttachmentId,
            durationS: voSettings.durationS,
            tease: voSettings.tease,
            ...replySendFields(voReply),
          });
        } catch (error) {
          if (error instanceof ServerLockedError) {
            resetSubmitBtn();
            composer.setBusy(false);
            restoreServerDraft(failedDraftToRestore);
            hooks.lockNow("unauthorized");
            return;
          }
          voResult = { ok: false, kind: "unavailable" };
        }

        if (voResult.ok) {
          resetSubmitBtn();
          composer.setBusy(false);
          discardServerDraft(draft);
          fileViewOnceSettings.delete(voStaged.file);
          pendingVoCompanionClientId = null;
          pendingVoMessageClientId = null;
          if (requestGeneration === contentGeneration && currentSession !== null) {
            addConfirmed(voResult.message);
            renderThreadList();
          }
          break;
        }

        if (requestGeneration !== contentGeneration || currentSession === null) {
          resetSubmitBtn();
          composer.setBusy(false);
          restoreServerDraft(failedDraftToRestore);
          return;
        }

        if (voResult.kind === "not_ready") {
          if (submitBtn) {
            submitBtn.textContent = "Preparing…";
            submitBtn.disabled = true;
          }
          await new Promise((r) => win.setTimeout?.(r, 300) ?? setTimeout(r, 300));
          continue;
        }

        resetSubmitBtn();
        composer.setBusy(false);
        restoreServerDraft(failedDraftToRestore);
        if (voResult.kind === "unsupported") {
          composer.setError("Couldn't send as view-once. Try again in a moment.");
        } else if (voResult.kind === "invalid") {
          composer.setError(voResult.detail);
        } else {
          composer.setError("Couldn't send — retry.");
        }
        break;
      }
    })();
  }

  function send(): void {
    if (currentSession === null) return;
    const session = currentSession;
    const sendEpoch = detachEpoch;
    const requestGeneration = contentGeneration;
    // Lift the text and attachments out and clear the box at once: the optimistic echo below
    // already says "sending...", so the input itself never needs a busy state. It is never
    // disabled, blurred or resized (a disabled input drops focus, which on a phone closes and
    // reopens the soft keyboard - the flicker the operator reported), and a failed send gets
    // its draft back via `restoreDraft`.
    const draft = takeServerDraft();
    const text = draft.base.text;

    const voIndex = draft.base.staged.findIndex((s) => fileViewOnceSettings.get(s.file)?.enabled);
    if (voIndex !== -1 && !viewOnceAllowed()) {
      restoreServerDraft(draft);
      composer.setError("View-once photos can only be sent in the main chat. Switch to the Chat tab, or turn view-once off.");
      return;
    }
    if (voIndex !== -1) {
      sendViewOnceDraft(session, draft, voIndex, requestGeneration);
      return;
    }

    composer.setBusy(true);
    // §5.3: clientId is 8-64 chars — a single UUID (36 chars) both stays in
    // range and is already globally unique on its own; concatenating the
    // deviceId in front (measured live: 73 chars) blew the 64-char cap and
    // made every real send 422 while the optimistic echo masked it.
    pendingClientId ??= cryptoRandomId(win);
    const clientId = pendingClientId;
    const wyr = wyrSendFields();
    const echo: PendingEcho = {
      clientId,
      text: text === "" ? null : text,
      hasAttachments: draft.base.attachmentIds.length > 0,
      sentAt: now(),
      replyTo: draft.replyTo?.quote ?? null,
      ...wyr,
    };
    pendingEchoes.push(echo);
    contentRevision += 1;
    goToLatest();
    renderThreadList();

    const sendRefresh = refreshEpoch;
    const sentDuringRefresh = historyRefresh !== null;
    sendMessage(session, {
      clientId,
      sender: identity.getName() ?? "",
      deviceId: identity.getDeviceId(),
      text: text === "" ? null : text,
      attachmentIds: [...draft.base.attachmentIds],
      ...replySendFields(draft.replyTo),
      ...wyr,
    })
      .then(async (result) => {
        let confirmed = result.ok ? result.message : null;
        const crossedRefresh = sentDuringRefresh || sendRefresh !== refreshEpoch || session !== currentSession;
        if (confirmed && crossedRefresh && isGift(confirmed)) {
          // Check again if another renewal started while the lookup was resolving.
          const seq = confirmed.seq;
          let checked: number;
          do {
            checked = refreshEpoch;
            confirmed = await confirmGiftAfterRefresh(seq, requestGeneration, checked);
          } while (checked !== refreshEpoch && sendEpoch === detachEpoch && requestGeneration === contentGeneration);
          if (sendEpoch !== detachEpoch) confirmed = null;
        }
        composer.setBusy(false);
        if (requestGeneration !== contentGeneration || (result.ok && !confirmed)) {
          if (pendingClientId === clientId) pendingClientId = null;
          pendingEchoes = pendingEchoes.filter((e) => e.clientId !== clientId);
          renderThreadList(false);
          if (result.ok) discardServerDraft(draft);
          else restoreServerDraft(draft);
          return;
        }
        if (result.ok) {
          // A live reaction or quote removal may have overtaken either the send
          // response or the renewal lookup. Prefer the live row at the point of use.
          const message = isGift(result.message)
            ? confirmedBySeq.get(result.message.seq) ?? confirmed!
            : result.message;
          pendingClientId = null;
          discardServerDraft(draft);
          addConfirmed(message);
          renderThreadList();
          gameFloat.noteSent(message.wyrRef ?? null);
          if (!result.replayed && sendEpoch === detachEpoch && !deletedSeqs.has(message.seq)) {
            gift.noteMessage(message);
          }
          // Her own good night plays the scene on her screen as she sends it.
          goodnight.noteMessage({
            sender: message.sender,
            text: message.text,
            createdAt: message.createdAt,
          });
          return;
        }
        pendingEchoes = pendingEchoes.filter((e) => e.clientId !== clientId);
        renderThreadList();
        restoreServerDraft(draft);
        composer.setError(result.kind === "invalid" ? result.detail : "Couldn't send — retry.");
      })
      .catch((error: unknown) => {
        composer.setBusy(false);
        restoreServerDraft(draft);
        if (error instanceof ServerLockedError) {
          hooks.lockNow("unauthorized");
          return;
        }
        pendingEchoes = pendingEchoes.filter((e) => e.clientId !== clientId);
        renderThreadList();
        composer.setError(error instanceof Error ? error.message : "Couldn't send — retry.");
      });
  }

  // -- attach / detach / stream events -----------------------------------------

  function forgetMissingAnchor(seq: number): void {
    deletedSeqs.add(seq);
    confirmedBySeq.delete(seq);
    gift.close(seq);
    removeQuotesTargeting(seq);
  }

  async function confirmGiftAfterRefresh(seq: number, generation: number, epoch: number): Promise<Message | null> {
    // A newer gift might already be on an earlier page of this refresh. Let the
    // entire snapshot settle before deciding which gift can open.
    const session = currentSession;
    const current = () => session === currentSession && epoch === refreshEpoch && generation === contentGeneration;
    if (!session || !current() || deletedSeqs.has(seq)) return null;
    if (historyRefresh) await historyRefresh.catch(() => null);
    if (!current() || !refreshSucceeded || deletedSeqs.has(seq)) return null;
    const held = confirmedBySeq.get(seq);
    if (held) return held;

    // A missing send could have committed after the snapshot, or been deleted
    // before it. Use the current row, including its freshly resolved reply.
    try {
      const page = await getHistory(session, { around: seq, limit: 1 });
      if (!current() || deletedSeqs.has(seq)) return null;
      const message = page.messages.find((row) => row.seq === seq);
      if (message) return message;
      forgetMissingAnchor(seq);
    } catch (error) {
      if (current() && error instanceof ServerLockedError) hooks.lockNow("unauthorized");
    }
    return null;
  }

  async function attach(session: ServerSession): Promise<number | null> {
    const epoch = ++refreshEpoch;
    refreshSucceeded = false;
    const refresh = refreshHistory(session, epoch);
    historyRefresh = refresh;
    try {
      const cursor = await refresh;
      if (epoch === refreshEpoch) refreshSucceeded = cursor !== null;
      return cursor;
    } finally {
      if (historyRefresh === refresh) historyRefresh = null;
    }
  }

  async function refreshHistory(session: ServerSession, epoch: number): Promise<number | null> {
    // Renewal replaces request ownership without hiding an already available control.
    voiceInbox.beginRefresh();
    stopTranscriptionProbe(false);
    const availabilityOwner = transcriptionOwner;
    currentSession = session;
    // The live-voice socket follows the session: opened for the live notes on screen, and
    // reconnected (resuming any stream) on a renewed token.
    liveVoiceHub.attach(session);
    // Everything held is refreshed below, back to the oldest: never across a gap. A renewed token
    // arrives here without a lock, so this can't be left to `detach`.
    revealToken += 1;
    const leftDetachedView = detachedView !== null;
    if (leftDetachedView) {
      scrollToOriginalGeneration += 1;
      leaveDetachedView();
    }
    // Capability recovery belongs to the attachment, independently of history or wipe.
    void refreshTranscriptionAvailability(session, availabilityOwner);
    // A renewed token: an open gallery swaps in freshly signed media URLs, no visible change.
    gallery.refreshSession();
    // Strokes a lock left waiting to be stored resume with this unlock's token.
    drawingLayer.attach(session);
    canvasPane.attach(session);
    if (voiceRecorder === null) voiceRecorder = createRecorder();
    const requestGeneration = contentGeneration;
    // Even before the first successful history load, the fallback stream can
    // have populated older bubbles. Their markers may precede the new cursor.
    const oldestSeqAtAttach = oldestLoadedSeq();
    const retainedSeqsAtAttach = new Set(confirmedBySeq.keys());
    historyErrorRow.hidden = true;
    try {
      let before: number | undefined;
      let cursor: number | null = null;
      const refreshedMessages = new Map<number, Message>();
      while (true) {
        const page = await getHistory(
          session,
          before === undefined ? { limit: HISTORY_PAGE_SIZE } : { before, limit: HISTORY_PAGE_SIZE },
        );
        if (epoch !== refreshEpoch || session !== currentSession || requestGeneration !== contentGeneration) return null;
        if (cursor === null) {
          cursor = page.cursor;
          voiceInbox.attach(session, page);
          if (currentSession === session) mutual.receive(page.pendingMutual ?? null);
        } else voiceInbox.include(page);
        for (const message of page.messages) {
          if (oldestSeqAtAttach === null || message.seq >= oldestSeqAtAttach) {
            refreshedMessages.set(message.seq, message);
          }
        }
        if (oldestSeqAtAttach === null || page.messages.length === 0) {
          hasMoreHistory = page.hasMore;
          break;
        }
        if (page.messages.some((message) => message.seq <= oldestSeqAtAttach)) {
          hasMoreHistory = page.hasMore || page.messages.some((message) => message.seq < oldestSeqAtAttach);
          break;
        }
        if (!page.hasMore) {
          hasMoreHistory = false;
          break;
        }
        const nextBefore = Math.min(...page.messages.map((message) => message.seq));
        if (nextBefore === before) {
          hasMoreHistory = page.hasMore;
          break;
        }
        before = nextBefore;
      }
      // A reply can leave the older history view while its quote is still in the
      // sending bubble. Confirmed and expired echoes are hidden by renderThreadList.
      const targets = new Set([pendingReply?.seq, gift.activeSeq]);
      const echoTargets = new Map<string, number>();
      const needsAnchor = (echo: PendingEcho) =>
        now() - echo.sentAt < ECHO_EXPIRY_MS && !confirmedClientIds.has(echo.clientId);
      for (const echo of pendingEchoes) {
        if (echo.replyTo && needsAnchor(echo)) {
          echoTargets.set(echo.clientId, echo.replyTo.seq);
        }
      }
      if (echoTargets.size > 0) {
        for (const message of refreshedMessages.values()) echoTargets.delete(message.clientId);
        for (const target of echoTargets.values()) targets.add(target);
      }

      if (oldestSeqAtAttach !== null) {
        // History omits deleted rows, and a wipe can return an empty first
        // page. Drop retained rows in the refreshed range before returning
        // the newer event cursor, or those events would be skipped on resume.
        for (const seq of retainedSeqsAtAttach) {
          if (seq >= oldestSeqAtAttach && !refreshedMessages.has(seq)) {
            // A send or page read started before the deletion may still resolve.
            // Only active targets need a quote scan, even on a full history wipe.
            if (targets.has(seq)) forgetMissingAnchor(seq);
            else {
              deletedSeqs.add(seq);
              confirmedBySeq.delete(seq);
            }
          }
        }
      }
      // Verify older anchors without loading the intervening history.
      for (const target of targets) {
        if (target === undefined || retainedSeqsAtAttach.has(target) || refreshedMessages.has(target)) continue;
        // A previous lookup can outlast the echo or its send response.
        if (
          target !== pendingReply?.seq &&
          target !== gift.activeSeq &&
          !pendingEchoes.some((echo) =>
            echo.replyTo?.seq === target && echoTargets.get(echo.clientId) === target && needsAnchor(echo)
          )
        ) continue;
        const page = await getHistory(session, { around: target, limit: 1 });
        if (epoch !== refreshEpoch || session !== currentSession || requestGeneration !== contentGeneration) return null;
        if (!page.messages.some((message) => message.seq === target)) {
          forgetMissingAnchor(target);
        }
      }
      for (const message of refreshedMessages.values()) addConfirmed(message);
      historyLoaded = true;
      renderThreadList();
      // Not wherever the old stretch's scroll position happens to fall among the newest messages.
      if (leftDetachedView) threadScroll.scrollToBottom();
      ensureObserver();
      if (pendingVoiceNote !== null) void sendVoiceNote();
      void refreshUnsentVoiceNotes(session);
      return cursor;
    } catch (error) {
      if (epoch !== refreshEpoch || session !== currentSession || requestGeneration !== contentGeneration) return null;
      if (error instanceof ServerLockedError) throw error;
      historyErrorText.textContent =
        error instanceof Error ? error.message : "Couldn't load messages.";
      historyErrorRow.hidden = false;
      return null;
    }
  }

  retryButton.addEventListener("click", () => {
    if (currentSession === null) return;
    // A failed first snapshot opened a message-only stream. The owner must
    // reconnect with both cursors from the successful retry.
    if (deps.onHistoryRetry) deps.onHistoryRetry();
    else void attach(currentSession);
  });

  return {
    mountCallControls(controls) { header.insertBefore(controls, moreButton.nextSibling); },
    element,
    isMicBusy: () => voiceRecorder !== null && voiceRecorder.state !== "idle",
    setCallBusy(busy: boolean): void { callBusy = busy; updateRecorderUi(); },
    setCallLive(live: boolean): void { element.classList.toggle("wx-srv-call-live", live); },
    attach,
    get voiceCursor() { return voiceInbox.cursor; },
    detach(): void {
      voiceInbox.detach();
      detachEpoch += 1;
      revealToken += 1;
      element.classList.remove("wx-srv-call-live");
      stopTranscriptionProbe();
      // First, while this unlock's token is still in hand: the pen turns off, a stroke in
      // progress is withdrawn with a live cancel, and the surface, live previews and every
      // drawing timer go (spec 07 §5).
      drawingLayer.detach();
      canvasPane.detach();
      // The next unlock refreshes everything held, back to the oldest: never across the gap. After
      // the drawing layers stand down, so a stroke in progress is withdrawn properly, and before
      // the games forget everything below, because this render would otherwise fill them again.
      if (detachedView !== null) {
        scrollToOriginalGeneration += 1;
        leaveDetachedView();
        renderThreadList(false);
        threadScroll.scrollToBottom();
      }
      wyrModel.reset();
      adventureModel.reset();
      cookoutModel.reset();
      resetGames();
      closeUnheardView();
      stopReading();
      closeUnheardNav();
      closeMoreMenu();
      gallery.close();
      links.close();
      search.reset();
      holidayBank.close();
      recipeBook.close();
      cookoutStart.close();
      cookoutOptions = null;
      cookoutModeOptions = null;
      cookoutModesAsked = false;
      wyrTopics.close();
      mutual.reset();
      for (const value of messageList.querySelectorAll(".wx-mutual-scrub")) {
        value.classList.remove("wx-mutual-scrub");
      }
      currentSession = null;
      endWipeReconcile("abandoned");
      // §(4): a lock aborts an in-flight scroll-to-original, but the pending
      // reply itself survives a lock exactly like the draft text (§(4)'s own
      // "A lock keeps it in memory exactly like the draft text").
      scrollToOriginalGeneration += 1;
      for (const controller of messageActionControllers.values()) controller.close();
      quoteSelect.reset();
      // A lock ends the recording and the token that could delete it: leave what was uploaded on
      // the server, to be offered back as an unsent voice note after the next unlock.
      liveUploader?.abandon();
      liveUploader = null;
      // A lock does not take back what listeners already heard: the live note stays in the chat
      // and the server ends it by itself after 60 s without audio, keeping what arrived.
      liveSend = null;
      recordingLive = false;
      voiceRecorder?.detach();
      voiceRecorder = null;
      clearMicBanner();
      unsentCards.clear();
      modeMenu.close();
      liveDeleteConfirm.hidden = true;
      updateRecorderUi();
      disposeAttachmentMedia(messageList);
      // A lock closes the live-voice socket and stops any live audio (bubbles still on screen
      // stay registered and come back on the next unlock).
      liveVoiceHub.detach();
      lightbox.teardown();
      gift.close();
      goodnight.stop();
      if (activeViewOnceViewer !== null) {
        activeViewOnceViewer.close();
        activeViewOnceViewer = null;
      }
      // ServerChatView.detach()'s contract: pause media, release any
      // mediaPlaying suspension, and exit fullscreen — a lock mid-playback
      // must never leave audio/video running once the subtree is detached.
      if (documentRef.fullscreenElement != null && typeof documentRef.exitFullscreen === "function") {
        void documentRef.exitFullscreen().catch(() => {});
      }
    },
    handleStreamEvent(event: ServerStreamEvent): void {
      switch (event.type) {
        case "voice_heard":
          voiceInbox.receive(event.ids);
          updateUnheard();
          return;
        case "message":
        case "message_updated": {
          // An update to a message already on screen (a transcript, media finishing) is not an
          // arrival, so it never raises the "New messages" pill.
          const isArrival = !confirmedBySeq.has(event.message.seq);
          if (event.message.mutual?.answers === null && !deletedSeqs.has(event.message.seq)) {
            mutual.receive(event.message);
          }
          // Older than anything held, or in a detached view's gap: taken in, it would make later
          // paging skip everything between. Its page brings it, as it is by then.
          if (isArrival && !belongsInHeldRange(event.message.seq)) {
            links.messageChanged(event.message);
            search.messageChanged(event.message);
            holidayBank.messageChanged(event.message);
            recipeBook.messageChanged(event.message);
            return;
          }
          addConfirmed(event.message);
          links.messageChanged(event.message);
          search.messageChanged(event.message);
          holidayBank.messageChanged(event.message);
          recipeBook.messageChanged(event.message);
          animateMutual = isArrival && event.message.mutual?.answers ? event.message.seq : null;
          renderThreadList(
            isArrival && event.message.mutual?.answers !== null &&
              event.message.sender !== "" && !identity.isMine(event.message.sender),
          );
          animateMutual = null;
          if (isArrival && !identity.isMine(event.message.sender) && event.message.wyrRef == null) {
            gameTabs.noteChatActivity();
          }
          if (isArrival && event.message.sender !== "" && !identity.isMine(event.message.sender)) {
            gameFloat.note(event.message);
          }
          // A live good night (never a history load, an update or a system row): the pixel-art
          // night scene. The controller decides whose good night counts, freshness and cool-down.
          if (event.type === "message" && isArrival && event.message.sender !== "") {
            if (!deletedSeqs.has(event.message.seq)) gift.noteMessage(event.message);
            goodnight.noteMessage({
              sender: event.message.sender,
              text: event.message.text,
              createdAt: event.message.createdAt,
            });
          }
          return;
        }
        case "gift_open":
          gift.received(event.seq);
          return;
        case "message_deleted":
          gift.close(event.seq);
          mutual.deleted(event.seq);
          deletedSeqs.add(event.seq);
          contentRevision += 1;
          confirmedBySeq.delete(event.seq);
          links.messageDeleted(event.seq);
          search.messageDeleted(event.seq);
          holidayBank.messageDeleted(event.seq);
          recipeBook.messageDeleted(event.seq);
          // spec 07 §6: the cascade took its drawings; remove them in place, no tombstone.
          drawingLayer.messageDeleted(event.seq);
          canvasPane.messageDeleted(event.seq);
          // §(2)'s client mechanism: this seq's quote vanishes everywhere it
          // was shown, patched in place — the server does NOT fan out a
          // message_updated for replies on delete.
          removeQuotesTargeting(event.seq);
          if (inFlightDeletes.has(event.seq)) {
            deleteEventsDuringRequest.add(event.seq);
            renderThreadList(false);
            return;
          }
          renderThreadList(false);
          return;
        case "wiped":
          clearAfterWipe();
          // Truth arrives over the stream: if an unconfirmed wipe was still being
          // reconciled, this settles it as committed (F16).
          endWipeReconcile("committed");
          return;
        case "drawing_live":
          // spec 07 §4: another screen's stroke while it is being drawn — lossy, never stored.
          drawingLayer.handleLive(event.frame);
          canvasPane.handleLive(event.frame);
          return;
        case "adventure_live":
          // spec 08 §3.5: the other person's swipe while they spin the globe — lossy, never stored.
          adventureGame.handleLive(event.frame);
          return;
        case "locked":
          // The stream's own `locked` event is handled by the caller
          // (chatView.ts), which owns the `ServerStreamHandle` — nothing to
          // do here.
          return;
      }
    },
    wipe,
    refreshNameChip,
    teardown(): void {
      readViewport?.disconnect();
      documentRef.removeEventListener("visibilitychange", restartReading);
      voiceInbox.detach();
      stopTranscriptionProbe();
      drawingLayer.teardown();
      canvasPane.teardown();
      wyrModel.reset();
      adventureModel.reset();
      cookoutModel.reset();
      resetGames();
      mutual.reset();
      for (const value of messageList.querySelectorAll(".wx-mutual-scrub")) {
        value.classList.remove("wx-mutual-scrub");
      }
      currentSession = null;
      endWipeReconcile("abandoned");
      quoteSelect.teardown();
      for (const controller of messageActionControllers.values()) controller.teardown();
      messageActionControllers.clear();
      for (const timer of deleteFadeTimers.values()) win.clearTimeout(timer);
      deleteFadeTimers.clear();
      for (const timer of reactionErrorTimers.values()) win.clearTimeout(timer);
      reactionErrorTimers.clear();
      reactionErrors.clear();
      pendingReactions.clear();
      liveUploader?.abandon();
      liveUploader = null;
      liveSend = null;
      recordingLive = false;
      pendingVoiceNote?.live?.abandon();
      voiceRecorder?.detach();
      voiceRecorder = null;
      clearMicBanner();
      unsentCards.clear();
      closeUnheardView();
      stopReading();
      closeUnheardNav();
      closeMoreMenu();
      gallery.close();
      links.close();
      search.reset();
      holidayBank.close();
      recipeBook.close();
      cookoutStart.close();
      cookoutOptions = null;
      cookoutModeOptions = null;
      cookoutModesAsked = false;
      wyrTopics.close();
      disposeAttachmentMedia(messageList);
      liveVoiceHub.dispose();
      modeMenu.dispose();
      observer?.disconnect();
      lightbox.teardown();
      gift.close();
      goodnight.stop();
      if (activeViewOnceViewer !== null) {
        activeViewOnceViewer.close();
        activeViewOnceViewer = null;
      }
      closeViewOncePicker();
      threadScroll.teardown();
      composer.teardown();
    },
  };
}

function cryptoRandomId(win: Window): string {
  const cryptoObj = win.crypto;
  if (typeof cryptoObj?.randomUUID === "function") return cryptoObj.randomUUID();
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}
