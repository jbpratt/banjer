// The analysis host: a set of trackers fed the same mic blocks. Pure, so it runs the same in
// the analysis worker and inline (no Worker, or the worker died), and tests run in Node.
import type { Midi } from '../../domain/types.ts'
import { createOnsetDetector, type Onset, type OnsetDetector, type OnsetOptions } from './onset.ts'
import {
  createChordCatcher,
  createPitchTracker,
  type CaughtChord,
  type ChordCatchOptions,
  type ChordCatcher,
  type PitchReading,
  type PitchTrackOptions,
  type PitchTracker,
} from './tracker.ts'

export type AnalysisSpec =
  | { kind: 'pitch'; opts?: PitchTrackOptions }
  | { kind: 'onset'; opts?: OnsetOptions }
  | { kind: 'chord'; expected: readonly Midi[]; drone?: Midi; opts?: ChordCatchOptions }

export type AnalysisResult =
  | { id: number; kind: 'pitch'; reading: PitchReading | null }
  | { id: number; kind: 'onset'; onset: Onset }
  | { id: number; kind: 'chord'; chord: CaughtChord }

/** Messages into the analysis worker. */
export type AnalysisRequest =
  | { type: 'add'; id: number; spec: AnalysisSpec }
  | { type: 'remove'; id: number }
  | { type: 'block'; samples: Float32Array<ArrayBuffer>; startFrame: number; sampleRate: number }

/** Messages out of it: one batch per block that produced anything. */
export type AnalysisReply = { type: 'results'; results: AnalysisResult[] } | { type: 'error'; error: string }

type Runner =
  | { kind: 'pitch'; t: PitchTracker }
  | { kind: 'onset'; t: OnsetDetector }
  | { kind: 'chord'; t: ChordCatcher }

export interface Analyzer {
  add(id: number, spec: AnalysisSpec): void
  remove(id: number): void
  push(samples: ArrayLike<number>, startFrame: number, sampleRate: number): AnalysisResult[]
}

export function createAnalyzer(): Analyzer {
  const specs = new Map<number, AnalysisSpec>()
  const runners = new Map<number, Runner>()
  let rate = 0

  function build(spec: AnalysisSpec, sampleRate: number): Runner {
    switch (spec.kind) {
      case 'pitch':
        return { kind: 'pitch', t: createPitchTracker(sampleRate, spec.opts) }
      case 'onset':
        return { kind: 'onset', t: createOnsetDetector(sampleRate, spec.opts) }
      case 'chord':
        return { kind: 'chord', t: createChordCatcher(sampleRate, spec.expected, spec.drone, spec.opts) }
    }
  }

  return {
    add(id, spec) {
      specs.set(id, spec)
      if (rate > 0) runners.set(id, build(spec, rate))
    },

    remove(id) {
      specs.delete(id)
      runners.delete(id)
    },

    push(samples, startFrame, sampleRate) {
      if (sampleRate !== rate) {
        rate = sampleRate
        runners.clear()
        for (const [id, spec] of specs) runners.set(id, build(spec, rate))
      }
      const out: AnalysisResult[] = []
      for (const [id, r] of runners) {
        switch (r.kind) {
          case 'pitch':
            for (const reading of r.t.push(samples, startFrame)) out.push({ id, kind: 'pitch', reading })
            break
          case 'onset':
            for (const onset of r.t.push(samples, startFrame)) out.push({ id, kind: 'onset', onset })
            break
          case 'chord': {
            const chord = r.t.push(samples, startFrame)
            if (chord) {
              out.push({ id, kind: 'chord', chord })
              // One-shot: done.
              specs.delete(id)
              runners.delete(id)
            }
            break
          }
        }
      }
      return out
    },
  }
}
