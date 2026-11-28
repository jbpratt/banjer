import type { Midi } from '../domain/types.ts'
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
  /** Fade out everything sounding. Also drops auditions still waiting on their buffers. */
  stop(): void
  /** Master volume, 0–1. */
  setVolume(volume: number): void
  /** The click track. Shares this engine's context and volume; stop() doesn't silence it. */
  readonly metronome: Metronome
  /** Mic input on this engine's context, so mic times and click times share one clock. */
  readonly mic: Mic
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
  isRunning(): boolean
  /**
   * Called for each click near the moment it is heard (output latency included), for beat
   * lights only; sound is never driven by this. Also called with null on stop. Returns an
   * unsubscriber.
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
