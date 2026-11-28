// Synthetic test audio built from Banjer's own pluck and click renderers. Test-only.
import type { Midi } from '../../domain/types.ts'
import { mulberry32, renderPluck } from '../dsp.ts'
import { renderClick, type ClickKind } from '../metronome.ts'

/** Add `x × gain` into `out` starting at sample `at` (clipped to out's length). */
export function mixInto(out: Float32Array, x: ArrayLike<number>, at: number, gain = 1): void {
  const start = Math.max(0, Math.round(at))
  const end = Math.min(out.length, start + x.length)
  for (let i = start; i < end; i++) out[i]! += x[i - start]! * gain
}

/** White noise at `level` RMS, seeded. */
export function addNoise(out: Float32Array, level: number, seed = 7): void {
  const rand = mulberry32(seed)
  const k = level * Math.sqrt(12)
  for (let i = 0; i < out.length; i++) out[i]! += (rand() - 0.5) * k
}

export interface StrumOptions {
  /** Milliseconds between strings, in the order given. Default 6. */
  staggerMs?: number
  /** Per-string gains (default 0.4 each). */
  gains?: readonly number[]
  /** Per-string detune in semitones (default 0). */
  detune?: readonly number[]
}

/** A strum of `midis` (first sounds first), placed at `atMs` in a buffer of `lengthMs`. */
export function strum(midis: readonly Midi[], sampleRate: number, atMs: number, lengthMs: number, opts: StrumOptions = {}): Float32Array {
  const out = new Float32Array(Math.round((lengthMs / 1000) * sampleRate))
  const gap = opts.staggerMs ?? 6
  midis.forEach((m, i) => {
    const x = renderPluck(m + (opts.detune?.[i] ?? 0), 'bright', sampleRate)
    mixInto(out, x, ((atMs + i * gap) / 1000) * sampleRate, opts.gains?.[i] ?? 0.4)
  })
  return out
}

/** A click of `kind` at each time (seconds), added into `out`. */
export function addClicks(out: Float32Array, sampleRate: number, times: readonly number[], kind: ClickKind = 'beat', gain = 0.5): void {
  const click = renderClick(kind, sampleRate)
  for (const t of times) mixInto(out, click, t * sampleRate, gain)
}

/** Feed `x` to `push` in blocks of `block` samples, the way the mic delivers them. */
export function inBlocks<T>(x: Float32Array, block: number, push: (samples: Float32Array, startFrame: number) => T[], offset = 0): T[] {
  const out: T[] = []
  for (let i = 0; i < x.length; i += block) out.push(...push(x.subarray(i, Math.min(x.length, i + block)), offset + i))
  return out
}
