import { describe, expect, it } from 'vitest'
import { renderPluck } from '../dsp.ts'
import { mixInto } from '../listen/fixtures.ts'
import { analyzeRecording, analysisSteps, chromaFromPeaks, keyCandidates, tuningFromPeaks } from './analysis.ts'
import type { MatchMode } from './analysis.ts'

const SR = 22050

const SCALES: Record<MatchMode, number[]> = {
  major: [0, 2, 4, 5, 7, 9, 11],
  mixolydian: [0, 2, 4, 5, 7, 9, 10],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  aeolian: [0, 2, 3, 5, 7, 8, 10],
}

/**
 * A fiddle-tune-ish line in `mode` on `tonic` (MIDI), every note `cents` off equal temperament:
 * scale degrees (1-based, 8 = the octave) leaning on the tonic and 5th, over a tonic/5th drone,
 * the way an old-time tune sits on its home note.
 */
function tune(tonic: number, mode: MatchMode, cents: number, opts: { sines?: boolean; noteMs?: number } = {}): Float32Array {
  const s = SCALES[mode]
  const deg = (d: number) => tonic + (d > 7 ? 12 + s[d - 8]! : s[d - 1]!)
  const line = [1, 3, 5, 8, 7, 5, 6, 5, 3, 2, 1, 5, 1, 7, 6, 5, 4, 3, 2, 1, 3, 5, 6, 7, 8, 5, 3, 1]
  const noteMs = opts.noteMs ?? 250
  const out = new Float32Array(Math.round(((line.length * noteMs) / 1000 + 1.5) * SR))
  const note = (midi: number, atMs: number, gain: number) => {
    const m = midi + cents / 100
    let x: ArrayLike<number>
    if (opts.sines) {
      const hz = 440 * 2 ** ((m - 69) / 12)
      const len = Math.round(0.6 * SR)
      const y = new Float32Array(len)
      for (let i = 0; i < len; i++) y[i] = Math.sin((2 * Math.PI * hz * i) / SR) * Math.exp(-i / (0.25 * SR))
      x = y
    } else x = renderPluck(m, 'bright', SR)
    mixInto(out, x, (atMs / 1000) * SR, gain)
  }
  line.forEach((d, i) => {
    note(deg(d), i * noteMs, 0.4)
    // Drone: the tonic an octave down on every other note, the 5th on the rest.
    note(tonic - 12 + (i % 2 ? 7 : 0), i * noteMs + 5, 0.2)
  })
  return out
}

const NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B']

describe('recording matcher', () => {
  const cases: [string, number, MatchMode, number, boolean][] = [
    ['A mixolydian, +34¢ (plucks)', 69, 'mixolydian', 34, false],
    ['D major, −20¢ (plucks)', 62, 'major', -20, false],
    ['E dorian, +8¢ (plucks)', 64, 'dorian', 8, false],
    ['A aeolian, −41¢ (plucks)', 69, 'aeolian', -41, false],
    ['G major, 0¢ (sines)', 67, 'major', 0, true],
    ['G mixolydian, +47¢ (sines)', 67, 'mixolydian', 47, true],
    ['D dorian, −12¢ (sines)', 62, 'dorian', -12, true],
  ]
  for (const [name, tonic, mode, cents, sines] of cases) {
    it(name, () => {
      const r = analyzeRecording(tune(tonic, mode, cents, { sines }), SR)
      const best = r.candidates[0]!
      expect(Math.abs(r.tuningCents - cents)).toBeLessThan(3)
      expect(`${NAMES[best.tonic]} ${best.mode}`).toBe(`${NAMES[tonic % 12]} ${mode}`)
      expect(r.confidence).toBeGreaterThan(0)
    })
  }

  it('reads strummed chords: A, D and E in A, 15¢ sharp', () => {
    const out = new Float32Array(Math.round(9 * SR))
    const A = [57, 61, 64, 69]
    const chords = [A, A, [62, 66, 69, 74], A, [64, 68, 71, 76], A]
    chords.forEach((c, i) => c.forEach((m, j) => mixInto(out, renderPluck(m + 0.15, 'bright', SR), (i * 1.4 + j * 0.008) * SR, 0.25)))
    const r = analyzeRecording(out, SR)
    expect(Math.abs(r.tuningCents - 15)).toBeLessThan(3)
    expect(NAMES[r.candidates[0]!.tonic]).toBe('A')
    expect(['major', 'mixolydian']).toContain(r.candidates[0]!.mode)
  })

  it('wraps the offset: 55 cents sharp of D reads as 45 flat of E♭', () => {
    const r = analyzeRecording(tune(62, 'major', 55, { sines: true }), SR)
    expect(Math.abs(r.tuningCents + 45)).toBeLessThan(3)
    expect(NAMES[r.candidates[0]!.tonic]).toBe('Eb')
  })

  it('reports nothing to go on for silence', () => {
    const r = analyzeRecording(new Float32Array(SR * 2), SR)
    expect(r.peaks).toBe(0)
    expect(r.candidates).toEqual([])
    expect(r.confidence).toBe(0)
  })

  it('steps report progress and end with the same analysis', () => {
    const x = tune(69, 'mixolydian', 10, { sines: true })
    const steps = analysisSteps(x, SR, {}, 4)
    const progress: number[] = []
    let r = steps.next()
    while (!r.done) {
      progress.push(r.value)
      r = steps.next()
    }
    expect(progress.length).toBeGreaterThan(2)
    expect(progress.every((p, i) => p > 0 && p <= 1 && (i === 0 || p > progress[i - 1]!))).toBe(true)
    expect(r.value).toEqual(analyzeRecording(x, SR))
  })

  it('the tuning histogram wraps at ±50', () => {
    const peaks = [-49, -48, 49, 48, -49].map((c) => ({ hz: 440 * 2 ** (c / 1200), w: 1 }))
    expect(Math.abs(Math.abs(tuningFromPeaks(peaks).cents) - 49.4)).toBeLessThan(1.5)
  })

  it('a C-major-scale chroma with C leaning reads C major', () => {
    const peaks = [60, 60, 60, 62, 64, 64, 65, 67, 67, 69, 71].map((m) => ({ hz: 440 * 2 ** ((m - 69) / 12), w: 1 }))
    const c = keyCandidates(chromaFromPeaks(peaks, 0))[0]!
    expect([c.tonic, c.mode]).toEqual([0, 'major'])
  })
})
