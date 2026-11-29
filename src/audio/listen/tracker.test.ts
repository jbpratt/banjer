import { describe, expect, it } from 'vitest'
import { renderPluck } from '../dsp.ts'
import { addClicks, addNoise, harmonicNote, inBlocks, mixInto, strum } from './fixtures.ts'
import { createChordCatcher, createPitchTracker, SampleHistory, type PitchReading } from './tracker.ts'

const SR = 48000

describe('SampleHistory', () => {
  it('reads back by absolute frame, forgets the oldest, and clears on a gap', () => {
    const h = new SampleHistory(8)
    h.push([1, 2, 3, 4, 5], 100)
    h.push([6, 7, 8, 9, 10], 105)
    expect(h.startFrame).toBe(102)
    expect(Array.from(h.read(103, 106)!)).toEqual([4, 5, 6])
    expect(h.read(101, 104)).toBeNull()
    h.push([1], 200)
    expect(h.startFrame).toBe(200)
  })
})

describe('createPitchTracker', () => {
  it('tracks a detuned drone within 2 cents while loud, 4 in the noisy tail, holding off through the attack', () => {
    const target = 67
    const played = 67.15
    const x = new Float32Array(SR)
    mixInto(x, renderPluck(played, 'bright', SR), 0.2 * SR, 0.5)
    addNoise(x, 0.001)
    const t = createPitchTracker(SR, { target })
    const out = inBlocks(x, 512, t.push)
    const readings = out.filter((r): r is PitchReading => r !== null)
    expect(readings.length).toBeGreaterThan(10)
    for (const r of readings) {
      // Down near the noise the window's jitter grows; the tuner takes a median of several.
      expect(Math.abs(r.midi - played) * 100).toBeLessThanOrEqual(r.db > -50 ? 2 : 4)
      // No window that starts within 50 ms of the attack.
      expect(r.frame - 0.02 * SR).toBeGreaterThanOrEqual(0.25 * SR - 1)
    }
  })

  it('reports null once when the note dies away, and ignores clicks', () => {
    const x = new Float32Array(Math.round(3.5 * SR))
    mixInto(x, renderPluck(62, 'bright', SR), 0.2 * SR, 0.5)
    addClicks(x, SR, [0.5, 0.75], 'beat', 0.3)
    const out = inBlocks(x, 512, createPitchTracker(SR, { minMidi: 45, maxMidi: 80 }).push)
    const firstNull = out.indexOf(null)
    expect(firstNull).toBeGreaterThan(10)
    // Clicks don't interrupt the reading (they aren't attacks below 1.2 kHz).
    const before = out.slice(0, firstNull) as PitchReading[]
    expect(before.at(-1)!.frame / SR).toBeGreaterThan(0.85)
    expect(out.filter((r) => r === null)).toHaveLength(1)
  })
})

describe('createPitchTracker on a quiet mic', () => {
  // A raw laptop mic hears a banjo around −35 dBFS at best, the low strings with a weak fundamental.
  const auto = { minMidi: 43, maxMidi: 74 }

  it('follows a quiet low string with a weak fundamental for well over a second', () => {
    for (const midi of [50, 55, 62]) {
      const x = harmonicNote(midi, SR, { peak: 0.02, fundamental: 0.05 })
      addNoise(x, 0.0003)
      const out = inBlocks(x, 512, createPitchTracker(SR, auto).push)
      const readings = out.filter((r): r is PitchReading => r !== null)
      expect(readings.every((r) => Math.abs(r.midi - midi) < 0.2), `${midi}`).toBe(true)
      expect((readings.at(-1)!.frame - readings[0]!.frame) / SR, `${midi}`).toBeGreaterThan(1.2)
      // One note, one stop: no flicker in between.
      expect(out.filter((r) => r === null), `${midi}`).toHaveLength(1)
      expect(out.at(-1)).toBeNull()
    }
  })

  it('rides over a short dropout without reporting a stop', () => {
    const x = harmonicNote(55, SR, { peak: 0.05, lengthMs: 1500 })
    // A smooth 60 ms swell of an unrelated tone mid-note (a sympathetic string, a voice) blurs
    // a few windows without an attack.
    const at = Math.round(0.7 * SR)
    const len = Math.round(0.06 * SR)
    for (let i = 0; i < len; i++) x[at + i]! += 0.012 * Math.sin((Math.PI * i) / len) ** 2 * Math.sin((2 * Math.PI * 233 * i) / SR)
    addNoise(x, 0.0003)
    const out = inBlocks(x, 512, createPitchTracker(SR, auto).push)
    const stop = out.indexOf(null)
    const before = (stop < 0 ? out : out.slice(0, stop)) as PitchReading[]
    expect(before.at(-1)!.frame / SR).toBeGreaterThan(1)
    // ...and the blur did reach the windows, so the test means something.
    const readings = out.filter((r): r is PitchReading => r !== null)
    const gaps = readings.slice(1).map((r, i) => r.frame - readings[i]!.frame)
    expect(Math.max(...gaps)).toBeGreaterThan(1.5 * 0.0213 * SR)
  })

  it('stays quiet on room noise alone, quiet or loud', () => {
    for (const level of [0.0003, 0.01]) {
      const x = new Float32Array(2 * SR)
      addNoise(x, level, 3)
      expect(inBlocks(x, 512, createPitchTracker(SR, auto).push), `${level}`).toEqual([])
    }
  })

  it('hears a note over a loud, steady room', () => {
    const x = harmonicNote(50, SR, { peak: 0.1 })
    addNoise(x, 0.003)
    const readings = inBlocks(x, 512, createPitchTracker(SR, auto).push).filter((r): r is PitchReading => r !== null)
    expect(readings.length).toBeGreaterThan(30)
    expect(readings.every((r) => Math.abs(r.midi - 50) < 0.2)).toBe(true)
  })
})

describe('createChordCatcher', () => {
  it('scores the next strum, once', () => {
    const x = strum([50, 55, 59, 62], SR, 400, 1500, { staggerMs: 6 })
    mixInto(x, renderPluck(67, 'bright', SR), 0.1 * SR, 0.3)
    addNoise(x, 0.002)
    const c = createChordCatcher(SR, [62, 59, 55, 50], 67)
    const results = inBlocks(x, 512, (s, f) => {
      const r = c.push(s, f)
      return r ? [r] : []
    })
    // The thumb's drone note at 100 ms is skipped; the strum at 400 ms is checked.
    expect(results).toHaveLength(1)
    const r = results[0]!
    expect(Math.abs(r.frame / SR - 0.4) * 1000).toBeLessThanOrEqual(5)
    expect(r.pitchClasses.every((p) => p.verdict === 'present')).toBe(true)
  })
})
