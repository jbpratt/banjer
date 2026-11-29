// A minimal fake of the Web Audio graph for Node tests (test-only, like ear/testing.ts). It
// records what was scheduled; time is driven by hand. The older tests keep their own copies.
import { vi } from 'vitest'

export class FakeParam {
  events: { type: 'set' | 'target' | 'exp'; value: number; time: number; tau?: number }[] = []
  constructor(public value: number) {}
  setValueAtTime(value: number, time: number) {
    this.events.push({ type: 'set', value, time })
    return this
  }
  setTargetAtTime(value: number, time: number, tau: number) {
    this.events.push({ type: 'target', value, time, tau })
    return this
  }
  exponentialRampToValueAtTime(value: number, time: number) {
    this.events.push({ type: 'exp', value, time })
    return this
  }
  cancelScheduledValues(time: number) {
    this.events = this.events.filter((e) => e.time < time)
    return this
  }
}

export class FakeNode {
  out: FakeNode[] = []
  disconnected = false
  connect<T extends FakeNode>(node: T): T {
    this.out.push(node)
    return node
  }
  disconnect() {
    this.out = []
    this.disconnected = true
  }
}

export class FakeGain extends FakeNode {
  gain = new FakeParam(1)
}

/** A buffer that says what it is, so tests can tell pitches and variants apart. */
export interface FakeBuffer {
  length: number
  duration: number
  sampleRate: number
  key?: string
  /** Samples, for an offline mixdown. */
  data?: Float32Array
  copyToChannel(): void
}

export class FakeSource extends FakeNode {
  buffer: FakeBuffer | null = null
  playbackRate = new FakeParam(1)
  startAt = NaN
  stopAt = Infinity
  onended: (() => void) | null = null
  constructor(private ctx: FakeContext) {
    super()
  }
  start(time: number) {
    this.startAt = time
    this.ctx.started.push(this)
  }
  stop(time = this.ctx.currentTime) {
    this.stopAt = time
  }
  /** The gain node this source feeds. */
  get amp(): FakeGain {
    return this.out[0] as FakeGain
  }
}

export class FakeContext {
  static last: FakeContext | undefined
  currentTime = 0
  sampleRate = 48000
  state = 'running'
  baseLatency = 0.01
  outputLatency = 0.02
  destination = new FakeNode()
  started: FakeSource[] = []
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
  createBuffer(_channels: number, length: number, sampleRate: number): FakeBuffer {
    return { length, duration: length / sampleRate, sampleRate, copyToChannel() {} }
  }
}

/** Advance the audio clock and the timers together, in 5 ms steps. */
export async function advance(ctx: FakeContext, ms: number): Promise<void> {
  for (let t = 0; t < ms; t += 5) {
    ctx.currentTime += 0.005
    await vi.advanceTimersByTimeAsync(5)
  }
}
