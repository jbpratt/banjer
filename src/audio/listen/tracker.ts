// Streaming trackers over mic blocks: pitch and chord-on-the-next-strum. Pure: they take
// sample blocks stamped with absolute frames and return results stamped with frames; the
// runtime (mic.ts) only converts frames to AudioContext seconds.
import type { Midi } from '../../domain/types.ts'
import { CHORD_WINDOW, scoreChord, type ChordCheck, type ChordCheckOptions } from './chord.ts'
import { createOnsetDetector } from './onset.ts'
import { midiToHz } from '../../theory/index.ts'
import { detectPitch, minFrameFor, rms, toDb } from './pitch.ts'

/** A streaming 2nd-order Butterworth lowpass (RBJ). */
export class Biquad {
  private readonly b0: number
  private readonly b1: number
  private readonly b2: number
  private readonly a1: number
  private readonly a2: number
  private x1 = 0
  private x2 = 0
  private y1 = 0
  private y2 = 0

  constructor(cutoffHz: number, sampleRate: number) {
    const w = (2 * Math.PI * cutoffHz) / sampleRate
    const alpha = Math.sin(w) / Math.SQRT2
    const a0 = 1 + alpha
    const c = Math.cos(w)
    this.b0 = (1 - c) / 2 / a0
    this.b1 = (1 - c) / a0
    this.b2 = this.b0
    this.a1 = (-2 * c) / a0
    this.a2 = (1 - alpha) / a0
  }

  /** Filter in place. */
  process(x: Float32Array): void {
    for (let i = 0; i < x.length; i++) {
      const xi = x[i]!
      const yi = this.b0 * xi + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2
      this.x2 = this.x1
      this.x1 = xi
      this.y2 = this.y1
      this.y1 = yi
      x[i] = yi
    }
  }

  reset(): void {
    this.x1 = this.x2 = this.y1 = this.y2 = 0
  }
}

/** The last `capacity` samples, addressed by absolute frame. A gap in frames clears it. */
export class SampleHistory {
  private readonly buf: Float32Array
  /** Absolute frame one past the newest sample; null while empty. */
  private end: number | null = null
  private count = 0

  constructor(readonly capacity: number) {
    this.buf = new Float32Array(capacity)
  }

  /** Frame one past the newest sample, or null when empty. */
  get endFrame(): number | null {
    return this.end
  }

  /** Oldest frame still held. */
  get startFrame(): number | null {
    return this.end === null ? null : this.end - this.count
  }

  push(samples: ArrayLike<number>, startFrame: number): void {
    if (this.end !== null && startFrame !== this.end) this.clear()
    const cap = this.capacity
    for (let i = 0; i < samples.length; i++) this.buf[(startFrame + i) % cap] = samples[i]!
    this.end = startFrame + samples.length
    this.count = Math.min(cap, this.count + samples.length)
  }

  /** Samples [from, to), or null if any of them isn't held. */
  read(from: number, to: number): Float32Array | null {
    const start = this.startFrame
    if (start === null || this.end === null || from < start || to > this.end || to < from) return null
    const out = new Float32Array(to - from)
    for (let f = from; f < to; f++) out[f - from] = this.buf[f % this.capacity]!
    return out
  }

  clear(): void {
    this.end = null
    this.count = 0
  }
}

export interface PitchTrackOptions {
  /** The note you're tuning to: only target ± `rangeSemitones` is searched (rejects octave errors). */
  target?: Midi
  /** Default 7. */
  rangeSemitones?: number
  /** Search range without a target. Defaults 40–88 (E2–E6). */
  minMidi?: Midi
  maxMidi?: Midi
  /** A note starts on a reading at least this clear. Default 0.8. */
  minClarity?: number
  /** Once it sounds, readings near its pitch need only this clarity (a decaying string). Default 0.6. */
  holdClarity?: number
  /** Frames quieter than this never count, dBFS. Default −80. */
  minDb?: number
  /**
   * A note starts on a window at least this far above the room's noise floor (tracked from the
   * quietest recent windows), dB; it carries on down to 6 dB less. Default 12. A fixed level
   * gate doesn't work with the mic's auto gain off: a laptop mic hears a banjo at −30 dBFS or
   * less, and it decays out of any fixed gate within a few hundred ms.
   */
  snrDb?: number
  /**
   * Readings are held off until windows start this long after a pluck (pick noise, head thump,
   * the fast early decay), ms. Default 70. Full-band attacks such as metronome clicks only void
   * the windows they land in.
   */
  holdOffMs?: number
}

export interface PitchReading {
  /** Absolute frame at the centre of the analysed window. */
  frame: number
  hz: number
  /** Fractional MIDI. Cents off a note n: (midi − n) × 100. */
  midi: number
  clarity: number
  /** Window level, dBFS. */
  db: number
}

export interface PitchTracker {
  /** Feed a block; returns readings, with a null each time the signal drops out (silence, noise, an attack). */
  push(samples: ArrayLike<number>, startFrame: number): (PitchReading | null)[]
  reset(): void
}

/** A full-band attack voids windows overlapping this long after it (a click rings ~35 ms). */
const CLICK_S = 0.04
/** About 21 ms between readings. */
const PITCH_HOP_S = 0.0213
/** Failed windows tolerated inside a sounding note before it counts as stopped (~65 ms). */
const DROPOUT_WINDOWS = 3
/** A carrying-on reading must be within this of the note's last reading, semitones. */
const HOLD_SPAN = 0.6
/** The noise floor follows quieter windows at once and rises this fast, dB per second. */
const FLOOR_RISE_DB_S = 3

export function createPitchTracker(sampleRate: number, opts: PitchTrackOptions = {}): PitchTracker {
  const range = opts.rangeSemitones ?? 7
  const minMidi = opts.target !== undefined ? opts.target - range : (opts.minMidi ?? 40)
  const maxMidi = opts.target !== undefined ? opts.target + range : (opts.maxMidi ?? 88)
  const minClarity = opts.minClarity ?? 0.8
  const holdClarity = opts.holdClarity ?? 0.6
  const minDb = opts.minDb ?? -80
  const snrDb = opts.snrDb ?? 12
  const holdOff = Math.round(((opts.holdOffMs ?? 70) / 1000) * sampleRate)
  const clickSpan = Math.round(CLICK_S * sampleRate)
  const size = Math.max(minFrameFor(minMidi, sampleRate), Math.round(0.0427 * sampleRate))
  // YIN sees the signal low-passed at twice the top of the range: metronome clicks (1.6 kHz and
  // up) would otherwise wreck the periodicity of every window they land in.
  const cutoff = Math.min(0.4 * sampleRate, Math.max(600, 2 * midiToHz(maxMidi)))
  const filter = [new Biquad(cutoff, sampleRate), new Biquad(cutoff, sampleRate)]
  const hop = Math.round(PITCH_HOP_S * sampleRate)
  // Plucks (below 1.2 kHz) hold readings off; any full-band attack (a metronome click, a knock)
  // only voids the windows it lands in.
  const onsets = createOnsetDetector(sampleRate, { maxHz: 1200 })
  const clicks = createOnsetDetector(sampleRate)
  let recentClicks: number[] = []
  // Analyse windows that lag the input by the onset detectors' delay, so an attack is known
  // before the window that contains it is analysed.
  const lag = Math.max(onsets.delayFrames, clicks.delayFrames) + 256
  const history = new SampleHistory(size + lag + hop * 4)
  let lastOnset = -Infinity
  const floorRise = FLOOR_RISE_DB_S * PITCH_HOP_S
  let nextEnd: number | null = null
  /** The sounding note's last reading (fractional MIDI), or null in silence. */
  let last: number | null = null
  let misses = 0
  let floor: number | null = null

  function reset(): void {
    onsets.reset()
    clicks.reset()
    recentClicks = []
    history.clear()
    for (const f of filter) f.reset()
    lastOnset = -Infinity
    nextEnd = null
    last = null
    misses = 0
    floor = null
  }

  return {
    reset,
    push(samples, startFrame) {
      if (history.endFrame !== null && startFrame !== history.endFrame) reset()
      const low = Float32Array.from(samples)
      for (const f of filter) f.process(low)
      history.push(low, startFrame)
      for (const o of onsets.push(samples, startFrame)) lastOnset = o.frame
      for (const o of clicks.push(samples, startFrame)) recentClicks.push(o.frame)
      const out: (PitchReading | null)[] = []
      const newest = startFrame + samples.length - lag
      if (nextEnd === null) nextEnd = history.startFrame! + size
      for (; nextEnd <= newest; nextEnd += hop) {
        const from = nextEnd - size
        recentClicks = recentClicks.filter((c) => c + clickSpan > from - hop)
        const frame = history.read(from, nextEnd)
        if (!frame) continue
        const db = toDb(rms(frame))
        // A click-voided window is just skipped: the note is still there, so no null either.
        if (recentClicks.some((c) => c < nextEnd! && c + clickSpan > from)) continue
        // Digital silence (−∞ dB) floors at −120 so the floor can still rise.
        const level = Math.max(-120, db)
        floor = floor === null || level < floor ? level : floor + floorRise
        // Hold off while an attack is in (or just before) the window: a new pluck ends the note.
        if (lastOnset > from - holdOff && lastOnset < nextEnd) {
          if (last !== null) out.push(null)
          last = null
          misses = 0
          continue
        }
        const holding = last !== null
        const gate = Math.max(minDb, floor + snrDb - (holding ? 6 : 0))
        let reading: PitchReading | null = null
        if (db >= gate) {
          const p = detectPitch(frame, sampleRate, { minMidi, maxMidi })
          const ok = p && (p.clarity >= minClarity || (holding && p.clarity >= holdClarity && Math.abs(p.midi - last!) <= HOLD_SPAN))
          if (ok) reading = { frame: from + size / 2, hz: p.hz, midi: p.midi, clarity: p.clarity, db }
        }
        if (reading) {
          out.push(reading)
          last = reading.midi
          misses = 0
        } else if (last !== null && ++misses >= DROPOUT_WINDOWS) {
          out.push(null)
          last = null
          misses = 0
        }
      }
      return out
    },
  }
}

export interface ChordCatchOptions extends ChordCheckOptions {
  /** Onset band limit, Hz, so clicks don't trigger a check. Default 1200. */
  onsetMaxHz?: number
}

export interface CaughtChord extends ChordCheck {
  /** Absolute frame of the strum's onset. */
  frame: number
}

export interface ChordCatcher {
  /** Feed a block; returns the check once the next strum's analysis window has been heard. */
  push(samples: ArrayLike<number>, startFrame: number): CaughtChord | null
}

/**
 * Waits for the next strum and scores CHORD_WINDOW after it against `expected`. One-shot.
 * An attack in which no expected note sounds at all (the thumb on the drone alone) is skipped.
 */
export function createChordCatcher(sampleRate: number, expected: readonly Midi[], drone?: Midi, opts: ChordCatchOptions = {}): ChordCatcher {
  const onsets = createOnsetDetector(sampleRate, { maxHz: opts.onsetMaxHz ?? 1200 })
  const startOff = Math.round((CHORD_WINDOW.startMs / 1000) * sampleRate)
  const endOff = Math.round((CHORD_WINDOW.endMs / 1000) * sampleRate)
  const history = new SampleHistory(endOff + onsets.delayFrames + sampleRate / 4)
  let onset: number | null = null
  let done = false

  return {
    push(samples, startFrame) {
      if (done) return null
      history.push(samples, startFrame)
      const found = onsets.push(samples, startFrame)
      if (onset === null) onset = found[0]?.frame ?? null
      if (onset === null) return null
      const end = history.endFrame
      if (end === null || end < onset + endOff) return null
      const window = history.read(onset + startOff, onset + endOff)
      if (!window) {
        // A gap swallowed the strum: wait for the next one.
        onset = null
        return null
      }
      const check = scoreChord(window, sampleRate, expected, drone, opts)
      const caught = onset
      onset = null
      // Nothing expected at all (a lone drone note, a knock): not the strum we're waiting for.
      if (check.notes.every((n) => n.verdict === 'missing')) return null
      done = true
      return { ...check, frame: caught }
    },
  }
}
