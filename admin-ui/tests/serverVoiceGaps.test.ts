import { describe, expect, it, vi } from "vitest";
import { createLiveVoiceUploader, type LiveFetch } from "../src/server/liveUpload";
import {
  differOnlyInLiveOrTranscript,
  LIVE_WAVEFORM_BARS,
  patchLiveVoiceBlocks,
} from "../src/server/liveVoice/bubble";
import type { LiveAudioStatus, LiveHandover, LiveVoiceHub, LiveVoiceModel, LiveWatcher } from "../src/server/liveVoice/hub";
import { parseServerMessage } from "../src/server/liveVoice/protocol";
import { renderAttachment, renderAttachments, type Attachment } from "../src/server/mediaRender";
import { uploadFile } from "../src/server/upload";
import { normalizeGaps, waveformLabel } from "../src/server/voiceGaps";

// Microphone dropouts on the finished and the live waveform, and on the wire (rules 5-7).

const ctx = () => ({ hooks: { suspend: vi.fn(() => vi.fn()) } });

function voice(over: Partial<Attachment> = {}): Attachment {
  return {
    id: "v1", kind: "voice", status: "ready", width: null, height: null, durationS: 100,
    peaks: Array.from({ length: 64 }, () => 0.5), urls: { play: "/a.m4a" }, ...over,
  };
}

describe("finished voice-note waveform", () => {
  it("lays one opaque red block per gap, positioned by time, and names it on the role=img element", () => {
    const el = renderAttachment(voice({ gaps: [[50_000, 54_000]] }), ctx());
    const waveform = el.querySelector<HTMLElement>(".wx-srv-voice-waveform")!;
    expect(waveform.getAttribute("role")).toBe("img");
    expect(waveform.getAttribute("aria-label")).toBe("Voice note waveform — audio gap 0:50 to 0:54");
    const blocks = waveform.querySelectorAll<HTMLElement>(".wx-srv-voice-gap-block");
    expect(blocks).toHaveLength(1);
    expect(blocks[0]!.style.left).toBe("50%");
    expect(blocks[0]!.style.width).toBe("4%");
    expect(blocks[0]!.getAttribute("aria-hidden")).toBe("true");
  });

  it("never draws a block thinner than one bar, and never past the end", () => {
    const el = renderAttachment(voice({ gaps: [[10_000, 10_100], [99_500, 100_000]] }), ctx());
    const blocks = Array.from(el.querySelectorAll<HTMLElement>(".wx-srv-voice-gap-block"));
    expect(blocks).toHaveLength(2);
    expect(parseFloat(blocks[0]!.style.width)).toBeCloseTo(100 / 64, 3);
    const last = blocks[1]!;
    expect(parseFloat(last.style.width)).toBeCloseTo(100 / 64, 3);
    expect(parseFloat(last.style.left) + parseFloat(last.style.width)).toBeLessThanOrEqual(100.0001);
  });

  it("clamps to the duration, merges overlaps and ignores nonsense", () => {
    const el = renderAttachment(
      voice({ gaps: [[90_000, 150_000], [95_000, 99_000], [5, 5], [-3, -1], ["x", 1] as never, [20_000, 10_000]] }),
      ctx(),
    );
    const blocks = el.querySelectorAll<HTMLElement>(".wx-srv-voice-gap-block");
    expect(blocks).toHaveLength(1);
    expect(blocks[0]!.style.left).toBe("90%");
    expect(blocks[0]!.style.width).toBe("10%");
  });

  it("without gaps there are no blocks and the plain label", () => {
    for (const gaps of [undefined, null, []] as const) {
      const el = renderAttachment(voice(gaps === undefined ? {} : { gaps }), ctx());
      expect(el.querySelector(".wx-srv-voice-gap-block")).toBeNull();
      expect(el.querySelector(".wx-srv-voice-waveform")!.getAttribute("aria-label")).toBe("Voice note waveform");
    }
  });

  it("summarises many gaps in the label", () => {
    const gaps = [[1000, 2000], [5000, 6000], [9000, 10000], [20000, 21000]] as const;
    const el = renderAttachment(voice({ gaps }), ctx());
    expect(el.querySelector(".wx-srv-voice-waveform")!.getAttribute("aria-label")).toBe(
      "Voice note waveform — 4 audio gaps",
    );
    expect(waveformLabel("W", normalizeGaps([[0, 1000], [3000, 4000]]))).toBe("W — audio gaps 0:00 to 0:01, 0:03 to 0:04");
  });

  it("a note with no known duration draws no blocks", () => {
    const el = renderAttachment(voice({ durationS: null, gaps: [[1, 2000]] }), ctx());
    expect(el.querySelector(".wx-srv-voice-gap-block")).toBeNull();
  });
});

function fakeHub() {
  const watchers = new Set<LiveWatcher>();
  const handovers = new Map<string, LiveHandover>();
  const hub = {
    attach: vi.fn(), detach: vi.fn(), dispose: vi.fn(),
    watch: vi.fn((_id: string, watcher: LiveWatcher) => {
      watchers.add(watcher);
      return () => { watchers.delete(watcher); };
    }),
    play: vi.fn(), stop: vi.fn((): number | null => null), isOnline: () => true,
    rememberHandover: vi.fn(), takeHandover: vi.fn(() => null),
  } satisfies LiveVoiceHub;
  return {
    hub,
    model(next: LiveVoiceModel): void { for (const w of [...watchers]) w.onModel(next); },
    audio(status: LiveAudioStatus): void { for (const w of [...watchers]) w.onAudio(status); },
  };
}

function liveBubble(model: LiveVoiceModel) {
  const fake = fakeHub();
  const container = renderAttachments(
    [voice({ status: "live", liveState: "recording", durationS: 0, peaks: [], urls: {} })],
    { hooks: { suspend: () => () => undefined }, liveVoice: fake.hub, ownMessage: true },
  );
  document.body.appendChild(container);
  fake.model(model);
  const waveform = container.querySelector<HTMLElement>(".wx-srv-voice-waveform")!;
  return { container, waveform, bars: Array.from(waveform.querySelectorAll<HTMLElement>(".wx-srv-voice-waveform-bar")) };
}

describe("live voice-note waveform", () => {
  it("uses final attachment gaps when processing begins before the socket catches up", () => {
    const { container, waveform, bars } = liveBubble({
      state: "recording",
      durationMs: 3_000,
      peaks: [10, 10, 10],
      gaps: [],
    });

    patchLiveVoiceBlocks(container, [voice({ status: "processing", gaps: [[1_000, 2_000]] })]);

    expect(bars[1]!.classList.contains("wx-srv-voice-waveform-bar--gap")).toBe(true);
    expect(waveform.getAttribute("aria-label")).toContain("audio gap 0:01 to 0:02");
  });

  it("announces the times of every visible gap when the live waveform has more than three", () => {
    const { waveform } = liveBubble({
      state: "recording",
      durationMs: 8_000,
      peaks: Array<number>(8).fill(10),
      gaps: [[0, 1_000], [2_000, 3_000], [4_000, 5_000], [6_000, 7_000]],
    });
    expect(waveform.getAttribute("aria-label")).toBe(
      "Live voice note waveform — audio gaps 0:00 to 0:01, 0:02 to 0:03, 0:04 to 0:05, 0:06 to 0:07",
    );
  });

  it("paints each second a dropout touches as a solid red bar and names it", () => {
    const { waveform, bars } = liveBubble({
      state: "recording", durationMs: 8000, peaks: Array.from({ length: 8 }, () => 50),
      gaps: [[2_500, 4_200]],
    });
    const red = bars.map((bar) => bar.classList.contains("wx-srv-voice-waveform-bar--gap"));
    expect(red).toEqual([false, false, true, true, true, false, false, false]);
    expect(bars[3]!.style.getPropertyValue("--wx-srv-wave-height")).toBe("1");
    expect(waveform.getAttribute("role")).toBe("img");
    expect(waveform.getAttribute("aria-label")).toBe("Live voice note waveform — audio gap 0:02 to 0:04");
  });

  it("keeps the plain label with no gaps, and tracks a scrolled window", () => {
    const plain = liveBubble({ state: "recording", durationMs: 3000, peaks: [10, 10, 10], gaps: [] });
    expect(plain.waveform.getAttribute("aria-label")).toBe("Live voice note waveform");
    const total = LIVE_WAVEFORM_BARS + 10;
    const scrolled = liveBubble({
      state: "recording", durationMs: total * 1000, peaks: Array.from({ length: total }, () => 10),
      gaps: [[(total - 1) * 1000, total * 1000]],
    });
    const red = scrolled.bars.map((bar) => bar.classList.contains("wx-srv-voice-waveform-bar--gap"));
    expect(red.filter(Boolean)).toHaveLength(1);
    expect(red[LIVE_WAVEFORM_BARS - 1]).toBe(true);
  });

  it("a gaps change across live -> processing is a patch, not a rebuild (rule 6)", () => {
    const msg = (a: Attachment) => ({ attachments: [a] });
    const live = voice({ status: "live", liveState: "recording", gaps: null, peaks: [], durationS: 0, urls: {} });
    const ending = voice({ status: "processing", gaps: [[50_000, 54_000]], peaks: [], durationS: 0, urls: {} });
    expect(differOnlyInLiveOrTranscript(msg(live), msg(ending))).toBe(true);
    // Finished: the real player replaces the live bubble.
    expect(differOnlyInLiveOrTranscript(msg(ending), msg({ ...ending, status: "ready", urls: { play: "/x" } }))).toBe(false);
    // An ordinary finished note whose gaps differ is not a live patch.
    const ready = voice({ gaps: [[1000, 2000]] });
    expect(differOnlyInLiveOrTranscript(msg(ready), msg({ ...ready, gaps: [[1000, 3000]] }))).toBe(false);
  });
});

describe("live voice socket messages", () => {
  const base = { type: "state", attachmentId: "a", state: "recording", durationMs: 1, peaksFrom: 0, peaks: [] };
  it("parses gaps, dropping odd items and never failing the message", () => {
    const message = parseServerMessage(JSON.stringify({
      ...base, gaps: [[1000, 2000], [5, 5], ["a", 1], [3000], null, [-1, 10], [4000, 4500]],
    }));
    expect(message).toMatchObject({ type: "state", gaps: [[1000, 2000], [4000, 4500]] });
  });
  it("is fine without gaps, and ignores a gaps value that is not a list", () => {
    expect(parseServerMessage(JSON.stringify(base))).not.toHaveProperty("gaps");
    expect(parseServerMessage(JSON.stringify({ ...base, gaps: "x" }))).not.toHaveProperty("gaps");
  });
});

describe("gaps on the wire", () => {
  const ATTACHMENT = { id: "att-1", kind: "voice", status: "processing", width: null, height: null, durationS: null, peaks: null, urls: {} };
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

  it("an ordinary upload sends gaps on init and on complete", async () => {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), init });
      if (calls.length === 1) return json({ uploadId: "a".repeat(32), chunkBytes: 100, maxBytes: 1000 });
      if (String(input).endsWith("/complete")) return json({ attachment: { id: "a" } }, 202);
      return new Response(null, { status: 204 });
    });
    const gaps = [[1000, 2000]] as const;
    await uploadFile(new File(["abc"], "n.webm", { type: "audio/webm" }), "voice", { fetch: fetchMock, gaps });
    expect(JSON.parse(String(calls[0]!.init!.body))).toMatchObject({ kind: "voice", gaps });
    const complete = calls.at(-1)!;
    expect(complete.url.endsWith("/complete")).toBe(true);
    expect(JSON.parse(String(complete.init!.body))).toEqual({ gaps });
    expect((complete.init!.headers as Record<string, string>)["Content-Type"]).toBe("application/json");
  });

  it("an upload without gaps keeps the old requests", async () => {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), init });
      if (calls.length === 1) return json({ uploadId: "a".repeat(32), chunkBytes: 100, maxBytes: 1000 });
      if (String(input).endsWith("/complete")) return json({ attachment: { id: "a" } }, 202);
      return new Response(null, { status: 204 });
    });
    await uploadFile(new File(["abc"], "n.webm", { type: "audio/webm" }), "voice", { fetch: fetchMock });
    expect(JSON.parse(String(calls[0]!.init!.body))).not.toHaveProperty("gaps");
    expect(calls.at(-1)!.init!.body).toBeUndefined();
  });

  function liveServer() {
    const calls: Array<{ method: string; path: string; body: string | null }> = [];
    const fetchFn: LiveFetch = async (path, init) => {
      const method = init.method ?? "GET";
      calls.push({ method, path, body: typeof init.body === "string" ? init.body : null });
      if (method === "POST" && path === "/uploads") return json({ uploadId: "u".repeat(32), chunkBytes: 1000, maxBytes: 1e9 }, 201);
      if (method === "PUT") return new Response(null, { status: 204 });
      return json({ attachment: ATTACHMENT }, 202);
    };
    return { fetch: fetchFn, calls };
  }

  it("the live uploader reads gaps at every slice and at completion", async () => {
    const server = liveServer();
    let gaps: Array<readonly [number, number]> = [];
    const uploader = createLiveVoiceUploader({
      fetch: server.fetch, mimeType: "audio/webm", deviceId: "device-1",
      retryDelayMs: 0, sleep: async () => undefined, getGaps: () => gaps,
    });
    uploader.push(new Blob(["a"]), 0, 1000);
    await vi.waitFor(() => expect(server.calls.filter((c) => c.method === "PUT")).toHaveLength(1));
    gaps = [[1500, 2500]];
    uploader.push(new Blob(["b"]), 1, 2000);
    await vi.waitFor(() => expect(server.calls.filter((c) => c.method === "PUT")).toHaveLength(2));
    const puts = server.calls.filter((c) => c.method === "PUT").map((c) => c.path);
    expect(puts[0]).toBe(`/uploads/${"u".repeat(32)}/chunks/0?durationMs=1000`);
    expect(puts[1]).toBe(
      `/uploads/${"u".repeat(32)}/chunks/1?durationMs=2000&gaps=${encodeURIComponent("[[1500,2500]]")}`,
    );
    gaps = [[1500, 2500], [3000, 3600]];
    await uploader.finish();
    const complete = server.calls.at(-1)!;
    expect(JSON.parse(complete.body!)).toEqual({ chunkCount: 2, gaps: [[1500, 2500], [3000, 3600]] });
  });

  it("finish(gaps) overrides, and a clean note completes with the old body", async () => {
    const server = liveServer();
    const uploader = createLiveVoiceUploader({
      fetch: server.fetch, mimeType: "audio/webm", deviceId: "device-1",
      retryDelayMs: 0, sleep: async () => undefined, getGaps: () => [[1, 2]],
    });
    uploader.push(new Blob(["a"]), 0, 1000);
    await uploader.finish([[700, 900]]);
    expect(JSON.parse(server.calls.at(-1)!.body!)).toEqual({ chunkCount: 1, gaps: [[700, 900]] });

    const clean = liveServer();
    const plain = createLiveVoiceUploader({
      fetch: clean.fetch, mimeType: "audio/webm", deviceId: "device-1", retryDelayMs: 0, sleep: async () => undefined,
    });
    plain.push(new Blob(["a"]), 0, 1000);
    await plain.finish();
    expect(JSON.parse(clean.calls.at(-1)!.body!)).toEqual({ chunkCount: 1 });
  });
});
