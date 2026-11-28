import { describe, expect, it } from 'vitest'
import { addClicks, addNoise, inBlocks, mixInto } from './fixtures.ts'
import { estimateLatency } from './latency.ts'
import { createOnsetDetector } from './onset.ts'
import { renderPluck } from '../dsp.ts'

const SR = 48000

describe('estimateLatency', () => {
  it('recovers an offset despite jitter, a missed click and stray onsets', () => {
    const booked = Array.from({ length: 10 }, (_, i) => 1 + i * 0.5)
    const heard = booked.map((b, i) => b + 0.123 + ((i % 3) - 1) * 0.001).filter((_, i) => i !== 4)
    heard.push(2.2, 3.05, 5.4)
    const est = estimateLatency(booked, heard)!
    expect(est.latency).toBeCloseTo(0.123, 3)
    expect(est.matched).toBe(9)
    expect(est.spread).toBeLessThanOrEqual(0.0011)
  })

  it('returns null without enough matches', () => {
    expect(estimateLatency([1, 2, 3], [1.1, 2.1, 3.1])).toBeNull()
    expect(estimateLatency([1, 2, 3, 4, 5], [])).toBeNull()
  })

  it('recovers an injected offset end to end from synthesized mic audio', () => {
    const offset = 0.087
    const booked = Array.from({ length: 8 }, (_, i) => 0.3 + i * 0.6)
    const x = new Float32Array(Math.round(5.5 * SR))
    addClicks(x, SR, booked.map((b) => b + offset), 'beat', 0.3)
    // The player noodles once in the middle.
    mixInto(x, renderPluck(55, 'bright', SR), 2.0 * SR, 0.3)
    addNoise(x, 0.003)
    const heard = inBlocks(x, 512, createOnsetDetector(SR).push).map((o) => o.frame / SR)
    const est = estimateLatency(booked, heard)!
    expect(Math.abs(est.latency - offset) * 1000).toBeLessThanOrEqual(3)
    expect(est.matched).toBe(booked.length)
  })
})
