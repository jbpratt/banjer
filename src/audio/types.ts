import type { Midi } from '../domain/types.ts'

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
  /** Fade out everything sounding. Also drops auditions still waiting on their buffers. */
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
  /** Start looping from the region's start. Call from a gesture. */
  play(): void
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

export interface Metronome {
  /** Start clicking (from beat 1) with this config; restarts if already running. Call from a gesture. */
  start(config: MetronomeConfig): void
  /**
   * Change config while running without losing the pulse: a new tempo applies from the
   * next click, a new meter from the next bar line. No-op when stopped.
   */
  update(config: MetronomeConfig): void
  stop(): void
  isRunning(): boolean
  /**
   * Called for each click near the moment it is heard (output latency included), for beat
   * lights only; sound is never driven by this. Also called with null on stop. Returns an
   * unsubscriber.
   */
  onTick(fn: (tick: Tick | null) => void): () => void
}
