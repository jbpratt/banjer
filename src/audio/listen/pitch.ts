// YIN fundamental-frequency estimation (de Cheveigné & Kawahara 2002). Pure.
import type { Midi } from '../../domain/types.ts'
import { midiToHz } from '../../theory/index.ts'

export interface PitchOptions {
  /** Lowest pitch to consider (fractional MIDI). Default 36 (C2). */
  minMidi?: Midi
  /** Highest pitch to consider. Default 96 (C7). */
  maxMidi?: Midi
  /** YIN absolute threshold on the normalized difference: lower is stricter. Default 0.15. */
  threshold?: number
}

export interface PitchEstimate {
  hz: number
  /** Fractional MIDI number: 69 = A440, 69.5 = A440 + 50 cents. */
  midi: number
  /** 1 − the normalized difference at the chosen lag: ~1 for a clean periodic tone, low for noise. */
  clarity: number
}

export function hzToMidi(hz: number): number {
  return 69 + 12 * Math.log2(hz / 440)
}

/** Shortest frame (samples) that can resolve pitches down to `minMidi`: two periods plus a little. */
export function minFrameFor(minMidi: Midi, sampleRate: number): number {
  return 2 * Math.ceil(sampleRate / midiToHz(minMidi)) + 4
}

/**
 * The fundamental of one frame, or null if the frame is too short for the range, silent, or
 * the best lag sits on the edge of the range (the true period is outside it: with a range
 * of target ± 7 semitones this is what rejects octave errors). Gate the result on `clarity`
 * (≥ ~0.8 for a sustained string) and on level; YIN reports something for any input.
 */
export function detectPitch(frame: ArrayLike<number>, sampleRate: number, opts: PitchOptions = {}): PitchEstimate | null {
  const minMidi = opts.minMidi ?? 36
  const maxMidi = opts.maxMidi ?? 96
  const threshold = opts.threshold ?? 0.15
  const tauMin = Math.max(2, Math.floor(sampleRate / midiToHz(maxMidi)))
  const tauMax = Math.ceil(sampleRate / midiToHz(minMidi))
  // One extra lag past tauMax so the edge test and interpolation have a neighbour.
  const width = frame.length - tauMax - 1
  if (tauMin >= tauMax || width < tauMax) return null

  // Difference function d(τ) = Σ (x[i] − x[i+τ])², then the cumulative-mean normalization d'.
  const top = tauMax + 1
  const d = new Float64Array(top + 1)
  let energy = 0
  for (let i = 0; i < width; i++) energy += frame[i]! * frame[i]!
  if (energy <= 1e-12) return null
  for (let tau = 1; tau <= top; tau++) {
    let sum = 0
    for (let i = 0; i < width; i++) {
      const diff = frame[i]! - frame[i + tau]!
      sum += diff * diff
    }
    d[tau] = sum
  }
  const dn = new Float64Array(top + 1)
  dn[0] = 1
  let running = 0
  for (let tau = 1; tau <= top; tau++) {
    running += d[tau]!
    dn[tau] = running > 0 ? (d[tau]! * tau) / running : 1
  }

  // The first dip under the threshold (walked down to its minimum), else the global minimum.
  let tau = -1
  for (let t = tauMin; t <= tauMax; t++) {
    if (dn[t]! < threshold) {
      while (t + 1 <= tauMax && dn[t + 1]! < dn[t]!) t++
      tau = t
      break
    }
  }
  if (tau < 0) {
    tau = tauMin
    for (let t = tauMin + 1; t <= tauMax; t++) if (dn[t]! < dn[tau]!) tau = t
  }
  // A minimum on the range's edge that keeps falling outside it isn't this note's period.
  if (tau === tauMin && tau > 1 && dn[tau - 1]! < dn[tau]!) return null
  if (tau === tauMax && dn[tau + 1]! < dn[tau]!) return null

  // Parabolic interpolation on the raw difference (smoother than d' near the minimum).
  const a = d[tau - 1]!
  const b = d[tau]!
  const c = d[tau + 1]!
  const den = a - 2 * b + c
  const shift = den > 0 ? Math.max(-1, Math.min(1, (0.5 * (a - c)) / den)) : 0
  const hz = sampleRate / (tau + shift)
  return { hz, midi: hzToMidi(hz), clarity: Math.max(0, Math.min(1, 1 - dn[tau]!)) }
}

/** Root-mean-square level of a frame. */
export function rms(x: ArrayLike<number>, from = 0, to = x.length): number {
  let sum = 0
  for (let i = from; i < to; i++) sum += x[i]! * x[i]!
  return to > from ? Math.sqrt(sum / (to - from)) : 0
}

/** Level in dBFS (−Infinity for silence). */
export function toDb(amplitude: number): number {
  return 20 * Math.log10(amplitude)
}
