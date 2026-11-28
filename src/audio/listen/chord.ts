// Chord check: did a strum sound the notes we expected? Harmonic-sum salience over peak-picked
// partials of one long FFT. Pure.
//
// Plain chroma doesn't work on a banjo: G's 5th harmonic is a B, its 3rd a D, so every major
// triad "contains" its own 3rd and 5th. Instead each expected note is scored only by peaks at
// its own partials 1–4, and it needs its fundamental or octave to count as present.
import type { Midi, PitchClass } from '../../domain/types.ts'
import { midiToHz } from '../../theory/index.ts'
import { magnitudes, nextPowerOfTwo } from './fft.ts'
import { hzToMidi, rms, toDb } from './pitch.ts'

/**
 * The analysis window after a strum's onset, ms: past the pick noise and head thump, before
 * the upper strings fade. Feed `scoreChord` exactly this slice.
 */
export const CHORD_WINDOW = { startMs: 50, endMs: 220 } as const

export type NoteVerdict = 'present' | 'faint' | 'missing'

export interface NoteScore {
  midi: Midi
  /** 0–1: weighted strength of this note's partials 1–4, relative to the loudest peak. */
  score: number
  verdict: NoteVerdict
  /**
   * True when no other expected note and not the drone shares this note's pitch class, so the
   * verdict is about this one string. Otherwise trust only the pitch-class verdict: D3's octave
   * is D4, so a missing D4 string can hide behind a ringing D3.
   */
  distinct: boolean
}

export interface PitchClassScore {
  pc: PitchClass
  /** The best score among the expected notes of this pitch class. */
  score: number
  verdict: NoteVerdict
}

export interface ChordCheck {
  /** One per expected note, in the order given. */
  notes: NoteScore[]
  /** One per distinct expected pitch class, in first-seen order. The reliable summary. */
  pitchClasses: PitchClassScore[]
  /** Strong pitch classes that are neither expected nor the drone, ascending (e.g. B when Bb was expected). */
  unexpected: PitchClass[]
  /** Window level, dBFS. Below `minDb` nothing is scored and every note is missing. */
  level: number
}

export interface ChordCheckOptions {
  /** How far a peak may sit from a partial and still count, cents. Default 35 (a string ±15 cents out still matches). */
  toleranceCents?: number
  /** Score thresholds. Defaults 0.45 and 0.2. */
  present?: number
  faint?: number
  /** Quieter windows are treated as silence, dBFS. Default −60. */
  minDb?: number
}

interface Peak {
  hz: number
  /** dB relative to the loudest peak (≤ 0). */
  db: number
  /** Explained by an expected note's or the drone's partials 1..EXPLAIN_HARMONICS. */
  explained: boolean
  drone: boolean
}

/** Peaks below the loudest by more than this are ignored, dB. Also the salience scale. */
const RANGE_DB = 45
/** Partial weights for harmonics 1–4. */
const WEIGHTS = [1, 0.9, 0.5, 0.35] as const
/**
 * A note without its fundamental is scaled by this, and without its octave too by the second:
 * its upper partials alone are usually another string's (Bb3's 3rd partial is F5, F4's octave).
 */
const NO_FUNDAMENTAL = 0.3
const NO_LOW_PARTIAL = 0.2
/** Harmonics checked when deciding a peak belongs to a known note (for "unexpected"). */
const EXPLAIN_HARMONICS = 10
/** An unexplained peak this close to the loudest (dB) can make a pitch class unexpected. */
const UNEXPECTED_DB = -20
/** ...and sits below this: higher up, close partials of different strings beat into false peaks. */
const UNEXPECTED_MAX_HZ = 1100
const MIN_HZ = 60
const MAX_HZ = 5000

function cents(a: number, b: number): number {
  return 1200 * Math.log2(a / b)
}

function pickPeaks(x: ArrayLike<number>, sampleRate: number): Peak[] {
  const n = nextPowerOfTwo(x.length) * 2
  const mag = magnitudes(x, n)
  const binHz = sampleRate / n
  const db = Array.from(mag, (m) => 20 * Math.log10(m + 1e-12))
  const lo = Math.max(2, Math.floor(MIN_HZ / binHz))
  const hi = Math.min(mag.length - 3, Math.ceil(MAX_HZ / binHz))
  let top = -Infinity
  for (let k = lo; k <= hi; k++) top = Math.max(top, db[k]!)
  const peaks: Peak[] = []
  for (let k = lo; k <= hi; k++) {
    const v = db[k]!
    if (v < top - RANGE_DB) continue
    if (!(v > db[k - 1]! && v >= db[k + 1]! && v > db[k - 2]! && v >= db[k + 2]!)) continue
    const a = db[k - 1]!
    const c = db[k + 1]!
    const den = a - 2 * v + c
    const shift = den < 0 ? (0.5 * (a - c)) / den : 0
    peaks.push({ hz: (k + shift) * binHz, db: v - 0.25 * (a - c) * shift - top, explained: false, drone: false })
  }
  return peaks
}

/** The loudest peak within `tol` cents of `hz`, or null. */
function near(peaks: readonly Peak[], hz: number, tol: number, allowDrone: boolean): Peak | null {
  let best: Peak | null = null
  for (const p of peaks) {
    if (!allowDrone && p.drone) continue
    if (Math.abs(cents(p.hz, hz)) <= tol && (!best || p.db > best.db)) best = p
  }
  return best
}

function salience(db: number): number {
  return Math.max(0, Math.min(1, (db + RANGE_DB) / RANGE_DB))
}

const pcOf = (midi: number): PitchClass => ((Math.round(midi) % 12) + 12) % 12

/**
 * Score a strum against the notes it should contain. `samples` is the CHORD_WINDOW slice
 * after the strum's onset. `drone` (the open 5th string, usually ringing) is an allowed
 * extra: its partials are never evidence for a chord tone and it is never "unexpected".
 */
export function scoreChord(
  samples: ArrayLike<number>,
  sampleRate: number,
  expected: readonly Midi[],
  drone?: Midi,
  opts: ChordCheckOptions = {},
): ChordCheck {
  const tol = opts.toleranceCents ?? 35
  const presentAt = opts.present ?? 0.45
  const faintAt = opts.faint ?? 0.2
  const level = toDb(rms(samples))
  const verdict = (s: number): NoteVerdict => (s >= presentAt ? 'present' : s >= faintAt ? 'faint' : 'missing')

  const pcs = expected.map(pcOf)
  const dronePc = drone === undefined ? null : pcOf(drone)
  const silent = !(level >= (opts.minDb ?? -60))
  const peaks = silent ? [] : pickPeaks(samples, sampleRate)

  const droneHz = drone === undefined ? null : midiToHz(drone)
  for (const p of peaks) {
    if (droneHz === null) break
    for (let h = 1; h <= EXPLAIN_HARMONICS; h++) if (Math.abs(cents(p.hz, h * droneHz)) <= tol) p.drone = p.explained = true
  }

  const notes: NoteScore[] = expected.map((midi, i) => {
    const f0 = midiToHz(midi)
    // A note on one of the drone's own partials (the drone's pitch, or its octave) can only be
    // judged by those shared peaks.
    const onDrone = droneHz !== null && [1, 2, 3, 4].some((h) => Math.abs(cents(f0, h * droneHz)) <= tol)
    let sum = 0
    let weight = 0
    let fundamental = false
    let octave = false
    WEIGHTS.forEach((w, h) => {
      const hz = (h + 1) * f0
      // A partial that lands on one of the drone's can't be heard apart from it: skip it
      // rather than count it missing (G3's octave is the g drone).
      const masked = !onDrone && droneHz !== null && Math.abs(cents(hz / droneHz, Math.max(1, Math.round(hz / droneHz)))) <= tol
      if (masked) return
      weight += w
      const p = near(peaks, hz, tol, onDrone)
      if (!p) return
      sum += w * salience(p.db)
      if (h === 0) fundamental = true
      if (h === 1) octave = true
    })
    for (const p of peaks) {
      for (let h = 1; h <= EXPLAIN_HARMONICS; h++) if (Math.abs(cents(p.hz, h * f0)) <= tol) p.explained = true
    }
    let score = weight > 0 ? sum / weight : 0
    if (!fundamental) score *= octave ? NO_FUNDAMENTAL : NO_LOW_PARTIAL
    const distinct = pcs.filter((pc) => pc === pcs[i]).length === 1 && pcs[i] !== dronePc
    return { midi, score, verdict: verdict(score), distinct }
  })

  const pitchClasses: PitchClassScore[] = []
  for (const [i, pc] of pcs.entries()) {
    const score = notes[i]!.score
    const seen = pitchClasses.find((p) => p.pc === pc)
    if (!seen) pitchClasses.push({ pc, score, verdict: verdict(score) })
    else if (score > seen.score) Object.assign(seen, { score, verdict: verdict(score) })
  }

  // Unexpected: strong, low peaks no known note explains, taken loudest first as candidate
  // fundamentals (or the octave above one). A candidate needs its octave too (any peak): a
  // string has a strong 2nd partial, the head's thump and two partials' beating don't.
  const unexpected = new Set<PitchClass>()
  const loose = peaks.filter((p) => !p.explained && p.db >= UNEXPECTED_DB && p.hz <= UNEXPECTED_MAX_HZ).sort((a, b) => b.db - a.db)
  const pool = peaks.filter((p) => !p.explained)
  while (loose.length > 0) {
    const p = loose.shift()!
    const below = near(pool, p.hz / 2, tol, false)
    const f0 = below && below.hz >= MIN_HZ ? below.hz : p.hz
    // Corroboration: another of its partials 2–4 that nothing else explains. This rejects the
    // head's boom (a bare resonance near A3), at the cost of missing an extra note whose
    // partials all hide under expected ones (F4 under Bb3) — that chord still shows a tone missing.
    const backed = [2, 3, 4].some((h) => (near(pool, h * f0, tol, false)?.db ?? -Infinity) >= UNEXPECTED_DB - 10)
    const pc = pcOf(hzToMidi(f0))
    if (backed && !pcs.includes(pc) && pc !== dronePc) unexpected.add(pc)
    // Its own partials are accounted for now.
    for (let i = loose.length - 1; i >= 0; i--) {
      const r = loose[i]!.hz / f0
      if (Math.abs(cents(r, Math.round(r))) <= tol && Math.round(r) <= EXPLAIN_HARMONICS) loose.splice(i, 1)
    }
  }

  return { notes, pitchClasses, unexpected: [...unexpected].sort((a, b) => a - b), level }
}
