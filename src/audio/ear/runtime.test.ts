// Looper and drone wiring against a minimal fake of the Web Audio graph (Node has no
// AudioContext). Time is driven by hand.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAudioEngine } from '../engine.ts'
import { createDrone, droneLoopLength, renderDrone } from './drone.ts'
import { createLooper, type LooperGraph } from './looper.ts'
import type { LoopRenderer } from './render.ts'
import { autocorrHz } from './testing.ts'

class FakeParam {
  events: { type: string; value: number; time: number }[] = []
  constructor(public value: number) {}
  setValueAtTime(value: number, time: number) {
    this.events.push({ type: 'set', value, time })
  }
  setTargetAtTime(value: number, time: number) {
    this.events.push({ type: 'target', value, time })
  }
  linearRampToValueAtTime(value: number, time: number) {
    this.events.push({ type: 'ramp', value, time })
  }
  cancelScheduledValues(time: number) {
    this.events = this.events.filter((e) => e.time < time)
  }
  /** The last value the schedule reaches. */
  get target(): number | undefined {
    return this.events[this.events.length - 1]?.value
  }
}

class FakeNode {
  out: FakeNode[] = []
  connect<T extends FakeNode>(node: T): T {
    this.out.push(node)
    return node
  }
  disconnect() {
    this.out = []
  }
}

class FakeGain extends FakeNode {
  gain = new FakeParam(1)
}

class FakeBuffer {
  data: Float32Array[]
  constructor(
    public numberOfChannels: number,
    public length: number,
    public sampleRate: number,
  ) {
    this.data = Array.from({ length: numberOfChannels }, () => new Float32Array(length))
  }
  get duration() {
    return this.length / this.sampleRate
  }
  copyToChannel(d: Float32Array, c: number) {
    this.data[c]!.set(d.subarray(0, this.length))
  }
  getChannelData(c: number) {
    return this.data[c]!
  }
}

class FakeSource extends FakeNode {
  buffer: FakeBuffer | null = null
  loop = false
  startAt = NaN
  offset = 0
  stopAt = Infinity
  onended: (() => void) | null = null
  constructor(private ctx: FakeContext) {
    super()
  }
  start(time: number, offset = 0) {
    this.startAt = time
    this.offset = offset
    this.ctx.started.push(this)
  }
  stop(time = this.ctx.currentTime) {
    this.stopAt = time
  }
  get amp(): FakeGain {
    return this.out[0] as FakeGain
  }
}

class FakeContext {
  static last: FakeContext | undefined
  currentTime = 0
  sampleRate = 8000
  state = 'running'
  baseLatency = 0
  outputLatency = 0
  destination = new FakeNode()
  started: FakeSource[] = []
  /** What decodeAudioData returns. */
  decoded: FakeBuffer | Error = new FakeBuffer(1, 8000, 8000)
  constructor() {
    FakeContext.last = this
  }
  resume() {
    return Promise.resolve()
  }
  createGain() {
    return new FakeGain()
  }
  createBufferSource() {
    return new FakeSource(this)
  }
  createDynamicsCompressor() {
    const c = new FakeNode() as FakeNode & Record<string, FakeParam>
    for (const k of ['threshold', 'knee', 'ratio', 'attack', 'release']) c[k] = new FakeParam(0)
    return c
  }
  createBuffer(channels: number, length: number, rate: number) {
    return new FakeBuffer(channels, length, rate)
  }
  decodeAudioData() {
    const d = this.decoded
    return d instanceof Error ? Promise.reject(d) : Promise.resolve(d)
  }
}

const RATE = 8000

function stereo(seconds: number): FakeBuffer {
  const b = new FakeBuffer(2, seconds * RATE, RATE)
  for (let i = 0; i < b.length; i++) {
    b.data[0]![i] = 0.4 * Math.sin((2 * Math.PI * 200 * i) / RATE)
    b.data[1]![i] = 0.2
  }
  return b
}

let ctx: FakeContext
const graph = (): LooperGraph => ({ ctx: ctx as unknown as AudioContext, destination: ctx.destination as unknown as AudioNode })
const flush = () => vi.advanceTimersByTimeAsync(0)
const sounding = () => ctx.started.filter((s) => s.stopAt === Infinity)

beforeEach(() => {
  vi.useFakeTimers()
  ctx = new FakeContext()
  vi.stubGlobal('AudioContext', FakeContext)
  vi.stubGlobal('requestIdleCallback', () => 0)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('looper', () => {
  async function loaded(seconds = 4, renderer?: LoopRenderer) {
    ctx.decoded = stereo(seconds)
    const looper = createLooper(graph, renderer ? { renderer } : {})
    const duration = await looper.load(new ArrayBuffer(8))
    return { looper, duration }
  }

  it('loads, downmixes to mono, and loops the whole file', async () => {
    const { looper, duration } = await loaded(4)
    expect(duration).toBe(4)
    const st = looper.state()
    expect(st).toMatchObject({ status: 'ready', duration: 4, region: { start: 0, end: 4 }, speed: 1, playing: false })
    expect(looper.state()).toBe(st)
    expect(looper.samples()![0]).toBeCloseTo(0.1, 6)
    expect(looper.sampleRate()).toBe(RATE)
  })

  it('reports a decode failure', async () => {
    ctx.decoded = new Error('bad file')
    const looper = createLooper(graph)
    await expect(looper.load(new ArrayBuffer(8))).rejects.toThrow('bad file')
    expect(looper.state()).toMatchObject({ status: 'error', error: 'bad file' })
  })

  it('plays the region as a sample-accurate loop and tracks the playhead', async () => {
    const { looper } = await loaded()
    looper.setRegion(1, 2)
    expect(looper.play()).toBeCloseTo(0.03, 6)
    const [src] = ctx.started
    expect(src!.loop).toBe(true)
    expect(src!.buffer!.length).toBe(RATE)
    expect(src!.startAt).toBeCloseTo(0.03, 6)
    ctx.currentTime = 0.53
    expect(looper.position()).toBeCloseTo(1.5, 6)
    ctx.currentTime = 1.28
    expect(looper.position()).toBeCloseTo(1.25, 6)
    looper.stop()
    expect(src!.stopAt).toBeLessThan(1.4)
    expect(looper.position()).toBeNull()
  })

  it('keeps playing while a new speed renders, then crossfades at the same spot', async () => {
    const { looper } = await loaded()
    looper.setRegion(1, 2)
    looper.play()
    const old = ctx.started[0]!
    ctx.currentTime = 0.53 // half way through the loop
    looper.setSpeed(0.5)
    expect(looper.state().rendering).toBe(true)
    expect(ctx.started.length).toBe(1)
    await flush()
    expect(looper.state()).toMatchObject({ rendering: false, speed: 0.5 })
    const next = ctx.started[1]!
    expect(next.buffer!.length).toBe(2 * RATE)
    expect(next.startAt).toBeCloseTo(0.56, 6)
    // 0.53 s into the old loop (+ lead) is source 1.53 s, which is 1.06 s into the new one.
    expect(next.offset).toBeCloseTo(1.06, 3)
    expect(next.amp.gain.target).toBe(1)
    expect(old.amp.gain.target).toBe(0)
    expect(old.stopAt).toBeCloseTo(0.56 + 0.03 + 0.01, 6)
    ctx.currentTime = 1.06
    expect(looper.position()).toBeCloseTo(1.53 + 0.25, 3)
  })

  it('waits for the loop end when the playhead is outside the new region', async () => {
    const { looper } = await loaded()
    looper.setRegion(1, 2)
    looper.play()
    ctx.currentTime = 0.53
    looper.setRegion(2.5, 3)
    await flush()
    const next = ctx.started[1]!
    expect(next.startAt).toBeCloseTo(1.03, 6)
    expect(next.offset).toBe(0)
    expect(ctx.started[0]!.stopAt).toBeCloseTo(1.03 + 0.04, 6)
    // A second change before then takes the same slot.
    looper.setRegion(2.5, 3.5)
    await flush()
    expect(next.stopAt).toBeCloseTo(0.53, 6)
    expect(ctx.started[2]!.startAt).toBeCloseTo(1.03, 6)
    expect(ctx.started[2]!.buffer!.length).toBe(RATE)
  })

  it('coalesces renders: only the latest settings render next', async () => {
    const calls: number[] = []
    let release!: () => void
    const renderer: LoopRenderer = {
      render: (_src, p) => {
        calls.push(p.speed)
        return new Promise((resolve) => {
          release = () => resolve(new Float32Array(Math.round(RATE / p.speed)))
        })
      },
    }
    const { looper } = await loaded(4, renderer)
    looper.setSpeed(0.9)
    looper.setSpeed(0.8)
    looper.setSpeed(0.7)
    expect(calls).toEqual([0.9])
    release()
    await flush()
    expect(calls).toEqual([0.9, 0.7])
    release()
    await flush()
    expect(looper.state().rendering).toBe(false)
  })

  it('falls back to rendering inline when the worker fails', async () => {
    const renderer: LoopRenderer = { render: () => Promise.reject(new Error('worker died')) }
    const { looper } = await loaded(2, renderer)
    looper.play()
    looper.setSemitones(2)
    await flush()
    expect(looper.state()).toMatchObject({ rendering: false, semitones: 2, error: null })
    expect(ctx.started.length).toBe(2)
  })

  it('clamps settings and regions', async () => {
    const { looper } = await loaded(4)
    looper.setSpeed(0.01)
    looper.setSemitones(40)
    looper.setCents(-500)
    looper.setRegion(3, 1)
    expect(looper.state()).toMatchObject({ speed: 0.25, semitones: 12, cents: -100, region: { start: 1, end: 3 } })
    looper.setRegion(3.99, 3.99)
    expect(looper.state().region.end - looper.state().region.start).toBeCloseTo(0.05, 9)
  })

  it('resamples loaded samples to the context rate', () => {
    const looper = createLooper(graph)
    expect(looper.loadSamples(new Float32Array(4000), 4000)).toBe(1)
    expect(looper.samples()!.length).toBe(8000)
  })

  it('reports the engine context timing', async () => {
    const engine = createAudioEngine({ renderer: null, loopRenderer: null })
    await engine.unlock()
    ctx = FakeContext.last!
    ctx.currentTime = 2.5
    ctx.outputLatency = 0.02
    ctx.baseLatency = 0.005
    expect(engine.timing()).toEqual({ currentTime: 2.5, outputLatency: 0.02, baseLatency: 0.005, sampleRate: 8000 })
  })

  it('survives engine.stop() and stops on dispose', async () => {
    const engine = createAudioEngine({ renderer: null, loopRenderer: null })
    const looper = engine.createLooper()
    await engine.unlock()
    ctx = FakeContext.last!
    ctx.decoded = stereo(2)
    await looper.load(new ArrayBuffer(8))
    looper.play()
    engine.stop()
    expect(sounding().length).toBe(1)
    looper.dispose()
    expect(sounding().length).toBe(0)
    expect(looper.state().status).toBe('empty')
  })
})

describe('drone render', () => {
  const SR = 16000

  it('loops without a seam', () => {
    const x = renderDrone([50, 57], SR)
    const n = x.length
    expect(n).toBe(droneLoopLength(SR))
    // Second difference across the seam vs. the largest anywhere inside.
    const d2 = (a: number, b: number, c: number) => Math.abs(x[a]! - 2 * x[b]! + x[c]!)
    let inner = 0
    for (let i = 1; i < n - 1; i++) inner = Math.max(inner, d2(i - 1, i, i + 1))
    const seam = Math.max(d2(n - 2, n - 1, 0), d2(n - 1, 0, 1))
    expect(seam).toBeLessThanOrEqual(inner)
    expect(Math.abs(x[0]! - x[n - 1]!)).toBeLessThan(0.05)
  })

  it('sustains without decaying, at pitch', () => {
    const x = renderDrone([57], SR)
    const rms = (a: number, b: number) => {
      let s = 0
      for (let i = a; i < b; i++) s += x[i]! ** 2
      return Math.sqrt(s / (b - a))
    }
    const q = x.length / 4
    const first = rms(0, q)
    const last = rms(3 * q, 4 * q)
    expect(last / first).toBeGreaterThan(0.7)
    expect(last / first).toBeLessThan(1.4)
    expect(Math.abs(1200 * Math.log2(autocorrHz(x, SR) / 220))).toBeLessThan(3)
    let peak = 0
    for (const v of x) peak = Math.max(peak, Math.abs(v))
    expect(peak).toBeCloseTo(0.6, 5)
  })

  it('is deterministic and order-free', () => {
    expect(renderDrone([57, 50, 57], SR)).toEqual(renderDrone([50, 57], SR))
    expect(renderDrone([], SR).every((v) => v === 0)).toBe(true)
  })
})

describe('drone runtime', () => {
  it('fades in, crossfades on a new pitch set, and fades out', () => {
    const drone = createDrone(graph)
    drone.start([50])
    expect(drone.isRunning()).toBe(true)
    const a = ctx.started[0]!
    expect(a.loop).toBe(true)
    expect(a.amp.gain.events[0]).toMatchObject({ type: 'set', value: 0 })
    expect(a.amp.gain.target).toBe(1)
    drone.setMidis([50])
    expect(ctx.started.length).toBe(1)
    ctx.currentTime = 1
    drone.setMidis([57, 50])
    expect(drone.midis()).toEqual([50, 57])
    const b = ctx.started[1]!
    expect(a.amp.gain.target).toBe(0)
    expect(a.stopAt).toBeCloseTo(1.45, 6)
    expect(b.amp.gain.target).toBe(1)
    drone.stop()
    expect(drone.isRunning()).toBe(false)
    expect(b.stopAt).toBeCloseTo(1.3, 6)
  })

  it('remembers pitches while stopped and stops on an empty list', () => {
    const drone = createDrone(graph)
    drone.setMidis([45])
    expect(ctx.started.length).toBe(0)
    expect(drone.midis()).toEqual([45])
    drone.start([45])
    drone.start([])
    expect(drone.isRunning()).toBe(false)
  })

  it('keeps going through engine.stop()', () => {
    const engine = createAudioEngine({ renderer: null })
    engine.drone.start([50])
    ctx = FakeContext.last!
    engine.stop()
    expect(engine.drone.isRunning()).toBe(true)
    expect(sounding().length).toBe(1)
  })
})
