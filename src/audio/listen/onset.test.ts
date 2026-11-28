import { describe, expect, it } from 'vitest'
import { renderPluck } from '../dsp.ts'
import { addClicks, addNoise, inBlocks, mixInto, strum } from './fixtures.ts'
import { createOnsetDetector } from './onset.ts'

const SR = 48000

/** Plucks of varied pitch and level at known times (seconds). */
function pluckTrack(times: readonly number[], sampleRate: number, lengthS: number): Float32Array {
  const out = new Float32Array(Math.round(lengthS * sampleRate))
  const pitches = [50, 55, 59, 62, 67, 57, 64, 48]
  times.forEach((t, i) => mixInto(out, renderPluck(pitches[i % pitches.length]!, 'bright', sampleRate), t * sampleRate, 0.2 + 0.2 * (i % 3)))
  return out
}

function nearest(times: readonly number[], t: number): number {
  return times.reduce((best, x) => (Math.abs(x - t) < Math.abs(best - t) ? x : best), Infinity)
}

describe('createOnsetDetector', () => {
  for (const sampleRate of [44100, 48000]) {
    it(`times plucks within 5 ms at ${sampleRate} Hz, with noise`, () => {
      // A bum-ditty-ish rhythm: uneven gaps from 125 ms (eighths at 240 bpm) up.
      const times = [0.2, 0.45, 0.575, 0.7, 0.95, 1.075, 1.2, 1.7, 1.825, 2.2]
      const x = pluckTrack(times, sampleRate, 3)
      addNoise(x, 0.002)
      const d = createOnsetDetector(sampleRate)
      const found = inBlocks(x, 512, d.push).map((o) => o.frame / sampleRate)
      expect(found.length, found.map((t) => t.toFixed(3)).join(' ')).toBe(times.length)
      const errs = found.map((t) => (t - nearest(times, t)) * 1000)
      for (const e of errs) expect(Math.abs(e), errs.map((e) => e.toFixed(1)).join(' ')).toBeLessThanOrEqual(5)
    })
  }

  it('still hears plucks 20 dB quieter', () => {
    const times = [0.2, 0.45, 0.575, 0.7, 0.95, 1.075, 1.2]
    const x = pluckTrack(times, SR, 1.6).map((v) => v * 0.1)
    addNoise(x, 0.0003)
    const found = inBlocks(x, 512, createOnsetDetector(SR).push).map((o) => o.frame / SR)
    expect(found.length, found.map((t) => t.toFixed(3)).join(' ')).toBe(times.length)
  })

  it('merges a brush strum into one onset at the first string', () => {
    const x = strum([62, 59, 55, 50], SR, 200, 1000, { staggerMs: 7 })
    addNoise(x, 0.002)
    const found = inBlocks(x, 128, createOnsetDetector(SR).push)
    expect(found).toHaveLength(1)
    expect(Math.abs(found[0]!.frame / SR - 0.2) * 1000).toBeLessThanOrEqual(5)
  })

  it('hears metronome clicks full band, and ignores them below 1.2 kHz', () => {
    const clicks = [0.1, 0.6, 1.1, 1.6]
    const plucks = [0.35, 1.35]
    const x = pluckTrack(plucks, SR, 2)
    addClicks(x, SR, clicks, 'beat', 0.5)
    addClicks(x, SR, [0.85], 'accent', 0.5)
    addNoise(x, 0.002)
    const full = inBlocks(x, 512, createOnsetDetector(SR).push).map((o) => o.frame / SR)
    expect(full.length).toBe(clicks.length + 1 + plucks.length)
    const low = inBlocks(x, 512, createOnsetDetector(SR, { maxHz: 1200 }).push).map((o) => o.frame / SR)
    expect(low.length, low.join(' ')).toBe(plucks.length)
    for (const t of low) expect(Math.abs(t - nearest(plucks, t)) * 1000).toBeLessThanOrEqual(5)
  })

  it('finds a pluck that lands on a click, low-passed', () => {
    const x = pluckTrack([0.5], SR, 1)
    addClicks(x, SR, [0.1, 0.5, 0.9], 'accent', 0.6)
    const low = inBlocks(x, 256, createOnsetDetector(SR, { maxHz: 1200 }).push).map((o) => o.frame / SR)
    expect(low).toHaveLength(1)
    expect(Math.abs(low[0]! - 0.5) * 1000).toBeLessThanOrEqual(5)
  })

  it('stays quiet on noise alone, and resets across a gap in frames', () => {
    const x = new Float32Array(SR)
    addNoise(x, 0.01)
    const d = createOnsetDetector(SR)
    expect(inBlocks(x, 512, d.push)).toEqual([])
    const y = pluckTrack([0.3], SR, 1)
    const found = inBlocks(y, 512, d.push, 10 * SR)
    expect(found).toHaveLength(1)
    expect(Math.abs(found[0]!.frame / SR - 10.3) * 1000).toBeLessThanOrEqual(5)
  })
})
