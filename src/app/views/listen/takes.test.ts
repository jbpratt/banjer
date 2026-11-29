import { describe, expect, it } from 'vitest'
import type { RecordingAnalysis } from '../../../audio/index.ts'
import { correctionCents, summarize, tuningText } from './match.ts'
import {
  DEFAULT_LATENCY_S,
  assemble,
  balanceLevels,
  chooseLatency,
  chunksEnd,
  createContextClock,
  dropBefore,
  fromInt16,
  loopTakeProblem,
  measuredLatencyMs,
  nextTakeNumber,
  outputLatencyFrom,
  parseTakeMeta,
  passFrames,
  passSeconds,
  sourceKeyRange,
  splitTakes,
  takeFileName,
  takeId,
  takeLabel,
  takeLoopKey,
  takeStartFrame,
  takeWindow,
  toInt16,
  wholePasses,
} from './takes.ts'
import type { Chunk, TakeMeta } from './takes.ts'

const SR = 48000

describe('take alignment', () => {
  it('the clock takes the tightest block offset', () => {
    const c = createContextClock()
    expect(Number.isNaN(c.at(1))).toBe(true)
    // True offset 100 s; blocks arrive 2–9 ms after the context rendered them.
    for (const [i, lag] of [0.009, 0.002, 0.005, 0.004].entries()) c.observe(100 + i * 0.01, i * 0.01 + lag)
    expect(c.at(5)).toBeCloseTo(105 - 0.002, 6)
    expect(c.count()).toBe(4)
  })

  it('derives the output latency from a position reading in the first pass', () => {
    const region = { start: 10, end: 14 }
    // Started at 50 s, at half speed; at 51.04 the heard spot is 10.5 (1 s of loop in).
    expect(outputLatencyFrom(50, 51.04, 10.5, region, 0.5)).toBeCloseTo(0.04, 9)
    expect(outputLatencyFrom(50, 50.01, 10, region, 0.5)).toBeNull() // not sounding yet
    expect(outputLatencyFrom(50, 58, 10.5, region, 0.5)).toBeNull() // wrapped
  })

  it('prefers a measured latency, then the estimate, then a default', () => {
    expect(measuredLatencyMs({ micLatencyMs: 62 })).toBe(62)
    expect(measuredLatencyMs({})).toBeNull()
    expect(measuredLatencyMs({ micLatencyMs: 'x' })).toBeNull()
    expect(measuredLatencyMs(null)).toBeNull()
    expect(chooseLatency(62, 0.02)).toEqual({ seconds: 0.062, kind: 'measured' })
    expect(chooseLatency(null, 0.02)).toEqual({ seconds: 0.03, kind: 'estimated' })
    expect(chooseLatency(null, null)).toEqual({ seconds: DEFAULT_LATENCY_S, kind: 'default' })
  })

  it('a pass is the rendered loop length; takes keep whole passes', () => {
    expect(passFrames({ start: 1, end: 3 }, 0.5, SR)).toBe(4 * SR)
    expect(passFrames({ start: 0.1, end: 0.35 }, 0.7, 44100)).toBe(Math.round((15435 - 4410) / 0.7))
    expect(wholePasses(2.4 * 1000, 1000, 1e9)).toBe(2)
    expect(wholePasses(2.6 * 1000, 1000, 1e9)).toBe(3)
    expect(wholePasses(100, 1000, 1e9)).toBe(1)
    expect(wholePasses(9000, 1000, 4500)).toBe(4)
  })

  it('cuts a take from mic chunks on the context clock, lined up with the cue', () => {
    // The loop top was booked at 10 s; latency 50 ms: the player's first note at the loop top
    // reaches the mic block stamped 10.05 s.
    const start = takeStartFrame(10, 0.05, SR)
    expect(start).toBe(482400)
    const chunks: Chunk[] = []
    for (let f = 9.9 * SR; f < 10.2 * SR; f += 512) {
      const s = new Float32Array(512)
      for (let i = 0; i < 512; i++) s[i] = f + i === start ? 1 : 0
      chunks.push({ startFrame: f, samples: s })
    }
    const take = assemble(chunks, start, 2000)
    expect(take[0]).toBe(1)
    expect(take.slice(1).every((v) => v === 0)).toBe(true)
    expect(chunksEnd(chunks)).toBe(chunks.at(-1)!.startFrame + 512)
    // Gaps and the far end are silence.
    expect(assemble([{ startFrame: 10, samples: new Float32Array([1, 1]) }], 9, 5)).toEqual(new Float32Array([0, 1, 1, 0, 0]))
  })

  it('drops count-in chunks wholly before the take', () => {
    const chunks: Chunk[] = [0, 512, 1024].map((f) => ({ startFrame: f, samples: new Float32Array(512) }))
    dropBefore(chunks, 600)
    expect(chunks.map((c) => c.startFrame)).toEqual([512, 1024])
  })

  it('the line-up nudge slides the window inside the stored margin', () => {
    const pcm = new Float32Array([0, 1, 2, 3, 4, 5, 6, 7])
    expect(takeWindow(pcm, 2, 3, 0, 1000)).toEqual(new Float32Array([2, 3, 4]))
    expect(takeWindow(pcm, 2, 3, 2, 1000)).toEqual(new Float32Array([4, 5, 6])) // more latency
    expect(takeWindow(pcm, 2, 3, -3, 1000)).toEqual(new Float32Array([0, 0, 1])) // past the start
    expect(takeWindow(pcm, 6, 3, 0, 1000)).toEqual(new Float32Array([6, 7, 0]))
  })

  it('16-bit storage round-trips within a step', () => {
    const x = new Float32Array([0, 0.5, -0.5, 1, -1, 1.5])
    const y = fromInt16(toInt16(x))
    x.forEach((v, i) => expect(Math.abs(y[i]! - Math.max(-1, Math.min(1, v)))).toBeLessThan(1 / 32000))
  })

  it('balance: both full in the middle, one side at the ends', () => {
    expect(balanceLevels(0.5)).toEqual({ source: 1, take: 1 })
    expect(balanceLevels(0)).toEqual({ source: 1, take: 0 })
    expect(balanceLevels(1)).toEqual({ source: 0, take: 1 })
    expect(balanceLevels(0.75)).toEqual({ source: 0.5, take: 1 })
  })
})

describe('take storage keys', () => {
  it('keys a take to its source and loop, free takes to the source', () => {
    const loop = takeLoopKey('url:https://x.org/a.mp3', { start: 12.5, end: 20 })
    expect(loop).toBe('url:https://x.org/a.mp3|12.50-20.00')
    expect(takeLoopKey('file:a.mp3:1234', null)).toBe('file:a.mp3:1234|free')
    expect(takeId(loop, 3)).toBe('url:https://x.org/a.mp3|12.50-20.00#3')
    // The same A–B to the centisecond is the same loop.
    expect(takeLoopKey('s', { start: 12.501, end: 19.999 })).toBe(loop.replace('url:https://x.org/a.mp3', 's'))
  })

  it('finds every loop of a source by key range, and no other source', () => {
    const [lo, hi] = sourceKeyRange('s')
    const inside = (k: string) => k >= lo && k <= hi
    expect(inside(takeLoopKey('s', { start: 1, end: 2 }))).toBe(true)
    expect(inside(takeLoopKey('s', null))).toBe(true)
    expect(inside(takeLoopKey('s2', null))).toBe(false)
    expect(inside(takeLoopKey('r', null))).toBe(false)
  })

  it('splits takes into this loop (and free) and other loops, in time order', () => {
    const meta = (loop: string, n: number, region: { start: number; end: number } | null) =>
      ({ id: takeId(loop, n), loop, n, kind: region ? 'loop' : 'free', region }) as TakeMeta
    const a = takeLoopKey('s', { start: 1, end: 2 })
    const b = takeLoopKey('s', { start: 5, end: 6 })
    const c = takeLoopKey('s', { start: 3, end: 4 })
    const free = takeLoopKey('s', null)
    const all = [meta(free, 1, null), meta(b, 1, { start: 5, end: 6 }), meta(a, 2, { start: 1, end: 2 }), meta(c, 1, { start: 3, end: 4 }), meta(a, 1, { start: 1, end: 2 })]
    const { here, elsewhere } = splitTakes(all, a, free)
    expect(here.map((t) => t.id)).toEqual([takeId(a, 1), takeId(a, 2), takeId(free, 1)])
    expect(elsewhere.map((t) => t.loop)).toEqual([c, b])
  })

  it('numbers takes from 1, reusing gaps', () => {
    expect(nextTakeNumber([])).toBe(1)
    expect(nextTakeNumber([1, 2])).toBe(3)
    expect(nextTakeNumber([1, 3])).toBe(2)
  })

  it('reads stored meta defensively, with no dates or stats', () => {
    const good = {
      id: 'k#1',
      loop: 'k',
      n: 1,
      sampleRate: SR,
      pre: 100,
      length: 1000,
      kind: 'loop',
      region: { start: 1, end: 2 },
      speed: 0.7,
      semitones: 0,
      cents: 0,
      passes: 2,
      latencyMs: 40,
      latencyKind: 'estimated',
      nudgeMs: 999,
    }
    const m = parseTakeMeta(good)!
    expect(m.nudgeMs).toBe(150)
    expect(m.kind).toBe('loop')
    expect(Object.keys(m).some((k) => /date|time|score|count/i.test(k))).toBe(false)
    expect(parseTakeMeta({ ...good, region: null })!.kind).toBe('free')
    // A just-recorded take has nothing to line up with, and keeps saying so.
    expect(parseTakeMeta({ ...good, region: null, latencyKind: 'none' })!.latencyKind).toBe('none')
    expect(parseTakeMeta({ ...good, latencyKind: 'bogus' })!.latencyKind).toBe('default')
    expect(parseTakeMeta({ ...good, id: 3 })).toBeNull()
    expect(parseTakeMeta('x')).toBeNull()
  })

  it('labels and file names', () => {
    expect(takeLabel({ n: 2, kind: 'loop', passes: 3, speed: 0.7, length: 1, sampleRate: 1 })).toBe('Take 2 · 3 passes at 70%')
    expect(takeLabel({ n: 1, kind: 'loop', passes: 1, speed: 1, length: 1, sampleRate: 1 })).toBe('Take 1 · 1 pass')
    expect(takeLabel({ n: 1, kind: 'free', passes: 1, speed: 1, length: 124, sampleRate: 10 })).toBe('Take 1 · free, 12.4 s')
    expect(takeFileName('Cluck_Old_Hen.mp3', 2)).toBe('Cluck_Old_Hen – take 2.wav')
    expect(takeFileName('a/b:c.wav', 1)).toBe('a b c – take 1.wav')
  })
})

describe('matcher wording', () => {
  const analysis = (tuningCents: number, confidence: number): RecordingAnalysis => ({
    tuningCents,
    tuningSpread: 1,
    chroma: [],
    candidates: [
      { tonic: 9, mode: 'mixolydian', score: 0.9 },
      { tonic: 2, mode: 'major', score: 0.88 },
    ],
    confidence,
    frames: 10,
    peaks: 100,
  })

  it('says how far off and which way, and the fix', () => {
    expect(tuningText(34.4)).toBe('+34¢ sharp')
    expect(tuningText(-12)).toBe('−12¢ flat')
    expect(tuningText(2.4)).toBe('In tune (A440)')
    expect(correctionCents(34.4)).toBe(-34)
  })

  it('names the key, links it, and finds a way to play in it', () => {
    const s = summarize(analysis(34, 0.6))
    expect(s.best?.name).toBe('A mixolydian')
    expect(s.best?.href).toBe('#/explore/keys/A/mixolydian')
    expect(s.runnerUp?.name).toBe('D major')
    expect(s.runnerUp?.href).toBe('#/explore/keys/D')
    expect(s.sureness).toBe('likely')
    expect(s.setupText).toMatch(/^Open G, capo 2/)
    expect(summarize(analysis(34, 0.1)).sureness).toBe('maybe')
  })
})

describe('loop take length', () => {
  it('measures a pass in playing time and blocks one longer than a take', () => {
    expect(passSeconds({ start: 0, end: 60 }, 0.5)).toBe(120)
    expect(loopTakeProblem({ start: 0, end: 60 }, 1)).toBeNull()
    expect(loopTakeProblem({ start: 0, end: 45 }, 0.5)).toBeNull()
    expect(loopTakeProblem({ start: 0, end: 60 }, 0.5)).toMatch(/120 s/)
  })
})
