/** MediaRecorder controller for the Server voice-note composer. */

/** A runaway guard for a phone left recording, not a product limit (spec/server-chat/06 §1). */
export const VOICE_MAX_DURATION_MS = 4 * 60 * 60 * 1000;
/** How often MediaRecorder hands over a slice for the live upload (spec/server-chat/06 §2). */
export const VOICE_SLICE_MS = 15_000;
/** A live voice note (spec/server-chat/07 §2): a slice every second, so listeners hear it almost at once. */
export const LIVE_SLICE_MS = 1_000;
/** Voice quality; a browser may ignore it, and the size caps hold either way. */
export const VOICE_BITS_PER_SECOND = 64_000;
export const VOICE_MIME_PREFERENCES = [
  "audio/webm;codecs=opus",
  "audio/mp4",
  "audio/ogg;codecs=opus",
] as const;

/** Raw samples above this peak are "sound": the microphone is really delivering audio. */
const SOUND_PEAK = 1e-5;
/** Sub-audible speaker keep-alive gain (-120 dBFS) so Chromium keeps the audio graph awake when hidden. */
const KEEP_ALIVE_GAIN = 1e-6;
/** Gentle two-tone downward pip gain when Android silences the microphone while hidden. */
const HIDDEN_BEEP_GAIN = 0.08;
/** A context prevented from starting can leave `resume()` pending until another gesture. */
const CONTEXT_START_TIMEOUT_MS = 1_000;
/** The server keeps at most this many gap ranges; the recorder never reports more. */
const MAX_GAPS = 64;

export type RecorderState = "idle" | "starting" | "recording" | "paused" | "stopping";
export type SuspendReason = "recording" | "micPermission" | "filePicker" | "mediaPlaying";

/** A microphone dropout inside the recording: `[startMs, endMs]` of recording time (pauses excluded). */
export type VoiceGap = readonly [startMs: number, endMs: number];

/** What the composer shows about the microphone while recording. */
export interface VoiceMicStatus {
  /** True while a confirmed mic cutout is active and waiting for a live sound-producing track. */
  readonly cutout: boolean;
  /** Completed + currently-open (if cutout) gaps so far, in recording elapsed ms. */
  readonly gaps: readonly VoiceGap[];
  /** Current normalized voice input level 0..1 for the live recording indicator. */
  readonly level: number;
}

export interface LockHooks {
  suspend(reason: SuspendReason): () => void;
}

interface MediaRecorderLike {
  readonly mimeType: string;
  state: string;
  ondataavailable: ((event: BlobEvent) => void) | null;
  onstop: (() => void) | null;
  onerror: ((event: Event) => void) | null;
  start(timeslice?: number): void;
  stop(): void;
  pause?(): void;
  resume?(): void;
  requestData?(): void;
}

interface MediaRecorderConstructor {
  new (stream: MediaStream, options?: MediaRecorderOptions): MediaRecorderLike;
  isTypeSupported?: (mimeType: string) => boolean;
}

/** The slice of the Web Audio graph the recorder uses (so tests can stand one in). */
export interface AudioNodeLike {
  connect(destination: unknown): unknown;
  disconnect(): void;
}
export interface AnalyserNodeLike extends AudioNodeLike {
  fftSize: number;
  getFloatTimeDomainData(array: Float32Array): void;
}
export interface StreamDestinationLike extends AudioNodeLike {
  readonly stream: MediaStream;
  channelCount?: number;
}
export interface AudioParamLike {
  value: number;
  setValueAtTime?(value: number, startTime: number): void;
}
export interface GainNodeLike extends AudioNodeLike {
  readonly gain: AudioParamLike;
}
export interface OscillatorNodeLike extends AudioNodeLike {
  readonly frequency: AudioParamLike;
  type?: string;
  onended?: (() => void) | null;
  start(when?: number): void;
  stop(when?: number): void;
}
export interface AudioContextLike {
  readonly state: string;
  readonly currentTime: number;
  readonly destination?: unknown;
  resume(): Promise<void>;
  close(): Promise<void>;
  createAnalyser(): AnalyserNodeLike;
  createMediaStreamSource(stream: MediaStream): AudioNodeLike;
  createMediaStreamDestination(): StreamDestinationLike;
  createGain?(): GainNodeLike;
  createOscillator?(): OscillatorNodeLike;
}

export interface VoiceRecording {
  readonly blob: Blob;
  readonly durationMs: number;
  readonly mimeType: string;
  /** The microphone dropouts of the recording, integer ms, ordered and non-overlapping. */
  readonly gaps: readonly VoiceGap[];
}

export interface VoiceRecorderOptions {
  readonly hooks: LockHooks;
  readonly mediaDevices?: Pick<MediaDevices, "getUserMedia">;
  readonly mediaRecorder?: MediaRecorderConstructor;
  /** Screen Wake Lock, held for the whole recording so the phone's own display timeout cannot
   * background the page (which locks the chat and discards the note). Defaults to
   * `navigator.wakeLock`; absent or refused is silently fine. */
  readonly wakeLock?: Pick<WakeLock, "request">;
  /** Builds the AudioContext that bridges the microphone into the recorder (so a dead microphone
   * can be replaced without ending the recording). Called synchronously inside the start gesture.
   * Defaults to `window.AudioContext`; `null` (or a context that will not run) records straight
   * from the microphone stream, with dropouts marked but not repaired. */
  readonly audioContext?: () => AudioContextLike | null;
  /** `devicechange` events prompt an immediate microphone health check. */
  readonly mediaDevicesEvents?: Pick<MediaDevices, "addEventListener" | "removeEventListener">;
  /** `visibilitychange` re-acquires the wake lock a brief hide released. */
  readonly document?: Pick<Document, "visibilityState" | "addEventListener" | "removeEventListener">;
  /** The microphone's health: every change of a cutout and every level tick. */
  readonly onMicStatus?: (status: VoiceMicStatus) => void;
  /** How often the microphone is sampled (default 250 ms). */
  readonly monitorIntervalMs?: number;
  /** Exact-zero raw samples for this long trigger a silent microphone refresh (default 7 s). The
   * refresh only becomes a gap if re-acquiring the microphone fails. */
  readonly flatlineRefreshMs?: number;
  /** Exact-zero raw samples while the page is hidden (`document.visibilityState === "hidden"`)
   * open a dropout gap and play a gentle audible warning after this long (default 2 s) without
   * dropping the foreground microphone lease. */
  readonly hiddenFlatlineMs?: number;
  /** Fired once per dropout that begins while the page is hidden (alongside the gentle two-tone beep). */
  readonly onBackgroundCutoutAlert?: () => void;
  /** After a `mute` the same track may still come back; wait this long before replacing it (1.2 s). */
  readonly muteGraceMs?: number;
  /** Delay between attempts to re-acquire a lost microphone (1.5 s). */
  readonly reconnectRetryMs?: number;
  /** A swapped-in microphone that delivers no sound for this long is replaced again (4 s). */
  readonly newTrackSoundTimeoutMs?: number;
  /** Capture is stalled when no slice arrived this long after it was due (3 s), or the audio
   * clock stood still for 2 s. */
  readonly stallThresholdMs?: number;
  /** The recording really began (the microphone is open and the recorder is running). The
   * recorder's actual `mimeType` is known now, which is what the live upload is opened with. */
  readonly onStart?: (info: { readonly mimeType: string }) => void;
  /** The slice length for the recording that is about to begin, read at each `start()`:
   * `VOICE_SLICE_MS` (15 s) for an ordinary voice note, `LIVE_SLICE_MS` (1 s) for a live one
   * (spec/server-chat/07 §2). */
  readonly sliceMs?: () => number;
  /** Ask the browser for the audio recorded so far just before pausing, so a listener to a live
   * note is not left missing the last moment before the pause until the sender resumes. */
  readonly flushOnPause?: () => boolean;
  /** One 15 s slice, in order, as the browser emits it (the last one arrives just before
   * `onStop`). `elapsedMs` is the recording time so far, paused time excluded. The slices stay
   * in memory in the recorder until the finished `VoiceRecording` is dropped, so a failed live
   * upload can still upload the whole blob. */
  readonly onSlice?: (blob: Blob, index: number, elapsedMs: number) => void;
  readonly onStop?: (recording: VoiceRecording) => void;
  readonly onCancel?: () => void;
  readonly onTimer?: (elapsedMs: number) => void;
  readonly onError?: (error: unknown) => void;
  readonly now?: () => number;
  readonly setInterval?: typeof globalThis.setInterval;
  readonly clearInterval?: typeof globalThis.clearInterval;
  readonly setTimeout?: typeof globalThis.setTimeout;
  readonly clearTimeout?: typeof globalThis.clearTimeout;
}

export interface VoiceRecorder {
  readonly state: RecorderState;
  readonly elapsedMs: number;
  readonly supportsPause: boolean;
  /** The microphone dropouts so far: closed gaps plus a currently-open one closed at "now". Stays
   * readable after the recording ends, until the next one starts. */
  readonly gaps: readonly VoiceGap[];
  start(): Promise<void>;
  pause(): void;
  resume(): void;
  stop(): void;
  cancel(): void;
  toggle(): Promise<void>;
  detach(): void;
}

function defaultAudioContext(): AudioContextLike | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    AudioContext?: new () => AudioContextLike;
    webkitAudioContext?: new () => AudioContextLike;
  };
  const Ctor = w.AudioContext ?? w.webkitAudioContext;
  return Ctor ? new Ctor() : null;
}

/**
 * Create a tap-to-start/tap-to-stop recorder. The returned controller is
 * deliberately UI-agnostic so the chat composer can put its own button and
 * accessible status text around it.
 */
export function createVoiceRecorder(options: VoiceRecorderOptions): VoiceRecorder {
  const mediaDevices = options.mediaDevices ?? navigator.mediaDevices;
  const MediaRecorderCtor = options.mediaRecorder ?? globalThis.MediaRecorder as unknown as MediaRecorderConstructor;
  const now = options.now ?? (() => Date.now());
  const setIntervalFn = options.setInterval ?? globalThis.setInterval;
  const clearIntervalFn = options.clearInterval ?? globalThis.clearInterval;
  const setTimeoutFn = options.setTimeout ?? globalThis.setTimeout;
  const clearTimeoutFn = options.clearTimeout ?? globalThis.clearTimeout;
  const monitorIntervalMs = options.monitorIntervalMs ?? 250;
  const flatlineRefreshMs = options.flatlineRefreshMs ?? 7_000;
  const hiddenFlatlineMs = options.hiddenFlatlineMs ?? 2_000;
  const muteGraceMs = options.muteGraceMs ?? 1_200;
  const reconnectRetryMs = options.reconnectRetryMs ?? 1_500;
  const newTrackSoundTimeoutMs = options.newTrackSoundTimeoutMs ?? 4_000;
  const stallThresholdMs = options.stallThresholdMs ?? 3_000;
  const ctxFrozenMs = 2_000;

  let state: RecorderState = "idle";
  let elapsed = 0;
  let accumulatedMs = 0;
  let segmentStartedAt = 0;
  let recorder: MediaRecorderLike | null = null;
  let stream: MediaStream | null = null;
  let releaseRecording: (() => void) | null = null;
  let wakeSentinel: WakeLockSentinel | null = null;
  /** Bumped on every acquire/release so a request that resolves after the recording ended
   * releases itself instead of holding the screen on. */
  let wakeEpoch = 0;
  let timerId: ReturnType<typeof setInterval> | null = null;
  let maxDurationId: ReturnType<typeof setTimeout> | null = null;
  let chunks: Blob[] = [];
  let sliceIndex = 0;
  let cancelled = false;
  let detached = false;
  let cancelNotified = false;

  // -- microphone health (the Web Audio bridge) --------------------------------------------------
  let audioCtx: AudioContextLike | null = null;
  let analyser: AnalyserNodeLike | null = null;
  let destination: StreamDestinationLike | null = null;
  let source: AudioNodeLike | null = null;
  let keepAliveOsc: OscillatorNodeLike | null = null;
  let keepAliveGain: GainNodeLike | null = null;
  let disconnectHiddenBeep: (() => void) | null = null;
  let sampleBuffer: Float32Array | null = null;
  let level = 0;
  let gapList: VoiceGap[] = [];
  let openGapStartMs: number | null = null;
  let beepedForCurrentGap = false;
  let deferredReconnect = false;
  let awaitingSoundFromSwap = false;
  let swappedAtMs = 0;
  let reconnecting = false;
  let deadWhilePaused = false;
  let flatSince = 0;
  let hiddenFlatline: { startedAt: number; elapsedMs: number } | null = null;
  let foregroundFlatlineAtMs: number | null = null;
  let lastSliceAt = 0;
  let currentSliceMs = VOICE_SLICE_MS;
  let sliceRequestedAt: number | null = null;
  let ctxTime = 0;
  let ctxChangedAt = 0;
  let monitorId: ReturnType<typeof setInterval> | null = null;
  let muteTimer: ReturnType<typeof setTimeout> | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let trackCleanup: (() => void) | null = null;
  let activeTrack: MediaStreamTrack | null = null;
  let removeDeviceListener: (() => void) | null = null;
  let removeVisibilityListener: (() => void) | null = null;

  const controller: VoiceRecorder = {
    get state() {
      return state;
    },
    get elapsedMs() {
      return elapsed;
    },
    get supportsPause() {
      const ctorProto = (MediaRecorderCtor as unknown as { prototype?: { pause?: unknown } })?.prototype;
      return (recorder !== null && typeof recorder.pause === "function") || typeof ctorProto?.pause === "function";
    },
    get gaps() {
      return gapsSnapshot();
    },
    start,
    pause,
    resume,
    stop,
    cancel,
    toggle: async () => {
      if (state === "idle") await start();
      else if (state === "recording" || state === "paused") stop();
    },
    detach,
  };

  async function start(): Promise<void> {
    if (state !== "idle" || detached) return;
    state = "starting";
    cancelled = false;
    cancelNotified = false;
    chunks = [];
    elapsed = 0;
    accumulatedMs = 0;
    gapList = [];
    openGapStartMs = null;
    beepedForCurrentGap = false;
    deferredReconnect = false;
    awaitingSoundFromSwap = false;
    deadWhilePaused = false;
    level = 0;
    options.onTimer?.(0);

    const releasePermission = options.hooks.suspend("micPermission");
    // The AudioContext is made now, still inside the tap that started the recording, so the
    // browser lets it run.
    try {
      audioCtx = (options.audioContext ?? defaultAudioContext)();
    } catch {
      audioCtx = null;
    }
    let acquiredStream: MediaStream | null = null;
    try {
      acquiredStream = await mediaDevices.getUserMedia({ audio: true });
    } catch (error) {
      state = "idle";
      closeAudio();
      releasePermission();
      options.onError?.(error);
      return;
    }
    releasePermission();

    if (detached || cancelled) {
      stopTracks(acquiredStream);
      closeAudio();
      state = "idle";
      return;
    }

    stream = acquiredStream;
    let recorderStream: MediaStream = stream;
    if (audioCtx !== null) {
      const bridged = await buildBridge(audioCtx, stream);
      if (detached || cancelled) {
        stopTracks(acquiredStream);
        stream = null;
        closeAudio();
        state = "idle";
        return;
      }
      if (bridged !== null) recorderStream = bridged;
      else closeAudio();
    }
    const mimeType = chooseMimeType(MediaRecorderCtor);
    try {
      const startedRecorder = constructRecorder(MediaRecorderCtor, recorderStream, mimeType);
      recorder = startedRecorder;
      sliceIndex = 0;
      startedRecorder.ondataavailable = (event) => {
        if (recorder !== startedRecorder) return;
        if (event.data.size === 0) return;
        lastSliceAt = now();
        sliceRequestedAt = null;
        chunks.push(event.data);
        const index = sliceIndex;
        sliceIndex += 1;
        // A cancelled or detached recording is being thrown away: nothing more to upload.
        if (cancelled || detached) return;
        try {
          options.onSlice?.(event.data, index, currentElapsed());
        } catch (error) {
          // A consumer fault must never cost the recording itself.
          options.onError?.(error);
        }
      };
      startedRecorder.onerror = (event) => {
        if (recorder !== startedRecorder) return;
        if (state === "recording") settleFlatlineBeforeEndingSegment();
        accumulatedMs = currentElapsed();
        state = "stopping";
        options.onError?.(event);
        // A terminal MediaRecorder error still delivers dataavailable before stop.
      };
      startedRecorder.onstop = () => {
        if (recorder === startedRecorder) finish();
      };
      releaseRecording = options.hooks.suspend("recording");
      currentSliceMs = options.sliceMs?.() ?? VOICE_SLICE_MS;
      recorder.start(currentSliceMs);
    } catch (error) {
      options.onError?.(error);
      releaseRecording?.();
      releaseRecording = null;
      stopTracks(stream);
      stream = null;
      recorder = null;
      closeAudio();
      state = "idle";
      return;
    }

    state = "recording";
    segmentStartedAt = now();
    resetClocks();
    if (stream) watchTrack(stream);
    try {
      options.onStart?.({ mimeType: recorder.mimeType || mimeType || "audio/webm" });
    } catch (error) {
      options.onError?.(error);
    }
    holdScreenAwake();
    listenForVisibility();
    listenForDeviceChange();
    timerId = setIntervalFn(() => {
      elapsed = Math.min(accumulatedMs + Math.max(0, now() - segmentStartedAt), VOICE_MAX_DURATION_MS);
      options.onTimer?.(elapsed);
    }, 1000);
    monitorId = setIntervalFn(tick, monitorIntervalMs);
    maxDurationId = setTimeoutFn(() => stop(), VOICE_MAX_DURATION_MS);
  }

  /** Recording time so far, paused time excluded. */
  function currentElapsed(): number {
    const running = state === "recording" ? Math.max(0, now() - segmentStartedAt) : 0;
    return Math.min(accumulatedMs + running, VOICE_MAX_DURATION_MS);
  }

  function pause(): void {
    if (state !== "recording") return;
    settleFlatlineBeforeEndingSegment();
    hiddenFlatline = null;
    state = "paused";
    accumulatedMs = Math.min(accumulatedMs + Math.max(0, now() - segmentStartedAt), VOICE_MAX_DURATION_MS);
    elapsed = accumulatedMs;
    if (timerId !== null) clearIntervalFn(timerId);
    if (maxDurationId !== null) clearTimeoutFn(maxDurationId);
    timerId = null;
    maxDurationId = null;
    if (keepAliveGain) keepAliveGain.gain.value = 0;
    try {
      if (options.flushOnPause?.() === true) recorder?.requestData?.();
      recorder?.pause?.();
    } catch (error) {
      options.onError?.(error);
    }
    options.onTimer?.(elapsed);
    notifyMic();
  }

  function resume(): void {
    if (state !== "paused") return;
    state = "recording";
    segmentStartedAt = now();
    resetClocks();
    const remaining = Math.max(0, VOICE_MAX_DURATION_MS - accumulatedMs);
    if (remaining <= 0) {
      stop();
      return;
    }
    if (keepAliveGain) keepAliveGain.gain.value = KEEP_ALIVE_GAIN;
    timerId = setIntervalFn(() => {
      elapsed = Math.min(accumulatedMs + Math.max(0, now() - segmentStartedAt), VOICE_MAX_DURATION_MS);
      options.onTimer?.(elapsed);
    }, 1000);
    maxDurationId = setTimeoutFn(() => stop(), remaining);
    try {
      recorder?.resume?.();
    } catch (error) {
      options.onError?.(error);
    }
    options.onTimer?.(elapsed);
    // The microphone may have died while the note was paused; deal with it now.
    if (deadWhilePaused) {
      deadWhilePaused = false;
      beginCutout();
    } else if (openGapStartMs !== null && !awaitingSoundFromSwap && !reconnecting && retryTimer === null) {
      if (activeTrack !== null && !trackIsDead(activeTrack)) {
        // The same microphone may have recovered while the monitor was paused.
        if ((sample()?.peak ?? 0) > SOUND_PEAK) closeGap();
        else waitForTrackSound();
      } else {
        void reconnect();
      }
    }
    notifyMic();
  }

  function stop(): void {
    if (state !== "recording" && state !== "starting" && state !== "paused") return;
    if (state === "starting") {
      cancelled = true;
      return;
    }
    if (state === "recording") {
      settleFlatlineBeforeEndingSegment();
      accumulatedMs = Math.min(accumulatedMs + Math.max(0, now() - segmentStartedAt), VOICE_MAX_DURATION_MS);
    }
    state = "stopping";
    try {
      recorder?.stop();
    } catch (error) {
      options.onError?.(error);
      finish();
    }
  }

  function cancel(): void {
    if (state === "idle") return;
    cancelled = true;
    if (!cancelNotified) {
      cancelNotified = true;
      options.onCancel?.();
    }
    if (state === "starting") {
      stopTracks(stream);
      stream = null;
      closeAudio();
      return;
    }
    state = "stopping";
    try {
      recorder?.stop();
    } catch (error) {
      options.onError?.(error);
    } finally {
      // Do not wait for a browser's asynchronous `stop` event to release the
      // microphone: cancellation and detach are privacy-sensitive paths.
      finish();
    }
  }

  function detach(): void {
    detached = true;
    if (state !== "idle") cancel();
    else cleanup();
  }

  function finish(): void {
    if (state === "idle") return;
    elapsed = currentElapsed();
    options.onTimer?.(elapsed);
    // A dropout still open when the note ends is closed at the end of the recording.
    if (openGapStartMs !== null) {
      const startMs = Math.round(openGapStartMs);
      const endMs = Math.round(elapsed);
      if (endMs > startMs) pushGap(startMs, endMs);
      openGapStartMs = null;
    }
    level = 0;
    const currentRecorder = recorder;
    const result = !cancelled && !detached
      ? {
          blob: new Blob(chunks, { type: currentRecorder?.mimeType || "audio/webm" }),
          durationMs: elapsed,
          mimeType: currentRecorder?.mimeType || "audio/webm",
          gaps: gapList.map((gap): VoiceGap => [gap[0], gap[1]]),
        }
      : null;
    cleanup();
    state = "idle";
    if (result) options.onStop?.(result);
  }

  function cleanup(): void {
    if (timerId !== null) clearIntervalFn(timerId);
    if (maxDurationId !== null) clearTimeoutFn(maxDurationId);
    if (monitorId !== null) clearIntervalFn(monitorId);
    timerId = null;
    maxDurationId = null;
    monitorId = null;
    clearMicTimers();
    awaitingSoundFromSwap = false;
    openGapStartMs = null;
    beepedForCurrentGap = false;
    deferredReconnect = false;
    reconnecting = false;
    hiddenFlatline = null;
    foregroundFlatlineAtMs = null;
    trackCleanup?.();
    trackCleanup = null;
    activeTrack = null;
    removeDeviceListener?.();
    removeDeviceListener = null;
    removeVisibilityListener?.();
    removeVisibilityListener = null;
    releaseRecording?.();
    releaseRecording = null;
    releaseScreenAwake();
    stopTracks(stream);
    stream = null;
    closeAudio();
    recorder = null;
    chunks = [];
    accumulatedMs = 0;
    segmentStartedAt = 0;
  }

  // -- microphone health ---------------------------------------------------------------------------

  /** The Web Audio bridge: microphone -> analyser -> destination, and the recorder reads the
   * destination's stream, so the microphone behind it can be replaced mid-recording. `null` when
   * the context will not run (a restricted webview, a suspended context): record directly. */
  async function buildBridge(ctx: AudioContextLike, mic: MediaStream): Promise<MediaStream | null> {
    try {
      if (ctx.state !== "running") {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const timeout = new Promise<void>((resolve) => {
            timer = setTimeoutFn(resolve, CONTEXT_START_TIMEOUT_MS);
          });
          await Promise.race([ctx.resume(), timeout]);
        } finally {
          if (timer !== undefined) clearTimeoutFn(timer);
        }
      }
      if (ctx.state !== "running" || cancelled || detached) return null;
      const dest = ctx.createMediaStreamDestination();
      destination = dest;
      try {
        dest.channelCount = 1;
      } catch {
        // Mono is a nicety.
      }
      connectMicrophone(ctx, mic, dest);
      startKeepAlive(ctx, dest);
      return dest.stream;
    } catch {
      return null;
    }
  }

  /** Sub-audible output branch to `ctx.destination` (never `MediaStreamDestination`) so mobile
   * Chromium keeps the `AudioContext` and tab timers active when switching to another app. */
  function startKeepAlive(ctx: AudioContextLike, dest: StreamDestinationLike): void {
    const speaker = ctx.destination;
    if (!speaker || speaker === dest || typeof ctx.createOscillator !== "function" || typeof ctx.createGain !== "function") {
      return;
    }
    try {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = 20;
      gain.gain.value = KEEP_ALIVE_GAIN;
      osc.connect(gain);
      gain.connect(speaker);
      osc.start();
      keepAliveOsc = osc;
      keepAliveGain = gain;
    } catch {
      stopKeepAlive();
    }
  }

  function stopKeepAlive(): void {
    if (keepAliveOsc) {
      try {
        keepAliveOsc.stop();
      } catch {
        // Already stopped.
      }
      try {
        keepAliveOsc.disconnect();
      } catch {
        // Already disconnected.
      }
    }
    if (keepAliveGain) {
      try {
        keepAliveGain.disconnect();
      } catch {
        // Already disconnected.
      }
    }
    keepAliveOsc = null;
    keepAliveGain = null;
  }

  /** Gentle two-tone downward pip (660 Hz -> 440 Hz) played once when a microphone cutout begins
   * while the page is hidden, so the user hears immediately while reading another app. */
  function playHiddenCutoutBeep(): void {
    if (beepedForCurrentGap) return;
    beepedForCurrentGap = true;
    try {
      options.onBackgroundCutoutAlert?.();
    } catch (error) {
      options.onError?.(error);
    }
    const ctx = audioCtx;
    const speaker = ctx?.destination;
    if (!ctx || !speaker || speaker === destination || typeof ctx.createOscillator !== "function" || typeof ctx.createGain !== "function") {
      return;
    }
    disconnectHiddenBeep?.();
    try {
      if (ctx.state !== "running") void ctx.resume().catch(() => undefined);
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      // The context's audio clock can stop while hidden. Disconnect when the audio finishes.
      disconnectHiddenBeep = () => {
        osc.onended = null;
        disconnectHiddenBeep = null;
        try {
          osc.disconnect();
        } catch {
          // Already disconnected.
        }
        try {
          gain.disconnect();
        } catch {
          // Already disconnected.
        }
      };
      osc.onended = disconnectHiddenBeep;
      const t0 = Math.max(0, ctx.currentTime);
      osc.type = "sine";
      osc.frequency.value = 660;
      osc.frequency.setValueAtTime?.(660, t0);
      osc.frequency.setValueAtTime?.(440, t0 + 0.09);
      gain.gain.value = HIDDEN_BEEP_GAIN;
      gain.gain.setValueAtTime?.(HIDDEN_BEEP_GAIN, t0);
      gain.gain.setValueAtTime?.(0, t0 + 0.2);
      osc.connect(gain);
      gain.connect(speaker);
      osc.start(t0);
      osc.stop(t0 + 0.21);
    } catch {
      disconnectHiddenBeep?.();
      // Best-effort alert; recording state is unaffected.
    }
  }

  function connectMicrophone(ctx: AudioContextLike, mic: MediaStream, dest: StreamDestinationLike): void {
    // Use a fresh analyser for each track so its sample history can confirm only that track.
    const node = ctx.createAnalyser();
    analyser = node;
    node.fftSize = 1024;
    sampleBuffer = new Float32Array(node.fftSize);
    const src = ctx.createMediaStreamSource(mic);
    source = src;
    src.connect(node);
    node.connect(dest);
  }

  function disconnectMicrophone(): void {
    try {
      source?.disconnect();
    } catch {
      // Already disconnected.
    }
    try {
      analyser?.disconnect();
    } catch {
      // Already disconnected.
    }
    source = null;
    analyser = null;
    sampleBuffer = null;
  }

  function closeAudio(): void {
    disconnectHiddenBeep?.();
    stopKeepAlive();
    disconnectMicrophone();
    if (destination) {
      try {
        destination.disconnect();
      } catch {
        // Already disconnected.
      }
      stopTracks(destination.stream);
    }
    destination = null;
    const ctx = audioCtx;
    audioCtx = null;
    if (ctx) void ctx.close().catch(() => undefined);
  }

  function resetClocks(): void {
    const t = now();
    flatSince = t;
    hiddenFlatline = null;
    foregroundFlatlineAtMs = null;
    lastSliceAt = t;
    sliceRequestedAt = null;
    ctxChangedAt = t;
    ctxTime = audioCtx?.currentTime ?? 0;
  }

  function clearMicTimers(): void {
    if (muteTimer !== null) clearTimeoutFn(muteTimer);
    if (retryTimer !== null) clearTimeoutFn(retryTimer);
    muteTimer = null;
    retryTimer = null;
  }

  function gapsSnapshot(): readonly VoiceGap[] {
    const out = gapList.map((gap): VoiceGap => [gap[0], gap[1]]);
    if (openGapStartMs !== null) {
      const startMs = Math.round(openGapStartMs);
      const endMs = Math.max(startMs + 1, Math.round(currentElapsed()));
      mergeInto(out, startMs, endMs);
    }
    return out;
  }

  function mergeInto(list: VoiceGap[], startMs: number, endMs: number): void {
    const last = list[list.length - 1];
    if (last && startMs <= last[1]) {
      list[list.length - 1] = [last[0], Math.max(last[1], endMs)];
    } else {
      if (list.length >= MAX_GAPS) list.shift();
      list.push([startMs, endMs]);
    }
  }

  function pushGap(startMs: number, endMs: number): void {
    mergeInto(gapList, startMs, endMs);
  }

  function notifyMic(): void {
    if (!options.onMicStatus) return;
    try {
      options.onMicStatus({ cutout: openGapStartMs !== null, gaps: gapsSnapshot(), level });
    } catch (error) {
      options.onError?.(error);
    }
  }

  function getDoc(): Pick<Document, "visibilityState" | "addEventListener" | "removeEventListener"> | undefined {
    return options.document ?? (typeof document !== "undefined" ? document : undefined);
  }

  function isHidden(): boolean {
    return getDoc()?.visibilityState === "hidden";
  }

  function consumeOverdueHiddenOnset(): number | null {
    let onset = foregroundFlatlineAtMs;
    foregroundFlatlineAtMs = null;
    if (hiddenFlatline !== null && now() - hiddenFlatline.startedAt >= hiddenFlatlineMs) {
      onset = onset !== null ? Math.min(onset, hiddenFlatline.elapsedMs) : hiddenFlatline.elapsedMs;
      hiddenFlatline = null;
    }
    return onset;
  }

  function settleFlatlineBeforeEndingSegment(): void {
    if (openGapStartMs !== null || reconnecting) return;
    const onset = consumeOverdueHiddenOnset();
    if (onset === null) return;
    // The segment is ending, so a suspended analyser cannot supply another sample for it.
    const peak = sample()?.peak ?? null;
    if (peak === null || peak === 0) openGap(onset, true);
  }

  function openGap(atMs: number, beganHidden = isHidden()): void {
    const hiddenOnset = consumeOverdueHiddenOnset();
    if (openGapStartMs !== null) return;
    const startAt = hiddenOnset !== null ? Math.min(atMs, hiddenOnset) : atMs;
    openGapStartMs = Math.max(0, startAt);
    notifyMic();
    if (beganHidden || hiddenOnset !== null) playHiddenCutoutBeep();
  }

  /** The microphone is back and delivering sound: the gap ends now. */
  function closeGap(): void {
    if (openGapStartMs === null) return;
    const startMs = Math.round(openGapStartMs);
    const nowElapsed = currentElapsed();
    pushGap(startMs, Math.max(startMs + 1, Math.round(nowElapsed)));
    openGapStartMs = null;
    beepedForCurrentGap = false;
    deferredReconnect = false;
    awaitingSoundFromSwap = false;
    if (muteTimer !== null) clearTimeoutFn(muteTimer);
    muteTimer = null;
    flatSince = now();
    hiddenFlatline = null;
    foregroundFlatlineAtMs = null;
    notifyMic();
  }

  function trackIsDead(track: MediaStreamTrack | null | undefined): boolean {
    if (!track) return false;
    return track.readyState === "ended" || track.muted === true;
  }

  function firstTrack(s: MediaStream | null): MediaStreamTrack | null {
    if (!s) return null;
    const audio = typeof s.getAudioTracks === "function" ? s.getAudioTracks() : [];
    return (audio[0] ?? s.getTracks()[0] ?? null) as MediaStreamTrack | null;
  }

  /** Listen to the microphone track's own `ended` / `mute` / `unmute`. */
  function watchTrack(s: MediaStream): void {
    trackCleanup?.();
    trackCleanup = null;
    const track = firstTrack(s);
    activeTrack = track;
    if (!track || typeof track.addEventListener !== "function") return;
    const onEnded = (): void => {
      if (track !== activeTrack) return;
      onTrackEnded();
    };
    const onMute = (): void => {
      if (track !== activeTrack) return;
      onTrackMute();
    };
    const onUnmute = (): void => {
      if (track !== activeTrack) return;
      onTrackUnmute(track);
    };
    track.addEventListener("ended", onEnded);
    track.addEventListener("mute", onMute);
    track.addEventListener("unmute", onUnmute);
    trackCleanup = () => {
      track.removeEventListener?.("ended", onEnded);
      track.removeEventListener?.("mute", onMute);
      track.removeEventListener?.("unmute", onUnmute);
    };
  }

  function onTrackEnded(): void {
    if (state === "paused") {
      deadWhilePaused = true;
      return;
    }
    if (state !== "recording") return;
    beginCutout();
  }

  function onTrackMute(): void {
    if (state === "paused") return;
    if (state !== "recording") return;
    openGap(currentElapsed());
    waitForTrackSound();
  }

  function waitForTrackSound(): void {
    if (audioCtx === null) return; // direct recording: `unmute` ends the gap, nothing to repair
    if (muteTimer !== null) clearTimeoutFn(muteTimer);
    muteTimer = setTimeoutFn(() => {
      muteTimer = null;
      // Still no sound after the grace: the same track is not coming back.
      if (openGapStartMs !== null && state === "recording" && !reconnecting) void reconnect();
    }, muteGraceMs);
  }

  function onTrackUnmute(track: MediaStreamTrack): void {
    // With the bridge the gap ends when sound is actually heard; a bare recorder has nothing
    // better to go on than the track itself.
    if (
      (state === "recording" || state === "paused") && audioCtx === null
      && openGapStartMs !== null && track.readyState === "live" && !track.muted
    ) closeGap();
  }

  /** The microphone is gone: open the gap now and replace it. */
  function beginCutout(): void {
    openGap(currentElapsed());
    if (audioCtx === null) return; // direct recording cannot swap its stream; the gap just stays open
    if (muteTimer !== null) clearTimeoutFn(muteTimer);
    muteTimer = null;
    if (!reconnecting) void reconnect();
  }

  /** One microphone sample: is anything audible? Also feeds the level meter. */
  function sample(): { peak: number } | null {
    if (audioCtx?.state !== "running" || !analyser || !sampleBuffer) {
      level = 0;
      return null;
    }
    analyser.getFloatTimeDomainData(sampleBuffer);
    let peak = 0;
    let sumSquares = 0;
    for (let i = 0; i < sampleBuffer.length; i += 1) {
      const value = sampleBuffer[i] ?? 0;
      const abs = Math.abs(value);
      if (abs > peak) peak = abs;
      sumSquares += value * value;
    }
    const rms = sampleBuffer.length > 0 ? Math.sqrt(sumSquares / sampleBuffer.length) : 0;
    level = Math.min(1, rms * 6);
    return { peak };
  }

  function tick(): void {
    if (state !== "recording" || detached || cancelled) return;
    const t = now();
    const measured = sample();
    const peak = measured?.peak ?? null;
    if (peak !== 0) flatSince = t;
    // A suspended analyser cannot tell us whether the preserved microphone recovered.
    if (!isHidden() || (peak !== null && peak !== 0)) hiddenFlatline = null;
    else if (peak === 0) hiddenFlatline ??= { startedAt: t, elapsedMs: currentElapsed() };
    if (checkForegroundFlatline(peak) && !isHidden()) recoverForegroundMic();

    // The track itself ended or went mute (a platform that fires no event, or a missed one).
    const track = activeTrack;
    if (track && !reconnecting && openGapStartMs === null) {
      if (track.readyState === "ended") beginCutout();
      else if (track.muted === true) onTrackMute();
    } else if (track && audioCtx === null) {
      // The direct recorder also needs to notice recovery when an unmute event was missed.
      onTrackUnmute(track);
    }

    if (audioCtx !== null) {
      // Sound-confirmed reconnect: only real audio ends a gap, a fresh track is not proof.
      if (
        openGapStartMs !== null && !reconnecting && activeTrack !== null && !trackIsDead(activeTrack)
        && peak !== null && peak > SOUND_PEAK
      ) {
        closeGap();
      } else if (awaitingSoundFromSwap && openGapStartMs !== null && !reconnecting) {
        if (currentElapsed() - swappedAtMs >= newTrackSoundTimeoutMs) {
          awaitingSoundFromSwap = false;
          void reconnect();
        }
      }
      if (openGapStartMs === null && !reconnecting) detectStall(t, peak);
    }
    notifyMic();
  }

  function detectStall(t: number, peak: number | null): void {
    // The audio clock stood still or the context left "running".
    const ctx = audioCtx;
    if (ctx) {
      if (ctx.state !== "running") void ctx.resume().catch(() => undefined);
      if (ctx.currentTime !== ctxTime) {
        ctxTime = ctx.currentTime;
        ctxChangedAt = t;
      } else if (t - ctxChangedAt >= ctxFrozenMs) {
        confirmStall();
        return;
      }
    }
    // No slice arrived long after it was due: ask for one, and treat a second silence as a stall.
    if (t - lastSliceAt > currentSliceMs + stallThresholdMs) {
      if (sliceRequestedAt === null) {
        sliceRequestedAt = t;
        try {
          recorder?.requestData?.();
        } catch {
          // Nothing to ask.
        }
      } else if (t - sliceRequestedAt >= muteGraceMs) {
        confirmStall();
        return;
      }
    }
    // While hidden (e.g. reading messages in another app), Android may zero out the microphone
    // stream without firing `mute` or `ended`. Never drop the foreground microphone lease in the
    // background (Android refuses background `getUserMedia`); instead open the gap backdated to
    // when silence began and alert the user once so the preserved track can auto-recover on return.
    if (isHidden()) {
      if (peak === 0 && hiddenFlatline !== null && t - hiddenFlatline.startedAt >= hiddenFlatlineMs) {
        openGap(hiddenFlatline.elapsedMs);
      }
      return;
    }
    // Seven seconds of exact digital zero in the foreground: refresh the microphone quietly. This
    // is only a gap if the microphone cannot be re-acquired.
    if (peak === 0 && t - flatSince >= flatlineRefreshMs) {
      flatSince = t;
      void reconnect();
    }
  }

  function confirmStall(): void {
    ctxChangedAt = now();
    lastSliceAt = now();
    sliceRequestedAt = null;
    beginCutout();
  }

  /**
   * Replace the microphone behind the bridge. The old track is stopped BEFORE the new one is
   * requested (a phone gives one microphone to one holder). A refresh that finds a live track is
   * invisible; one that is refused, or returns a dead track, opens the gap (back to when the
   * refresh began) and keeps trying. A swapped-in track is not a reconnect until it delivers
   * sound — the sample tick closes the gap then.
   */
  async function reconnect(): Promise<void> {
    const currentRecorder = recorder;
    const ctx = audioCtx;
    const dest = destination;
    if (reconnecting || currentRecorder === null || ctx === null || dest === null) return;
    if (state === "paused") {
      deadWhilePaused = true;
      return;
    }
    if (state !== "recording") return;
    // Mobile browsers forbid starting a new `getUserMedia` capture while hidden, and stopping the
    // existing track would forfeit the foreground microphone lease. Keep the track until visible.
    if (isHidden()) {
      deferredReconnect = true;
      return;
    }
    deferredReconnect = false;
    reconnecting = true;
    awaitingSoundFromSwap = false;
    if (retryTimer !== null) clearTimeoutFn(retryTimer);
    retryTimer = null;
    const startedAtMs = currentElapsed();
    try {
      disconnectMicrophone();
      trackCleanup?.();
      trackCleanup = null;
      activeTrack = null;
      stopTracks(stream);
      stream = null;
      let next: MediaStream | null = null;
      try {
        next = await mediaDevices.getUserMedia({ audio: true });
      } catch {
        next = null;
      }
      if (recorder !== currentRecorder || detached || cancelled || (state !== "recording" && state !== "paused")) {
        stopTracks(next);
        return;
      }
      const track = firstTrack(next);
      if (next === null || track === null || trackIsDead(track)) {
        stopTracks(next);
        openGap(startedAtMs);
        scheduleRetry();
        return;
      }
      if (ctx.state !== "running") void ctx.resume().catch(() => undefined);
      try {
        connectMicrophone(ctx, next, dest);
      } catch {
        disconnectMicrophone();
        stopTracks(next);
        openGap(startedAtMs);
        scheduleRetry();
        return;
      }
      stream = next;
      watchTrack(next);
      flatSince = now();
      hiddenFlatline = null;
      if (openGapStartMs !== null) {
        awaitingSoundFromSwap = true;
        swappedAtMs = currentElapsed();
        notifyMic();
      }
    } finally {
      if (recorder === currentRecorder) reconnecting = false;
    }
  }

  function scheduleRetry(): void {
    if (retryTimer !== null) clearTimeoutFn(retryTimer);
    retryTimer = setTimeoutFn(() => {
      retryTimer = null;
      if (state === "recording") void reconnect();
      // A paused note picks the retry up when it resumes.
    }, reconnectRetryMs);
  }

  /** The first available foreground sample verifies silence observed before visibility changed. */
  function checkForegroundFlatline(peak: number | null): boolean {
    if (foregroundFlatlineAtMs === null || peak === null) return false;
    const startedAt = foregroundFlatlineAtMs;
    foregroundFlatlineAtMs = null;
    if (peak !== 0 || openGapStartMs !== null || reconnecting) return false;
    openGap(startedAt, true);
    return true;
  }

  function recoverForegroundMic(): void {
    if (!deferredReconnect && (openGapStartMs === null || reconnecting || retryTimer !== null)) return;
    deferredReconnect = false;
    if (activeTrack === null || activeTrack.readyState === "ended") {
      void reconnect();
    } else {
      // Give a preserved track a brief grace to deliver sound before replacing it.
      waitForTrackSound();
    }
  }

  function listenForVisibility(): void {
    const doc = getDoc();
    if (!doc) return;
    const onVisibility = (): void => {
      if (doc.visibilityState === "hidden") return;
      const backgroundFlatline = hiddenFlatline;
      hiddenFlatline = null;
      if ((state === "recording" || state === "paused") && doc.visibilityState === "visible") {
        if (wakeSentinel === null || wakeSentinel.released === true) holdScreenAwake();
        if (audioCtx && audioCtx.state !== "running") void audioCtx.resume().catch(() => undefined);
        if (state === "recording") {
          // A throttled monitor may not have polled again before the page returned to foreground.
          if (backgroundFlatline !== null && openGapStartMs === null && !reconnecting
            && now() - backgroundFlatline.startedAt >= hiddenFlatlineMs) {
            foregroundFlatlineAtMs ??= backgroundFlatline.elapsedMs;
          }
          // Another app switch can arrive before resume supplies a usable sample.
          if (foregroundFlatlineAtMs !== null) checkForegroundFlatline(sample()?.peak ?? null);
          recoverForegroundMic();
        } else if (deferredReconnect && (activeTrack === null || trackIsDead(activeTrack))) {
          deferredReconnect = false;
          deadWhilePaused = true;
        }
      }
    };
    doc.addEventListener("visibilitychange", onVisibility);
    removeVisibilityListener = () => doc.removeEventListener("visibilitychange", onVisibility);
  }

  function listenForDeviceChange(): void {
    const events = options.mediaDevicesEvents ?? (mediaDevices as Partial<MediaDevices>);
    if (typeof events.addEventListener !== "function" || typeof events.removeEventListener !== "function") return;
    const onChange = (): void => tick();
    events.addEventListener("devicechange", onChange);
    removeDeviceListener = () => events.removeEventListener?.("devicechange", onChange);
  }

  function holdScreenAwake(): void {
    const wakeLock = options.wakeLock ?? (typeof navigator !== "undefined" ? navigator.wakeLock : undefined);
    if (!wakeLock) return;
    const epoch = ++wakeEpoch;
    void (async () => {
      try {
        const sentinel = await wakeLock.request("screen");
        if (epoch !== wakeEpoch) {
          await sentinel.release();
          return;
        }
        wakeSentinel = sentinel;
        sentinel.addEventListener?.("release", () => {
          if (wakeSentinel === sentinel) wakeSentinel = null;
        });
      } catch {
        // Unsupported, refused (battery saver) or not allowed here: recording carries on.
      }
    })();
  }

  function releaseScreenAwake(): void {
    wakeEpoch += 1;
    const sentinel = wakeSentinel;
    wakeSentinel = null;
    if (sentinel) void sentinel.release().catch(() => undefined);
  }

  return controller;
}

/** Ask for the voice bitrate, and carry on without it if this browser's constructor rejects the
 * option (a recorder that cannot honour a bitrate is still a recorder). */
function constructRecorder(
  ctor: MediaRecorderConstructor,
  stream: MediaStream,
  mimeType: string | undefined,
): MediaRecorderLike {
  const base: MediaRecorderOptions = mimeType ? { mimeType } : {};
  try {
    return new ctor(stream, { ...base, audioBitsPerSecond: VOICE_BITS_PER_SECOND });
  } catch {
    return mimeType ? new ctor(stream, base) : new ctor(stream);
  }
}

function chooseMimeType(ctor: MediaRecorderConstructor): string | undefined {
  if (!ctor.isTypeSupported) return undefined;
  return VOICE_MIME_PREFERENCES.find((mimeType) => ctor.isTypeSupported?.(mimeType));
}

function stopTracks(currentStream: MediaStream | null): void {
  if (!currentStream) return;
  for (const track of currentStream.getTracks()) track.stop();
}
