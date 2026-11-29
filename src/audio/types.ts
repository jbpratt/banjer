import type { Midi } from '../domain/types.ts'
import type { TabTimeline, TickRange } from '../theory/timeline.ts'
import type { LatencyEstimate } from './listen/latency.ts'
import type { OnsetOptions } from './listen/onset.ts'
import type { CaughtChord, ChordCatchOptions, PitchReading, PitchTrackOptions } from './listen/tracker.ts'

export type { ChordCheck, ChordCheckOptions, NoteScore, NoteVerdict, PitchClassScore } from './listen/chord.ts'
export type { LatencyEstimate } from './listen/latency.ts'
export type { OnsetOptions } from './listen/onset.ts'
export type { CaughtChord, ChordCatchOptions, PitchReading, PitchTrackOptions } from './listen/tracker.ts'

export interface AuditionOptions {
  /** Milliseconds between successive strings, for strumming a chord. Default 0. */
  strumMs?: number
  /** Start this long from now, on the audio clock (e.g. the second chord of a comparison). Default 0. */
  delayMs?: number
}

/** The app's only handle on sound. Everything is scheduled on the AudioContext clock. */
export interface AudioEngine {
  /** Create or resume the AudioContext. Call from a user gesture before first sound. Idempotent. */
  unlock(): Promise<void>
  /**
   * Sound pitches, e.g. tapping the fretboard or strumming a chord shape. If a pitch isn't
   * rendered yet, the whole call waits for it (and later calls queue behind it), so a cold
   * strum starts a little late but with its strings evenly spaced.
   */
  audition(midis: readonly Midi[], opts?: AuditionOptions): void
  /**
   * Render these pitches ahead of the rest of the background warm-up, off the main thread.
   * Call it with what's on screen (a chord's strum, the fretboard's sounding pitches) whenever
   * that changes; it's cheap, deduplicated, and needs no gesture: with workers it renders right
   * away, before unlock() (inline rendering waits for the context). The engine warms the whole
   * neck in the background anyway; this just picks the order.
   */
  prewarm(midis: Iterable<Midi>): void
  /**
   * Fade out everything sounding. Also drops auditions still waiting on their buffers. The
   * backdrops (metronome, drone, loopers, tab players) carry on.
   */
  stop(): void
  /** Master volume, 0–1. */
  setVolume(volume: number): void
  /** The click track. Shares this engine's context and volume; stop() doesn't silence it. */
  readonly metronome: Metronome
  /**
   * A sustained drone to play against. Shares this engine's context and volume; like the
   * metronome it is a backdrop, so stop() doesn't silence it.
   */
  readonly drone: Drone
  /**
   * A new slow-down looper for a recording. Shares this engine's context, volume and render
   * worker; stop() doesn't silence it (it's the tune you're learning, not an audition). Call
   * dispose() when done with it.
   */
  createLooper(): Looper
  /**
   * A new tab player. Shares this engine's context, volume, pluck cache and metronome;
   * stop() doesn't silence it. Call dispose() when done with it.
   */
  createTabPlayer(): TabPlayer
  /** Mic input on this engine's context, so mic times and click times share one clock. */
  readonly mic: Mic
  /**
   * The context's clock and the latencies the browser reports for it, seconds. Creates the
   * context if there isn't one yet (unlock() it from a gesture for outputLatency to fill in).
   */
  timing(): AudioTiming
}

/** A reading of the engine's AudioContext clock and reported latencies, seconds. */
export interface AudioTiming {
  currentTime: number
  /** Output latency as the browser reports it; 0 when it reports nothing (or not yet). */
  outputLatency: number
  /** The context's own processing latency; 0 when unreported. */
  baseLatency: number
  sampleRate: number
}

export interface Drone {
  /**
   * Sound these pitches (deduplicated; usually a root, or root and 5th), fading in. If already
   * running, crossfades to them. An empty list stops. Call from a gesture.
   */
  start(midis: readonly Midi[]): void
  /** Crossfade to these pitches while running; while stopped, only remembers them. */
  setMidis(midis: readonly Midi[]): void
  /** Fade out. */
  stop(): void
  isRunning(): boolean
  /** The current (or remembered) pitches, sorted. */
  midis(): readonly Midi[]
  /** Drone level under the master volume, 0–1. Default 1. */
  setLevel(level: number): void
}

/** A loop region, in seconds of the source recording. */
export interface LoopRegion {
  start: number
  end: number
}

export interface LooperState {
  /** 'loading' while decoding; 'error' if the last load failed (see `error`). */
  status: 'empty' | 'loading' | 'ready' | 'error'
  error: string | null
  /** Rendering a new speed/pitch/region. Playback keeps the previous render meanwhile. */
  rendering: boolean
  /** play() was called and stop() wasn't. Sound starts once the first render lands. */
  playing: boolean
  /** Source length, seconds. 0 when empty. */
  duration: number
  region: LoopRegion
  speed: number
  semitones: number
  cents: number
}

/**
 * Slow-down looper: plays a region of a recording on a seamless loop, at a speed from
 * EAR_LIMITS.speed (pitch kept) and transposed by semitones and cents. Each change renders
 * the region off the main thread; the old render keeps playing until the new one is ready,
 * then they crossfade on the audio clock: at the same spot in the tune when the playhead is
 * inside the new region, else at the end of the current loop. Only the region is rendered,
 * at most EAR_LIMITS.maxRegion seconds of it.
 */
export interface Looper {
  /**
   * Decode a file (anything the browser's decodeAudioData takes; the buffer is detached),
   * downmix to mono, and loop the whole of it (up to maxRegion). Resolves with its duration
   * in seconds; rejects (and sets status 'error') if it can't be decoded. Stops playback.
   */
  load(data: ArrayBuffer): Promise<number>
  /**
   * Use mono samples already in hand, e.g. a recorded take. Kept by reference: don't change
   * them afterwards. Resampled if not at the context's rate. Returns the duration, seconds.
   */
  loadSamples(samples: Float32Array, sampleRate: number): number
  /** Loop [start, end), seconds; clamped to the source, at least 50 ms and at most maxRegion. */
  setRegion(start: number, end: number): void
  /** Clamped to EAR_LIMITS.speed. */
  setSpeed(speed: number): void
  /** Clamped to EAR_LIMITS.semitones. */
  setSemitones(semitones: number): void
  /** Clamped to EAR_LIMITS.cents. */
  setCents(cents: number): void
  /**
   * Start looping from the region's start. Call from a gesture. Returns the context time the
   * region's start is booked to play (before output latency), or null when nothing is rendered
   * yet (sound then starts when the first render lands).
   */
  play(): number | null
  /** Fade out and stop. */
  stop(): void
  /**
   * Where the loop is in the source, seconds, as heard (output latency included); null when
   * not sounding. Cheap: call it every animation frame for a playhead.
   */
  position(): number | null
  /** The current state. The same object until something changes (useSyncExternalStore-safe). */
  state(): LooperState
  /** Called after every state change. Returns an unsubscriber. */
  subscribe(fn: () => void): () => void
  /** The mono source, for drawing (see `peaks`). Don't mutate it. Null when empty. */
  samples(): Float32Array | null
  /** Sample rate of samples(). */
  sampleRate(): number
  /** Looper level under the master volume, 0–1. Default 1. */
  setLevel(level: number): void
  /** Stop, drop the audio, and disconnect. The looper is unusable afterwards. */
  dispose(): void
}

export interface MetronomeConfig {
  /** Quarter-note beats per minute, clamped to METRONOME_BPM. */
  bpm: number
  /** Beats per bar: 2, 3 or 4. */
  beatsPerBar: number
  /** Clicks per beat: 1 (beats) or 2 (eighths, the clawhammer "bum-ditty"). */
  subdivision: 1 | 2
  /** Louder, higher click on beat 1. */
  accent: boolean
}

export const METRONOME_BPM = { min: 40, max: 240 } as const

/** One click, reported to the UI around when it is heard. */
export interface Tick {
  /** 0-based beat within the bar. */
  beat: number
  /** 0-based subdivision within the beat (0 = on the beat). */
  sub: number
}

/** A click as booked on the audio clock. */
export interface ScheduledClick extends Tick {
  /** AudioContext time the click starts, seconds: what the speakers get, before output latency. */
  time: number
}

export interface Metronome {
  /** Start clicking (from beat 1) with this config; restarts if already running. Call from a gesture. */
  start(config: MetronomeConfig): void
  /**
   * Change config while running without losing the pulse: a new tempo applies from the
   * next click, a new meter from the next bar line. No-op when stopped.
   */
  update(config: MetronomeConfig): void
  stop(): void
  /** True while clicking, including while a tab player holds the click (its count-in or click). */
  isRunning(): boolean
  /**
   * Called for each click near the moment it is heard (output latency included), for beat
   * lights only; sound is never driven by this. Also called with null on stop. A tab player's
   * clicks are reported here too. Returns an unsubscriber.
   */
  onTick(fn: (tick: Tick | null) => void): () => void
  /**
   * Called as each click is booked (up to ~120 ms ahead of `time`), with its exact start time
   * on the AudioContext clock, and with null when booked clicks are cancelled (stop() or a
   * restart). For listening: compare mic onset times against these. Returns an unsubscriber.
   */
  onSchedule(fn: (click: ScheduledClick | null) => void): () => void
}

// ── Mic listening ────────────────────────────────────────────────────────────────────────
//
// Clock: every time below is AudioContext seconds, the clock clicks are booked on. A mic
// block's `time` is when the audio graph processed it; the sound reached the mic about one
// input latency earlier. A click booked at `t` is heard at about t + output latency and shows
// up in the mic at t + L, where L = measureLatency().latency (output + acoustic + input). So
// a pluck meant to land on the click booked at `t` is off by: onset.time − L − t.
// With headphones the mic can't hear the clicks and measureLatency() returns null; fall back
// to L ≈ ctx.outputLatency + ctx.baseLatency + ~10 ms and treat timing as approximate.

/** One block of mono mic samples (~11 ms at 48 kHz). */
export interface MicBlock {
  /** Mono samples in [−1, 1]. Shared with other subscribers: copy before mutating. */
  samples: Float32Array
  sampleRate: number
  /** AudioContext frame of samples[0]. Blocks are contiguous unless the input dropped out. */
  startFrame: number
  /** startFrame / sampleRate: AudioContext seconds. */
  time: number
}

/** Why start() failed. */
export type MicError =
  /** No getUserMedia or AudioWorklet in this browser. */
  | 'unsupported'
  /** Not a secure context (https or localhost): the browser hides the mic. */
  | 'insecure'
  /** The user or a permissions policy refused. Show how to re-allow it; retrying won't prompt again. */
  | 'denied'
  /** No input device, or the chosen deviceId is gone. */
  | 'no-device'
  /** The device exists but can't be opened (in use elsewhere, OS-level block). */
  | 'busy'
  /** stop() was called while start() was waiting. */
  | 'aborted'
  /** Anything else; see `message`. */
  | 'failed'

export interface MicSettings {
  sampleRate: number
  deviceId?: string
  /** Device label (may be empty on some browsers). */
  label: string
  /** As the browser reports them (read back from the track). Safari only honours echoCancellation. */
  echoCancellation?: boolean
  noiseSuppression?: boolean
  autoGainControl?: boolean
  /**
   * True when no processing is reported on. When false, warn: echo cancellation eats the
   * metronome and sustained notes, AGC pumps levels, noise suppression smears attacks.
   */
  raw: boolean
}

export type MicStartResult = { ok: true; settings: MicSettings } | { ok: false; error: MicError; message: string }

export interface MicStartOptions {
  /** A device from navigator.mediaDevices.enumerateDevices(). Default: the system default. */
  deviceId?: string
}

/** A pitch reading on the audio clock. */
export interface PitchEvent extends PitchReading {
  /** AudioContext seconds at the centre of the analysed window (~43 ms long). */
  time: number
}

/** An attack on the audio clock. */
export interface OnsetEvent {
  /** AudioContext seconds of the attack as the mic heard it (within ~3 ms on synthetic plucks). */
  time: number
  frame: number
  /** Flux peak; larger is harder. Compare only within one subscription. */
  strength: number
}

/** A chord check of one strum on the audio clock. */
export interface ChordEvent extends CaughtChord {
  /** AudioContext seconds of the strum's onset. */
  time: number
}

export interface ChordWaitOptions extends ChordCatchOptions {
  /** Give up after this long without a strum, ms. Default 8000. */
  timeoutMs?: number
}

export interface MeasureLatencyOptions {
  /** Clicks to hear. Default 8. */
  clicks?: number
  /** Give up after this long, ms. Default 12000. */
  timeoutMs?: number
}

/**
 * The mic. Analysis runs in a worker (inline if workers fail). Callbacks arrive on the main
 * thread a little after the sound (block + detector delay + a message hop: roughly 20–40 ms
 * for onsets, 60–80 ms for pitch), always stamped with when the sound happened.
 */
export interface Mic {
  /**
   * Ask for the mic and start capturing. Call from a user gesture (it also resumes the
   * AudioContext). Never throws: failures come back typed. Idempotent while running.
   * Requests raw input (no echo cancellation, noise suppression or AGC) and, on iOS, the
   * play-and-record audio session; stop() restores the session.
   */
  start(opts?: MicStartOptions): Promise<MicStartResult>
  /** Stop capturing and release the device. Pending checkChord/measureLatency resolve null. */
  stop(): void
  isRunning(): boolean
  /** Called with true on start and false on stop (including the device going away). */
  onStateChange(fn: (running: boolean) => void): () => void
  /** Raw blocks, e.g. for a level meter. Returns an unsubscriber. */
  subscribe(fn: (block: MicBlock) => void): () => void
  /**
   * Pitch readings (~47 per second) while a note sounds clearly, and null each time it stops
   * (silence, noise, or a new pluck: readings resume ~70 ms after it). For a tuner pass
   * `target` (the string's pitch): it searches target ± 7 semitones, which rejects octave
   * errors. Metronome clicks only skip the windows they land in.
   */
  onPitch(fn: (pitch: PitchEvent | null) => void, opts?: PitchTrackOptions): () => void
  /**
   * Attacks. With the metronome audible, pass `{ maxHz: 1200 }` so clicks aren't counted (a
   * pluck landing on a much louder click can then be missed). A brush strum (onsets within
   * `mergeMs`, default 30) is one onset, at its first string.
   */
  onOnset(fn: (onset: OnsetEvent) => void, opts?: OnsetOptions): () => void
  /**
   * Check the next strum against `expected` (strings' pitches; `drone`, the open 5th string,
   * is an allowed extra). Resolves ~220 ms after the strum, or null on timeout or stop(). A
   * lone drone note doesn't count as the strum. Trust `pitchClasses`; per-note verdicts only
   * where `distinct`.
   */
  checkChord(expected: readonly Midi[], drone?: Midi, opts?: ChordWaitOptions): Promise<ChordEvent | null>
  /**
   * Loopback latency: with the metronome already running and audible (speakers, not
   * headphones), hear `clicks` clicks and return median(heard − booked). Null if the mic or the
   * metronome isn't running, or not enough clicks were heard in time.
   */
  measureLatency(opts?: MeasureLatencyOptions): Promise<LatencyEstimate | null>
}

// ── Tab playback ─────────────────────────────────────────────────────────────


/** Tab playback limits. Wider than the metronome's: slowing a tune right down is the point. */
export const TAB_LIMITS = {
  /** Quarter-note bpm. */
  bpm: { min: 20, max: 300 },
  semitones: { min: -12, max: 12 },
  countIn: { min: 0, max: 4 },
} as const

/** The click with a tab, on the tab's own beat grid (pickups, crooked bars and 6/8 included). */
export interface TabClick {
  /** Click along with the tab. The count-in clicks either way. Default false. */
  on: boolean
  /** 1: beats. 2: off-beats too (the "&" in x/4; all three eighths of a 6/8 beat). */
  subdivision: 1 | 2
  /** Louder, higher click on each bar's first beat. */
  accent: boolean
}

export interface TabPlayerState {
  /** 'empty' until load(). */
  status: 'empty' | 'ready'
  /**
   * 'waiting': play() was called and the first notes are still rendering; sound starts, in
   * time, when they land. Then 'count-in', then 'playing'. Back to 'stopped' on stop(), or
   * once the last bar has been heard when there's no loop (its notes ring out). Changes land
   * within one scheduler wake (~25 ms) of being heard; anything per-frame reads position().
   */
  phase: 'stopped' | 'waiting' | 'count-in' | 'playing'
  /** Quarter-note bpm, clamped to TAB_LIMITS.bpm. */
  tempo: number
  /** Semitones added to every pitch (in effect a capo move), clamped to TAB_LIMITS.semitones. */
  transpose: number
  loop: TickRange | null
  click: TabClick
  /** Count-in bars before a play() from stopped. */
  countIn: number
  /** True once playback stopped by reaching the end (not stop()); false again on play() or stop(). */
  ended?: boolean
}

/** Where playback is, as heard. */
export interface TabPlayhead {
  /** Play-order tick (TabTimeline), output latency allowed for. Holds at the start tick during the count-in. */
  tick: number
  /** Count-in beats still to sound (4, 3, 2, 1); 0 once the tab itself sounds. */
  countIn: number
}

/**
 * Plays a TabTimeline on the engine's plucks. A lookahead scheduler books notes and clicks on
 * the AudioContext clock up to ~150 ms ahead; tempo, transpose, loop and click changes apply
 * from the end of what is already booked, so they're heard within that and never move a
 * booked note. Damping is per string: a new attack on a string releases the note before it
 * on that string; everything else rings out. It has its own bus into the mix, so
 * engine.stop() doesn't silence it (it's the tune, like the looper). dispose() when done.
 */
export interface TabPlayer {
  /**
   * Use this timeline. Stops playback, clears the loop, adopts `timeline.tempo`; transpose,
   * click and count-in are kept. Prewarms the tab's pitches at the current transpose (soon)
   * and ±1, ±2 semitones (background), in the variants its techniques use.
   */
  load(timeline: TabTimeline): void
  /**
   * Play from `fromTick`: default the loop's start, else 0; clamped into the loop when one is
   * set. From stopped it counts in first (setCountIn). While playing it seeks: a short fade,
   * then on from `fromTick` without a count-in. Waits (phase 'waiting') for the pitches of
   * the first two bars if they aren't rendered, rather than start ragged. Call from a gesture.
   */
  play(fromTick?: number): void
  /** Fade out everything booked or ringing over TONE.mix.stopFadeMs, and give back the click. */
  stop(): void
  /**
   * Quarter-note bpm, live. Applies at the booking frontier (≤ LOOKAHEAD ahead): booked notes
   * keep their times, later ones follow the new tempo from there. No drift: every time is
   * computed from a segment anchor, never accumulated note to note.
   */
  setTempo(bpm: number): void
  /**
   * Semitones, live. Booked notes keep their pitch; ringing strings are damped where the
   * change lands, so the old key (the drone especially) doesn't hang on. New pitches are
   * requested at once; until one lands, the nearest rendered pitch plays at the right rate.
   * Never stalls, never renders on the main thread.
   */
  setTranspose(semitones: number): void
  /**
   * Loop [start, end) in play-order ticks (rangeForMeasures, a part's range), or null; at
   * least one beat. The wrap is booked on the audio clock: loop.end's time is loop.start's
   * time, exactly. If the playhead is inside the new range it carries on; otherwise it jumps
   * to range.start at the next bar line.
   */
  setLoop(range: TickRange | null): void
  /** Count-in bars for play() from stopped, clamped to TAB_LIMITS.countIn. Default 1. */
  setCountIn(bars: number): void
  /**
   * The click on the tab's beat grid. While it's on (or counting in) the tab holds the
   * engine's metronome: its free pulse stops, isRunning() is true, onTick/onSchedule report
   * these clicks, and metronome.start() or stop() takes it back (turning `on` off here).
   */
  setClick(click: TabClick): void
  /**
   * As heard (output latency allowed for, as in Looper.position); null when stopped or
   * waiting. Cheap: call it every animation frame.
   */
  position(): TabPlayhead | null
  /** The current state. The same object until something changes (useSyncExternalStore-safe). */
  state(): TabPlayerState
  /** Called after every state change, never per note. Returns an unsubscriber. */
  subscribe(fn: () => void): () => void
  /** Tab level under the master volume, 0–1. Default 1. */
  setLevel(level: number): void
  /** Stop, disconnect, and drop the timeline. Unusable afterwards. */
  dispose(): void
}

