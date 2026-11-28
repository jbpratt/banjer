// The slow-down looper: a region of a recording, re-rendered (renderLoop, in a worker) at a
// new speed and pitch whenever they change, and played as a looping AudioBufferSourceNode so
// every wrap is sample-accurate on the audio clock. Renders are coalesced: at most one runs,
// and when it lands the latest settings render next. Until then the old render plays.
import type { Looper, LooperState, LoopRegion } from '../types.ts'
import { EAR_LIMITS, CONTEXT_S, normalizeParams, pitchRatio, renderLoop, type ProcessParams } from './process.ts'
import type { LoopRenderer } from './render.ts'
import { inlineRenderer } from './render.ts'
import { resample } from './resample.ts'

/** Swaps and starts are booked this far ahead, seconds, so the first samples aren't late. */
const LEAD = 0.03
/** Crossfade between an old render and a new one, seconds. */
const SWAP_S = 0.03
/** stop() fade, seconds. */
const STOP_S = 0.03

/** What the looper needs from the engine: its context and the node feeding the master mix. */
export interface LooperGraph {
  ctx: AudioContext
  destination: AudioNode
}

export interface LooperOptions {
  /** Off-thread renderer; falls back to inline if it fails. Default inline. */
  renderer?: LoopRenderer
}

/** A finished render and the settings it was made with. */
interface Loop {
  buffer: AudioBuffer
  region: LoopRegion
  speed: number
  /** Seconds per pass. */
  seconds: number
}

interface Voice {
  src: AudioBufferSourceNode
  amp: GainNode
  loop: Loop
  /** Context time it starts. */
  at: number
  /** Seconds into the loop it starts from. */
  offset: number
  /** Fading out; already has its stop booked. */
  ending: boolean
}

function stopAt(src: AudioScheduledSourceNode, time: number): void {
  try {
    src.stop(time)
  } catch {
    // Already stopped.
  }
}

const isIdentity = (p: ProcessParams) => p.speed === 1 && pitchRatio(p.semitones, p.cents) === 1

/** Source seconds a voice is playing at context time t (t ≥ its start). */
function sourceAt(v: Voice, t: number): number {
  const { loop } = v
  const into = (((t - v.at + v.offset) % loop.seconds) + loop.seconds) % loop.seconds
  return loop.region.start + Math.min(into * loop.speed, loop.region.end - loop.region.start)
}

export function createLooper(graph: () => LooperGraph, opts: LooperOptions = {}): Looper {
  const listeners = new Set<() => void>()
  let renderer = opts.renderer ?? inlineRenderer
  let source: Float32Array | null = null
  let rate = 0
  let region: LoopRegion = { start: 0, end: 0 }
  let params: ProcessParams = { speed: 1, semitones: 0, cents: 0 }
  let status: LooperState['status'] = 'empty'
  let error: string | null = null
  let playing = false
  let disposed = false
  /** Bumped on every load; renders from an older source are dropped. */
  let generation = 0
  let current: Loop | null = null
  let voices: Voice[] = []
  let busy = false
  let dirty = false
  let bus: GainNode | null = null
  let level = 1
  let snapshot: LooperState | null = null

  function state(): LooperState {
    snapshot ??= {
      status,
      error,
      rendering: busy || dirty,
      playing,
      duration: source ? source.length / rate : 0,
      region: { ...region },
      ...params,
    }
    return snapshot
  }

  function emit(): void {
    snapshot = null
    for (const fn of listeners) {
      try {
        fn()
      } catch (e) {
        console.error(e)
      }
    }
  }

  function ensureBus(g: LooperGraph): GainNode {
    if (bus) return bus
    bus = g.ctx.createGain()
    bus.gain.value = level
    bus.connect(g.destination)
    return bus
  }

  /** Cut the region plus whatever context exists around it. A copy: it may be transferred. */
  function cut(): { samples: Float32Array<ArrayBuffer>; pre: number; post: number } {
    const src = source!
    const a = Math.round(region.start * rate)
    const b = Math.min(src.length, Math.max(a + 1, Math.round(region.end * rate)))
    const ctxLen = Math.round(CONTEXT_S * rate)
    const from = Math.max(0, a - ctxLen)
    const to = Math.min(src.length, b + ctxLen)
    return { samples: src.slice(from, to), pre: a - from, post: to - b }
  }

  function toLoop(g: LooperGraph, data: Float32Array<ArrayBuffer>, r: LoopRegion, speed: number): Loop {
    const buffer = g.ctx.createBuffer(1, Math.max(1, data.length), rate)
    buffer.copyToChannel(data, 0)
    return { buffer, region: r, speed, seconds: buffer.length / rate }
  }

  /** Render the latest settings if they changed and nothing is rendering. */
  function kick(): void {
    if (!dirty || busy || !source || disposed) return
    dirty = false
    const g = graph()
    const gen = generation
    const r = { ...region }
    const p = { ...params }
    const cutAt = cut()
    const job = { ...cutAt, sampleRate: rate }
    if (isIdentity(p)) {
      // Just a copy and a seam: no need for a round trip.
      land(g, toLoop(g, renderLoop(job, p), r, p.speed))
      return
    }
    busy = true
    const using = renderer
    using.render(job, p).then(
      (data) => {
        busy = false
        if (gen === generation && !disposed) land(g, toLoop(g, data, r, p.speed))
        else kick()
        emit()
      },
      (e: unknown) => {
        busy = false
        if (using !== inlineRenderer) {
          // The worker is gone: render here from now on.
          renderer = inlineRenderer
          if (gen === generation) dirty = true
        } else if (gen === generation) {
          error = String(e)
          console.error(e)
        }
        kick()
        emit()
      },
    )
  }

  function land(g: LooperGraph, loop: Loop): void {
    current = loop
    if (playing) swap(g, loop)
    kick()
    emit()
  }

  function voice(g: LooperGraph, loop: Loop, at: number, offset: number): Voice {
    const { ctx } = g
    const src = ctx.createBufferSource()
    src.buffer = loop.buffer
    src.loop = true
    const amp = ctx.createGain()
    src.connect(amp).connect(ensureBus(g))
    src.start(at, offset)
    const v: Voice = { src, amp, loop, at, offset, ending: false }
    src.onended = () => {
      amp.disconnect()
      voices = voices.filter((x) => x !== v)
    }
    voices.push(v)
    return v
  }

  /**
   * Fade `v` out over `seconds` from `at`, holding its level until then. A voice already
   * fading keeps its fade unless `force` (stop() must not wait for a booked swap).
   */
  function fadeOut(g: LooperGraph, v: Voice, at: number, seconds: number, force = false): void {
    if (v.ending && !force) return
    v.ending = true
    const now = g.ctx.currentTime
    const p = v.amp.gain
    p.cancelScheduledValues(now)
    p.setValueAtTime(p.value, now)
    p.setValueAtTime(p.value, at)
    p.linearRampToValueAtTime(0, at + seconds)
    stopAt(v.src, at + seconds + 0.01)
  }

  /** Bring a new render in: at the same place in the tune if it's inside, else at the loop's end. */
  function swap(g: LooperGraph, loop: Loop): void {
    const now = g.ctx.currentTime
    const t = now + LEAD
    // A voice booked for later (a swap waiting on a loop end) is replaced, keeping its slot.
    const queued = voices.filter((v) => v.at > t)
    for (const v of queued) {
      stopAt(v.src, now)
      voices = voices.filter((x) => x !== v)
    }
    const live = voices[voices.length - 1]
    if (!live) {
      voice(g, loop, t, 0)
      return
    }
    let at = t
    let pos = sourceAt(live, t)
    const slot = queued[0]
    if (slot) {
      at = slot.at
      pos = slot.loop.region.start + slot.offset * slot.loop.speed
    }
    let offset: number
    if (pos >= loop.region.start && pos < loop.region.end) {
      offset = Math.min(loop.seconds - 1e-6, (pos - loop.region.start) / loop.speed)
    } else {
      // Outside the new region: finish this pass, then start the new loop from its top.
      if (!slot) {
        const into = (((t - live.at + live.offset) % live.loop.seconds) + live.loop.seconds) % live.loop.seconds
        at = t + (live.loop.seconds - into)
      }
      offset = 0
    }
    const next = voice(g, loop, at, offset)
    next.amp.gain.setValueAtTime(0, at)
    next.amp.gain.linearRampToValueAtTime(1, at + SWAP_S)
    for (const v of voices) if (v !== next) fadeOut(g, v, at, SWAP_S)
  }

  function silence(g: LooperGraph): void {
    const now = g.ctx.currentTime
    for (const v of voices) fadeOut(g, v, now, STOP_S, true)
    voices = []
  }

  function clampRegion(start: number, end: number): LoopRegion {
    const dur = source ? source.length / rate : 0
    const { min, max } = EAR_LIMITS.region
    let s = Number.isFinite(start) ? Math.min(Math.max(0, start), dur) : 0
    let e = Number.isFinite(end) ? Math.min(Math.max(0, end), dur) : dur
    if (e < s) [s, e] = [e, s]
    if (e - s > max) e = s + max
    if (e - s < min) {
      e = Math.min(dur, s + min)
      s = Math.max(0, e - min)
    }
    return { start: s, end: e }
  }

  function changed(): void {
    dirty = true
    kick()
    emit()
  }

  function adopt(samples: Float32Array, sampleRate: number): number {
    generation++
    if (playing) silence(graph())
    playing = false
    current = null
    source = samples
    rate = sampleRate
    status = 'ready'
    error = null
    region = clampRegion(0, Infinity)
    changed()
    return samples.length / rate
  }

  function setParam(next: Partial<ProcessParams>): void {
    const p = normalizeParams({ ...params, ...next })
    if (p.speed === params.speed && p.semitones === params.semitones && p.cents === params.cents) return
    params = p
    if (source) changed()
    else emit()
  }

  return {
    async load(data) {
      const g = graph()
      const gen = ++generation
      if (playing) silence(g)
      playing = false
      status = 'loading'
      error = null
      emit()
      let decoded: AudioBuffer
      try {
        decoded = await g.ctx.decodeAudioData(data)
      } catch (e) {
        if (gen === generation) {
          status = 'error'
          error = e instanceof Error ? e.message : String(e)
          emit()
        }
        throw e
      }
      if (gen !== generation || disposed) return decoded.duration
      // Downmix in place of keeping the decoded channels: one mono copy at most.
      let mono: Float32Array
      if (decoded.numberOfChannels === 1) mono = decoded.getChannelData(0)
      else {
        mono = new Float32Array(decoded.length)
        const k = 1 / decoded.numberOfChannels
        for (let c = 0; c < decoded.numberOfChannels; c++) {
          const ch = decoded.getChannelData(c)
          for (let i = 0; i < mono.length; i++) mono[i]! += ch[i]! * k
        }
      }
      return adopt(mono, decoded.sampleRate)
    },

    loadSamples(samples, sampleRate) {
      const ctxRate = graph().ctx.sampleRate
      const mono = sampleRate === ctxRate ? samples : resample(samples, ctxRate / sampleRate)
      return adopt(mono, ctxRate)
    },

    setRegion(start, end) {
      if (!source) return
      const r = clampRegion(start, end)
      if (r.start === region.start && r.end === region.end) return
      region = r
      changed()
    },

    setSpeed(speed) {
      setParam({ speed })
    },

    setSemitones(semitones) {
      setParam({ semitones })
    },

    setCents(cents) {
      setParam({ cents })
    },

    play() {
      if (!source || disposed) return null
      const g = graph()
      if (g.ctx.state !== 'running') void g.ctx.resume().catch(() => {})
      if (playing) silence(g)
      playing = true
      const at = current ? voice(g, current, g.ctx.currentTime + LEAD, 0).at : null
      emit()
      return at
    },

    stop() {
      if (!playing) return
      playing = false
      silence(graph())
      emit()
    },

    position() {
      if (!playing || voices.length === 0) return null
      const { ctx } = graph()
      const t = ctx.currentTime - (ctx.outputLatency || ctx.baseLatency || 0)
      let v: Voice | undefined
      for (const x of voices) if (x.at <= t && (!v || x.at >= v.at)) v = x
      return v ? sourceAt(v, t) : region.start
    },

    state,

    subscribe(fn) {
      listeners.add(fn)
      return () => {
        listeners.delete(fn)
      }
    },

    samples() {
      return source
    },

    sampleRate() {
      return rate
    },

    setLevel(l) {
      if (!Number.isFinite(l)) return
      level = Math.min(1, Math.max(0, l))
      if (bus) bus.gain.setTargetAtTime(level, graph().ctx.currentTime, 0.02)
    },

    dispose() {
      if (disposed) return
      if (playing || voices.length) silence(graph())
      playing = false
      disposed = true
      generation++
      source = null
      current = null
      status = 'empty'
      bus?.disconnect()
      bus = null
      emit()
      listeners.clear()
    },
  }
}
