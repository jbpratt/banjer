// Records a take from the mic, lined up on the AudioContext clock with what it was played
// over: the loop from its top, or a bar of metronome count-in. Engine glue only; the
// arithmetic is in takes.ts. The mic is shared through app/mic.ts, so recording doesn't stop
// it under the dock's timing meter.
import type { AudioEngine, Looper, LoopRegion, MetronomeConfig } from '../../../audio/index.ts'
import { startMetronome, stopMetronome } from '../../audio.ts'
import { acquireMic, micErrorText } from '../../mic.ts'
import {
  MAX_TAKE_S,
  TAKE_MARGIN_S,
  assemble,
  chooseLatency,
  chunksEnd,
  createContextClock,
  dropBefore,
  loopTakeProblem,
  median,
  outputLatencyFrom,
  passFrames,
  takeStartFrame,
  wholePasses,
} from './takes.ts'
import type { Chunk, LatencyChoice } from './takes.ts'

export type RecordPhase = 'idle' | 'starting' | 'count-in' | 'recording'

export interface RecorderStatus {
  phase: RecordPhase
  /** Count-in: the beat being clicked (1-based). */
  beat: number | null
  /** Recording: seconds since the cue. */
  seconds: number
  /** Why the last start failed. */
  error: string | null
}

export interface CapturedTake {
  kind: 'loop' | 'free'
  /** Mono PCM: `pre` frames of margin, the take's `length` frames, then margin. */
  pcm: Float32Array<ArrayBuffer>
  pre: number
  length: number
  sampleRate: number
  region: LoopRegion | null
  speed: number
  semitones: number
  cents: number
  passes: number
  latency: LatencyChoice
}

/** Output latency seen on an earlier loop take this session, for free takes. */
let lastOutputLatency: number | null = null

const IDLE: RecorderStatus = { phase: 'idle', beat: null, seconds: 0, error: null }

export interface Recorder {
  status(): RecorderStatus
  subscribe(fn: () => void): () => void
  /** Restart the loop from A and record over it. Call from a gesture. */
  recordLoop(looper: Looper, measuredMs: number | null): Promise<void>
  /** Count in one bar on the metronome, then record. Call from a gesture. */
  recordFree(config: MetronomeConfig, measuredMs: number | null): Promise<void>
  /** Record from now: no loop, no count-in, nothing to line up. Call from a gesture. */
  recordNow(): Promise<void>
  /** Stop and return the take (null if nothing was recorded). */
  stop(): CapturedTake | null
  /** Stop without keeping anything. */
  cancel(): void
}

export function createRecorder(engine: AudioEngine, onAutoStop: (take: CapturedTake | null) => void): Recorder {
  const listeners = new Set<() => void>()
  let status = IDLE
  /** Everything to undo when this recording ends. */
  let cleanups: (() => void)[] = []
  let chunks: Chunk[] = []
  let rate = 48000
  let run: {
    kind: 'loop' | 'free'
    looper: Looper | null
    /** AudioContext seconds the cue was booked to sound (loop top or downbeat); null while counting in. */
    cue: number | null
    region: LoopRegion | null
    speed: number
    semitones: number
    cents: number
    measuredMs: number | null
    /** No cue sounded (recordNow): the take starts where recording did, with no latency shift. */
    cueless?: boolean
    latencies: number[]
    maxFrames: number
  } | null = null
  let gen = 0

  /** The take cap in frames, at the context's rate (the rate mic blocks arrive at). */
  const maxFrames = () => Math.round(MAX_TAKE_S * engine.timing().sampleRate)

  const set = (patch: Partial<RecorderStatus>) => {
    status = { ...status, ...patch }
    for (const fn of listeners) fn()
  }

  function teardown(): void {
    for (const c of cleanups.splice(0).reverse()) {
      try {
        c()
      } catch (e) {
        console.error(e)
      }
    }
  }

  function finish(keep: boolean): CapturedTake | null {
    gen++
    const r = run
    run = null
    const got = chunks
    chunks = []
    teardown()
    set({ ...IDLE })
    if (!keep || !r || r.cue === null) return null
    const outLat = r.kind === 'loop' ? median(r.latencies) : lastOutputLatency
    if (r.kind === 'loop' && outLat !== null) lastOutputLatency = outLat
    const latency: LatencyChoice = r.cueless ? { seconds: 0, kind: 'none' } : chooseLatency(r.measuredMs, outLat)
    const start = takeStartFrame(r.cue, latency.seconds, rate)
    const recorded = chunksEnd(got) - start
    if (recorded <= rate * 0.2) return null
    let length = Math.min(recorded, r.maxFrames)
    let passes = 1
    if (r.kind === 'loop' && r.region) {
      const pass = passFrames(r.region, r.speed, rate)
      passes = wholePasses(recorded, pass, r.maxFrames)
      length = passes * pass
    }
    const pre = Math.round(TAKE_MARGIN_S * rate)
    const pcm = assemble(got, start - pre, pre + length + pre)
    return { kind: r.kind, pcm, pre, length, sampleRate: rate, region: r.region, speed: r.speed, semitones: r.semitones, cents: r.cents, passes, latency }
  }

  /** Start the mic and collect its blocks; resolves once the clock has a few blocks. */
  async function openMic(myGen: number): Promise<ReturnType<typeof createContextClock> | null> {
    const res = await acquireMic(engine.mic)
    if (myGen !== gen) {
      if (res.ok) res.release()
      return null
    }
    if (!res.ok) {
      teardown()
      run = null
      if (res.error === 'aborted') set({ ...IDLE })
      else {
        set({ ...IDLE, error: micErrorText(res.error, res.message, 'Record') })
      }
      return null
    }
    cleanups.push(res.release)
    const clock = createContextClock()
    let ready: (() => void) | null = null
    const enough = new Promise<void>((resolve) => (ready = resolve))
    const off = engine.mic.subscribe((b) => {
      rate = b.sampleRate
      clock.observe(b.time + b.samples.length / b.sampleRate, performance.now() / 1000)
      if (clock.count() >= 6) ready?.()
      chunks.push({ startFrame: b.startFrame, samples: b.samples.slice() })
      const r = run
      if (!r) return
      if (r.cue === null) {
        // Counting in: keep only the last moment, the take hasn't begun.
        dropBefore(chunks, b.startFrame - Math.round(TAKE_MARGIN_S * 2 * b.sampleRate))
        return
      }
      const cueFrame = Math.round(r.cue * b.sampleRate)
      dropBefore(chunks, cueFrame - Math.round(TAKE_MARGIN_S * 2 * b.sampleRate))
      const seconds = Math.max(0, (b.startFrame - cueFrame) / b.sampleRate)
      if (Math.floor(seconds * 4) !== Math.floor(status.seconds * 4)) set({ seconds })
      // The cap, plus room for the latency and the after-margin.
      if (b.startFrame - cueFrame > r.maxFrames + 0.5 * b.sampleRate) onAutoStop(finish(true))
    })
    cleanups.push(off)
    const timeout = new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), 3000))
    if ((await Promise.race([enough, timeout])) === 'timeout' && myGen === gen) {
      finish(false)
      set({ error: 'The mic started but sends no audio. Check the input device.' })
      return null
    }
    return myGen === gen ? clock : null
  }

  return {
    status: () => status,
    subscribe(fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },

    async recordLoop(looper, measuredMs) {
      if (run) return
      const st = looper.state()
      const problem = loopTakeProblem(st.region, st.speed)
      if (problem) return set({ ...IDLE, error: problem })
      const myGen = ++gen
      void engine.unlock().catch(() => {})
      looper.stop()
      run = {
        kind: 'loop',
        looper,
        cue: null,
        region: { ...st.region },
        speed: st.speed,
        semitones: st.semitones,
        cents: st.cents,
        measuredMs,
        latencies: [],
        maxFrames: maxFrames(),
      }
      set({ ...IDLE, phase: 'starting' })
      const clock = await openMic(myGen)
      if (!clock || !run) return
      // Play only once the current settings are rendered: the take must match what plays.
      if (looper.state().rendering) {
        await new Promise<void>((resolve) => {
          const off = looper.subscribe(() => {
            if (!looper.state().rendering) {
              off()
              resolve()
            }
          })
          cleanups.push(off)
        })
        if (myGen !== gen || !run) return
      }
      const r = run
      // The looper books the loop's top on the context clock the mic blocks are stamped on.
      const cue = looper.play()
      cleanups.push(() => looper.stop())
      if (cue === null) {
        finish(false)
        set({ error: 'The loop wasn’t ready to play. Try again.' })
        return
      }
      r.cue = cue
      set({ phase: 'recording', seconds: 0 })
      // Sample the looper's own output-latency allowance during the first pass.
      let raf = 0
      const sample = () => {
        if (myGen !== gen || !r.region) return
        const pos = looper.position()
        const now = engine.timing().currentTime
        if (pos !== null && r.cue !== null) {
          const lat = outputLatencyFrom(r.cue, now, pos, r.region, r.speed)
          if (lat !== null) r.latencies.push(lat)
        }
        if (r.latencies.length < 30 && now - (r.cue ?? now) < 3) raf = requestAnimationFrame(sample)
      }
      raf = requestAnimationFrame(sample)
      cleanups.push(() => cancelAnimationFrame(raf))
    },

    async recordFree(config, measuredMs) {
      if (run) return
      const myGen = ++gen
      const started = !engine.metronome.isRunning()
      if (started) {
        startMetronome(config)
        cleanups.push(() => stopMetronome())
      }
      run = {
        kind: 'free',
        looper: null,
        cue: null,
        region: null,
        speed: 1,
        semitones: 0,
        cents: 0,
        measuredMs,
        latencies: [],
        maxFrames: maxFrames(),
      }
      set({ ...IDLE, phase: 'starting' })
      // Count in only once the mic hears: a slow permission prompt mustn't eat the bar.
      const clock = await openMic(myGen)
      if (!clock || !run) return
      if (!engine.metronome.isRunning()) {
        finish(false)
        return set({ error: 'The metronome stopped before the count-in.' })
      }
      let downbeats = 0
      const offSchedule = engine.metronome.onSchedule((click) => {
        const r = run
        if (!r || myGen !== gen) return
        if (click === null) {
          // The metronome stopped (or restarted) under us.
          if (r.cue === null) {
            finish(false)
            set({ error: 'The metronome stopped during the count-in.' })
          }
          return
        }
        if (r.cue !== null || click.beat !== 0 || click.sub !== 0) return
        downbeats++
        // The first downbeat starts the count-in bar; the next is the cue.
        if (downbeats === 2) r.cue = click.time
      })
      cleanups.push(offSchedule)
      const offTick = engine.metronome.onTick((tick) => {
        const r = run
        if (!r || !tick || tick.sub !== 0) return
        if (r.cue === null && downbeats >= 1) set({ phase: 'count-in', beat: tick.beat + 1 })
        else if (r.cue !== null && status.phase !== 'recording') set({ phase: 'recording', beat: null })
      })
      cleanups.push(offTick)
    },

    async recordNow() {
      if (run) return
      const myGen = ++gen
      run = {
        kind: 'free',
        looper: null,
        cue: null,
        region: null,
        speed: 1,
        semitones: 0,
        cents: 0,
        measuredMs: null,
        cueless: true,
        latencies: [],
        maxFrames: maxFrames(),
      }
      set({ ...IDLE, phase: 'starting' })
      const clock = await openMic(myGen)
      if (!clock || !run) return
      // The newest mic block's end: everything the mic hears from here is the take.
      const last = chunks.at(-1)
      run.cue = last ? (last.startFrame + last.samples.length) / rate : engine.timing().currentTime
      set({ phase: 'recording', seconds: 0 })
    },

    stop: () => finish(true),
    cancel: () => void finish(false),
  }
}
