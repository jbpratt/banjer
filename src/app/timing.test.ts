import { describe, expect, it } from 'vitest'
import { closedBeats, fromFirstHeard, medianOffsets, msText, msWords, offsetMs, readBeats, splitOf, timingFlags } from './timing.ts'

const P = 0.5 // 120 BPM
const L = 0.06 // loopback latency
const beats = (n: number, start = 10) => Array.from({ length: n }, (_, i) => ({ time: start + i * P, beat: i % 2 }))

/** Onsets as the mic hears them, for strokes at these beat fractions on each beat. */
function play(n: number, at: (i: number) => number[], start = 10): number[] {
  return Array.from({ length: n }, (_, i) => at(i).map((p) => start + (i + p) * P + L)).flat()
}

describe('readBeats', () => {
  it('finds bum, brush and thumb on an even bum-ditty, latency removed', () => {
    const r = readBeats(beats(4), play(4, () => [0, 0.5, 0.75]), L, P)
    expect(r).toHaveLength(4)
    for (const b of r) {
      expect(b.bum).toBeCloseTo(0)
      expect(b.brush).toBeCloseTo(0.5)
      expect(b.thumb).toBeCloseTo(0.75)
      expect(b.extra).toBe(0)
      expect(offsetMs(b, 'brush')).toBeCloseTo(0)
    }
  })

  it('reports early and late strokes in ms against their own targets', () => {
    // bum 20 ms late, brush 30 ms early, thumb 10 ms late.
    const r = readBeats(beats(1), play(1, () => [0.04, 0.44, 0.77]), L, P)
    expect(offsetMs(r[0]!, 'bum')).toBeCloseTo(20)
    expect(offsetMs(r[0]!, 'brush')).toBeCloseTo(-30)
    expect(offsetMs(r[0]!, 'thumb')).toBeCloseTo(10)
  })

  it('takes an early bum just before the click as this beat’s', () => {
    const r = readBeats(beats(2), play(2, () => [-0.08, 0.5, 0.75]), L, P)
    expect(r[1]!.bum).toBeCloseTo(-0.08)
    expect(r[0]!.thumb).toBeCloseTo(0.75)
    expect(r[0]!.extra).toBe(0)
  })

  it('sorts a lone ditty stroke by where it fell', () => {
    expect(readBeats(beats(1), play(1, () => [0, 0.5]), L, P)[0]).toMatchObject({ brush: 0.5, thumb: null })
    const late = readBeats(beats(1), play(1, () => [0, 0.74]), L, P)[0]!
    expect(late.brush).toBeNull()
    expect(late.thumb).toBeCloseTo(0.74)
  })

  it('counts strays as extra and keeps the thumb nearest the a', () => {
    const r = readBeats(beats(1), play(1, () => [0, 0.02, 0.5, 0.6, 0.76]), L, P)[0]!
    expect(r.bum).toBeCloseTo(0)
    expect(r.brush).toBeCloseTo(0.5)
    expect(r.thumb).toBeCloseTo(0.76)
    expect(r.extra).toBe(2)
  })

  it('follows a tempo change from the booked clicks, falling back for the last beat', () => {
    const clicks = [
      { time: 10, beat: 0 },
      { time: 10.5, beat: 1 },
      { time: 10.9, beat: 0 },
    ]
    const r = readBeats(clicks, [], 0, 0.6)
    expect(r.map((b) => b.period)).toEqual([0.5, expect.closeTo(0.4), expect.closeTo(0.4)])
  })

  it('leaves silent beats empty and the strip starts at the first heard', () => {
    const r = readBeats(beats(4), play(4, (i) => (i < 2 ? [] : [0, 0.5, 0.75])), L, P)
    expect(r[0]).toMatchObject({ bum: null, brush: null, thumb: null })
    expect(fromFirstHeard(r)).toHaveLength(2)
    expect(fromFirstHeard(readBeats(beats(2), [], L, P))).toEqual([])
  })
})

describe('closedBeats', () => {
  it('keeps beats whose window (plus latency and lag) has passed', () => {
    const r = readBeats(beats(3), [], L, P)
    // Beat 2 (at 11.0) closes at 11.0 + 0.4375 + 0.06 + 0.08 = 11.5775.
    expect(closedBeats(r, 11.57, L)).toHaveLength(2)
    expect(closedBeats(r, 11.58, L)).toHaveLength(3)
  })
})

describe('splitOf', () => {
  it('measures 50:25:25 on an even bum-ditty', () => {
    const r = readBeats(beats(5), play(5, () => [0, 0.5, 0.75]), L, P)
    expect(splitOf(r)).toEqual({ long: 50, short1: 25, short2: 25, beats: 4 })
  })

  it('shows a rushed ditty as a short long note', () => {
    const r = readBeats(beats(5), play(5, () => [0, 0.36, 0.7]), L, P)
    expect(splitOf(r)).toMatchObject({ long: 36, short1: 34, short2: 30 })
  })

  it('needs the next bum, and sums to 100', () => {
    expect(splitOf(readBeats(beats(1), play(1, () => [0, 0.5, 0.75]), L, P))).toBeNull()
    const r = readBeats(beats(4), play(4, () => [0, 0.52, 0.77]), L, P)
    const s = splitOf(r)!
    expect(s.long + s.short1 + s.short2).toBe(100)
  })
})

describe('timingFlags', () => {
  it('raises nothing on an even bum-ditty', () => {
    const f = timingFlags(readBeats(beats(6), play(6, () => [0, 0.5, 0.75]), L, P))
    expect(f).toMatchObject({ rushingDitty: false, thumbLandsWithBrush: false, thumbWithBrush: 0, brushBeats: 6 })
    expect(f.brushAt).toBeCloseTo(0.5)
  })

  it('flags a brush landing nearer a triplet than the &', () => {
    const f = timingFlags(readBeats(beats(6), play(6, () => [0, 0.36, 0.68]), L, P))
    expect(f.rushingDitty).toBe(true)
    expect(f.brushAt).toBeCloseTo(0.36)
    // Measured from the bum, not the click: a late bum with a brush on the & is a rushed ditty too.
    expect(timingFlags(readBeats(beats(6), play(6, () => [0.1, 0.5, 0.75]), L, P)).rushingDitty).toBe(true)
    // Slightly early is not a triplet.
    expect(timingFlags(readBeats(beats(6), play(6, () => [0, 0.45, 0.75]), L, P)).rushingDitty).toBe(false)
  })

  it('flags the thumb landing with the brush when no separate thumb follows', () => {
    // The brush and thumb together are one onset: nothing at the a.
    const f = timingFlags(readBeats(beats(6), play(6, (i) => (i === 0 ? [0, 0.5, 0.75] : [0, 0.5])), L, P))
    expect(f).toMatchObject({ thumbLandsWithBrush: true, thumbWithBrush: 5, brushBeats: 6 })
    // A thumb barely after the brush counts as with it.
    expect(timingFlags(readBeats(beats(4), play(4, () => [0, 0.5, 0.56]), L, P)).thumbLandsWithBrush).toBe(true)
  })

  it('waits for a few beats before flagging', () => {
    const f = timingFlags(readBeats(beats(2), play(2, () => [0, 0.34]), L, P))
    expect(f.rushingDitty).toBe(false)
    expect(f.thumbLandsWithBrush).toBe(false)
  })
})

describe('numbers', () => {
  it('medians each stroke', () => {
    const r = readBeats(beats(3), play(3, (i) => [0.02 * i, 0.5, 0.75]), L, P)
    expect(medianOffsets(r).bum).toBeCloseTo(10)
    expect(medianOffsets(readBeats(beats(1), [], L, P))).toEqual({ bum: null, brush: null, thumb: null })
  })

  it('writes offsets with a real minus', () => {
    expect(msText(12.4)).toBe('+12 ms')
    expect(msText(-8)).toBe('−8 ms')
    expect(msText(0.2)).toBe('0 ms')
    expect(msWords(-8)).toBe('8 ms early')
    expect(msWords(3)).toBe('3 ms late')
    expect(msWords(0)).toBe('on time')
  })
})
