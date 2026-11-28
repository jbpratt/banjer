import { describe, expect, it } from 'vitest'
import { TUNINGS } from '../../theory/tunings.ts'
import { renderPluck } from '../dsp.ts'
import { detectPitch, hzToMidi, minFrameFor } from './pitch.ts'

const SR = 48000

function frameAt(x: Float32Array, ms: number, size: number): Float32Array {
  const start = Math.round((ms / 1000) * SR)
  return x.subarray(start, start + size)
}

const openStrings = [...new Set(Object.values(TUNINGS).flatMap((t) => [...t.strings]))].sort((a, b) => a - b)

describe('detectPitch', () => {
  it('converts Hz to fractional MIDI', () => {
    expect(hzToMidi(440)).toBeCloseTo(69, 9)
    expect(hzToMidi(880)).toBeCloseTo(81, 9)
  })

  it('reads every open string of every tuning within 2 cents, in tune and ±15 cents', () => {
    const errors: number[] = []
    for (const midi of openStrings) {
      for (const detune of [-0.15, 0, 0.15]) {
        const target = midi + detune
        const x = renderPluck(target, 'bright', SR)
        for (const ms of [60, 150, 300]) {
          const p = detectPitch(frameAt(x, ms, 2048), SR, { minMidi: midi - 7, maxMidi: midi + 7 })
          expect(p, `${target} at ${ms} ms`).not.toBeNull()
          const cents = (p!.midi - target) * 100
          errors.push(Math.abs(cents))
          expect(Math.abs(cents), `${target} at ${ms} ms: ${cents.toFixed(2)} cents`).toBeLessThanOrEqual(2)
          expect(p!.clarity).toBeGreaterThan(0.8)
        }
      }
    }
    expect(Math.max(...errors)).toBeLessThanOrEqual(2)
  })

  it('reads open strings without a range too, past the attack', () => {
    for (const midi of openStrings) {
      const x = renderPluck(midi, 'bright', 44100)
      const start = Math.round(0.1 * 44100)
      const p = detectPitch(x.subarray(start, start + 2048), 44100)
      expect(Math.abs(p!.midi - midi) * 100, `${midi}`).toBeLessThanOrEqual(2)
    }
  })

  it('never reads the drone an octave low with a range, even in the attack', () => {
    const drone = 67
    const x = renderPluck(drone, 'bright', SR)
    for (let ms = 0; ms <= 40; ms += 2) {
      const p = detectPitch(frameAt(x, ms, 2048), SR, { minMidi: drone - 7, maxMidi: drone + 7 })
      if (p) expect(Math.abs(p.midi - drone), `${ms} ms: ${p.midi.toFixed(2)}`).toBeLessThan(0.5)
    }
  })

  it('returns null for silence and for frames too short for the range', () => {
    expect(detectPitch(new Float32Array(2048), SR)).toBeNull()
    expect(detectPitch(new Float32Array(100).fill(0.1), SR, { minMidi: 40 })).toBeNull()
    expect(minFrameFor(43, SR)).toBeLessThanOrEqual(2048)
  })

  it('reports low clarity for noise', () => {
    let seed = 1
    const noise = Float32Array.from({ length: 2048 }, () => {
      seed = (seed * 16807) % 2147483647
      return seed / 2147483647 - 0.5
    })
    const p = detectPitch(noise, SR)
    expect(p === null || p.clarity < 0.6).toBe(true)
  })
})
