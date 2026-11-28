// A sustained drone to play or sing against: a soft fiddle/shruti-like tone, a few harmonics
// with a slow shimmer. Rendered once per pitch set as a buffer that loops seamlessly: every
// partial and every shimmer LFO completes a whole number of cycles in the loop, so the last
// sample runs straight into the first. renderDrone is pure; createDrone wires it to Web Audio.
import type { Midi } from '../../domain/types.ts'
import { midiToHz } from '../../theory/index.ts'
import { mulberry32 } from '../dsp.ts'
import type { Drone } from '../types.ts'

/** By-ear knobs for the drone. Gains are linear; times in seconds unless the name ends in Ms. */
export const DRONE_TONE = {
  /** Loop length. Longer = finer pitch (partials snap to 1/loop Hz) and less audible repetition. */
  loopSeconds: 8,
  /** Harmonic levels, fundamental first: a gentle bowed-reed slope. */
  harmonics: [1, 0.55, 0.4, 0.26, 0.18, 0.12, 0.08, 0.05, 0.035, 0.025],
  /** Partials fade out toward this frequency, Hz, and stop there: keeps it soft, never buzzy. */
  maxHz: 5000,
  /** Slow tremolo per harmonic, each at its own rate and phase, so the colour drifts. */
  shimmer: { depth: 0.3, minHz: 0.12, maxHz: 0.45 },
  /** A detuned twin of the lowest partials: a slow beating chorus. */
  chorus: { hz: 0.25, level: 0.3, partials: 2 },
  /** Rendered peak. */
  peak: 0.6,
  /** Level of the drone bus into the master mix at setLevel(1). */
  gain: 0.7,
  fadeInMs: 300,
  fadeOutMs: 250,
  /** setMidis() crossfade. */
  crossfadeMs: 400,
}

/** Partial frequencies are snapped to whole cycles per loop; this is the loop length in samples. */
export function droneLoopLength(sampleRate: number): number {
  return Math.round(DRONE_TONE.loopSeconds * sampleRate)
}

/**
 * One seamless loop of the drone for these pitches (droneLoopLength samples). Pitches snap to
 * the nearest 1/loopSeconds Hz: within 2 cents above MIDI 36. Deterministic per pitch set.
 */
export function renderDrone(midis: readonly Midi[], sampleRate: number): Float32Array<ArrayBuffer> {
  const n = droneLoopLength(sampleRate)
  const out = new Float32Array(n)
  const pitches = [...new Set(midis)].sort((a, b) => a - b)
  if (pitches.length === 0) return out
  const { harmonics, maxHz, shimmer, chorus, peak } = DRONE_TONE
  // Every partial is a whole number of cycles per loop, so one table of a single cycle over
  // the loop serves them all exactly: partial at `bin` cycles reads index (bin · i) mod n.
  const sin = new Float32Array(n)
  for (let i = 0; i < n; i++) sin[i] = Math.sin((2 * Math.PI * i) / n)
  const binHz = sampleRate / n
  const nyquist = Math.min(maxHz, sampleRate * 0.45)
  const acc = new Float64Array(n)

  const partial = (bin: number, level: number, rand: () => number) => {
    if (bin <= 0 || level <= 0) return
    const lfo = Math.max(1, Math.round((shimmer.minHz + rand() * (shimmer.maxHz - shimmer.minHz)) / binHz))
    let p = Math.floor(rand() * n)
    let q = Math.floor(rand() * n)
    const d = shimmer.depth / 2
    for (let i = 0; i < n; i++) {
      acc[i]! += level * (1 - d + d * sin[q]!) * sin[p]!
      p += bin
      if (p >= n) p -= n
      q += lfo
      if (q >= n) q -= n
    }
  }

  for (const midi of pitches) {
    const rand = mulberry32(Math.imul(Math.round(midi * 100) + 7, 0x9e3779b1))
    const f0 = midiToHz(midi)
    const bin = Math.round(f0 / binHz)
    const twin = Math.max(1, Math.round(chorus.hz / binHz))
    harmonics.forEach((level, k) => {
      const hz = f0 * (k + 1)
      if (hz >= nyquist) return
      // A soft roll-off approaching maxHz rather than a cliff.
      const roll = Math.cos((Math.PI / 2) * (hz / nyquist)) ** 0.5
      partial(bin * (k + 1), level * roll, rand)
      if (k < chorus.partials) partial(bin * (k + 1) + twin, level * roll * chorus.level, rand)
    })
  }

  let max = 0
  for (let i = 0; i < n; i++) max = Math.max(max, Math.abs(acc[i]!))
  const g = max > 0 ? peak / max : 0
  for (let i = 0; i < n; i++) out[i] = acc[i]! * g
  return out
}

/** What the drone needs from the engine: its context and the node feeding the master mix. */
export interface DroneGraph {
  ctx: AudioContext
  destination: AudioNode
}

interface Voice {
  src: AudioBufferSourceNode
  amp: GainNode
}

function stopAt(src: AudioScheduledSourceNode, time: number): void {
  try {
    src.stop(time)
  } catch {
    // Already stopped.
  }
}

const keyOf = (midis: readonly Midi[]) => [...new Set(midis)].sort((a, b) => a - b).join(',')

/** Rendered loops kept for quick toggling between a few drones. */
const CACHE_SIZE = 6

/** The drone. `graph` is called lazily, on the first start(). */
export function createDrone(graph: () => DroneGraph): Drone {
  const cache = new Map<string, AudioBuffer>()
  let bus: GainNode | null = null
  let voice: Voice | null = null
  let midis: Midi[] = []
  let key = ''
  let level = 1

  function buffer(ctx: AudioContext): AudioBuffer {
    const k = `${ctx.sampleRate}:${key}`
    let b = cache.get(k)
    if (b) {
      cache.delete(k)
    } else {
      const data = renderDrone(midis, ctx.sampleRate)
      b = ctx.createBuffer(1, data.length, ctx.sampleRate)
      b.copyToChannel(data, 0)
    }
    cache.set(k, b)
    while (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!)
    return b
  }

  function ensureBus(g: DroneGraph): GainNode {
    if (bus) return bus
    bus = g.ctx.createGain()
    bus.gain.value = DRONE_TONE.gain * level
    bus.connect(g.destination)
    return bus
  }

  /** Start a voice for the current pitches, fading in over `fade` seconds. */
  function begin(g: DroneGraph, fade: number): Voice {
    const { ctx } = g
    const now = ctx.currentTime
    const src = ctx.createBufferSource()
    src.buffer = buffer(ctx)
    src.loop = true
    const amp = ctx.createGain()
    amp.gain.setValueAtTime(0, now)
    amp.gain.linearRampToValueAtTime(1, now + fade)
    src.connect(amp).connect(ensureBus(g))
    src.start(now)
    src.onended = () => amp.disconnect()
    return { src, amp }
  }

  function end(g: DroneGraph, v: Voice, fade: number): void {
    const now = g.ctx.currentTime
    v.amp.gain.cancelScheduledValues(now)
    v.amp.gain.setValueAtTime(v.amp.gain.value, now)
    v.amp.gain.linearRampToValueAtTime(0, now + fade)
    stopAt(v.src, now + fade + 0.05)
  }

  function set(next: readonly Midi[]): boolean {
    const k = keyOf(next)
    const changed = k !== key
    midis = [...new Set(next)].sort((a, b) => a - b)
    key = k
    return changed
  }

  const drone: Drone = {
    start(next) {
      if (next.length === 0) return drone.stop()
      const changed = set(next)
      const g = graph()
      if (g.ctx.state !== 'running') void g.ctx.resume().catch(() => {})
      if (voice && !changed) return
      if (voice) end(g, voice, DRONE_TONE.crossfadeMs / 1000)
      voice = begin(g, (voice ? DRONE_TONE.crossfadeMs : DRONE_TONE.fadeInMs) / 1000)
    },

    setMidis(next) {
      if (!voice) {
        set(next)
        return
      }
      drone.start(next)
    },

    stop() {
      const v = voice
      voice = null
      if (v) end(graph(), v, DRONE_TONE.fadeOutMs / 1000)
    },

    isRunning() {
      return voice !== null
    },

    midis() {
      return midis
    },

    setLevel(l) {
      if (!Number.isFinite(l)) return
      level = Math.min(1, Math.max(0, l))
      if (bus) {
        const { ctx } = graph()
        bus.gain.setTargetAtTime(DRONE_TONE.gain * level, ctx.currentTime, 0.02)
      }
    },
  }
  return drone
}
