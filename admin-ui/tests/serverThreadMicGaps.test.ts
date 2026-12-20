import { beforeEach, describe, expect, it, vi } from "vitest";
import type { HistoryPage, Message, SendMessageResult } from "../src/server/api/messages";
import type { ServerIdentity } from "../src/server/identity";
import type { VoiceGap, VoiceMicStatus } from "../src/server/recorder";
import { mountServerThread } from "../src/server/thread";
import type { UploadAttachment } from "../src/server/upload";
import type { LockHooks, ServerSession } from "../src/server/types";

// The persistent microphone-gap banner and the gaps sent with a finished voice note.

interface RecorderOptions {
  onStop?: (recording: { blob: Blob; durationMs: number; mimeType: string; gaps: readonly VoiceGap[] }) => void;
  onCancel?: () => void;
  onStart?: (info: { mimeType: string }) => void;
  onMicStatus?: (status: VoiceMicStatus) => void;
}

const h = vi.hoisted(() => ({ gaps: [] as VoiceGap[] }));
const { createVoiceRecorder, getHistory, getUsage, sendMessage, uploadServerAttachment, createServerLiveUploader, listUnsentUploads } = vi.hoisted(() => ({
  createVoiceRecorder: vi.fn((options: RecorderOptions) => {
    let state: "idle" | "starting" | "recording" | "paused" | "stopping" = "idle";
    return {
      get state() { return state; },
      get gaps() { return h.gaps; },
      elapsedMs: 100_000,
      supportsPause: true,
      start: vi.fn(async () => { state = "recording"; }),
      pause: vi.fn(() => { state = "paused"; }),
      resume: vi.fn(() => { state = "recording"; }),
      stop: vi.fn(() => {
        state = "idle";
        options.onStop?.({ blob: new Blob(["voice"]), durationMs: 100_000, mimeType: "audio/webm", gaps: h.gaps });
      }),
      cancel: vi.fn(() => { state = "idle"; options.onCancel?.(); }),
      toggle: vi.fn(async () => { state = "idle"; }),
      detach: vi.fn(() => { if (state !== "idle") { state = "idle"; options.onCancel?.(); } }),
    };
  }),
  getHistory: vi.fn(),
  getUsage: vi.fn(),
  sendMessage: vi.fn(),
  uploadServerAttachment: vi.fn(),
  createServerLiveUploader: vi.fn(),
  listUnsentUploads: vi.fn(),
}));
vi.mock("../src/server/recorder", () => ({ createVoiceRecorder, LIVE_SLICE_MS: 1000, VOICE_SLICE_MS: 15000 }));
vi.mock("../src/server/api/messages", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/server/api/messages")>()),
  getHistory,
  getUsage,
  sendMessage,
}));
vi.mock("../src/server/api/uploads", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/server/api/uploads")>()),
  uploadServerAttachment,
  createServerLiveUploader,
  listUnsentUploads,
}));

const SESSION: ServerSession = { token: "tok", expiresAt: 9_999_999_999 };

function fakeIdentity(): ServerIdentity {
  return {
    getName: () => "Josh",
    setName: vi.fn(),
    getDeviceId: () => "device-1",
    isMine: (sender: string) => sender.toLowerCase() === "josh",
  };
}

function fakeHooks(): LockHooks & { lockNow: ReturnType<typeof vi.fn> } {
  return {
    suspend: vi.fn(() => () => {}),
    lockNow: vi.fn(),
    adoptBoundSession: vi.fn(),
    getBoundGrantId: vi.fn(() => null),
    suspendLive: vi.fn(() => ({ touch() {}, release() {} })),
    activityCount: vi.fn(() => 0),
  } as unknown as LockHooks & { lockNow: ReturnType<typeof vi.fn> };
}

function fakeWindow(): Window {
  let n = 0;
  return {
    crypto: { randomUUID: () => `generated-uuid-${(n += 1)}` },
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {} },
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    navigator: window.navigator,
  } as unknown as Window;
}

const emptyHistory = (): HistoryPage => ({ messages: [], hasMore: false, cursor: 0 });

function voiceAttachment(id: string): UploadAttachment {
  return { id, kind: "voice", status: "processing", width: null, height: null, durationS: 100, peaks: null, urls: {} };
}

function sentMessage(id: string): SendMessageResult {
  return {
    ok: true,
    message: {
      seq: 5, clientId: "c", sender: "Josh", text: null, reactions: [], createdAt: Date.now() / 1000, replyTo: null,
      attachments: [{ ...voiceAttachment(id), status: "processing" }],
    } as Message,
  };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
}

function fakeLive() {
  return {
    uploadId: "live-1",
    push: vi.fn(),
    finish: vi.fn(async () => voiceAttachment("live-att")),
    cancel: vi.fn(async () => undefined),
    abandon: vi.fn(),
  };
}

async function mount() {
  const view = mountServerThread({ identity: fakeIdentity(), hooks: fakeHooks(), win: fakeWindow(), onSettings: vi.fn() });
  await view.attach(SESSION);
  await flush();
  return view;
}

const options = (): RecorderOptions => createVoiceRecorder.mock.calls.at(-1)?.[0] as RecorderOptions;
const recordButton = (view: { element: HTMLElement }) => view.element.querySelector<HTMLButtonElement>(".wx-srv-record-button")!;
const banner = (view: { element: HTMLElement }) => view.element.querySelector<HTMLElement>(".wx-srv-mic-gap-banner")!;

async function startRecording(view: { element: HTMLElement }) {
  recordButton(view).click();
  await flush();
  options().onStart?.({ mimeType: "audio/webm" });
}

beforeEach(() => {
  h.gaps = [];
  createVoiceRecorder.mockClear();
  getHistory.mockReset().mockResolvedValue(emptyHistory());
  getUsage.mockReset().mockResolvedValue({
    mediaAvailable: true, usedBytes: 0, quotaBytes: 10, freeBytes: 10, erasurePending: false,
  });
  sendMessage.mockReset();
  uploadServerAttachment.mockReset();
  createServerLiveUploader.mockReset();
  listUnsentUploads.mockReset().mockResolvedValue([]);
});

describe("microphone gap banner", () => {
  it("is hidden until the microphone cuts out, then says so and stays after it reconnects", async () => {
    createServerLiveUploader.mockReturnValue(fakeLive());
    const view = await mount();
    await startRecording(view);
    expect(banner(view).hidden).toBe(true);

    h.gaps = [[50_000, 50_600]];
    options().onMicStatus?.({ cutout: true, gaps: h.gaps, level: 0 });
    expect(banner(view).hidden).toBe(false);
    expect(banner(view).textContent).toBe("Microphone cut out at 0:50 — reconnecting…");
    expect(banner(view).getAttribute("role")).toBe("status");

    h.gaps = [[50_000, 54_000]];
    options().onMicStatus?.({ cutout: false, gaps: h.gaps, level: 0.4 });
    expect(banner(view).textContent).toBe("Microphone cut out at 0:50 (4s gap) — reconnected & recording");
    expect(banner(view).hidden).toBe(false);

    h.gaps = [[50_000, 54_000], [80_000, 83_000]];
    options().onMicStatus?.({ cutout: true, gaps: h.gaps, level: 0 });
    expect(banner(view).textContent).toBe("Microphone cut out again at 1:20 — reconnecting… (2 gaps)");
    options().onMicStatus?.({ cutout: false, gaps: [[50_000, 54_000], [80_000, 83_000]], level: 0.2 });
    expect(banner(view).textContent).toBe("Microphone cut out 2 times (7s lost) — reconnected & recording");
    view.teardown();
  });

  it("shows a live level meter in the recording status, red during a cutout", async () => {
    createServerLiveUploader.mockReturnValue(fakeLive());
    const view = await mount();
    await startRecording(view);
    options().onMicStatus?.({ cutout: false, gaps: [], level: 0.5 });
    const meter = view.element.querySelector<HTMLElement>(".wx-srv-mic-level")!;
    expect(meter.style.getPropertyValue("--wx-srv-mic-level")).toBe("0.50");
    options().onMicStatus?.({ cutout: true, gaps: [[1000, 1500]], level: 0 });
    expect(meter.classList.contains("wx-srv-mic-level--cutout")).toBe(true);
    view.teardown();
  });

  it("keeps unchanged text in the live region as microphone samples arrive", async () => {
    createServerLiveUploader.mockReturnValue(fakeLive());
    const view = await mount();
    await startRecording(view);
    options().onMicStatus?.({ cutout: true, gaps: [[1000, 1500]], level: 0 });
    const announcement = banner(view).firstChild;

    options().onMicStatus?.({ cutout: true, gaps: [[1000, 1750]], level: 0 });

    expect(banner(view).firstChild).toBe(announcement);
    view.teardown();
  });

  it("gives the live uploader a way to read the gaps, and finishes with the final ones", async () => {
    const live = fakeLive();
    createServerLiveUploader.mockReturnValue(live);
    sendMessage.mockResolvedValue(sentMessage("live-att"));
    const view = await mount();
    await startRecording(view);
    const uploaderOptions = createServerLiveUploader.mock.calls[0]![1] as { getGaps: () => readonly VoiceGap[] };
    h.gaps = [[50_000, 54_000]];
    expect(uploaderOptions.getGaps()).toEqual([[50_000, 54_000]]);
    options().onMicStatus?.({ cutout: false, gaps: h.gaps, level: 0.4 });

    recordButton(view).click();
    await flush();
    expect(live.finish).toHaveBeenCalledWith([[50_000, 54_000]]);
    // The banner goes once the note has been sent.
    expect(banner(view).hidden).toBe(true);
    view.teardown();
  });

  it("sends the gaps with the whole recording when the live upload failed", async () => {
    const live = fakeLive();
    live.finish.mockResolvedValue(null as never);
    createServerLiveUploader.mockReturnValue(live);
    uploadServerAttachment.mockResolvedValue(voiceAttachment("whole"));
    sendMessage.mockResolvedValue(sentMessage("whole"));
    const view = await mount();
    await startRecording(view);
    h.gaps = [[10_000, 12_000]];
    recordButton(view).click();
    await flush();
    expect(uploadServerAttachment.mock.calls[0]![3]).toMatchObject({ durationS: 100, gaps: [[10_000, 12_000]] });
    view.teardown();
  });

  it("stays visible while a failed note waits for Retry, and clears when a new recording starts", async () => {
    createServerLiveUploader.mockReturnValue(fakeLive());
    sendMessage.mockResolvedValue({ ok: false, kind: "unavailable" } as SendMessageResult);
    const view = await mount();
    await startRecording(view);
    h.gaps = [[50_000, 54_000]];
    options().onMicStatus?.({ cutout: false, gaps: h.gaps, level: 0.4 });
    recordButton(view).click();
    await flush();
    expect(banner(view).hidden).toBe(false);

    // Discard the unsendable note, then record again: nothing of the old warning is left.
    view.element.querySelector<HTMLButtonElement>(".wx-srv-voice-discard")?.click();
    await flush();
    h.gaps = [];
    await startRecording(view);
    expect(banner(view).hidden).toBe(true);
    view.teardown();
  });

  it("summarizes an unrecovered dropout while the finished note waits to be sent", async () => {
    createServerLiveUploader.mockReturnValue(fakeLive());
    sendMessage.mockResolvedValue({ ok: false, kind: "unavailable" } as SendMessageResult);
    const view = await mount();
    await startRecording(view);
    h.gaps = [[96_000, 100_000]];
    options().onMicStatus?.({ cutout: true, gaps: h.gaps, level: 0 });

    recordButton(view).click();
    await flush();
    expect(banner(view).hidden).toBe(false);
    expect(banner(view).textContent).toBe("Microphone cut out at 1:36 (4s gap)");
    view.teardown();
  });

  it("clears when the recording is cancelled", async () => {
    createServerLiveUploader.mockReturnValue(fakeLive());
    const view = await mount();
    await startRecording(view);
    options().onMicStatus?.({ cutout: true, gaps: [[1000, 1500]], level: 0 });
    expect(banner(view).hidden).toBe(false);
    view.element.querySelector<HTMLButtonElement>(".wx-srv-record-cancel")!.click();
    await flush();
    expect(banner(view).hidden).toBe(true);
    view.teardown();
  });
});
