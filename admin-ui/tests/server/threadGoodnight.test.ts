// How the Server chat thread triggers the good-night scene (spec/server-chat/goodnight-scene.md,
// "Trigger"): only when Bubble says good night - on her own screen as she sends it and on the
// other person's as it arrives live. Never when anyone else says it, and never a system row, an
// update, a history load, a stale message (reconnect catch-up) or inside the 10-minute cool-down.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HistoryPage, Message } from "../../src/server/api/messages";
import type { ServerIdentity } from "../../src/server/identity";
import { mapSseEvent } from "../../src/server/stream";
import { resetGoodnightCooldown } from "../../src/server/goodnight";
import { mountServerThread, type ServerThreadView } from "../../src/server/thread";
import type { LockHooks, ServerSession } from "../../src/server/types";
import { stubCanvas, type CanvasStub } from "./goodnightHelpers";

const { getHistory, getUsage, getDrawings, sendMessage } = vi.hoisted(() => ({
  getHistory: vi.fn(),
  getUsage: vi.fn(),
  getDrawings: vi.fn(),
  sendMessage: vi.fn(),
}));
vi.mock("../../src/server/api/messages", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/server/api/messages")>()),
  getHistory,
  getUsage,
  sendMessage,
}));
vi.mock("../../src/server/api/drawings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/server/api/drawings")>()),
  getDrawings,
}));

const SESSION: ServerSession = { token: "tok", expiresAt: 9_999_999_999 };

function identity(name: string): ServerIdentity {
  return {
    getName: () => name,
    setName: vi.fn(),
    getDeviceId: () => "device-1",
    isMine: (sender) => sender.toLowerCase() === name.toLowerCase(),
  };
}

function makeHooks(): LockHooks & { suspend: ReturnType<typeof vi.fn> } {
  return {
    suspend: vi.fn(() => () => {}),
    lockNow: vi.fn(),
    adoptBoundSession: vi.fn(),
    getBoundGrantId: vi.fn(() => null), suspendLive: vi.fn(() => ({ touch() {}, release() {} })), activityCount: vi.fn(() => 0),
  };
}

function win(): Window {
  return {
    crypto: { randomUUID: () => "uuid-1" },
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {} },
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    navigator: window.navigator,
  } as unknown as Window;
}

function message(seq: number, text: string | null, sender = "Bubble", ageS = 0): Message {
  return {
    seq,
    clientId: `c${seq}`,
    sender,
    text,
    attachments: [],
    reactions: [],
    createdAt: Date.now() / 1000 - ageS,
    replyTo: null,
  };
}

function page(messages: Message[]): HistoryPage {
  return { messages, hasMore: false, cursor: 10 };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
}

let stub: CanvasStub;
let hooks: ReturnType<typeof makeHooks>;
let view: ServerThreadView;

const scene = (): HTMLCanvasElement | null => document.body.querySelector(":scope > canvas.wx-srv-goodnight-canvas");

/** Mounted as Cupcake (the other person) unless told otherwise. */
async function mount(history: Message[] = [], me = "Cupcake"): Promise<void> {
  getHistory.mockResolvedValue(page(history));
  hooks = makeHooks();
  view = mountServerThread({ identity: identity(me), hooks, win: win(), onSettings: vi.fn() });
  document.body.appendChild(view.element);
  await view.attach(SESSION);
  await flush();
}

beforeEach(() => {
  vi.useFakeTimers();
  document.body.replaceChildren();
  stub = stubCanvas();
  resetGoodnightCooldown();
  getHistory.mockReset();
  getUsage.mockReset().mockResolvedValue({ mediaAvailable: true, usedBytes: 0, quotaBytes: 1, freeBytes: 1, erasurePending: false });
  getDrawings.mockReset().mockResolvedValue([]);
  sendMessage.mockReset();
});

async function sendAs(me: string, text: string): Promise<void> {
  sendMessage.mockResolvedValue({ ok: true, message: message(50, text, me) });
  const textarea = view.element.querySelector<HTMLTextAreaElement>("textarea")!;
  textarea.value = text;
  view.element.querySelector<HTMLButtonElement>(".wx-chat-send-button")?.click();
  await flush();
}

afterEach(() => {
  view.teardown();
  stub.restore();
  vi.useRealTimers();
});

describe("good-night trigger", () => {
  it("fires when Bubble's good night arrives live, and suspends the idle lock", async () => {
    await mount();
    view.handleStreamEvent({ type: "message", message: message(1, "ok good night x") });
    expect(scene()).not.toBeNull();
    expect(hooks.suspend).toHaveBeenCalledWith("goodnight");
    expect(view.element.classList.contains("wx-srv-gn-hidden")).toBe(true);
  });

  it("does not fire on ordinary messages", async () => {
    await mount();
    view.handleStreamEvent({ type: "message", message: message(1, "see you tonight") });
    view.handleStreamEvent({ type: "message", message: message(2, null) });
    expect(scene()).toBeNull();
  });

  it("fires on Bubble's own screen when she sends good night", async () => {
    await mount([], "Bubble");
    await sendAs("Bubble", "night night x");
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(scene()).not.toBeNull();
  });

  it("plays once when her own good night also comes back over the stream", async () => {
    await mount([], "Bubble");
    await sendAs("Bubble", "good night");
    view.handleStreamEvent({ type: "message", message: message(50, "good night", "Bubble") });
    expect(document.querySelectorAll("canvas.wx-srv-goodnight-canvas")).toHaveLength(1);
  });

  it("matches her name case-insensitively", async () => {
    await mount();
    view.handleStreamEvent({ type: "message", message: message(1, "good night", " bubble ") });
    expect(scene()).not.toBeNull();
  });

  it("never fires when Cupcake says good night, on either screen", async () => {
    await mount([], "Bubble"); // her screen, his message arriving
    view.handleStreamEvent({ type: "message", message: message(1, "good night", "Cupcake") });
    expect(scene()).toBeNull();
    view.teardown();
    await mount([], "Cupcake"); // his own screen, as he sends it
    await sendAs("Cupcake", "good night");
    view.handleStreamEvent({ type: "message", message: message(50, "good night", "Cupcake") });
    expect(scene()).toBeNull();
  });

  it("never fires for anyone else's good night", async () => {
    await mount();
    view.handleStreamEvent({ type: "message", message: message(1, "good night", "Somebody") });
    expect(scene()).toBeNull();
  });

  it("does not fire on a system row", async () => {
    await mount();
    view.handleStreamEvent({ type: "message", message: message(1, "good night", "") });
    expect(scene()).toBeNull();
  });

  it("does not fire on an update to a message", async () => {
    await mount();
    view.handleStreamEvent({ type: "message_updated", message: message(1, "good night") });
    expect(scene()).toBeNull();
    // ...nor an update to one already on screen
    view.handleStreamEvent({ type: "message", message: message(2, "hello") });
    view.handleStreamEvent({ type: "message_updated", message: message(2, "good night") });
    expect(scene()).toBeNull();
  });

  it("does not fire on history load", async () => {
    await mount([message(1, "good night")]);
    expect(scene()).toBeNull();
  });

  it("does not fire on an old message (a reconnect catching up)", async () => {
    await mount();
    view.handleStreamEvent({ type: "message", message: message(1, "good night", "Bubble", 121) });
    expect(scene()).toBeNull();
    view.handleStreamEvent({ type: "message", message: message(2, "good night", "Bubble", 100) });
    expect(scene()).not.toBeNull();
  });

  it("fires at most once per 10 minutes per tab", async () => {
    await mount();
    view.handleStreamEvent({ type: "message", message: message(1, "good night") });
    expect(scene()).not.toBeNull();
    view.detach(); // a lock removes the scene...
    expect(document.querySelector("canvas")).toBeNull();
    vi.advanceTimersByTime(9 * 60_000);
    view.handleStreamEvent({ type: "message", message: message(2, "night night") });
    expect(scene()).toBeNull(); // ...but the cool-down is still running
    vi.advanceTimersByTime(61_000);
    view.handleStreamEvent({ type: "message", message: message(3, "goodnight") });
    expect(scene()).not.toBeNull();
  });

  it("does nothing while the stars are already showing", async () => {
    await mount();
    view.handleStreamEvent({ type: "message", message: message(1, "good night") });
    const first = scene();
    vi.advanceTimersByTime(11 * 60_000);
    view.handleStreamEvent({ type: "message", message: message(2, "good night") });
    expect(document.querySelectorAll("canvas.wx-srv-goodnight-canvas")).toHaveLength(1);
    expect(scene()).toBe(first === null ? null : scene());
  });
});

describe("good-night teardown", () => {
  it("removes the scene on detach (lock) and releases the idle suspension", async () => {
    const release = vi.fn();
    await mount();
    hooks.suspend.mockImplementation(() => release);
    view.handleStreamEvent({ type: "message", message: message(1, "good night") });
    expect(scene()).not.toBeNull();
    view.detach();
    expect(document.querySelector("canvas")).toBeNull();
    expect(release).toHaveBeenCalledTimes(1);
    expect(view.element.classList.contains("wx-srv-gn-hidden")).toBe(false);
  });

  it("removes the background starfield on detach", async () => {
    await mount();
    view.handleStreamEvent({ type: "message", message: message(1, "good night") });
    scene()!.click(); // skip to background mode
    expect(view.element.querySelector(".wx-srv-thread-wrap > .wx-srv-goodnight-bg")).not.toBeNull();
    view.detach();
    expect(view.element.querySelector(".wx-srv-goodnight-bg")).toBeNull();
    expect(view.element.querySelector(".wx-srv-thread-wrap")!.classList.contains("wx-srv-gn-bg")).toBe(false);
  });

  it("removes everything on teardown", async () => {
    await mount();
    view.handleStreamEvent({ type: "message", message: message(1, "good night") });
    view.teardown();
    expect(document.querySelector("canvas")).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("Cupcake's gift", () => {
  const gift = () => document.querySelector("dialog.wx-srv-gift > div")?.shadowRoot;
  const greeting = "You are amazing, #CasualChristmasReminder";
  const arrival = (seq = 4) => view.handleStreamEvent({ type: "message", message: message(seq, "giftygifty", "Cupcake") });

  beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("opens for Bubble, relays one tap and keeps replays local", async () => {
    await mount([], "Bubble");
    const post = vi.fn().mockResolvedValue(new Response("{}"));
    vi.stubGlobal("fetch", post);
    arrival();
    const root = gift()!;
    expect(root.querySelector("#note")?.textContent).toBe("");
    root.querySelector<HTMLElement>("#open")!.click();
    expect(root.querySelector("#note")?.textContent).toBe(greeting);
    expect(root.querySelectorAll("#walls > g")).toHaveLength(4);
    expect(post).toHaveBeenCalledWith("/api/admin/server/gift/open", expect.objectContaining({ body: '{"seq":4}' }));
    root.querySelector<HTMLElement>("#replay")!.click();
    expect(root.querySelector("#note")?.textContent).toBe("");
    root.querySelector<HTMLElement>("#open")!.click();
    expect(post).toHaveBeenCalledTimes(1);
    view.handleStreamEvent({ type: "message_deleted", seq: 4 });
    expect(gift()).toBeUndefined();
  });

  it("shows the confirmed sender the same gift and waits for the matching live cue", async () => {
    await mount();
    await sendAs("Cupcake", "Gifty-Gifty");
    const root = gift()!;
    expect(root.querySelector<HTMLButtonElement>("#open")?.hidden).toBe(true);
    view.handleStreamEvent({ type: "gift_open", seq: 49 });
    expect(root.querySelector("#note")?.textContent).toBe("");
    view.handleStreamEvent({ type: "gift_open", seq: 50 });
    expect(root.querySelector("#note")?.textContent).toBe(greeting);
    root.querySelector<HTMLElement>("#close")!.click();
    arrival(50);
    view.handleStreamEvent({ type: "gift_open", seq: 50 });
    expect(gift()).toBeUndefined();
  });

  it("leaves history tappable, skips stale, updated and unrelated messages and closes on lock", async () => {
    await mount([message(1, " giftygifty ", " CUPCAKE ")], "Bubble");
    view.handleStreamEvent({ type: "message_updated", message: message(2, "giftygifty", "Cupcake") });
    view.handleStreamEvent({ type: "message", message: message(3, "giftygifty", "Cupcake", 121) });
    view.handleStreamEvent({ type: "message", message: message(5, "giftygifty") });
    view.handleStreamEvent({ type: "message", message: message(6, "explain giftygifty", "Cupcake") });
    expect(gift()).toBeUndefined();
    view.element.querySelector<HTMLElement>(".wx-srv-gift-button")!.click();
    expect(gift()).toBeTruthy();
    view.detach();
    expect(gift()).toBeUndefined();
  });

  it("closes on wipe", async () => {
    await mount([], "Bubble");
    arrival();
    expect(gift()).toBeTruthy();
    view.handleStreamEvent({ type: "wiped" });
    expect(gift()).toBeUndefined();
  });

  it("gift lifecycle keeps a history opening local on both screens", async () => {
    await mount([message(4, "giftygifty", "Cupcake")], "Bubble");
    const post = vi.fn().mockResolvedValue(new Response("{}"));
    vi.stubGlobal("fetch", post);
    view.element.querySelector<HTMLElement>(".wx-srv-gift-button")!.click();
    gift()!.querySelector<HTMLElement>("#open")!.click();
    expect(gift()!.querySelector("#note")?.textContent).toBe(greeting);
    expect(post).not.toHaveBeenCalled();
  });

  it("gift lifecycle ignores a late cue on a manually reopened gift", async () => {
    await mount();
    arrival();
    gift()!.querySelector<HTMLElement>("#close")!.click();
    view.element.querySelector<HTMLElement>(".wx-srv-gift-button")!.click();
    view.handleStreamEvent({ type: "gift_open", seq: 4 });
    expect(gift()!.querySelector("#note")?.textContent).toBe("");
  });

  it("gift lifecycle relays the first live tap with the renewed token", async () => {
    await mount([], "Bubble");
    arrival();
    getHistory.mockResolvedValue(page([message(4, "giftygifty", "Cupcake")]));
    await view.attach({ ...SESSION, token: "renewed" });
    await flush();
    const post = vi.fn().mockResolvedValue(new Response("{}"));
    vi.stubGlobal("fetch", post);
    gift()!.querySelector<HTMLElement>("#open")!.click();
    expect(post).toHaveBeenCalledTimes(1);
    expect(new Headers(post.mock.calls[0]![1].headers).get("X-Wixy-Server-Token")).toBe("renewed");
  });

  it("gift lifecycle closes a deleted gift when renewal refreshes history", async () => {
    await mount();
    arrival();
    await view.attach({ ...SESSION, token: "renewed" });
    expect(gift()).toBeUndefined();
  });

  it("gift lifecycle does not launch on a replayed send after a lost response", async () => {
    await mount();
    const api = await vi.importActual<typeof import("../../src/server/api/messages")>(
      "../../src/server/api/messages",
    );
    sendMessage.mockImplementation(api.sendMessage);
    const post = vi.fn()
      .mockRejectedValueOnce(new Error("lost response"))
      .mockResolvedValueOnce(Response.json({ message: message(50, "giftygifty", "Cupcake") }, { status: 200 }));
    vi.stubGlobal("fetch", post);
    const textarea = view.element.querySelector<HTMLTextAreaElement>("textarea")!;
    const send = view.element.querySelector<HTMLButtonElement>(".wx-chat-send-button")!;
    textarea.value = "giftygifty";
    // Wait for each send and its already-registered UI handler. Response.json() takes
    // a different number of microtasks across Node versions.
    send.click();
    await sendMessage.mock.results[0]!.value;
    send.click();
    await sendMessage.mock.results[1]!.value;
    expect(post).toHaveBeenCalledTimes(2);
    expect(sendMessage.mock.calls[1]![1].clientId).toBe(sendMessage.mock.calls[0]![1].clientId);
    expect(view.element.querySelector(".wx-srv-gift-button")).toBeTruthy();
    expect(gift()).toBeUndefined();
  });

  it("gift lifecycle shows the newest live gift while an earlier one is open", async () => {
    await mount([], "Bubble");
    const post = vi.fn().mockResolvedValue(new Response("{}"));
    vi.stubGlobal("fetch", post);
    arrival(4);
    const earlier = gift()!;
    arrival(5);
    expect(gift()).not.toBe(earlier);
    expect(document.querySelectorAll("dialog.wx-srv-gift")).toHaveLength(1);
    expect(view.element.querySelectorAll(".wx-srv-gift-button")).toHaveLength(2);
    view.handleStreamEvent({ type: "message_deleted", seq: 4 });
    gift()!.querySelector<HTMLElement>("#open")!.click();
    expect(post).toHaveBeenCalledWith("/api/admin/server/gift/open", expect.objectContaining({ body: '{"seq":5}' }));
    expect(view.element.querySelectorAll(".wx-srv-gift-button")).toHaveLength(1);
  });

  it("gift lifecycle accepts a new send confirmed across silent renewal", async () => {
    await mount();
    const { confirm, sent } = pendingGift();
    await view.attach({ ...SESSION, token: "renewed" });
    // The send committed after the history snapshot and is still on the server.
    getHistory.mockResolvedValueOnce(page([sent]));
    confirm();
    await vi.advanceTimersByTimeAsync(0);
    expect(gift()?.querySelector("#prompt")?.textContent).toContain("Waiting for Bubble");
  });

  function pendingGift() {
    let confirm!: (result: { ok: true; message: Message }) => void;
    sendMessage.mockReturnValue(new Promise((resolve) => { confirm = resolve; }));
    view.element.querySelector<HTMLTextAreaElement>("textarea")!.value = "giftygifty";
    view.element.querySelector<HTMLButtonElement>(".wx-chat-send-button")!.click();
    const sent = { ...message(50, "giftygifty", "Cupcake"), clientId: sendMessage.mock.calls[0]![1].clientId };
    return { sent, confirm: () => confirm({ ok: true, message: sent }) };
  }

  it("gift renewal rejects a late confirmation for a gift deleted before its first history read", async () => {
    await mount();
    const { confirm } = pendingGift();
    const renewed = { ...SESSION, token: "renewed" };
    await view.attach(renewed);
    confirm();
    await vi.advanceTimersByTimeAsync(0);
    expect(getHistory).toHaveBeenLastCalledWith(renewed, { around: 50, limit: 1 });
    expect(view.element.querySelector(".wx-srv-gift-button")).toBeNull();
    expect(gift()).toBeUndefined();
  });

  it("gift renewal cannot launch an older confirmation while paging back through history", async () => {
    await mount([message(1, "Oldest")]);
    const { confirm, sent } = pendingGift();
    let finish!: (result: HistoryPage) => void;
    getHistory.mockResolvedValueOnce({ ...page([message(51, "giftygifty", "Cupcake")]), hasMore: true });
    getHistory.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const renewal = view.attach({ ...SESSION, token: "renewed" });
    await vi.advanceTimersByTimeAsync(0);
    confirm();
    await vi.advanceTimersByTimeAsync(0);
    finish(page([message(1, "Oldest"), sent]));
    await renewal;
    await vi.advanceTimersByTimeAsync(0);
    expect(gift()).toBeUndefined();
    expect(view.element.querySelectorAll(".wx-srv-gift-button")).toHaveLength(2);
  });

  it("gift renewal cannot resurrect a deleted gift when its original send resolves late", async () => {
    await mount();
    let confirm!: (result: { ok: true; message: Message }) => void;
    sendMessage.mockReturnValue(new Promise((resolve) => { confirm = resolve; }));
    view.element.querySelector<HTMLTextAreaElement>("textarea")!.value = "giftygifty";
    view.element.querySelector<HTMLButtonElement>(".wx-chat-send-button")!.click();
    const sent = { ...message(50, "giftygifty", "Cupcake"), clientId: sendMessage.mock.calls[0]![1].clientId };
    getHistory.mockResolvedValueOnce(page([sent]));
    await view.attach({ ...SESSION, token: "renewed" });
    expect(view.element.querySelector(".wx-srv-gift-button")).toBeTruthy();
    await view.attach({ ...SESSION, token: "renewed-again" });
    expect(gift()).toBeUndefined();
    confirm({ ok: true, message: sent });
    await vi.advanceTimersByTimeAsync(0);
    expect(view.element.querySelector(".wx-srv-gift-button")).toBeNull();
    expect(gift()).toBeUndefined();
  });

  it.each([false, true])("renewal clears a pending echo quoting a deleted gift (detached: %s)", async (detached) => {
    const target = message(4, "giftygifty", "Cupcake");
    const reply: Message = {
      ...message(100, "Look"),
      replyTo: { seq: 4, sender: "Cupcake", text: "giftygifty", truncated: false, media: null },
    };
    await mount([detached ? reply : target], "Bubble");
    if (detached) await jumpToGift(target);
    startReply();
    getHistory.mockClear();
    getHistory.mockResolvedValueOnce(page(detached ? [message(100, "Look")] : []));
    await view.attach({ ...SESSION, token: "renewed" });
    expect(view.element.querySelector(".wx-srv-echo")?.textContent).toContain("Look");
    expect(view.element.querySelector(".wx-srv-quote")).toBeNull();
    expect(getHistory).toHaveBeenCalledTimes(detached ? 2 : 1);
  });

  it("keeps the pending quote when its older gift still exists", async () => {
    const target = message(4, "giftygifty", "Cupcake");
    const latest = {
      ...message(100, "Look"),
      replyTo: { seq: 4, sender: "Cupcake", text: "giftygifty", truncated: false, media: null },
    };
    await mount([latest], "Bubble");
    await jumpToGift(target);
    startReply();
    getHistory.mockResolvedValueOnce(page([latest])).mockResolvedValueOnce(page([target]));
    const renewed = { ...SESSION, token: "renewed" };
    await view.attach(renewed);
    expect(getHistory).toHaveBeenLastCalledWith(renewed, { around: 4, limit: 1 });
    expect(view.element.querySelector(".wx-srv-echo .wx-srv-quote")?.textContent).toContain("giftygifty");
  });

  function startReply(response: Promise<{ ok: true; message: Message }> = new Promise(() => {})): void {
    view.element.querySelector<HTMLElement>(".wx-srv-message-actions-trigger")!.click();
    view.element.querySelector<HTMLElement>(".wx-srv-message-action-reply")!.click();
    sendMessage.mockReturnValue(response);
    view.element.querySelector<HTMLTextAreaElement>("textarea")!.value = "Look";
    view.element.querySelector<HTMLButtonElement>(".wx-chat-send-button")!.click();
    expect(view.element.querySelector(".wx-srv-echo .wx-srv-quote")).toBeTruthy();
  }

  it.each(["confirmed", "expired", "confirmed by renewal"])(
    "skips an older quote lookup once the echo is %s",
    async (state) => {
      const latest = {
        ...message(100, "Look"),
        replyTo: { seq: 4, sender: "Cupcake", text: "giftygifty", truncated: false, media: null },
      };
      await mount([latest], "Bubble");
      await jumpToGift(message(4, "giftygifty", "Cupcake"));
      startReply();
      const sent = { ...message(101, "Look"), clientId: sendMessage.mock.calls[0]![1].clientId };
      if (state === "confirmed") view.handleStreamEvent({ type: "message", message: sent });
      if (state === "expired") vi.setSystemTime(Date.now() + 31_000);
      getHistory.mockClear();
      getHistory.mockResolvedValueOnce(page(state === "expired" ? [latest] : [latest, sent]));
      await view.attach({ ...SESSION, token: "renewed" });
      expect(getHistory).toHaveBeenCalledTimes(1);
      expect(view.element.querySelector(".wx-srv-echo")).toBeNull();
    },
  );

  it.each(["confirmed", "expired", "pending"])("rechecks a reply after another lookup (%s)", async (state) => {
    const first = message(4, "giftygifty", "Cupcake");
    const second = message(8, "gifty-gifty", "Cupcake");
    const latest = [first, second].map((target, index) => ({
      ...message(100 + index, "Look"),
      replyTo: { seq: target.seq, sender: target.sender, text: target.text!, truncated: false, media: null },
    }));
    await mount(latest, "Bubble");
    await jumpToGift(first);
    let confirm!: (result: { ok: true; message: Message }) => void;
    startReply(new Promise((resolve) => { confirm = resolve; }));
    const sent = { ...message(102, "Look"), clientId: sendMessage.mock.calls[0]![1].clientId, replyTo: latest[0]!.replyTo };
    await jumpToGift(second, 1);
    view.element.querySelector<HTMLElement>(".wx-srv-message-actions-trigger")!.click();
    view.element.querySelector<HTMLElement>(".wx-srv-message-action-reply")!.click();

    let finish!: (result: HistoryPage) => void;
    getHistory.mockClear();
    getHistory.mockResolvedValueOnce(page(latest)).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const renewed = { ...SESSION, token: "renewed" };
    const refresh = view.attach(renewed);
    await flush();
    expect(getHistory).toHaveBeenLastCalledWith(renewed, { around: second.seq, limit: 1 });
    if (state === "confirmed") confirm({ ok: true, message: sent });
    else if (state === "expired") vi.setSystemTime(Date.now() + 31_000);
    await vi.advanceTimersByTimeAsync(0);
    getHistory.mockResolvedValueOnce(page([first]));
    finish(page([second]));
    await refresh;
    expect(view.element.querySelector<HTMLElement>(".wx-srv-reply-bar")!.hidden).toBe(false);
    if (state === "pending") {
      expect(getHistory).toHaveBeenCalledTimes(3);
      expect(getHistory).toHaveBeenLastCalledWith(renewed, { around: first.seq, limit: 1 });
      expect(view.element.querySelector(".wx-srv-echo .wx-srv-quote")?.textContent).toContain("giftygifty");
    } else {
      expect(view.element.querySelector(".wx-srv-echo")).toBeNull();
      expect(getHistory).toHaveBeenCalledTimes(2);
    }
  });

  async function jumpToGift(target: Message, quoteIndex = 0): Promise<void> {
    const previous = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: vi.fn() });
    try {
      getHistory.mockResolvedValueOnce({ ...page([target]), hasNewer: true });
      view.element.querySelectorAll<HTMLElement>(".wx-srv-quote")[quoteIndex]!.click();
      await flush();
    } finally {
      if (previous) Object.defineProperty(HTMLElement.prototype, "scrollIntoView", previous);
      else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
    }
  }

  it("gift renewal checks a manually opened gift outside the main history range", async () => {
    const reply: Message = {
      ...message(100, "Look"),
      replyTo: { seq: 4, sender: "Cupcake", text: "giftygifty", truncated: false, media: null },
    };
    await mount([reply], "Bubble");
    await jumpToGift(message(4, "giftygifty", "Cupcake"));
    view.element.querySelector<HTMLElement>(".wx-srv-message-actions-trigger")!.click();
    view.element.querySelector<HTMLElement>(".wx-srv-message-action-reply")!.click();
    view.element.querySelector<HTMLElement>(".wx-srv-gift-button")!.click();
    const opened = gift();
    expect(opened).toBeTruthy();
    expect(view.element.querySelector<HTMLElement>(".wx-srv-reply-bar")!.hidden).toBe(false);
    getHistory.mockClear();
    getHistory.mockResolvedValueOnce(page([reply])).mockResolvedValueOnce(page([message(4, "giftygifty", "Cupcake")]));
    await view.attach({ ...SESSION, token: "renewed" });
    expect(gift()).toBe(opened);
    expect(getHistory).toHaveBeenCalledTimes(2);
    expect(view.element.querySelector<HTMLElement>(".wx-srv-reply-bar")!.hidden).toBe(false);
    getHistory.mockResolvedValue(page([message(100, "Look")]));
    await view.attach({ ...SESSION, token: "renewed-again" });
    expect(gift()).toBeUndefined();
    expect(view.element.querySelector<HTMLElement>(".wx-srv-reply-bar")!.hidden).toBe(true);
    // A reply read before deletion can still arrive after renewal.
    view.handleStreamEvent({ type: "message_updated", message: reply });
    expect(view.element.querySelector(".wx-srv-quote")).toBeNull();
  });

  it.each([false, true])("gift renewal accepts a confirmation only for the newest gift (newer present: %s)", async (newer) => {
    await mount();
    const { confirm, sent } = pendingGift();
    const history = newer ? [sent, message(51, "giftygifty", "Cupcake")] : [sent];
    getHistory.mockResolvedValue(page(history));
    await view.attach({ ...SESSION, token: "renewed" });
    confirm();
    // The send handler may itself await the renewal check after the POST settles.
    await vi.advanceTimersByTimeAsync(0);
    expect(view.element.querySelectorAll(".wx-srv-gift-button")).toHaveLength(history.length);
    if (newer) expect(gift()).toBeUndefined();
    else expect(gift()?.querySelector("#prompt")?.textContent).toContain("Waiting for Bubble");
  });

  it("gift renewal ignores a superseded page that still contains a deleted gift", async () => {
    await mount();
    const { confirm, sent } = pendingGift();
    let finish!: (result: HistoryPage) => void;
    getHistory.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const stale = view.attach({ ...SESSION, token: "older" });
    await view.attach({ ...SESSION, token: "current" });
    finish(page([sent]));
    await stale;
    confirm();
    await vi.advanceTimersByTimeAsync(0);
    expect(view.element.querySelector(".wx-srv-gift-button")).toBeNull();
    expect(gift()).toBeUndefined();
  });

  it("gift renewal defers a send if history fails and recovers it without auto-opening", async () => {
    await mount();
    const { confirm, sent } = pendingGift();
    getHistory.mockRejectedValueOnce(new Error("offline"));
    const renewal = view.attach({ ...SESSION, token: "renewed" });
    confirm();
    await renewal;
    await vi.advanceTimersByTimeAsync(0);
    expect(view.element.querySelector(".wx-srv-gift-button")).toBeNull();
    expect(gift()).toBeUndefined();
    getHistory.mockResolvedValueOnce(page([sent]));
    await view.attach({ ...SESSION, token: "next" });
    expect(view.element.querySelector(".wx-srv-gift-button")).toBeTruthy();
    expect(gift()).toBeUndefined();
  });

  it("gift renewal leaves a failed lookup to recover through live delivery", async () => {
    await mount();
    const { confirm, sent } = pendingGift();
    await view.attach({ ...SESSION, token: "renewed" });
    getHistory.mockRejectedValueOnce(new Error("temporarily offline"));
    confirm();
    await vi.advanceTimersByTimeAsync(0);
    expect(view.element.querySelector(".wx-srv-echo")).toBeNull();
    expect(view.element.querySelector(".wx-srv-gift-button")).toBeNull();
    expect(gift()).toBeUndefined();
    view.handleStreamEvent({ type: "message", message: sent });
    expect(gift()).toBeTruthy();
  });

  it("a delayed gift send response preserves a live reaction without renewal", async () => {
    await mount();
    const { confirm, sent } = pendingGift();
    view.handleStreamEvent({ type: "message", message: sent });
    view.handleStreamEvent({
      type: "message_updated",
      message: { ...sent, reactions: [{ emoji: "👍", count: 1, senders: ["Bubble"] }] },
    });
    expect(view.element.querySelector(".wx-srv-reaction-chip")).toBeTruthy();
    confirm();
    await vi.advanceTimersByTimeAsync(0);
    expect(view.element.querySelector(".wx-srv-reaction-chip")).toBeTruthy();
  });

  it("gift renewal preserves a live update that overtakes the lookup", async () => {
    await mount([message(2, "gone")]);
    view.element.querySelector<HTMLElement>(".wx-srv-message-actions-trigger")!.click();
    view.element.querySelector<HTMLElement>(".wx-srv-message-action-reply")!.click();
    const { confirm, sent } = pendingGift();
    expect(sendMessage.mock.calls[0]![1].replyToSeq).toBe(2);
    Object.assign(sent, { replyTo: { seq: 2, sender: "Bubble", text: "gone", truncated: false, media: null } });
    await view.attach({ ...SESSION, token: "renewed" });
    let finish!: (result: HistoryPage) => void;
    getHistory.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    confirm();
    await vi.advanceTimersByTimeAsync(0);
    expect(getHistory).toHaveBeenLastCalledWith(expect.anything(), { around: 50, limit: 1 });
    view.handleStreamEvent({ type: "message", message: sent });
    view.handleStreamEvent({ type: "message_deleted", seq: 2 });
    view.handleStreamEvent({
      type: "message_updated",
      message: { ...sent, replyTo: null, reactions: [{ emoji: "👍", count: 1, senders: ["Bubble"] }] },
    });
    expect(view.element.querySelector(".wx-srv-quote")).toBeNull();
    expect(view.element.querySelector(".wx-srv-reaction-chip")).toBeTruthy();
    finish(page([sent]));
    await vi.advanceTimersByTimeAsync(0);
    expect(view.element.querySelector(".wx-srv-quote")).toBeNull();
    expect(view.element.querySelector(".wx-srv-reaction-chip")).toBeTruthy();
    expect(gift()).toBeTruthy();
  });

  it("gift renewal never replaces refreshed reply text with a stale send snapshot", async () => {
    await mount();
    const { confirm, sent } = pendingGift();
    const fresh = { ...sent };
    // The reply target was deleted before history was fetched.
    Object.assign(sent, { replyTo: { seq: 2, sender: "Bubble", text: "gone", truncated: false, media: null } });
    getHistory.mockResolvedValueOnce(page([fresh]));
    await view.attach({ ...SESSION, token: "current" });
    confirm();
    await vi.advanceTimersByTimeAsync(0);
    expect(gift()).toBeTruthy();
    expect(view.element.querySelector(".wx-srv-quote")).toBeNull();
  });

  it("only accepts id-less live cues with safe positive integers", () => {
    const frame = { event: "gift_open", id: null, data: '{"seq":42}' };
    expect(mapSseEvent(frame)).toEqual({ type: "gift_open", seq: 42 });
    expect(mapSseEvent({ ...frame, id: 1 })).toBeNull();
    for (const seq of [false, 0, -1, "42", 2 ** 53]) {
      expect(mapSseEvent({ ...frame, data: JSON.stringify({ seq }) })).toBeNull();
    }
  });
});
