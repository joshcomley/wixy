import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createVoiceRecorder,
  type AnalyserNodeLike,
  type AudioContextLike,
  type AudioNodeLike,
  type StreamDestinationLike,
  type VoiceMicStatus,
  type VoiceRecording,
} from "../src/server/recorder";

// Microphone dropout detection, hot-swap and sound-confirmed reconnect (Opus ruling d3e7fdb1).

const T0 = 1_000_000;

class FakeTrack {
  readyState: "live" | "ended" = "live";
  muted = false;
  stopped = false;
  private readonly listeners = new Map<string, Set<() => void>>();
  constructor(private readonly log: string[], readonly name: string) {}
  stop(): void {
    this.stopped = true;
    this.readyState = "ended";
    this.log.push(`stop:${this.name}`);
  }
  addEventListener(type: string, listener: () => void): void {
    let set = this.listeners.get(type);
    if (!set) this.listeners.set(type, (set = new Set()));
    set.add(listener);
  }
  removeEventListener(type: string, listener: () => void): void {
    this.listeners.get(type)?.delete(listener);
  }
  fire(type: "ended" | "mute" | "unmute"): void {
    if (type === "ended") this.readyState = "ended";
    if (type === "mute") this.muted = true;
    if (type === "unmute") this.muted = false;
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener();
  }
}

class FakeStream {
  constructor(readonly track: FakeTrack) {}
  getTracks(): FakeTrack[] {
    return [this.track];
  }
  getAudioTracks(): FakeTrack[] {
    return [this.track];
  }
}

class FakeRecorder {
  readonly mimeType = "audio/webm";
  state = "inactive";
  ondataavailable: ((event: BlobEvent) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  start = vi.fn(() => {
    this.state = "recording";
  });
  pause = vi.fn(() => {
    this.state = "paused";
  });
  resume = vi.fn(() => {
    this.state = "recording";
  });
  requestData = vi.fn();
  stop = vi.fn(() => {
    this.state = "inactive";
    this.ondataavailable?.({ data: new Blob(["voice"]) } as BlobEvent);
    this.onstop?.();
  });
  static last: FakeRecorder;
  static streams: unknown[] = [];
  constructor(stream: unknown) {
    FakeRecorder.last = this;
    FakeRecorder.streams.push(stream);
  }
}

interface World {
  readonly log: string[];
  readonly audio: { level: number };
  readonly ctx: FakeContext;
  readonly tracks: FakeTrack[];
  readonly gum: ReturnType<typeof vi.fn>;
  readonly statuses: VoiceMicStatus[];
  gumPlan: Array<"ok" | "reject" | "dead">;
}

class FakeContext implements AudioContextLike {
  state = "running";
  readonly destinationStream = { id: "destination-stream", getTracks: () => [] } as unknown as MediaStream;
  readonly sources: Array<{ stream: MediaStream; connect: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> }> = [];
  readonly analyser: {
    fftSize: number;
    connect: ReturnType<typeof vi.fn>;
    disconnect: ReturnType<typeof vi.fn>;
    getFloatTimeDomainData(buffer: Float32Array): void;
  };
  readonly destination = {
    stream: this.destinationStream,
    channelCount: 2,
    connect: vi.fn(),
    disconnect: vi.fn(),
  };
  resume = vi.fn(async () => {
    if (this.resumable) this.state = "running";
  });
  close = vi.fn(async () => {
    this.state = "closed";
  });
  resumable = true;
  constructor(audio: { level: number }) {
    this.analyser = {
      fftSize: 1024,
      connect: vi.fn(),
      disconnect: vi.fn(),
      getFloatTimeDomainData(buffer: Float32Array) {
        buffer.fill(0);
        buffer[0] = audio.level;
      },
    };
  }
  get currentTime(): number {
    return (Date.now() - T0) / 1000;
  }
  createAnalyser(): AnalyserNodeLike {
    return this.analyser as unknown as AnalyserNodeLike;
  }
  createMediaStreamSource(stream: MediaStream): AudioNodeLike {
    const node = { stream, connect: vi.fn(), disconnect: vi.fn() };
    this.sources.push(node);
    return node as unknown as AudioNodeLike;
  }
  createMediaStreamDestination(): StreamDestinationLike {
    return this.destination as unknown as StreamDestinationLike;
  }
}

function world(opts: { ctxState?: string; resumable?: boolean; plan?: World["gumPlan"] } = {}): World {
  const log: string[] = [];
  const audio = { level: 0.1 };
  const ctx = new FakeContext(audio);
  if (opts.ctxState !== undefined) ctx.state = opts.ctxState;
  if (opts.resumable !== undefined) ctx.resumable = opts.resumable;
  const tracks: FakeTrack[] = [];
  const w: World = {
    log,
    audio,
    ctx,
    tracks,
    statuses: [],
    gumPlan: opts.plan ?? [],
    gum: vi.fn(),
  };
  w.gum.mockImplementation(async () => {
    log.push("gum");
    const step = w.gumPlan.shift() ?? "ok";
    if (step === "reject") throw new Error("NotReadableError");
    const track = new FakeTrack(log, `t${tracks.length}`);
    if (step === "dead") track.readyState = "ended";
    tracks.push(track);
    return new FakeStream(track) as unknown as MediaStream;
  });
  return w;
}

function make(w: World, extra: Partial<Parameters<typeof createVoiceRecorder>[0]> = {}) {
  const stops: VoiceRecording[] = [];
  const recorder = createVoiceRecorder({
    hooks: { suspend: () => () => undefined },
    mediaDevices: { getUserMedia: w.gum as never },
    mediaRecorder: FakeRecorder as never,
    audioContext: () => w.ctx,
    wakeLock: { request: vi.fn(async () => ({ release: vi.fn(async () => undefined) }) as never) },
    document: new EventTarget() as never,
    stallThresholdMs: 10 ** 9,
    onMicStatus: (status) => w.statuses.push(status),
    onStop: (recording) => stops.push(recording),
    ...extra,
  });
  return { recorder, stops };
}

const lastStatus = (w: World): VoiceMicStatus => w.statuses[w.statuses.length - 1]!;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  FakeRecorder.streams = [];
});

afterEach(() => {
  vi.useRealTimers();
});

describe("Web Audio bridge (rule 2)", () => {
  it("falls back to the microphone when resuming the context stays pending", async () => {
    const w = world({ ctxState: "suspended" });
    w.ctx.resume.mockImplementation(() => new Promise<void>(() => {}));
    const { recorder } = make(w);
    const starting = recorder.start();

    await vi.advanceTimersByTimeAsync(2_000);

    expect(recorder.state).toBe("recording");
    expect(w.ctx.close).toHaveBeenCalledOnce();
    expect(FakeRecorder.streams[0]).not.toBe(w.ctx.destinationStream);
    await starting;
    recorder.cancel();
  });

  it("keeps a late microphone from a cancelled note out of the next note", async () => {
    const w = world();
    const { recorder } = make(w, { audioContext: () => new FakeContext(w.audio) });
    await recorder.start();
    const staleTrack = new FakeTrack(w.log, "stale");
    let returnStaleTrack!: (stream: MediaStream) => void;
    w.gum.mockImplementationOnce(() => new Promise<MediaStream>((resolve) => {
      returnStaleTrack = resolve;
    }));
    w.tracks[0]!.fire("ended");
    recorder.cancel();
    await recorder.start();

    returnStaleTrack(new FakeStream(staleTrack) as unknown as MediaStream);
    await vi.advanceTimersByTimeAsync(0);

    expect(staleTrack.stopped).toBe(true);
    recorder.cancel();
    expect(w.tracks[1]!.stopped).toBe(true);
  });

  it("leaves a quiet but nonzero microphone connected", async () => {
    const w = world();
    w.audio.level = 5e-8;
    const { recorder } = make(w);
    await recorder.start();

    await vi.advanceTimersByTimeAsync(7_500);

    expect(w.gum).toHaveBeenCalledOnce();
    expect(recorder.gaps).toEqual([]);
    recorder.cancel();
  });

  it("keeps an open gap when a suspended analyser still has the previous track's sound", async () => {
    const w = world();
    const { recorder } = make(w);
    await recorder.start();
    await vi.advanceTimersByTimeAsync(1_000);
    w.ctx.state = "suspended";
    w.ctx.resumable = false;
    w.tracks[0]!.fire("ended");

    await vi.advanceTimersByTimeAsync(500);

    expect(lastStatus(w).cutout).toBe(true);
    recorder.cancel();
  });

  it("waits for replacement samples when the previous analyser still has sound", async () => {
    const w = world();
    const replacementAudio = { level: 0 };
    const replacementAnalyser = new FakeContext(replacementAudio).createAnalyser();
    vi.spyOn(w.ctx, "createAnalyser")
      .mockReturnValueOnce(w.ctx.createAnalyser())
      .mockReturnValue(replacementAnalyser);
    const { recorder } = make(w);
    await recorder.start();
    await vi.advanceTimersByTimeAsync(1_000);
    w.tracks[0]!.fire("ended");

    await vi.advanceTimersByTimeAsync(250);
    expect(lastStatus(w).cutout).toBe(true);
    replacementAudio.level = 0.2;
    await vi.advanceTimersByTimeAsync(250);
    expect(lastStatus(w).cutout).toBe(false);
    recorder.cancel();
  });

  it("keeps the recording time when the browser stops a direct recording after track loss", async () => {
    const w = world();
    const { recorder, stops } = make(w, { audioContext: () => null });
    await recorder.start();
    await vi.advanceTimersByTimeAsync(3_000);
    w.tracks[0]!.fire("ended");
    FakeRecorder.last.stop();

    expect(stops[0]?.durationMs).toBe(3_000);
    expect(stops[0]?.blob.size).toBeGreaterThan(0);
  });

  it("keeps the final audio blob delivered after a terminal recorder error", async () => {
    const w = world();
    const { recorder, stops } = make(w, { audioContext: () => null });
    await recorder.start();
    await vi.advanceTimersByTimeAsync(3_000);
    const media = FakeRecorder.last;
    media.state = "inactive";
    media.onerror?.(new Event("error"));
    media.ondataavailable?.({ data: new Blob(["final audio"]) } as BlobEvent);
    media.onstop?.();

    expect(stops).toHaveLength(1);
    expect(stops[0]?.durationMs).toBe(3_000);
    expect(await stops[0]?.blob.text()).toBe("final audio");
  });

  it("ends a direct recording's gap at the pause when the microphone unmutes during it", async () => {
    const w = world();
    const { recorder, stops } = make(w, { audioContext: () => null });
    await recorder.start();
    await vi.advanceTimersByTimeAsync(3_000);
    w.tracks[0]!.fire("mute");
    await vi.advanceTimersByTimeAsync(1_000);
    recorder.pause();
    w.tracks[0]!.fire("unmute");
    recorder.resume();
    await vi.advanceTimersByTimeAsync(2_000);
    recorder.stop();

    expect(stops[0]?.gaps).toEqual([[3_000, 4_000]]);
  });

  it("records through a MediaStreamDestination while the AudioContext runs", async () => {
    const w = world();
    const { recorder } = make(w);
    await recorder.start();
    expect(FakeRecorder.streams[0]).toBe(w.ctx.destinationStream);
    expect(w.ctx.sources).toHaveLength(1);
    expect(w.ctx.destination.channelCount).toBe(1);
    recorder.stop();
    expect(w.ctx.close).toHaveBeenCalled();
  });

  it("closes a context that stays suspended and records straight from the microphone", async () => {
    const w = world({ ctxState: "suspended", resumable: false });
    const { recorder } = make(w);
    await recorder.start();
    expect(w.ctx.resume).toHaveBeenCalled();
    expect(w.ctx.close).toHaveBeenCalled();
    expect(FakeRecorder.streams[0]).toBe((await w.gum.mock.results[0]!.value) as unknown);
    expect(recorder.state).toBe("recording");
    recorder.cancel();
  });

  it("works without any AudioContext at all", async () => {
    const w = world();
    const { recorder } = make(w, { audioContext: () => null });
    await recorder.start();
    expect(FakeRecorder.streams[0]).not.toBe(w.ctx.destinationStream);
    recorder.cancel();
  });
});

describe("a dead microphone (rule 1)", () => {
  it("opens a gap on `ended`, stops the old track BEFORE re-acquiring, and closes only on sound", async () => {
    const w = world();
    const { recorder, stops } = make(w);
    await recorder.start();
    await vi.advanceTimersByTimeAsync(10_000);
    const dead = w.tracks[0]!;
    w.audio.level = 0;
    dead.fire("ended");
    expect(lastStatus(w).cutout).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    // The old track was stopped, and only then was a new one requested.
    expect(w.log).toEqual(["gum", "stop:t0", "gum"]);
    expect(w.ctx.sources).toHaveLength(2);
    expect(w.ctx.sources[0]!.disconnect).toHaveBeenCalled();
    // A fresh track is not a reconnect: still a cutout while it delivers silence.
    await vi.advanceTimersByTimeAsync(3_000);
    expect(lastStatus(w).cutout).toBe(true);
    expect(recorder.gaps).toHaveLength(1);
    expect(recorder.gaps[0]![0]).toBe(10_000);
    // Real sound arrives: the gap closes.
    w.audio.level = 0.2;
    await vi.advanceTimersByTimeAsync(250);
    expect(lastStatus(w).cutout).toBe(false);
    expect(lastStatus(w).gaps).toHaveLength(1);
    const [start, end] = lastStatus(w).gaps[0]!;
    expect(start).toBe(10_000);
    expect(end).toBeGreaterThanOrEqual(13_000);
    expect(end).toBeLessThanOrEqual(13_500);
    recorder.stop();
    expect(stops[0]!.gaps).toEqual([[start, end]]);
    expect(FakeRecorder.last.pause).not.toHaveBeenCalled();
  });

  it("keeps the gap open and retries when the microphone cannot be re-acquired", async () => {
    const w = world({ plan: ["ok", "reject", "reject", "ok"] });
    const { recorder } = make(w);
    await recorder.start();
    await vi.advanceTimersByTimeAsync(5_000);
    w.audio.level = 0;
    w.tracks[0]!.fire("ended");
    await vi.advanceTimersByTimeAsync(0);
    expect(w.gum).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(w.gum).toHaveBeenCalledTimes(3);
    expect(lastStatus(w).cutout).toBe(true);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(w.gum).toHaveBeenCalledTimes(4);
    expect(lastStatus(w).cutout).toBe(true);
    w.audio.level = 0.3;
    await vi.advanceTimersByTimeAsync(250);
    expect(lastStatus(w).cutout).toBe(false);
    expect(recorder.gaps).toHaveLength(1);
    expect(recorder.gaps[0]![0]).toBe(5_000);
    recorder.cancel();
  });

  it("a mute that comes back with sound inside the grace needs no new microphone", async () => {
    const w = world();
    const { recorder } = make(w);
    await recorder.start();
    await vi.advanceTimersByTimeAsync(4_000);
    w.audio.level = 0;
    w.tracks[0]!.fire("mute");
    expect(lastStatus(w).cutout).toBe(true);
    await vi.advanceTimersByTimeAsync(500);
    w.tracks[0]!.fire("unmute");
    w.audio.level = 0.1;
    await vi.advanceTimersByTimeAsync(250);
    expect(lastStatus(w).cutout).toBe(false);
    expect(w.gum).toHaveBeenCalledTimes(1);
    expect(recorder.gaps).toHaveLength(1);
    expect(recorder.gaps[0]![0]).toBe(4_000);
    recorder.cancel();
  });

  it("a mute that does not come back is replaced after the grace", async () => {
    const w = world();
    const { recorder } = make(w);
    await recorder.start();
    await vi.advanceTimersByTimeAsync(4_000);
    w.audio.level = 0;
    w.tracks[0]!.fire("mute");
    await vi.advanceTimersByTimeAsync(1_100);
    expect(w.gum).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(300);
    expect(w.gum).toHaveBeenCalledTimes(2);
    expect(w.log).toEqual(["gum", "stop:t0", "gum"]);
    recorder.cancel();
  });

  it("keeps a microphone that recovered from mute while recording was paused", async () => {
    const w = world();
    const { recorder } = make(w);
    await recorder.start();
    await vi.advanceTimersByTimeAsync(1_000);
    const track = w.tracks[0]!;
    w.audio.level = 0;
    track.fire("mute");
    await vi.advanceTimersByTimeAsync(500);
    recorder.pause();
    track.fire("unmute");
    w.audio.level = 0.1;
    await vi.advanceTimersByTimeAsync(2_000);
    recorder.resume();
    await vi.advanceTimersByTimeAsync(250);

    expect(w.gum).toHaveBeenCalledTimes(1);
    expect(track.stopped).toBe(false);
    expect(lastStatus(w).cutout).toBe(false);
    expect(recorder.gaps).toEqual([[1_000, 1_500]]);
    recorder.cancel();
  });

  it("a swapped-in microphone that stays silent is replaced again", async () => {
    const w = world();
    const { recorder } = make(w);
    await recorder.start();
    w.audio.level = 0;
    w.tracks[0]!.fire("ended");
    await vi.advanceTimersByTimeAsync(4_500);
    expect(w.gum.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(w.log.slice(0, 5)).toEqual(["gum", "stop:t0", "gum", "stop:t1", "gum"]);
    recorder.cancel();
  });

  it("keeps a replacement microphone through pause and gives it four recorded seconds to produce sound", async () => {
    const w = world();
    const { recorder } = make(w);
    await recorder.start();
    await vi.advanceTimersByTimeAsync(1_000);
    w.audio.level = 0;
    w.tracks[0]!.fire("ended");
    await vi.advanceTimersByTimeAsync(1_000);
    recorder.pause();
    await vi.advanceTimersByTimeAsync(5_000);

    recorder.resume();
    await vi.advanceTimersByTimeAsync(2_750);
    expect(w.gum).toHaveBeenCalledTimes(2);
    expect(w.tracks[1]?.stopped).toBe(false);
    await vi.advanceTimersByTimeAsync(250);
    expect(w.gum).toHaveBeenCalledTimes(3);
    recorder.cancel();
  });

  it("closes a still-open gap when the note is stopped", async () => {
    const w = world({ plan: ["ok", "reject", "reject", "reject", "reject", "reject", "reject"] });
    const { recorder, stops } = make(w);
    await recorder.start();
    await vi.advanceTimersByTimeAsync(2_000);
    w.audio.level = 0;
    w.tracks[0]!.fire("ended");
    await vi.advanceTimersByTimeAsync(6_000);
    recorder.stop();
    expect(stops).toHaveLength(1);
    const gaps = stops[0]!.gaps;
    expect(gaps).toHaveLength(1);
    expect(gaps[0]![0]).toBe(2_000);
    expect(gaps[0]![1]).toBeGreaterThanOrEqual(8_000);
    expect(recorder.gaps).toEqual(gaps);
  });

  it("keeps healthy audio between dropouts when the gap history fills up", async () => {
    const w = world();
    const { recorder, stops } = make(w, { audioContext: () => null });
    await recorder.start();
    const track = w.tracks[0]!;
    for (let i = 0; i < 65; i += 1) {
      vi.advanceTimersByTime(900);
      track.fire("mute");
      vi.advanceTimersByTime(100);
      track.fire("unmute");
    }
    recorder.stop();
    const gaps = stops[0]!.gaps;
    expect(gaps).toHaveLength(64);
    expect(gaps.every(([start, end]) => end - start === 100)).toBe(true);
    expect(gaps.at(-1)).toEqual([64_900, 65_000]);
  });

  it("never auto-pauses the recorder through a 25 s outage", async () => {
    const w = world({ plan: ["ok", ...Array<"reject">(40).fill("reject")] });
    const { recorder } = make(w);
    await recorder.start();
    w.audio.level = 0;
    w.tracks[0]!.fire("ended");
    await vi.advanceTimersByTimeAsync(25_000);
    expect(recorder.state).toBe("recording");
    expect(FakeRecorder.last.pause).not.toHaveBeenCalled();
    expect(lastStatus(w).cutout).toBe(true);
    recorder.cancel();
  });

  it("direct recording marks a mute as a gap and closes it on unmute", async () => {
    const w = world();
    const { recorder } = make(w, { audioContext: () => null });
    await recorder.start();
    await vi.advanceTimersByTimeAsync(3_000);
    w.tracks[0]!.fire("mute");
    await vi.advanceTimersByTimeAsync(2_000);
    expect(lastStatus(w).cutout).toBe(true);
    w.tracks[0]!.fire("unmute");
    expect(lastStatus(w).cutout).toBe(false);
    expect(w.gum).toHaveBeenCalledTimes(1);
    expect(recorder.gaps).toEqual([[3_000, 5_000]]);
    recorder.cancel();
  });

  it("closes a direct recording's gap when polling detects an unmute", async () => {
    const w = world();
    const { recorder, stops } = make(w, { audioContext: () => null });
    await recorder.start();
    const track = w.tracks[0]!;
    track.muted = true;
    await vi.advanceTimersByTimeAsync(250);
    expect(lastStatus(w).cutout).toBe(true);

    await vi.advanceTimersByTimeAsync(1_000);
    track.muted = false;
    await vi.advanceTimersByTimeAsync(250);
    expect(lastStatus(w).cutout).toBe(false);
    await vi.advanceTimersByTimeAsync(2_000);
    recorder.stop();
    expect(stops[0]!.gaps).toEqual([[250, 1_500]]);
  });
});

describe("seven seconds of exact zero (rule 1)", () => {
  it("refreshes the microphone quietly and records NO gap when it comes back live", async () => {
    const w = world();
    const { recorder } = make(w);
    await recorder.start();
    w.audio.level = 0;
    await vi.advanceTimersByTimeAsync(7_500);
    expect(w.log).toEqual(["gum", "stop:t0", "gum"]);
    expect(w.statuses.every((status) => !status.cutout)).toBe(true);
    expect(recorder.gaps).toEqual([]);
    // It does not spam refreshes faster than once per window.
    await vi.advanceTimersByTimeAsync(3_000);
    expect(w.gum).toHaveBeenCalledTimes(2);
    recorder.cancel();
  });

  it("is a gap only when re-acquiring fails, dated from when the refresh began", async () => {
    const w = world({ plan: ["ok", "reject", "reject", "ok"] });
    const { recorder } = make(w);
    await recorder.start();
    w.audio.level = 0;
    await vi.advanceTimersByTimeAsync(7_500);
    expect(lastStatus(w).cutout).toBe(true);
    expect(recorder.gaps).toHaveLength(1);
    const startedAt = recorder.gaps[0]![0];
    expect(startedAt).toBeGreaterThanOrEqual(7_000);
    expect(startedAt).toBeLessThanOrEqual(7_500);
    await vi.advanceTimersByTimeAsync(3_500);
    expect(w.gum).toHaveBeenCalledTimes(4);
    w.audio.level = 0.1;
    await vi.advanceTimersByTimeAsync(250);
    expect(lastStatus(w).cutout).toBe(false);
    expect(lastStatus(w).gaps[0]![0]).toBe(startedAt);
    recorder.cancel();
  });

  it("a dead track handed back by the refresh also opens the gap", async () => {
    const w = world({ plan: ["ok", "dead", "ok"] });
    const { recorder } = make(w);
    await recorder.start();
    w.audio.level = 0;
    await vi.advanceTimersByTimeAsync(7_500);
    expect(lastStatus(w).cutout).toBe(true);
    recorder.cancel();
  });

  it("a user pause freezes the flatline clock", async () => {
    const w = world();
    const { recorder } = make(w);
    await recorder.start();
    w.audio.level = 0;
    await vi.advanceTimersByTimeAsync(3_000);
    recorder.pause();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(w.gum).toHaveBeenCalledTimes(1);
    recorder.resume();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(w.gum).toHaveBeenCalledTimes(1);
    recorder.cancel();
  });
});

describe("wake lock", () => {
  it("is requested again when the page becomes visible after the browser released it", async () => {
    const w = world();
    const sentinel = Object.assign(new EventTarget(), { released: false, release: vi.fn(async () => undefined) });
    const request = vi.fn(async () => sentinel as never);
    const doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
    const { recorder } = make(w, { wakeLock: { request }, document: doc as never });
    await recorder.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(request).toHaveBeenCalledTimes(1);
    // Still held: a visibility change does not ask again.
    doc.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);
    expect(request).toHaveBeenCalledTimes(1);
    // The browser released it (page hidden): coming back asks again.
    sentinel.released = true;
    sentinel.dispatchEvent(new Event("release"));
    doc.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);
    expect(request).toHaveBeenCalledTimes(2);
    recorder.cancel();
  });
});

describe("background app switching (hidden document)", () => {
  it("requires two seconds of hidden flatline before opening a gap", async () => {
    const w = world();
    const doc = Object.assign(new EventTarget(), { visibilityState: "visible" as DocumentVisibilityState });
    const alerts = vi.fn();
    const { recorder } = make(w, { document: doc, onBackgroundCutoutAlert: alerts });
    await recorder.start();
    w.audio.level = 0;
    await vi.advanceTimersByTimeAsync(3_000);

    doc.visibilityState = "hidden";
    doc.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(1_750);
    expect(lastStatus(w).cutout).toBe(false);
    expect(alerts).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(500);
    expect(lastStatus(w).cutout).toBe(true);
    expect(lastStatus(w).gaps[0]?.[0]).toBeGreaterThanOrEqual(3_000);
    expect(alerts).toHaveBeenCalledOnce();
    expect(w.gum).toHaveBeenCalledOnce();
    expect(w.tracks[0]?.stopped).toBe(false);
    recorder.cancel();
  });

  it("checks an overdue hidden flatline on return before the next monitor tick", async () => {
    const w = world();
    const doc = Object.assign(new EventTarget(), { visibilityState: "visible" as DocumentVisibilityState });
    const { recorder } = make(w, { document: doc, monitorIntervalMs: 3_000 });
    await recorder.start();

    doc.visibilityState = "hidden";
    doc.dispatchEvent(new Event("visibilitychange"));
    w.audio.level = 0;
    await vi.advanceTimersByTimeAsync(5_250);
    expect(lastStatus(w).cutout).toBe(false);
    expect(w.gum).toHaveBeenCalledOnce();

    doc.visibilityState = "visible";
    doc.dispatchEvent(new Event("visibilitychange"));
    expect(lastStatus(w).gaps).toEqual([[3_000, 5_250]]);
    await vi.advanceTimersByTimeAsync(1_200);
    expect(w.gum).toHaveBeenCalledTimes(2);
    recorder.cancel();
  });

  it("preserves an overdue hidden flatline while foreground audio resumes asynchronously", async () => {
    const w = world();
    const doc = Object.assign(new EventTarget(), { visibilityState: "visible" as DocumentVisibilityState });
    const alerts = vi.fn();
    const { recorder } = make(w, { document: doc, monitorIntervalMs: 3_000, onBackgroundCutoutAlert: alerts });
    await recorder.start();

    doc.visibilityState = "hidden";
    doc.dispatchEvent(new Event("visibilitychange"));
    w.audio.level = 0;
    await vi.advanceTimersByTimeAsync(5_250);
    expect(lastStatus(w).cutout).toBe(false);

    w.ctx.state = "suspended";
    w.ctx.resume.mockImplementation(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 100));
      w.ctx.state = "running";
    });
    doc.visibilityState = "visible";
    doc.dispatchEvent(new Event("visibilitychange"));
    expect(w.gum).toHaveBeenCalledOnce();
    expect(w.tracks[0]?.stopped).toBe(false);

    await vi.advanceTimersByTimeAsync(750);
    expect(lastStatus(w).gaps).toEqual([[3_000, 6_000]]);
    expect(alerts).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1_200);
    expect(w.gum).toHaveBeenCalledTimes(2);
    recorder.cancel();
  });

  it("retains an overdue hidden flatline through another app switch during audio resume", async () => {
    const w = world();
    const doc = Object.assign(new EventTarget(), { visibilityState: "visible" as DocumentVisibilityState });
    const alerts = vi.fn();
    const { recorder } = make(w, { document: doc, monitorIntervalMs: 3_000, onBackgroundCutoutAlert: alerts });
    await recorder.start();

    doc.visibilityState = "hidden";
    doc.dispatchEvent(new Event("visibilitychange"));
    w.audio.level = 0;
    await vi.advanceTimersByTimeAsync(5_250);

    w.ctx.state = "suspended";
    w.ctx.resumable = false;
    for (const state of ["visible", "hidden", "visible"] as const) {
      doc.visibilityState = state;
      doc.dispatchEvent(new Event("visibilitychange"));
    }
    expect(lastStatus(w).cutout).toBe(false);
    expect(w.gum).toHaveBeenCalledOnce();
    expect(w.tracks[0]?.stopped).toBe(false);

    w.ctx.state = "running";
    await vi.advanceTimersByTimeAsync(750);
    expect(lastStatus(w).gaps).toEqual([[3_000, 6_000]]);
    expect(alerts).toHaveBeenCalledOnce();
    recorder.cancel();
  });

  it.each(["stop while hidden", "stop during resume", "pause during resume", "recorder error during resume"])(
    "keeps the overdue hidden flatline in the saved recording on %s",
    async (ending) => {
      const w = world();
      const doc = Object.assign(new EventTarget(), { visibilityState: "visible" as DocumentVisibilityState });
      const { recorder, stops } = make(w, { document: doc, monitorIntervalMs: 3_000 });
      await recorder.start();

      doc.visibilityState = "hidden";
      doc.dispatchEvent(new Event("visibilitychange"));
      w.audio.level = 0;
      await vi.advanceTimersByTimeAsync(5_250);
      expect(lastStatus(w).cutout).toBe(false);

      if (ending !== "stop while hidden") {
        w.ctx.state = "suspended";
        w.ctx.resumable = false;
        doc.visibilityState = "visible";
        doc.dispatchEvent(new Event("visibilitychange"));
      }

      if (ending === "recorder error during resume") {
        FakeRecorder.last.onerror?.(new Event("error"));
        FakeRecorder.last.stop();
      } else {
        if (ending === "pause during resume") {
          recorder.pause();
          recorder.resume();
        }
        recorder.stop();
      }

      expect(stops[0]?.gaps).toEqual([[3_000, 5_250]]);
    },
  );

  it("retains the hidden flatline onset when a hidden poll cannot read suspended audio", async () => {
    const w = world();
    const doc = Object.assign(new EventTarget(), { visibilityState: "visible" as DocumentVisibilityState });
    const alerts = vi.fn();
    const { recorder } = make(w, { document: doc, monitorIntervalMs: 1_000, onBackgroundCutoutAlert: alerts });
    await recorder.start();

    doc.visibilityState = "hidden";
    doc.dispatchEvent(new Event("visibilitychange"));
    w.audio.level = 0;
    await vi.advanceTimersByTimeAsync(2_750);
    w.ctx.state = "suspended";
    w.ctx.resumable = false;
    await vi.advanceTimersByTimeAsync(500);
    expect(lastStatus(w).cutout).toBe(false);
    expect(w.gum).toHaveBeenCalledOnce();
    expect(w.tracks[0]?.stopped).toBe(false);

    doc.visibilityState = "visible";
    doc.dispatchEvent(new Event("visibilitychange"));
    w.ctx.state = "running";
    await vi.advanceTimersByTimeAsync(750);
    expect(lastStatus(w).gaps).toEqual([[1_000, 4_000]]);
    expect(alerts).toHaveBeenCalledOnce();
    recorder.cancel();
  });

  it("backdates to an overdue hidden flatline if track mute or stall opens a gap before audio resume finishes", async () => {
    const w = world();
    const doc = Object.assign(new EventTarget(), { visibilityState: "visible" as DocumentVisibilityState });
    const alerts = vi.fn();
    const { recorder } = make(w, { document: doc, monitorIntervalMs: 3_000, onBackgroundCutoutAlert: alerts });
    await recorder.start();

    doc.visibilityState = "hidden";
    doc.dispatchEvent(new Event("visibilitychange"));
    w.audio.level = 0;
    await vi.advanceTimersByTimeAsync(5_250);

    w.ctx.state = "suspended";
    w.ctx.resumable = false;
    doc.visibilityState = "visible";
    doc.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(150);
    w.tracks[0]?.fire("mute");
    expect(lastStatus(w).cutout).toBe(true);
    expect(lastStatus(w).gaps).toEqual([[3_000, 5_400]]);
    expect(alerts).toHaveBeenCalledOnce();
    recorder.cancel();
  });

  function attachSpeakerGraph(ctx: FakeContext) {
    const speaker = { id: "hardware-speakers" };
    const oscillators: Array<{
      frequency: { value: number; setValueAtTime: ReturnType<typeof vi.fn> };
      type?: string;
      onended?: (() => void) | null;
      connect: ReturnType<typeof vi.fn>;
      disconnect: ReturnType<typeof vi.fn>;
      start: ReturnType<typeof vi.fn>;
      stop: ReturnType<typeof vi.fn>;
    }> = [];
    const gains: Array<{
      gain: { value: number; setValueAtTime: ReturnType<typeof vi.fn> };
      connect: ReturnType<typeof vi.fn>;
      disconnect: ReturnType<typeof vi.fn>;
    }> = [];
    const streamDest = ctx.destination;
    const extended = ctx as unknown as {
      destination: unknown;
      createMediaStreamDestination: () => typeof streamDest;
      createOscillator: () => (typeof oscillators)[number];
      createGain: () => (typeof gains)[number];
    };
    extended.createMediaStreamDestination = () => streamDest;
    extended.destination = speaker;
    extended.createOscillator = () => {
      const osc = {
        frequency: { value: 440, setValueAtTime: vi.fn() },
        connect: vi.fn(),
        disconnect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(),
      };
      oscillators.push(osc);
      return osc;
    };
    extended.createGain = () => {
      const g = {
        gain: { value: 1, setValueAtTime: vi.fn() },
        connect: vi.fn(),
        disconnect: vi.fn(),
      };
      gains.push(g);
      return g;
    };
    return { speaker, oscillators, gains };
  }

  it("drives a sub-audible speaker keep-alive while recording, muted on pause and torn down on stop", async () => {
    const w = world();
    const graph = attachSpeakerGraph(w.ctx);
    const { recorder } = make(w);
    await recorder.start();
    expect(graph.oscillators).toHaveLength(1);
    expect(graph.gains).toHaveLength(1);
    expect(graph.gains[0]!.gain.value).toBeCloseTo(1e-6, 10);
    expect(graph.gains[0]!.connect).toHaveBeenCalledWith(graph.speaker);
    expect(graph.oscillators[0]!.start).toHaveBeenCalledOnce();

    recorder.pause();
    expect(graph.gains[0]!.gain.value).toBe(0);

    recorder.resume();
    expect(graph.gains[0]!.gain.value).toBeCloseTo(1e-6, 10);

    recorder.stop();
    expect(graph.oscillators[0]!.stop).toHaveBeenCalledOnce();
    expect(graph.oscillators[0]!.disconnect).toHaveBeenCalledOnce();
    expect(graph.gains[0]!.disconnect).toHaveBeenCalledOnce();
  });

  it("keeps the hidden warning connected until its audio has played", async () => {
    const w = world();
    const graph = attachSpeakerGraph(w.ctx);
    const doc = Object.assign(new EventTarget(), { visibilityState: "visible" as DocumentVisibilityState });
    const { recorder } = make(w, { document: doc });
    await recorder.start();

    doc.visibilityState = "hidden";
    doc.dispatchEvent(new Event("visibilitychange"));
    w.ctx.state = "suspended";
    w.ctx.resumable = false;
    w.tracks[0]!.fire("mute");
    const pip = graph.oscillators[1]!;
    const pipGain = graph.gains[1]!;

    await vi.advanceTimersByTimeAsync(500);
    expect(pip.disconnect).not.toHaveBeenCalled();
    expect(pipGain.disconnect).not.toHaveBeenCalled();

    w.ctx.state = "running";
    pip.onended?.();
    expect(pip.disconnect).toHaveBeenCalledOnce();
    expect(pipGain.disconnect).toHaveBeenCalledOnce();
    recorder.cancel();
  });

  it("continues recording seamlessly in the background when the microphone keeps delivering sound", async () => {
    const w = world();
    const alerts = vi.fn();
    const doc = Object.assign(new EventTarget(), { visibilityState: "visible" as DocumentVisibilityState });
    const { recorder, stops } = make(w, { document: doc as never, onBackgroundCutoutAlert: alerts });
    await recorder.start();
    await vi.advanceTimersByTimeAsync(5_000);

    doc.visibilityState = "hidden";
    doc.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(30_000);

    expect(w.gum).toHaveBeenCalledTimes(1);
    expect(w.tracks[0]!.stopped).toBe(false);
    expect(alerts).not.toHaveBeenCalled();
    expect(recorder.gaps).toEqual([]);

    doc.visibilityState = "visible";
    doc.dispatchEvent(new Event("visibilitychange"));
    recorder.stop();
    expect(stops[0]!.durationMs).toBe(35_000);
    expect(stops[0]!.gaps).toEqual([]);
  });

  it("preserves the foreground mic lease, opens a backdated gap, and plays one warning pip if Android zeroes out audio while hidden", async () => {
    const w = world();
    const graph = attachSpeakerGraph(w.ctx);
    const alerts = vi.fn();
    const doc = Object.assign(new EventTarget(), { visibilityState: "visible" as DocumentVisibilityState });
    const { recorder, stops } = make(w, { document: doc as never, onBackgroundCutoutAlert: alerts });
    await recorder.start();
    await vi.advanceTimersByTimeAsync(10_000);

    // User switches to WhatsApp and Android silences Chrome's mic stream to exact zeros.
    doc.visibilityState = "hidden";
    doc.dispatchEvent(new Event("visibilitychange"));
    w.audio.level = 0;

    // After 2.25s hidden flatline: gap opens backdated to ~10_000ms, warning pip plays once,
    // and the foreground track is NOT stopped or re-requested in the background (even after 20s).
    await vi.advanceTimersByTimeAsync(2_250);
    expect(lastStatus(w).cutout).toBe(true);
    expect(alerts).toHaveBeenCalledOnce();
    expect(graph.oscillators).toHaveLength(2); // 1 keep-alive + 1 two-tone warning pip
    expect(graph.oscillators[1]!.frequency.setValueAtTime).toHaveBeenCalledWith(660, expect.any(Number));
    expect(graph.oscillators[1]!.frequency.setValueAtTime).toHaveBeenCalledWith(440, expect.any(Number));

    await vi.advanceTimersByTimeAsync(20_000);
    expect(alerts).toHaveBeenCalledOnce();
    expect(w.gum).toHaveBeenCalledTimes(1);
    expect(w.tracks[0]!.stopped).toBe(false);

    // User switches back to Chrome and Android unmutes the preserved track: gap closes with zero getUserMedia churn.
    doc.visibilityState = "visible";
    doc.dispatchEvent(new Event("visibilitychange"));
    w.audio.level = 0.2;
    await vi.advanceTimersByTimeAsync(250);

    expect(lastStatus(w).cutout).toBe(false);
    expect(w.gum).toHaveBeenCalledTimes(1);
    recorder.stop();
    expect(stops[0]!.gaps).toHaveLength(1);
    const [gapStart, gapEnd] = stops[0]!.gaps[0]!;
    expect(gapStart).toBeGreaterThanOrEqual(9_750);
    expect(gapStart).toBeLessThanOrEqual(10_250);
    expect(gapEnd).toBeGreaterThanOrEqual(32_250);
  });

  it("defers getUserMedia when a track ends while hidden, then re-acquires as soon as visible again", async () => {
    const w = world();
    const alerts = vi.fn();
    const doc = Object.assign(new EventTarget(), { visibilityState: "visible" as DocumentVisibilityState });
    const { recorder } = make(w, { document: doc as never, onBackgroundCutoutAlert: alerts });
    await recorder.start();
    await vi.advanceTimersByTimeAsync(4_000);

    doc.visibilityState = "hidden";
    doc.dispatchEvent(new Event("visibilitychange"));
    w.audio.level = 0;
    w.tracks[0]!.fire("ended");
    await vi.advanceTimersByTimeAsync(5_000);

    expect(lastStatus(w).cutout).toBe(true);
    expect(alerts).toHaveBeenCalledOnce();
    expect(w.gum).toHaveBeenCalledTimes(1);

    // Returning to foreground immediately triggers the deferred getUserMedia reconnect.
    doc.visibilityState = "visible";
    doc.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);
    expect(w.gum).toHaveBeenCalledTimes(2);
    w.audio.level = 0.15;
    await vi.advanceTimersByTimeAsync(250);
    expect(lastStatus(w).cutout).toBe(false);
    recorder.cancel();
  });
});
