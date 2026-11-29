// The engine's side of tab playback: the variant-keyed pluck cache, its non-blocking reads, the
// Escape contract and the click lease, through the public API and the shared fakes.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Midi } from '../domain/types.ts'
import { buildTimeline, type TabTimeline } from '../theory/timeline.ts'
import { createAudioEngine } from './engine.ts'
import { advance, FakeContext } from './fakeAudio.ts'
import type { PluckRenderer } from './render.ts'
import type { Variant } from './tone.ts'

function fakeRenderer() {
  const calls: { midi: Midi; variant: Variant; priority: number; resolve: () => void }[] = []
  const renderer: PluckRenderer = {
    start() {},
    render(midi, variant, sampleRate, priority = 0) {
      return new Promise((resolve) => {
        calls.push({ midi, variant, priority, resolve: () => resolve({ samples: new Float32Array(4800), sampleRate }) })
      })
    },
  }
  const finish = async (pick: (c: (typeof calls)[number]) => boolean = () => true) => {
    for (const c of calls) if (pick(c)) c.resolve()
    await vi.advanceTimersByTimeAsync(0)
  }
  return { renderer, calls, finish }
}

/** One bar: G3, a hammer to A3, a pull back, the drone. */
const TL: TabTimeline = buildTimeline({
  title: 't',
  setup: { tuning: 'open-g', capo: 0 },
  timeSignature: { beats: 4, unit: 4 },
  tempo: 120,
  measures: [
    {
      number: 1,
      length: 192,
      events: [
        { tick: 0, duration: 48, notes: [{ string: 3, fret: 0 }] },
        { tick: 48, duration: 48, notes: [{ string: 3, fret: 2, technique: 'hammer' }] },
        { tick: 96, duration: 48, notes: [{ string: 3, fret: 0, technique: 'pull' }] },
        { tick: 144, duration: 48, notes: [{ string: 5, fret: 0 }] },
      ],
    },
  ],
  warnings: [],
})

let buffersMade = 0

beforeEach(() => {
  vi.useFakeTimers()
  buffersMade = 0
  vi.stubGlobal(
    'AudioContext',
    class extends FakeContext {
      override createBuffer(channels: number, length: number, sampleRate: number) {
        buffersMade++
        return super.createBuffer(channels, length, sampleRate)
      }
    },
  )
  vi.stubGlobal('requestIdleCallback', () => 0)
  vi.stubGlobal(
    'AudioBuffer',
    class {
      length: number
      duration: number
      constructor(o: { length: number; sampleRate: number }) {
        buffersMade++
        this.length = o.length
        this.duration = o.length / o.sampleRate
      }
      copyToChannel() {}
    },
  )
})

afterEach(() => {
  FakeContext.last = undefined
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('engine: pluck cache by variant', () => {
  it('renders bright and legato of one pitch as separate entries', async () => {
    const { renderer, calls, finish } = fakeRenderer()
    const engine = createAudioEngine({ renderer })
    engine.createTabPlayer().load(TL)
    const soon = calls.filter((c) => c.priority === 1).map((c) => `${c.variant}:${c.midi}`)
    expect(soon.sort()).toEqual(['bright:55', 'bright:67', 'legato:57', 'round:55'])
    // Finishing the hammer's legato 57 doesn't give auditions a 57: they want bright.
    await finish((c) => c.variant === 'legato' && c.midi === 57)
    engine.audition([57])
    expect(calls.some((c) => c.variant === 'bright' && c.midi === 57 && c.priority === 0)).toBe(true)
    expect(FakeContext.last!.started).toHaveLength(0)
    await finish((c) => c.variant === 'bright' && c.midi === 57)
    expect(FakeContext.last!.started).toHaveLength(1)
  })

  it('makes a tab wait for its first renders, never rendering them on the main thread', async () => {
    const { renderer, finish } = fakeRenderer()
    const engine = createAudioEngine({ renderer })
    const player = engine.createTabPlayer()
    player.load(TL)
    player.setCountIn(0)
    player.play()
    expect(player.state().phase).toBe('waiting')
    const ctx = FakeContext.last!
    await advance(ctx, 200)
    expect(buffersMade).toBe(0)
    expect(ctx.started).toHaveLength(0)
    await finish()
    expect(player.state().phase).toBe('playing')
    expect(ctx.started[0]!.startAt).toBeCloseTo(ctx.currentTime + 0.05, 9)
  })

  it('starts anyway after the wait times out, skipping what still isn’t there', async () => {
    const { renderer } = fakeRenderer()
    const engine = createAudioEngine({ renderer })
    const player = engine.createTabPlayer()
    player.load(TL)
    player.setCountIn(0)
    player.play()
    const ctx = FakeContext.last!
    await advance(ctx, 1100)
    expect(player.state().phase).toBe('playing')
    await advance(ctx, 500)
    expect(buffersMade).toBe(0)
    expect(ctx.started).toHaveLength(0)
  })

  it('renders inline before the run when there are no workers at all', async () => {
    const engine = createAudioEngine({ renderer: null })
    const player = engine.createTabPlayer()
    player.load(TL)
    player.setCountIn(0)
    player.play()
    await vi.advanceTimersByTimeAsync(0)
    expect(player.state().phase).toBe('playing')
    expect(FakeContext.last!.started.length).toBeGreaterThan(0)
  })
})

describe('engine: tab player alongside the rest', () => {
  it('keeps playing through engine.stop() (Escape)', async () => {
    const engine = createAudioEngine({ renderer: null })
    const player = engine.createTabPlayer()
    player.load(TL)
    player.setCountIn(0)
    player.play()
    await vi.advanceTimersByTimeAsync(0)
    const ctx = FakeContext.last!
    await advance(ctx, 300)
    const tab = [...ctx.started]
    engine.audition([62])
    engine.stop()
    expect(tab.length).toBeGreaterThan(0)
    expect(tab.every((s) => s.stopAt === Infinity || s.stopAt > ctx.currentTime + 0.1)).toBe(true)
    expect(player.state().phase).toBe('playing')
  })

  it('borrows the metronome for its click, which the dock can take back', async () => {
    const engine = createAudioEngine({ renderer: null })
    const player = engine.createTabPlayer()
    const ticks: unknown[] = []
    engine.metronome.onTick((t) => ticks.push(t))
    player.load(TL)
    player.setCountIn(1)
    player.play()
    await vi.advanceTimersByTimeAsync(0)
    expect(player.state().phase).toBe('count-in')
    expect(engine.metronome.isRunning()).toBe(true)
    const ctx = FakeContext.last!
    await advance(ctx, 2300) // the count-in has sounded; the click is off, so it's given back
    expect(ticks.filter((t) => t !== null)).toHaveLength(4)
    expect(engine.metronome.isRunning()).toBe(false)
    player.setClick({ on: true, subdivision: 1, accent: true })
    expect(engine.metronome.isRunning()).toBe(true)
    engine.metronome.stop()
    expect(player.state().click.on).toBe(false)
    expect(engine.metronome.isRunning()).toBe(false)
    expect(player.state().phase).toBe('playing')
  })
})
