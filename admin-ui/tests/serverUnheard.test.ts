import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Message } from "../src/server/api/messages";
import { createHeardStore } from "../src/server/heardStore";
import { createVoiceInbox } from "../src/server/voiceInbox";
import { ServerLockedError } from "../src/server/api/http";
import type { ServerIdentity } from "../src/server/identity";
import { mountServerThread } from "../src/server/thread";
import type { LockHooks, ServerSession } from "../src/server/types";

const { getHistory, getUsage, transcribeAttachment, markVoiceHeard } = vi.hoisted(() => ({
  markVoiceHeard: vi.fn(),
  getHistory: vi.fn(),
  getUsage: vi.fn(),
  transcribeAttachment: vi.fn(),
}));
vi.mock("../src/server/api/messages", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/server/api/messages")>()),
  getHistory,
  getUsage,
  transcribeAttachment,
  markVoiceHeard,
}));

const SESSION: ServerSession = { token: "tok", expiresAt: 9_999_999_999 };
const FUTURE = Date.now() / 1000 + 100;

function identity(): ServerIdentity {
  return {
    getName: () => "Josh",
    setName: vi.fn(),
    getDeviceId: () => "d1",
    isMine: (sender: string) => sender.toLowerCase() === "josh",
  };
}

function hooks(): LockHooks {
  return {
    suspend: vi.fn(() => () => {}),
    lockNow: vi.fn(),
    adoptBoundSession: vi.fn(),
    getBoundGrantId: vi.fn(() => null), suspendLive: vi.fn(() => ({ touch() {}, release() {} })), activityCount: vi.fn(() => 0),
  };
}

function memoryWindow(store: Map<string, string> = new Map()): Window {
  return {
    crypto: { randomUUID: () => "uuid" },
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
      clear: () => store.clear(),
    },
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    navigator: window.navigator,
  } as unknown as Window;
}

function voiceMessage(seq: number, sender: string, id: string, offset = 0): Message {
  return {
    seq,
    clientId: `c${seq}`,
    sender,
    text: null,
    attachments: [
      { id, kind: "voice", status: "ready", width: null, height: null, durationS: 100, peaks: [0.5], urls: { play: "/v" } },
    ],
    reactions: [],
    createdAt: FUTURE + offset,
    replyTo: null,
  };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 4; i += 1) await Promise.resolve();
}

/** jsdom has no layout: the thread viewport starts at y=100, a bubble is "off the top" when its
 * seq is in `offTop`. */
function stubLayout(offTop: Set<string>): void {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (this.classList.contains("wx-srv-thread")) return { top: 100, bottom: 600, left: 0, right: 300, width: 300, height: 500 } as DOMRect;
    const seq = this.dataset["messageSeq"];
    if (seq !== undefined && offTop.has(seq)) return { top: 0, bottom: 50, left: 0, right: 300, width: 300, height: 50 } as DOMRect;
    return { top: 200, bottom: 300, left: 0, right: 300, width: 300, height: 100 } as DOMRect;
  });
}

async function mount(messages: Message[], store = new Map<string, string>(), voiceHeard?: { scope: string; cursor: number; ids: string[] }) {
  getHistory.mockResolvedValue({ messages, hasMore: false, cursor: 0, voiceHeard });
  const win = memoryWindow(store);
  const lockHooks = hooks();
  const view = mountServerThread({ identity: identity(), hooks: lockHooks, win, onSettings: vi.fn() });
  document.body.appendChild(view.element);
  await view.attach(SESSION);
  await flush();
  return { view, store, lockHooks };
}

beforeEach(() => {
  markVoiceHeard.mockReset().mockResolvedValue(undefined);
  getHistory.mockReset();
  getUsage.mockReset().mockResolvedValue({ mediaAvailable: true, usedBytes: 0, quotaBytes: 10, freeBytes: 10, erasurePending: false });
  transcribeAttachment.mockReset().mockResolvedValue({ kind: "failed" });
});

afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe("heard store", () => {
  it("holds reads during renewal until the account is known", () => {
    const storage = new Map<string, string>();
    const inbox = createVoiceInbox(memoryWindow(storage), vi.fn(), vi.fn(), () => true);
    const page = (scope: string) => ({
      messages: [voiceMessage(1, "Cupcake", "a1")], hasMore: false, cursor: 0,
      voiceHeard: { scope, cursor: 0, ids: [] },
    });
    inbox.attach(SESSION, page("first"));
    inbox.beginRefresh();
    inbox.mark(["a1"]);
    expect(inbox.isHeard("a1")).toBe(true);
    inbox.attach({ ...SESSION, token: "other" }, page("other"));
    expect(inbox.isHeard("a1")).toBe(false);
    inbox.attach(SESSION, page("first"));
    expect(inbox.isHeard("a1")).toBe(false);
    expect(markVoiceHeard).not.toHaveBeenCalled();
    inbox.beginRefresh();
    inbox.mark(["a1"]);
    inbox.attach({ ...SESSION, token: "renewed" }, page("first"));
    expect(markVoiceHeard).toHaveBeenCalledExactlyOnceWith({ ...SESSION, token: "renewed" }, ["a1"]);
    inbox.detach();
  });

  it("imports local reads for the first account only and drops superseded session responses", async () => {
    const storage = new Map([["wx-srv-voice-heard", JSON.stringify({ since: 123, ids: ["old"] })]]);
    const lock = vi.fn();
    const inbox = createVoiceInbox(memoryWindow(storage), vi.fn(), lock, () => true);
    const page = (scope: string) => ({
      messages: [voiceMessage(1, "Cupcake", "old")], hasMore: false, cursor: 0,
      voiceHeard: { scope, cursor: 0, ids: [] },
    });
    let rejectWrite!: (error: Error) => void;
    markVoiceHeard.mockReturnValueOnce(new Promise<void>((_, reject) => { rejectWrite = reject; }));
    inbox.attach(SESSION, page("account-one"));
    expect(inbox.since()).toBe(123);
    expect(inbox.isHeard("old")).toBe(true);
    expect(markVoiceHeard).toHaveBeenCalledExactlyOnceWith(SESSION, ["old"]);
    inbox.detach();
    inbox.attach({ ...SESSION, token: "new" }, page("account-two"));
    rejectWrite(new ServerLockedError());
    await flush();
    expect(lock).not.toHaveBeenCalled();
    expect(inbox.isHeard("old")).toBe(false);
    expect(markVoiceHeard).toHaveBeenCalledTimes(1);
    inbox.detach();
  });

  it("retries an interrupted save in bounded batches and cancels retries when locked", async () => {
    vi.useFakeTimers();
    try {
      const inbox = createVoiceInbox(memoryWindow(), vi.fn(), vi.fn(), () => true);
      inbox.attach(SESSION, { messages: [], hasMore: false, cursor: 0, voiceHeard: { scope: "me", cursor: 0, ids: [] } });
      const ids = Array.from({ length: 257 }, (_, i) => String(i));
      markVoiceHeard.mockRejectedValueOnce(new Error("offline"));
      inbox.mark(ids);
      await vi.advanceTimersByTimeAsync(5000);
      expect(markVoiceHeard.mock.calls.map(([, batch]) => batch.length)).toEqual([256, 256, 1]);
      markVoiceHeard.mockRejectedValueOnce(new Error("offline"));
      inbox.mark(["again"]);
      await flush();
      inbox.detach();
      await vi.advanceTimersByTimeAsync(5000);
      expect(markVoiceHeard).toHaveBeenCalledTimes(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it("ignores playback and transcription of the user's own notes", async () => {
    getUsage.mockResolvedValue({ transcriptionAvailable: true });
    const { view } = await mount([voiceMessage(1, "Josh", "mine")], new Map(), { scope: "me", cursor: 0, ids: [] });
    const audio = view.element.querySelector<HTMLAudioElement>("audio")!;
    audio.dispatchEvent(new Event("ended"));
    view.element.querySelector<HTMLButtonElement>(".wx-srv-transcript button")!.click();
    await flush();
    expect(markVoiceHeard).not.toHaveBeenCalled();
    view.teardown();
  });

  it("two tabs cannot overwrite one another's reads from stale copies", () => {
    const win = memoryWindow();
    const a = createHeardStore(win);
    const b = createHeardStore(win);
    a.since();
    b.since();
    a.markHeard("a");
    b.markHeard("b");
    const fresh = createHeardStore(win);
    expect(fresh.isHeard("a")).toBe(true);
    expect(fresh.isHeard("b")).toBe(true);
  });
  it("remembers heard ids and a first-run baseline, and survives unreadable storage", () => {
    const store = new Map<string, string>();
    const win = memoryWindow(store);
    const a = createHeardStore(win, () => 5_000_000);
    expect(a.since()).toBe(5000);
    a.markHeard("x");
    const b = createHeardStore(win, () => 9_000_000);
    expect(b.since()).toBe(5000);
    expect(b.isHeard("x")).toBe(true);
    expect(b.isHeard("y")).toBe(false);

    store.set("wx-srv-voice-heard", "{not json");
    expect(createHeardStore(win, () => 7_000_000).since()).toBe(7000);
  });
});

describe("unheard voice notes", () => {
  it("saves a streamed listen after retrying the first failed history request", async () => {
    stubLayout(new Set(["1"]));
    const note = voiceMessage(1, "Cupcake", "a1");
    getHistory.mockRejectedValueOnce(new Error("offline"));
    const { view } = await mount([note], new Map(), { scope: "a", cursor: 0, ids: [] });
    view.handleStreamEvent({ type: "message", message: note });
    view.element.querySelector("audio")!.dispatchEvent(new Event("ended"));
    expect(markVoiceHeard).not.toHaveBeenCalled();
    view.element.querySelector<HTMLButtonElement>(".wx-srv-history-error button")!.click();
    await flush();
    expect(view.voiceCursor).toBe(0);
    expect(markVoiceHeard).toHaveBeenCalledExactlyOnceWith(SESSION, ["a1"]);
    expect(view.element.querySelector<HTMLButtonElement>(".wx-srv-unheard-tab")!.hidden).toBe(true);
    view.teardown();
  });

  it.each(["stale snapshot", "expired token"])("refreshes an older page that crossed a renewal and missed another tab's read (%s)", async (outcome) => {
    stubLayout(new Set(["1"]));
    const older = voiceMessage(1, "Cupcake", "a1");
    const latest = voiceMessage(2, "Josh", "mine");
    const page = (cursor: number) => ({
      messages: [latest], hasMore: true, cursor: 2, voiceHeard: { scope: "a", cursor, ids: [] },
    });
    const win = memoryWindow();
    let intersect!: IntersectionObserverCallback;
    Object.defineProperty(win, "IntersectionObserver", { value: class {
      constructor(callback: IntersectionObserverCallback) { intersect = callback; }
      observe() {}
      disconnect() {}
    } });
    const view = mountServerThread({ identity: identity(), hooks: hooks(), win, onSettings: vi.fn() });
    document.body.appendChild(view.element);
    getHistory.mockResolvedValueOnce(page(0));
    await view.attach(SESSION);
    let release!: () => void;
    getHistory.mockReturnValueOnce(new Promise((resolve, reject) => {
      release = () => {
        if (outcome === "expired token") reject(new ServerLockedError());
        else resolve({
          messages: [older], hasMore: false, cursor: 2, voiceHeard: { scope: "a", cursor: null, ids: [] },
        });
      };
    }));
    intersect([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver);
    const renewed = { ...SESSION, token: "renewed" };
    getHistory.mockResolvedValueOnce(page(1)).mockResolvedValueOnce({
      messages: [older], hasMore: false, cursor: 2, voiceHeard: { scope: "a", cursor: null, ids: ["a1"] },
    });
    await view.attach(renewed);
    release();
    await flush();
    expect(view.element.querySelector('[data-message-seq="1"]')).not.toBeNull();
    expect(view.element.querySelector<HTMLButtonElement>(".wx-srv-unheard-tab")!.hidden).toBe(true);
    expect(getHistory).toHaveBeenLastCalledWith(renewed, { before: 2, limit: 50 });
    view.teardown();
  });

  it("recovers a remote read on a streamed note older than the first retry page", async () => {
    stubLayout(new Set(["1"]));
    const note = voiceMessage(1, "Cupcake", "a1");
    const newer = Array.from({ length: 50 }, (_, index) => voiceMessage(index + 2, "Josh", "mine" + index));
    getHistory.mockRejectedValueOnce(new Error("offline"));
    const { view } = await mount(newer, new Map(), { scope: "a", cursor: 5, ids: [] });
    view.handleStreamEvent({ type: "message", message: note });
    const tab = view.element.querySelector<HTMLButtonElement>(".wx-srv-unheard-tab")!;
    expect(tab.hidden).toBe(false);
    getHistory.mockResolvedValueOnce({
      messages: newer, hasMore: true, cursor: 51, voiceHeard: { scope: "a", cursor: 5, ids: [] },
    }).mockResolvedValueOnce({
      messages: [note], hasMore: false, cursor: 51, voiceHeard: { scope: "a", cursor: null, ids: ["a1"] },
    });
    view.element.querySelector<HTMLButtonElement>(".wx-srv-history-error button")!.click();
    await flush();
    expect(view.voiceCursor).toBe(5);
    expect(tab.hidden).toBe(true);
    expect(markVoiceHeard).not.toHaveBeenCalled();
    view.teardown();
  });

  it("keeps the visible read interval through unrelated incoming messages", async () => {
    vi.useFakeTimers();
    const original = document.elementFromPoint;
    try {
      stubLayout(new Set());
      const note = voiceMessage(1, "Cupcake", "a1");
      const words: Message = { ...note, attachments: [{ ...note.attachments[0]!, transcript: { status: "done", text: "Words" } }] };
      document.elementFromPoint = () => document.querySelector(".wx-srv-transcript-text");
      const { view } = await mount([words], new Map(), { scope: "a", cursor: 0, ids: [] });
      await vi.advanceTimersByTimeAsync(600);
      view.handleStreamEvent({ type: "message", message: voiceMessage(2, "Josh", "mine") });
      await vi.advanceTimersByTimeAsync(500);
      expect(markVoiceHeard).toHaveBeenCalledExactlyOnceWith(SESSION, ["a1"]);
      view.teardown();
    } finally {
      document.elementFromPoint = original;
      vi.useRealTimers();
    }
  });

  it("keeps the unread list's read interval when the covered thread scrolls", async () => {
    vi.useFakeTimers();
    const original = document.elementFromPoint;
    try {
      stubLayout(new Set(["1"]));
      const note = voiceMessage(1, "Cupcake", "a1");
      const words: Message = { ...note, attachments: [{ ...note.attachments[0]!, transcript: { status: "done", text: "Words" } }] };
      const { view } = await mount([words], new Map(), { scope: "a", cursor: 0, ids: [] });
      const list = view.element.querySelector<HTMLElement>(".wx-srv-unheard-list")!;
      document.elementFromPoint = () => list.querySelector(".wx-srv-transcript-text");
      view.element.querySelector<HTMLButtonElement>(".wx-srv-unheard-tab")!.click();
      await vi.advanceTimersByTimeAsync(650);
      view.element.querySelector(".wx-srv-thread")!.dispatchEvent(new Event("scroll"));
      await vi.advanceTimersByTimeAsync(400);
      expect(markVoiceHeard).toHaveBeenCalledExactlyOnceWith(SESSION, ["a1"]);
      view.teardown();
    } finally {
      document.elementFromPoint = original;
      vi.useRealTimers();
    }
  });

  it("counts a transcript newly visible after the phone keyboard closes without scrolling", async () => {
    vi.useFakeTimers();
    const original = document.elementFromPoint;
    try {
      stubLayout(new Set());
      const note = voiceMessage(1, "Cupcake", "a1");
      const words: Message = { ...note, attachments: [{ ...note.attachments[0]!, transcript: { status: "done", text: "Words" } }] };
      getHistory.mockResolvedValue({ messages: [words], hasMore: false, cursor: 0, voiceHeard: { scope: "a", cursor: 0, ids: [] } });
      const win = memoryWindow();
      const resized: ResizeObserverCallback[] = [];
      Object.defineProperty(win, "ResizeObserver", { value: class {
        constructor(private callback: ResizeObserverCallback) {}
        observe(target: Element) {
          if (target.classList.contains("wx-srv-thread")) resized.push(this.callback);
        }
        disconnect() {}
      } });
      const view = mountServerThread({ identity: identity(), hooks: hooks(), win, onSettings: vi.fn() });
      document.body.appendChild(view.element);
      const thread = view.element.querySelector<HTMLElement>(".wx-srv-thread")!;
      let bottom = 190;
      Object.defineProperty(thread, "getBoundingClientRect", { value: () => new DOMRect(0, 100, 300, bottom - 100) });
      document.elementFromPoint = () => view.element.querySelector(".wx-srv-transcript-text");
      await view.attach(SESSION);
      await vi.advanceTimersByTimeAsync(2000);
      expect(markVoiceHeard).not.toHaveBeenCalled();
      bottom = 600;
      const resizedThread: ResizeObserverEntry = {
        target: thread, contentRect: thread.getBoundingClientRect(),
        borderBoxSize: [], contentBoxSize: [], devicePixelContentBoxSize: [],
      };
      for (const callback of resized) callback([resizedThread], {} as ResizeObserver);
      await vi.advanceTimersByTimeAsync(999);
      expect(markVoiceHeard).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(markVoiceHeard).toHaveBeenCalledExactlyOnceWith(SESSION, ["a1"]);
      view.teardown();
    } finally {
      document.elementFromPoint = original;
      vi.useRealTimers();
    }
  });

  it("starts reading on return from a canvas even if the chat never scrolls", async () => {
    vi.useFakeTimers();
    const original = document.elementFromPoint;
    try {
      stubLayout(new Set());
      const layout = vi.mocked(HTMLElement.prototype.getBoundingClientRect).getMockImplementation()!;
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
        return this.closest(".wx-srv-thread-wrap[hidden]") ? new DOMRect() : layout.call(this);
      });
      const canvas = { ...voiceMessage(1, "Josh", "canvas"), attachments: [], canvas: true };
      const note = voiceMessage(2, "Cupcake", "a2");
      const { view } = await mount([canvas, note], new Map(), { scope: "a", cursor: 0, ids: [] });
      document.elementFromPoint = () => view.element.querySelector(".wx-srv-transcript-text");
      view.element.querySelector<HTMLButtonElement>(".wx-srv-canvas-open")!.click();
      expect(view.element.querySelector(".wx-srv-thread-wrap[hidden]")).not.toBeNull();
      view.handleStreamEvent({ type: "message_updated", message: {
        ...note, attachments: [{ ...note.attachments[0]!, transcript: { status: "done", text: "Words" } }],
      } });
      await vi.advanceTimersByTimeAsync(2000);
      expect(markVoiceHeard).not.toHaveBeenCalled();
      view.element.querySelector<HTMLButtonElement>(".wx-srv-tab-chat")!.click();
      await vi.advanceTimersByTimeAsync(999);
      expect(markVoiceHeard).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(markVoiceHeard).toHaveBeenCalledExactlyOnceWith(SESSION, ["a2"]);
      view.teardown();
    } finally {
      document.elementFromPoint = original;
      vi.useRealTimers();
    }
  });

  it("counts a transcript exposed by closing an overlay without scrolling", async () => {
    vi.useFakeTimers();
    const original = document.elementFromPoint;
    try {
      stubLayout(new Set());
      const note = voiceMessage(1, "Cupcake", "a1");
      const words: Message = { ...note, attachments: [{ ...note.attachments[0]!, transcript: { status: "done", text: "Words" } }] };
      document.elementFromPoint = () => document.body;
      const { view } = await mount([words], new Map(), { scope: "a", cursor: 0, ids: [] });
      await vi.advanceTimersByTimeAsync(2000);
      expect(markVoiceHeard).not.toHaveBeenCalled();
      document.elementFromPoint = () => view.element.querySelector(".wx-srv-transcript-text");
      await vi.advanceTimersByTimeAsync(500);
      expect(markVoiceHeard).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1500);
      expect(markVoiceHeard).toHaveBeenCalledExactlyOnceWith(SESSION, ["a1"]);
      view.teardown();
    } finally {
      document.elementFromPoint = original;
      vi.useRealTimers();
    }
  });
  it("counts an expanded transcript in the unread list without counting the covered thread", async () => {
    vi.useFakeTimers();
    const original = document.elementFromPoint;
    try {
      stubLayout(new Set(["1", "2"]));
      const note = voiceMessage(1, "Cupcake", "a1");
      const words: Message = { ...note, attachments: [{ ...note.attachments[0]!, transcript: { status: "done", text: "Words" } }] };
      const { view } = await mount([words, voiceMessage(2, "Cupcake", "a2")], new Map(), { scope: "a", cursor: 0, ids: [] });
      view.element.querySelector<HTMLButtonElement>(".wx-srv-unheard-tab")!.click();
      const list = view.element.querySelector<HTMLElement>(".wx-srv-unheard-list")!;
      document.elementFromPoint = () => list;
      await vi.advanceTimersByTimeAsync(1200);
      expect(markVoiceHeard).not.toHaveBeenCalled();
      document.elementFromPoint = () => list.querySelector(".wx-srv-transcript-text");
      list.dispatchEvent(new Event("scroll"));
      await vi.advanceTimersByTimeAsync(1200);
      expect(markVoiceHeard).toHaveBeenCalledExactlyOnceWith(SESSION, ["a1"]);
      // A reader should still be able to finish the paragraph. Removing it
      // immediately could pull the next unread transcript under the pointer.
      expect(list.querySelector(".wx-srv-transcript-text")?.textContent).toBe("Words");
      const text = list.querySelector<HTMLElement>(".wx-srv-transcript-text")!;
      Object.defineProperty(text, "getBoundingClientRect", { value: () => ({ top: -100, bottom: -20, height: 80 }) });
      list.dispatchEvent(new Event("scroll"));
      expect(list.querySelectorAll(".wx-srv-unheard-item")).toHaveLength(1);
      view.teardown();
    } finally {
      document.elementFromPoint = original;
      vi.useRealTimers();
    }
  });

  it("keeps Dismiss all available for a list of already counted, visible paragraphs", async () => {
    vi.useFakeTimers();
    const original = document.elementFromPoint;
    try {
      stubLayout(new Set(["1"]));
      const note = voiceMessage(1, "Cupcake", "a1");
      const words: Message = { ...note, attachments: [{ ...note.attachments[0]!, transcript: { status: "done", text: "Words" } }] };
      const { view } = await mount([words], new Map(), { scope: "a", cursor: 0, ids: [] });
      const list = view.element.querySelector<HTMLElement>(".wx-srv-unheard-list")!;
      document.elementFromPoint = () => list.querySelector(".wx-srv-transcript-text");
      view.element.querySelector<HTMLButtonElement>(".wx-srv-unheard-tab")!.click();
      await vi.advanceTimersByTimeAsync(1200);
      expect(markVoiceHeard).toHaveBeenCalledExactlyOnceWith(SESSION, ["a1"]);
      const all = view.element.querySelector<HTMLButtonElement>(".wx-srv-unheard-dismiss-all")!;
      expect(all.hidden).toBe(false);
      all.click();
      expect(list.childElementCount).toBe(0);
      expect(all.hidden).toBe(true);
      expect(markVoiceHeard).toHaveBeenCalledExactlyOnceWith(SESSION, ["a1"]);
      view.teardown();
    } finally {
      document.elementFromPoint = original;
      vi.useRealTimers();
    }
  });

  it("starts a fresh read window on return from a background transcript update", async () => {
    vi.useFakeTimers();
    const original = document.elementFromPoint;
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    try {
      stubLayout(new Set());
      const note = voiceMessage(1, "Cupcake", "a1");
      const { view } = await mount([note], new Map(), { scope: "a", cursor: 0, ids: [] });
      document.elementFromPoint = () => view.element.querySelector(".wx-srv-transcript-text");
      view.handleStreamEvent({ type: "message_updated", message: {
        ...note, attachments: [{ ...note.attachments[0]!, transcript: { status: "done", text: "Words" } }],
      } });
      await vi.advanceTimersByTimeAsync(1500);
      expect(markVoiceHeard).not.toHaveBeenCalled();
      hidden.mockReturnValue(false);
      document.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(800);
      hidden.mockReturnValue(true);
      document.dispatchEvent(new Event("visibilitychange"));
      hidden.mockReturnValue(false);
      document.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(500);
      expect(markVoiceHeard).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(600);
      expect(markVoiceHeard).toHaveBeenCalledExactlyOnceWith(SESSION, ["a1"]);
      view.teardown();
    } finally {
      document.elementFromPoint = original;
      vi.useRealTimers();
    }
  });

  it("counts visible words retained after a failed re-transcription", async () => {
    vi.useFakeTimers();
    const original = document.elementFromPoint;
    try {
      stubLayout(new Set());
      const note = voiceMessage(1, "Cupcake", "a1");
      const message: Message = { ...note, attachments: [{ ...note.attachments[0]!, transcript: { status: "failed", text: "Prior words" } }] };
      document.elementFromPoint = () => document.querySelector(".wx-srv-transcript-text");
      const { view } = await mount([message], new Map(), { scope: "a", cursor: 0, ids: [] });
      await vi.advanceTimersByTimeAsync(1200);
      expect(markVoiceHeard).toHaveBeenCalledExactlyOnceWith(SESSION, ["a1"]);
      view.teardown();
    } finally {
      document.elementFromPoint = original;
      vi.useRealTimers();
    }
  });

  it("keeps the visible paragraph in place when a signature renews after reading", async () => {
    vi.useFakeTimers();
    const original = document.elementFromPoint;
    try {
      stubLayout(new Set(["1"]));
      const note = voiceMessage(1, "Cupcake", "a1");
      const words: Message = { ...note, attachments: [{ ...note.attachments[0]!, transcript: { status: "done", text: "Words" } }] };
      const { view } = await mount([words], new Map(), { scope: "a", cursor: 0, ids: [] });
      const list = view.element.querySelector<HTMLElement>(".wx-srv-unheard-list")!;
      document.elementFromPoint = () => list.querySelector(".wx-srv-transcript-text");
      view.element.querySelector<HTMLButtonElement>(".wx-srv-unheard-tab")!.click();
      await vi.advanceTimersByTimeAsync(1200);
      const item = list.querySelector<HTMLElement>(".wx-srv-unheard-item")!;
      expect(markVoiceHeard).toHaveBeenCalledExactlyOnceWith(SESSION, ["a1"]);
      view.handleStreamEvent({ type: "message_updated", message: {
        ...words, attachments: [{ ...words.attachments[0]!, urls: { play: "/renewed" } }],
      } });
      expect(item.isConnected).toBe(true);
      expect(item.querySelector("audio")?.getAttribute("src")).toBe("/renewed");
      expect(item.querySelector(".wx-srv-transcript-text")?.textContent).toBe("Words");
      view.teardown();
    } finally {
      document.elementFromPoint = original;
      vi.useRealTimers();
    }
  });

  it("removes deleted quotes and updates reactions on a heard note still playing in the list", async () => {
    stubLayout(new Set(["2"]));
    const target = { ...voiceMessage(1, "Josh", "a1"), text: "Erased words", attachments: [] };
    const note: Message = {
      ...voiceMessage(2, "Cupcake", "a2"),
      replyTo: { seq: 1, sender: "Josh", text: target.text, truncated: false, media: null },
    };
    const { view } = await mount([target, note], new Map(), { scope: "a", cursor: 0, ids: [] });
    view.element.querySelector<HTMLButtonElement>(".wx-srv-unheard-tab")!.click();
    const item = view.element.querySelector<HTMLElement>(".wx-srv-unheard-item")!;
    const audio = item.querySelector("audio")!;
    Object.defineProperty(audio, "paused", { value: false });
    view.handleStreamEvent({ type: "voice_heard", cursor: 1, ids: ["a2"] });
    expect(item.querySelector(".wx-srv-quote")?.textContent).toContain("Erased words");
    view.handleStreamEvent({ type: "message_deleted", seq: 1 });
    expect(item.querySelector(".wx-srv-quote")).toBeNull();
    view.handleStreamEvent({ type: "message_updated", message: {
      ...note, replyTo: null, reactions: [{ emoji: "❤️", count: 1, senders: ["Cupcake"] }],
    } });
    expect(item.querySelector(".wx-srv-reaction-chip")).not.toBeNull();
    expect(item.querySelector("audio")).toBe(audio);
    expect(audio.isConnected).toBe(true);
    view.teardown();
  });

  it("keeps a playing video in a mixed message through Dismiss all until it pauses", async () => {
    stubLayout(new Set(["1"]));
    const note = voiceMessage(1, "Cupcake", "a1");
    const mixed: Message = { ...note, attachments: [
      note.attachments[0]!,
      { ...note.attachments[0]!, id: "v1", kind: "video", urls: { play: "/video" } },
    ] };
    const { view } = await mount([mixed], new Map(), { scope: "a", cursor: 0, ids: [] });
    view.element.querySelector<HTMLButtonElement>(".wx-srv-unheard-tab")!.click();
    const video = view.element.querySelector<HTMLVideoElement>(".wx-srv-unheard-item video")!;
    let paused = false;
    Object.defineProperty(video, "paused", { get: () => paused });
    view.element.querySelector<HTMLButtonElement>(".wx-srv-unheard-dismiss-all")!.click();
    expect(markVoiceHeard).toHaveBeenCalledExactlyOnceWith(SESSION, ["a1"]);
    expect(video.isConnected).toBe(true);
    paused = true;
    video.dispatchEvent(new Event("pause"));
    expect(video.isConnected).toBe(false);
    view.teardown();
  });

  it("waits for the final pause after a dismissed player resumes alongside another player", async () => {
    stubLayout(new Set(["1"]));
    const note = voiceMessage(1, "Cupcake", "a1");
    const mixed: Message = { ...note, attachments: [
      note.attachments[0]!,
      { ...note.attachments[0]!, id: "v1", kind: "video", urls: { play: "/video" } },
    ] };
    const { view } = await mount([mixed], new Map(), { scope: "a", cursor: 0, ids: [] });
    view.element.querySelector<HTMLButtonElement>(".wx-srv-unheard-tab")!.click();
    const item = view.element.querySelector(".wx-srv-unheard-item")!;
    const video = item.querySelector("video")!;
    const audio = item.querySelector("audio")!;
    let audioPaused = false;
    let videoPaused = false;
    Object.defineProperty(audio, "paused", { get: () => audioPaused });
    Object.defineProperty(video, "paused", { get: () => videoPaused });
    view.element.querySelector<HTMLButtonElement>(".wx-srv-unheard-dismiss-all")!.click();
    audioPaused = true;
    audio.dispatchEvent(new Event("pause"));
    expect(item.isConnected).toBe(true);
    audioPaused = false;
    audio.dispatchEvent(new Event("play"));
    videoPaused = true;
    video.dispatchEvent(new Event("ended"));
    expect(item.isConnected).toBe(true);
    audioPaused = true;
    audio.dispatchEvent(new Event("pause"));
    expect(item.isConnected).toBe(false);
    expect(markVoiceHeard).toHaveBeenCalledExactlyOnceWith(SESSION, ["a1"]);
    view.teardown();
  });

  it("preserves a playing voice note in a mixed message across a signature renewal", async () => {
    stubLayout(new Set(["1"]));
    const note = voiceMessage(1, "Cupcake", "a1");
    const mixed: Message = { ...note, attachments: [
      { ...note.attachments[0]!, id: "p1", kind: "photo", urls: { full: "/photo" } },
      { ...note.attachments[0]!, id: "v1", kind: "video", urls: { play: "/video" } },
      note.attachments[0]!,
    ] };
    const voiceHeard = { scope: "a", cursor: 0, ids: [] };
    const { view } = await mount([mixed], new Map(), voiceHeard);
    view.element.querySelector<HTMLButtonElement>(".wx-srv-unheard-tab")!.click();
    const item = view.element.querySelector<HTMLElement>(".wx-srv-unheard-item")!;
    const audio = item.querySelector("audio")!;
    let paused = false;
    Object.defineProperty(audio, "paused", { get: () => paused });
    const renewed: Message = { ...mixed, attachments: [
      { ...mixed.attachments[0]!, urls: { full: "/new-photo" } },
      { ...mixed.attachments[1]!, urls: { play: "/new-video" } },
      { ...mixed.attachments[2]!, urls: { play: "/new-voice" } },
    ] };
    getHistory.mockResolvedValueOnce({ messages: [renewed], hasMore: false, cursor: 0, voiceHeard });
    await view.attach({ ...SESSION, token: "renewed" });
    expect(audio.isConnected).toBe(true);
    expect(audio.getAttribute("src")).toBe("/v");
    expect(item.querySelector("img")?.getAttribute("src")).toBe("/new-photo");
    expect(item.querySelector("video")?.getAttribute("src")).toBe("/new-video");
    paused = true;
    audio.dispatchEvent(new Event("pause"));
    expect(audio.getAttribute("src")).toBe("/new-voice");
    view.teardown();
  });

  it.each([true, false])("refreshes the open lightbox for the selected photo during mixed media renewal (paused=%s)", async (paused) => {
    const note = voiceMessage(1, "Cupcake", "a1");
    const mixed: Message = { ...note, attachments: [
      { ...note.attachments[0]!, kind: "photo", id: "first", urls: { full: "/first" } },
      note.attachments[0]!,
      { ...note.attachments[0]!, kind: "photo", id: "second", urls: { full: "/second", thumb: "/small" } },
    ] };
    const voiceHeard = { scope: "a", cursor: 0, ids: [] };
    const { view } = await mount([mixed], new Map(), voiceHeard);
    const audio = view.element.querySelector("audio")!;
    Object.defineProperty(audio, "paused", { value: paused });
    const second = view.element.querySelectorAll<HTMLButtonElement>(".wx-srv-photo-thumb")[1]!;
    second.click();
    const image = document.querySelector(".wx-chat-lightbox img")!;
    expect(image.getAttribute("src")).toBe("/second");
    const renewed: Message = { ...mixed, attachments: [
      { ...mixed.attachments[0]!, urls: { full: "/first-new" } },
      { ...mixed.attachments[1]!, urls: { play: "/voice-new" } },
      { ...mixed.attachments[2]!, urls: { full: "/second-new", thumb: "/small-new" } },
    ] };
    getHistory.mockResolvedValueOnce({ messages: [renewed], hasMore: false, cursor: 0, voiceHeard });
    await view.attach({ ...SESSION, token: "renewed" });
    expect(audio.isConnected).toBe(true);
    expect(second.querySelector("img")?.getAttribute("src")).toBe("/small-new");
    expect(image.isConnected).toBe(true);
    expect(image.getAttribute("src")).toBe("/second-new");
    view.teardown();
  });

  it("preserves paused mixed media positions through renewal in both views", async () => {
    stubLayout(new Set(["1"]));
    const note = voiceMessage(1, "Cupcake", "a1");
    const mixed: Message = { ...note, attachments: [
      note.attachments[0]!,
      { ...note.attachments[0]!, id: "v1", kind: "video", urls: { play: "/video", poster: "/poster" } },
    ] };
    const voiceHeard = { scope: "a", cursor: 0, ids: [] };
    const { view } = await mount([mixed], new Map(), voiceHeard);
    view.element.querySelector<HTMLButtonElement>(".wx-srv-unheard-tab")!.click();
    const players = Array.from(view.element.querySelectorAll<HTMLMediaElement>("audio, video"));
    expect(players).toHaveLength(4);
    for (const player of players) player.currentTime = player.tagName === "AUDIO" ? 12 : 25;
    const renewed: Message = { ...mixed, attachments: [
      { ...mixed.attachments[0]!, urls: { play: "/new-voice" } },
      { ...mixed.attachments[1]!, urls: { play: "/new-video", poster: "/new-poster" } },
    ] };
    getHistory.mockResolvedValueOnce({ messages: [renewed], hasMore: false, cursor: 0, voiceHeard });
    await view.attach({ ...SESSION, token: "renewed" });
    for (const player of players) {
      const voice = player.tagName === "AUDIO";
      expect(player.isConnected).toBe(true);
      expect(player.paused).toBe(true);
      expect(player.currentTime).toBe(voice ? 12 : 25);
      expect(player.getAttribute("src")).toBe(voice ? "/new-voice" : "/new-video");
      if (!voice) expect(player.getAttribute("poster")).toBe("/new-poster");
    }
    view.teardown();
  });

  it("keeps a playing note in the list when another participant reacts", async () => {
    stubLayout(new Set(["1"]));
    const note = voiceMessage(1, "Cupcake", "a1");
    const { view } = await mount([note], new Map(), { scope: "a", cursor: 0, ids: [] });
    view.element.querySelector<HTMLButtonElement>(".wx-srv-unheard-tab")!.click();
    const item = view.element.querySelector<HTMLElement>(".wx-srv-unheard-item")!;
    const audio = item.querySelector("audio")!;
    Object.defineProperty(audio, "paused", { value: false });
    view.handleStreamEvent({ type: "message_updated", message: {
      ...note, reactions: [{ emoji: "❤️", count: 1, senders: ["Cupcake"] }],
    } });
    expect(item.isConnected).toBe(true);
    expect(item.querySelector("audio")).toBe(audio);
    expect(item.querySelector(".wx-srv-reaction-chip")).not.toBeNull();
    view.teardown();
  });

  it("preserves both players when a reaction and a signature change arrive together", async () => {
    stubLayout(new Set(["1"]));
    const note = voiceMessage(1, "Cupcake", "a1");
    const { view } = await mount([note], new Map(), { scope: "a", cursor: 0, ids: [] });
    view.element.querySelector<HTMLButtonElement>(".wx-srv-unheard-tab")!.click();
    const players = Array.from(view.element.querySelectorAll("audio"));
    expect(players).toHaveLength(2);
    for (const player of players) Object.defineProperty(player, "paused", { value: false });
    view.handleStreamEvent({ type: "message_updated", message: {
      ...note, reactions: [{ emoji: "❤️", count: 1, senders: ["Cupcake"] }],
      attachments: [{ ...note.attachments[0]!, urls: { play: "/new-signature" } }],
    } });
    expect(players.every((player) => player.isConnected)).toBe(true);
    expect(view.element.querySelectorAll(".wx-srv-reaction-chip")).toHaveLength(2);
    view.teardown();
  });

  it("discards a pending voice URL on lock even if a pause arrives late", async () => {
    const note = voiceMessage(1, "Cupcake", "a1");
    const voiceHeard = { scope: "a", cursor: 0, ids: [] };
    const { view } = await mount([note], new Map(), voiceHeard);
    const audio = view.element.querySelector<HTMLAudioElement>("audio")!;
    let paused = false;
    Object.defineProperty(audio, "paused", { get: () => paused });
    getHistory.mockResolvedValueOnce({ messages: [{
      ...note, attachments: [{ ...note.attachments[0]!, urls: { play: "/renewed" } }],
    }], hasMore: false, cursor: 0, voiceHeard });
    await view.attach({ ...SESSION, token: "renewed" });
    expect(view.element.querySelector("audio")).toBe(audio);
    view.detach();
    paused = true;
    audio.dispatchEvent(new Event("pause"));
    expect(audio.hasAttribute("src")).toBe(false);
    view.teardown();
  });

  it("keeps a playing note through a replacement signature and uses the new URL after pause", async () => {
    stubLayout(new Set(["1"]));
    const note = voiceMessage(1, "Cupcake", "a1");
    const voiceHeard = { scope: "a", cursor: 0, ids: [] };
    const { view } = await mount([note], new Map(), voiceHeard);
    view.element.querySelector<HTMLButtonElement>(".wx-srv-unheard-tab")!.click();
    const item = view.element.querySelector<HTMLElement>(".wx-srv-unheard-item")!;
    const audio = item.querySelector("audio")!;
    const threadAudio = view.element.querySelector<HTMLAudioElement>(".wx-srv-message-list audio")!;
    let paused = false;
    Object.defineProperty(audio, "paused", { get: () => paused });
    Object.defineProperty(threadAudio, "paused", { get: () => paused });
    getHistory.mockResolvedValueOnce({ messages: [{
      ...note, attachments: [{ ...note.attachments[0]!, urls: { play: "/renewed" } }],
    }], hasMore: false, cursor: 0, voiceHeard });
    await view.attach({ ...SESSION, token: "renewed" });
    expect(view.element.querySelector(".wx-srv-message-list audio")).toBe(threadAudio);
    expect(item.isConnected).toBe(true);
    expect(item.querySelector("audio")).toBe(audio);
    expect(audio.getAttribute("src")).toBe("/v");
    paused = true;
    audio.dispatchEvent(new Event("pause"));
    threadAudio.dispatchEvent(new Event("pause"));
    expect(threadAudio.getAttribute("src")).toBe("/renewed");
    expect(view.element.querySelector(".wx-srv-unheard-item audio")?.getAttribute("src")).toBe("/renewed");
    view.teardown();
  });

  it("does not lock a replacement session on a late transcription rejection", async () => {
    getUsage.mockResolvedValue({ transcriptionAvailable: true });
    const { view, lockHooks } = await mount([voiceMessage(1, "Cupcake", "a1")], new Map(), { scope: "a", cursor: 0, ids: [] });
    let fail!: (error: Error) => void;
    transcribeAttachment.mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }));
    view.element.querySelector<HTMLButtonElement>(".wx-srv-transcript-start")!.click();
    await view.attach({ ...SESSION, token: "renewed" });
    fail(new ServerLockedError());
    await flush();
    expect(lockHooks.lockNow).not.toHaveBeenCalled();
    view.teardown();
  });

  it("a superseded save cannot lock a renewed session while its history is pending", async () => {
    stubLayout(new Set(["1"]));
    const messages = [voiceMessage(1, "Cupcake", "a1")];
    const voiceHeard = { scope: "a", cursor: 0, ids: [] };
    const { view, lockHooks } = await mount(messages, new Map(), voiceHeard);
    let reject!: (error: Error) => void;
    markVoiceHeard.mockReturnValueOnce(new Promise<void>((_, fail) => { reject = fail; }));
    view.element.querySelector<HTMLButtonElement>(".wx-srv-unheard-tab")!.click();
    view.element.querySelector<HTMLButtonElement>(".wx-srv-unheard-dismiss")!.click();
    let release!: () => void;
    getHistory.mockReturnValueOnce(new Promise((resolve) => {
      release = () => resolve({ messages, hasMore: false, cursor: 0, voiceHeard });
    }));
    const refresh = view.attach({ ...SESSION, token: "replacement" });
    reject(new ServerLockedError());
    await flush();
    release();
    await refresh;
    expect(lockHooks.lockNow).not.toHaveBeenCalled();
    expect(markVoiceHeard).toHaveBeenLastCalledWith({ ...SESSION, token: "replacement" }, ["a1"]);
    view.teardown();
  });

  it("combines the account snapshot, live reads and Dismiss all without swallowing new arrivals", async () => {
    stubLayout(new Set(["1", "2", "3", "4", "5", "6"]));
    const notes = [1, 2, 3, 4].map((seq) => voiceMessage(seq, "Cupcake", "a" + seq));
    const { view } = await mount([...notes, voiceMessage(5, "Josh", "mine")], new Map(), {
      scope: "account", cursor: 5, ids: ["a1"],
    });
    const tab = view.element.querySelector<HTMLButtonElement>(".wx-srv-unheard-tab")!;
    expect(tab.textContent).toBe("3 unread voice notes");
    tab.click();
    const overlay = view.element.querySelector<HTMLElement>(".wx-srv-unheard-view")!;
    view.handleStreamEvent({ type: "voice_heard", ids: ["a2"], cursor: 6 });
    expect(overlay.querySelectorAll(".wx-srv-unheard-item")).toHaveLength(2);
    const all = overlay.querySelector<HTMLButtonElement>(".wx-srv-unheard-dismiss-all")!;
    all.click();
    expect(overlay.querySelectorAll(".wx-srv-unheard-item")).toHaveLength(0);
    expect(all.hidden).toBe(true);
    expect(markVoiceHeard).toHaveBeenCalledExactlyOnceWith(SESSION, ["a3", "a4"]);
    view.handleStreamEvent({ type: "message", message: voiceMessage(6, "Cupcake", "new") });
    expect(overlay.querySelectorAll(".wx-srv-unheard-item")).toHaveLength(1);
    expect(all.hidden).toBe(false);
    view.teardown();
  });

  it("shows a tab counting unheard notes that scrolled off the top, never your own", async () => {
    stubLayout(new Set(["1", "2", "3"]));
    const { view } = await mount([
      voiceMessage(1, "Cupcake", "a1"),
      voiceMessage(2, "Cupcake", "a2"),
      voiceMessage(3, "Josh", "mine"),
    ]);
    const tab = view.element.querySelector<HTMLButtonElement>(".wx-srv-unheard-tab")!;
    expect(tab.hidden).toBe(false);
    expect(tab.textContent).toBe("2 unread voice notes");
    view.teardown();
  });

  it("stays hidden while every unheard note is still on screen", async () => {
    stubLayout(new Set());
    const { view } = await mount([voiceMessage(1, "Cupcake", "a1")]);
    expect(view.element.querySelector<HTMLButtonElement>(".wx-srv-unheard-tab")!.hidden).toBe(true);
    view.teardown();
  });

  it("ignores notes from before this device first ran the feature", async () => {
    stubLayout(new Set(["1"]));
    const { view } = await mount([voiceMessage(1, "Cupcake", "old", -1000)]);
    expect(view.element.querySelector<HTMLButtonElement>(".wx-srv-unheard-tab")!.hidden).toBe(true);
    view.teardown();
  });

  it("opens a full-screen list of the same players; dismissing removes one and persists", async () => {
    stubLayout(new Set(["1", "2"]));
    const { view, store } = await mount([voiceMessage(1, "Cupcake", "a1"), voiceMessage(2, "Cupcake", "a2")]);
    view.element.querySelector<HTMLButtonElement>(".wx-srv-unheard-tab")!.click();
    const overlay = view.element.querySelector<HTMLElement>(".wx-srv-unheard-view")!;
    expect(overlay.hidden).toBe(false);
    const items = overlay.querySelectorAll(".wx-srv-unheard-item");
    expect(items).toHaveLength(2);
    expect(items[0]!.querySelector(".wx-srv-voice-skip-back")).not.toBeNull();
    expect(items[0]!.querySelector(".wx-srv-voice-scrub")).not.toBeNull();

    items[0]!.querySelector<HTMLButtonElement>(".wx-srv-unheard-dismiss")!.click();
    expect(overlay.querySelectorAll(".wx-srv-unheard-item")).toHaveLength(1);
    expect(JSON.parse(store.get("wx-srv-voice-heard")!).ids).toContain("a1");

    overlay.querySelector<HTMLButtonElement>(".wx-srv-unheard-close")!.click();
    expect(overlay.hidden).toBe(true);
    expect(view.element.querySelector<HTMLButtonElement>(".wx-srv-unheard-tab")!.textContent).toBe("1 unread voice note");
    view.teardown();
  });

  it("counts a note as listened at 90% of the way through", async () => {
    stubLayout(new Set(["1"]));
    const { view } = await mount([voiceMessage(1, "Cupcake", "a1")]);
    const thread = view.element.querySelector<HTMLElement>(".wx-srv-message-list")!;
    const audio = thread.querySelector<HTMLAudioElement>("audio")!;
    Object.defineProperty(audio, "duration", { value: 100, configurable: true });
    Object.defineProperty(audio, "paused", { value: false, configurable: true });
    audio.currentTime = 50;
    audio.dispatchEvent(new Event("timeupdate"));
    expect(view.element.querySelector<HTMLButtonElement>(".wx-srv-unheard-tab")!.hidden).toBe(false);
    audio.currentTime = 91;
    audio.dispatchEvent(new Event("timeupdate"));
    expect(view.element.querySelector<HTMLButtonElement>(".wx-srv-unheard-tab")!.hidden).toBe(true);
    view.teardown();
  });

  it("drops a listened note from the open list live, once it stops playing", async () => {
    stubLayout(new Set(["1", "2"]));
    const { view } = await mount([voiceMessage(1, "Cupcake", "a1"), voiceMessage(2, "Cupcake", "a2")]);
    view.element.querySelector<HTMLButtonElement>(".wx-srv-unheard-tab")!.click();
    const overlay = view.element.querySelector<HTMLElement>(".wx-srv-unheard-view")!;
    expect(overlay.querySelectorAll(".wx-srv-unheard-item")).toHaveLength(2);
    const audio = overlay.querySelector<HTMLAudioElement>(".wx-srv-unheard-item audio")!;
    Object.defineProperty(audio, "duration", { value: 100, configurable: true });
    let paused = false;
    Object.defineProperty(audio, "paused", { get: () => paused, configurable: true });
    audio.currentTime = 95;
    audio.dispatchEvent(new Event("timeupdate"));
    // Still playing: it must not vanish from under the listener.
    expect(overlay.querySelectorAll(".wx-srv-unheard-item")).toHaveLength(2);
    paused = true;
    audio.dispatchEvent(new Event("ended"));
    expect(overlay.querySelectorAll(".wx-srv-unheard-item")).toHaveLength(1);
    expect(overlay.querySelector<HTMLElement>(".wx-srv-unheard-item")!.dataset["messageSeq"]).toBe("2");
    view.teardown();
  });

  it("does not count dragging a paused note to the end as listening", async () => {
    stubLayout(new Set(["1"]));
    const { view } = await mount([voiceMessage(1, "Cupcake", "a1")]);
    const audio = view.element.querySelector<HTMLAudioElement>(".wx-srv-message-list audio")!;
    Object.defineProperty(audio, "duration", { value: 100, configurable: true });
    audio.currentTime = 99;
    audio.dispatchEvent(new Event("timeupdate"));
    expect(view.element.querySelector<HTMLButtonElement>(".wx-srv-unheard-tab")!.hidden).toBe(false);
    view.teardown();
  });

  it("counts a visible transcript in the chat, never one hidden behind another view", async () => {
    vi.useFakeTimers();
    const original = document.elementFromPoint;
    try {
      stubLayout(new Set());
      const note = voiceMessage(1, "Cupcake", "a1");
      const message = { ...note, attachments: [{ ...note.attachments[0]!, transcript: { status: "done" as const, text: "Words" } }] };
      document.elementFromPoint = () => document.body;
      const { view } = await mount([message], new Map(), { scope: "one", cursor: 0, ids: [] });
      await vi.advanceTimersByTimeAsync(2000);
      expect(markVoiceHeard).not.toHaveBeenCalled();
      document.elementFromPoint = () => view.element.querySelector(".wx-srv-transcript-text");
      view.element.querySelector(".wx-srv-thread")!.dispatchEvent(new Event("scroll"));
      await vi.advanceTimersByTimeAsync(2000);
      expect(markVoiceHeard).toHaveBeenCalledExactlyOnceWith(SESSION, ["a1"]);
      view.teardown();
    } finally {
      document.elementFromPoint = original;
      vi.useRealTimers();
    }
  });

  it("opening an existing transcript counts as reading it, but just receiving it does not", async () => {
    stubLayout(new Set(["1"]));
    const note = voiceMessage(1, "Cupcake", "a1");
    const message = { ...note, attachments: [{ ...note.attachments[0]!, transcript: { status: "done" as const, text: "Words" } }] };
    const { view } = await mount([message], new Map(), { scope: "one", cursor: 0, ids: [] });
    const tab = view.element.querySelector<HTMLButtonElement>(".wx-srv-unheard-tab")!;
    expect(tab.hidden).toBe(false);
    const toggle = () => view.element.querySelector<HTMLButtonElement>(".wx-srv-transcript-toggle")!.click();
    toggle();
    toggle();
    expect(markVoiceHeard).toHaveBeenCalledExactlyOnceWith(SESSION, ["a1"]);
    expect(tab.hidden).toBe(true);
    view.teardown();
  });

  it("asking for a transcript counts as dealt with", async () => {
    stubLayout(new Set(["1"]));
    getUsage.mockResolvedValue({ mediaAvailable: true, usedBytes: 0, quotaBytes: 10, freeBytes: 10, erasurePending: false, transcriptionAvailable: true });
    const { view } = await mount([voiceMessage(1, "Cupcake", "a1")]);
    const button = view.element.querySelector<HTMLButtonElement>(".wx-srv-message-list .wx-srv-transcript button");
    expect(button).not.toBeNull();
    button!.click();
    await flush();
    expect(view.element.querySelector<HTMLButtonElement>(".wx-srv-unheard-tab")!.hidden).toBe(true);
    view.teardown();
  });
});

describe("unheard voice notes: going to each one in the chat", () => {
  /** jsdom has no scrolling: record which bubble each jump scrolled to. */
  function trackScrolls(): string[] {
    const scrolled: string[] = [];
    Element.prototype.scrollIntoView = vi.fn(function (this: Element) {
      scrolled.push((this as HTMLElement).dataset["messageSeq"] ?? "?");
    });
    return scrolled;
  }

  function nav(view: { element: HTMLElement }) {
    const bar = view.element.querySelector<HTMLElement>(".wx-srv-unheard-nav")!;
    return {
      bar,
      prev: bar.querySelector<HTMLButtonElement>(".wx-srv-unheard-prev")!,
      next: bar.querySelector<HTMLButtonElement>(".wx-srv-unheard-next")!,
      pos: bar.querySelector<HTMLElement>(".wx-srv-unheard-pos")!,
      close: bar.querySelector<HTMLButtonElement>(".wx-srv-unheard-nav-close")!,
    };
  }

  function bubble(view: { element: HTMLElement }, seq: number): HTMLElement {
    return view.element.querySelector<HTMLElement>(`.wx-srv-message-list [data-message-seq="${seq}"]`)!;
  }

  /** Plays it past 90% (a paused note dragged to the end does not count as listened). */
  function listen(audio: HTMLAudioElement): void {
    Object.defineProperty(audio, "duration", { value: 100, configurable: true });
    Object.defineProperty(audio, "paused", { value: false, configurable: true });
    audio.currentTime = 95;
    audio.dispatchEvent(new Event("timeupdate"));
  }

  async function openListAndGoTo(view: { element: HTMLElement }, seq: number): Promise<void> {
    view.element.querySelector<HTMLButtonElement>(".wx-srv-unheard-tab")!.click();
    const item = view.element.querySelector<HTMLElement>(`.wx-srv-unheard-item[data-message-seq="${seq}"]`)!;
    item.querySelector<HTMLButtonElement>(".wx-srv-unheard-goto")!.click();
    await flush();
  }

  it("Go to message closes the list, scrolls the chat to that note and highlights it; a bar shows where it is", async () => {
    stubLayout(new Set(["1", "2", "3"]));
    const scrolled = trackScrolls();
    const { view } = await mount([voiceMessage(1, "Cupcake", "a1"), voiceMessage(2, "Cupcake", "a2"), voiceMessage(3, "Cupcake", "a3")]);
    expect(nav(view).bar.hidden).toBe(true);
    view.element.querySelector<HTMLButtonElement>(".wx-srv-unheard-tab")!.click();
    const goto = view.element.querySelector<HTMLButtonElement>('.wx-srv-unheard-item[data-message-seq="2"] .wx-srv-unheard-goto')!;
    expect(goto.textContent).toBe("Go to message");
    // It closes a view and moves the chat under the finger: a gesture boundary, like Back to chat.
    expect(goto.hasAttribute("data-srv-gesture-boundary")).toBe(true);
    goto.click();
    await flush();

    expect(view.element.querySelector<HTMLElement>(".wx-srv-unheard-view")!.hidden).toBe(true);
    expect(scrolled).toEqual(["2"]);
    expect(bubble(view, 2).classList.contains("wx-srv-bubble-highlighted")).toBe(true);
    const n = nav(view);
    expect(n.bar.hidden).toBe(false);
    expect(n.pos.textContent).toBe("2 of 3 unread voice notes");
    expect(n.prev.hidden).toBe(false);
    expect(n.next.hidden).toBe(false);
    // The count tab makes way for the bar.
    expect(view.element.querySelector<HTMLButtonElement>(".wx-srv-unheard-tab")!.hidden).toBe(true);
    view.teardown();
  });

  it("Previous and Next walk the unheard notes oldest to newest; at either end that button goes", async () => {
    stubLayout(new Set(["1", "2", "3"]));
    const scrolled = trackScrolls();
    const { view } = await mount([voiceMessage(1, "Cupcake", "a1"), voiceMessage(2, "Cupcake", "a2"), voiceMessage(3, "Cupcake", "a3")]);
    await openListAndGoTo(view, 2);
    const n = nav(view);
    n.next.click();
    expect(scrolled.at(-1)).toBe("3");
    expect(n.pos.textContent).toBe("3 of 3 unread voice notes");
    expect(n.next.hidden).toBe(true);
    expect(n.prev.hidden).toBe(false);
    n.prev.click();
    n.prev.click();
    expect(scrolled).toEqual(["2", "3", "2", "1"]);
    expect(n.pos.textContent).toBe("1 of 3 unread voice notes");
    expect(n.prev.hidden).toBe(true);
    expect(bubble(view, 1).classList.contains("wx-srv-bubble-highlighted")).toBe(true);
    view.teardown();
  });

  it("listening to the note keeps the bar for the rest; it goes once none are left; ✕ closes it", async () => {
    stubLayout(new Set(["1", "2"]));
    trackScrolls();
    const { view } = await mount([voiceMessage(1, "Cupcake", "a1"), voiceMessage(2, "Cupcake", "a2")]);
    await openListAndGoTo(view, 1);
    const n = nav(view);
    listen(bubble(view, 1).querySelector<HTMLAudioElement>("audio")!);
    expect(n.bar.hidden).toBe(false);
    expect(n.pos.textContent).toBe("1 more unread voice note");
    expect(n.prev.hidden).toBe(true);
    n.next.click();
    expect(n.pos.textContent).toBe("1 of 1 unread voice note");
    listen(bubble(view, 2).querySelector<HTMLAudioElement>("audio")!);
    expect(n.bar.hidden).toBe(true);
    view.teardown();

    document.body.replaceChildren();
    const again = await mount([voiceMessage(1, "Cupcake", "b1"), voiceMessage(2, "Cupcake", "b2")]);
    await openListAndGoTo(again.view, 2);
    const m = nav(again.view);
    // Never just "Close": that is the panic ✕ (which locks) to a screen reader and to the tests.
    expect(m.close.getAttribute("aria-label")).toBe("Close the voice notes bar");
    m.close.click();
    expect(m.bar.hidden).toBe(true);
    again.view.teardown();
  });

  it("the bar's buttons never count toward the double-tap lock (Next is tapped quickly on purpose)", async () => {
    stubLayout(new Set(["1", "2"]));
    trackScrolls();
    const { view } = await mount([voiceMessage(1, "Cupcake", "a1"), voiceMessage(2, "Cupcake", "a2")]);
    await openListAndGoTo(view, 1);
    expect(nav(view).bar.hasAttribute("data-srv-gesture-exempt")).toBe(true);
    view.teardown();
  });

  it("a lock closes the bar", async () => {
    stubLayout(new Set(["1", "2"]));
    trackScrolls();
    const { view } = await mount([voiceMessage(1, "Cupcake", "a1"), voiceMessage(2, "Cupcake", "a2")]);
    await openListAndGoTo(view, 1);
    view.detach();
    expect(nav(view).bar.hidden).toBe(true);
    view.teardown();
  });
});
