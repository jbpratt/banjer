// The mic runtime: getUserMedia → MediaStreamAudioSourceNode → capture worklet on the engine's
// own AudioContext, so every block is stamped on the clock the metronome books clicks on.
// Analysis runs in a worker (analyzer.ts), inline if workers are missing or die. This file is
// thin glue over browser APIs and isn't unit-tested; the analysis it drives is.
import captureUrl from './capture.worklet.ts?worker&url'
import type { Midi } from '../../domain/types.ts'
import type {
  ChordEvent,
  ChordWaitOptions,
  MeasureLatencyOptions,
  Metronome,
  Mic,
  MicBlock,
  MicError,
  MicSettings,
  MicStartOptions,
  MicStartResult,
  OnsetEvent,
  OnsetOptions,
  PitchEvent,
  PitchTrackOptions,
} from '../types.ts'
import { createAnalyzer, type AnalysisReply, type AnalysisRequest, type AnalysisResult, type AnalysisSpec } from './analyzer.ts'
import type { CaptureMessage } from './capture.worklet.ts'
import { estimateLatency, type LatencyEstimate } from './latency.ts'

const PROCESSOR = 'banjer-capture'

/** navigator.audioSession (Safari 16.4+); not in the DOM lib yet. */
interface AudioSession {
  type: string
}

function audioSession(): AudioSession | null {
  const nav = typeof navigator === 'undefined' ? null : (navigator as Navigator & { audioSession?: AudioSession })
  return nav?.audioSession ?? null
}

/** The analysis host: a worker, or the same analyzer inline. Results arrive via `onResults`. */
interface Host {
  send(msg: AnalysisRequest, transfer?: Transferable[]): void
  close(): void
}

function inlineHost(onResults: (r: AnalysisResult[]) => void): Host {
  const a = createAnalyzer()
  return {
    send(msg) {
      if (msg.type === 'add') a.add(msg.id, msg.spec)
      else if (msg.type === 'remove') a.remove(msg.id)
      else {
        const r = a.push(msg.samples, msg.startFrame, msg.sampleRate)
        if (r.length > 0) onResults(r)
      }
    },
    close() {},
  }
}

function workerHost(onResults: (r: AnalysisResult[]) => void, onDead: () => void): Host | null {
  if (typeof Worker !== 'function') return null
  try {
    const w = new Worker(new URL('./analysis.worker.ts', import.meta.url), { type: 'module' })
    w.onmessage = (e: MessageEvent<AnalysisReply>) => {
      if (e.data.type === 'results') onResults(e.data.results)
      else console.error(`analysis worker: ${e.data.error}`)
    }
    w.onerror = () => onDead()
    w.onmessageerror = () => onDead()
    return {
      send: (msg, transfer = []) => w.postMessage(msg, transfer),
      close: () => w.terminate(),
    }
  } catch {
    return null
  }
}

function errorOf(e: unknown): { error: MicError; message: string } {
  const name = e instanceof DOMException || e instanceof Error ? e.name : ''
  const message = e instanceof Error || e instanceof DOMException ? e.message : String(e)
  switch (name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return { error: 'denied', message }
    case 'NotFoundError':
    case 'OverconstrainedError':
      return { error: 'no-device', message }
    case 'NotReadableError':
    case 'AbortError':
      return { error: 'busy', message }
    default:
      return { error: 'failed', message }
  }
}

interface Session {
  ctx: AudioContext
  stream: MediaStream
  source: MediaStreamAudioSourceNode
  node: AudioWorkletNode
}

/** `context` is called lazily on the first start(); `metronome` must share that context. */
export function createMic(context: () => AudioContext, metronome: Metronome): Mic {
  const blockListeners = new Set<(b: MicBlock) => void>()
  const stateListeners = new Set<(running: boolean) => void>()
  /** Live analysis subscriptions: their spec (to re-add on a new host) and result handler. */
  const subs = new Map<number, { spec: AnalysisSpec; handle: (r: AnalysisResult, sampleRate: number) => void }>()
  /** Settles pending one-shot waits with null when the mic stops. */
  const cancels = new Set<() => void>()
  const loaded = new WeakMap<AudioContext, Promise<void>>()
  let nextId = 1
  let session: Session | null = null
  let starting: Promise<MicStartResult> | null = null
  /** Bumped by stop(), so a start() still awaiting the browser knows it was cancelled. */
  let generation = 0
  let savedSessionType: string | null = null
  let sampleRate = 48000
  let host: Host | null = null

  function notify<T>(fns: Iterable<(v: T) => void>, v: T): void {
    for (const fn of fns) {
      try {
        fn(v)
      } catch (e) {
        console.error(e)
      }
    }
  }

  function onResults(results: AnalysisResult[]): void {
    for (const r of results) subs.get(r.id)?.handle(r, sampleRate)
  }

  function ensureHost(): Host {
    if (host) return host
    const h =
      workerHost(onResults, () => {
        // The worker died: carry on inline with the same subscriptions.
        if (host !== h) return
        h?.close()
        host = inlineHost(onResults)
        for (const [id, { spec }] of subs) host.send({ type: 'add', id, spec })
      }) ?? inlineHost(onResults)
    host = h
    for (const [id, { spec }] of subs) h.send({ type: 'add', id, spec })
    return h
  }

  function analyse(spec: AnalysisSpec, handle: (r: AnalysisResult, sampleRate: number) => void): () => void {
    const id = nextId++
    subs.set(id, { spec, handle })
    ensureHost().send({ type: 'add', id, spec })
    return () => {
      if (!subs.delete(id)) return
      host?.send({ type: 'remove', id })
    }
  }

  function onBlock(msg: CaptureMessage, rate: number): void {
    const block: MicBlock = { samples: msg.samples, sampleRate: rate, startFrame: msg.frame, time: msg.frame / rate }
    if (subs.size > 0) {
      // The worker gets its own copy; subscribers keep the original.
      const copy = msg.samples.slice()
      ensureHost().send({ type: 'block', samples: copy, startFrame: msg.frame, sampleRate: rate }, [copy.buffer])
    }
    notify(blockListeners, block)
  }

  function restoreAudioSession(): void {
    const s = audioSession()
    if (s && savedSessionType !== null) {
      try {
        s.type = savedSessionType
      } catch {
        // Not settable: leave it.
      }
    }
    savedSessionType = null
  }

  function teardown(s: Session): void {
    try {
      s.node.port.postMessage('stop')
    } catch {
      // Already closed.
    }
    s.node.port.onmessage = null
    s.source.disconnect()
    s.node.disconnect()
    for (const t of s.stream.getTracks()) t.stop()
  }

  function stop(): void {
    generation++
    starting = null
    const s = session
    session = null
    if (s) teardown(s)
    restoreAudioSession()
    for (const cancel of [...cancels]) cancel()
    if (s) notify(stateListeners, false)
  }

  async function open(opts: MicStartOptions): Promise<MicStartResult> {
    const gen = generation
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      const insecure = typeof window !== 'undefined' && window.isSecureContext === false
      return insecure
        ? { ok: false, error: 'insecure', message: 'The mic needs a secure (https) page.' }
        : { ok: false, error: 'unsupported', message: 'This browser has no getUserMedia.' }
    }
    // Resume inside the gesture, before the first await.
    const ctx = context()
    const resumed = ctx.state === 'running' ? Promise.resolve() : ctx.resume().catch(() => {})
    if (!ctx.audioWorklet || typeof AudioWorkletNode !== 'function') {
      return { ok: false, error: 'unsupported', message: 'This browser has no AudioWorklet.' }
    }
    const audio = audioSession()
    if (audio && savedSessionType === null) {
      try {
        savedSessionType = audio.type
        audio.type = 'play-and-record'
      } catch {
        savedSessionType = null
      }
    }

    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          ...(opts.deviceId ? { deviceId: { exact: opts.deviceId } } : {}),
        },
      })
    } catch (e) {
      if (gen === generation) restoreAudioSession()
      return { ok: false, ...errorOf(e) }
    }
    const abort = (): MicStartResult => {
      for (const t of stream.getTracks()) t.stop()
      return { ok: false, error: 'aborted', message: 'stop() was called during start().' }
    }
    if (gen !== generation) return abort()

    try {
      let ready = loaded.get(ctx)
      if (!ready) {
        ready = ctx.audioWorklet.addModule(captureUrl)
        loaded.set(ctx, ready)
        ready.catch(() => loaded.delete(ctx))
      }
      await Promise.all([ready, resumed])
    } catch (e) {
      for (const t of stream.getTracks()) t.stop()
      if (gen === generation) restoreAudioSession()
      return { ok: false, error: 'failed', message: `capture worklet: ${errorOf(e).message}` }
    }
    if (gen !== generation) return abort()

    const track = stream.getAudioTracks()[0]
    if (!track) {
      for (const t of stream.getTracks()) t.stop()
      restoreAudioSession()
      return { ok: false, error: 'no-device', message: 'The stream has no audio track.' }
    }
    sampleRate = ctx.sampleRate
    const source = ctx.createMediaStreamSource(stream)
    const node = new AudioWorkletNode(ctx, PROCESSOR, {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
      // Let Web Audio downmix to mono.
      channelCount: 1,
      channelCountMode: 'explicit',
      channelInterpretation: 'speakers',
    })
    node.port.onmessage = (e: MessageEvent<CaptureMessage>) => onBlock(e.data, ctx.sampleRate)
    source.connect(node)
    // The node writes silence; connecting it keeps the graph pulling it on every browser.
    node.connect(ctx.destination)
    track.addEventListener('ended', () => {
      if (session?.stream === stream) stop()
    })
    session = { ctx, stream, source, node }

    const s = track.getSettings()
    // Newer specs allow modes ("all", "remote-only") for echoCancellation: any of them is on.
    const ec = s.echoCancellation === undefined ? undefined : s.echoCancellation !== false
    const settings: MicSettings = {
      sampleRate: ctx.sampleRate,
      deviceId: s.deviceId,
      label: track.label,
      echoCancellation: ec,
      noiseSuppression: s.noiseSuppression,
      autoGainControl: s.autoGainControl,
      raw: ec !== true && s.noiseSuppression !== true && s.autoGainControl !== true,
    }
    notify(stateListeners, true)
    return { ok: true, settings }
  }

  /** Resolve with the first non-undefined value from `run`, or null on timeout or stop(). */
  function oneShot<T>(timeoutMs: number, run: (done: (v: T | null) => void) => () => void): Promise<T | null> {
    return new Promise((resolve) => {
      let cleanup: (() => void) | null = null
      let settled = false
      const done = (v: T | null) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        cancels.delete(cancel)
        cleanup?.()
        resolve(v)
      }
      const cancel = () => done(null)
      const timer = setTimeout(cancel, timeoutMs)
      cancels.add(cancel)
      cleanup = run(done)
      if (settled) cleanup()
    })
  }

  let lastSettings: MicSettings | null = null

  return {
    start(opts = {}) {
      if (session && lastSettings) return Promise.resolve({ ok: true, settings: lastSettings })
      if (starting) return starting
      const p = open(opts).then((r) => {
        if (starting === p) starting = null
        if (r.ok) lastSettings = r.settings
        return r
      })
      starting = p
      return p
    },

    stop,

    isRunning() {
      return session !== null
    },

    onStateChange(fn) {
      stateListeners.add(fn)
      return () => {
        stateListeners.delete(fn)
      }
    },

    subscribe(fn) {
      blockListeners.add(fn)
      return () => {
        blockListeners.delete(fn)
      }
    },

    onPitch(fn: (p: PitchEvent | null) => void, opts?: PitchTrackOptions) {
      return analyse({ kind: 'pitch', opts }, (r, rate) => {
        if (r.kind !== 'pitch') return
        fn(r.reading ? { ...r.reading, time: r.reading.frame / rate } : null)
      })
    },

    onOnset(fn: (o: OnsetEvent) => void, opts?: OnsetOptions) {
      return analyse({ kind: 'onset', opts }, (r, rate) => {
        if (r.kind !== 'onset') return
        fn({ frame: r.onset.frame, time: r.onset.frame / rate, strength: r.onset.strength })
      })
    },

    checkChord(expected: readonly Midi[], drone?: Midi, opts: ChordWaitOptions = {}) {
      if (!session) return Promise.resolve(null)
      const { timeoutMs = 8000, ...catchOpts } = opts
      return oneShot<ChordEvent>(timeoutMs, (done) =>
        analyse({ kind: 'chord', expected: [...expected], drone, opts: catchOpts }, (r, rate) => {
          if (r.kind === 'chord') done({ ...r.chord, time: r.chord.frame / rate })
        }),
      )
    },

    measureLatency(opts: MeasureLatencyOptions = {}) {
      if (!session || !metronome.isRunning()) return Promise.resolve(null)
      const want = opts.clicks ?? 8
      const booked: number[] = []
      const heard: number[] = []
      /** A click's echo can't arrive later than this after it's booked. */
      const MAX = 0.5
      return oneShot<LatencyEstimate>(opts.timeoutMs ?? 12000, (done) => {
        let micTime = 0
        const offBlocks = (() => {
          const fn = (b: MicBlock) => {
            micTime = b.time + b.samples.length / b.sampleRate
            const settled = booked.filter((t) => t + MAX < micTime)
            if (settled.length >= want) done(estimateLatency(settled, heard, { maxLatency: MAX }))
          }
          blockListeners.add(fn)
          return () => blockListeners.delete(fn)
        })()
        // Full band: here we want to hear the clicks.
        const offOnsets = analyse({ kind: 'onset' }, (r, rate) => {
          if (r.kind === 'onset') heard.push(r.onset.frame / rate)
        })
        const offClicks = metronome.onSchedule((c) => {
          if (c) booked.push(c.time)
          else {
            // Stopped: estimate from what's settled.
            const settled = booked.filter((t) => t + MAX < micTime)
            done(estimateLatency(settled, heard, { maxLatency: MAX }))
          }
        })
        return () => {
          offBlocks()
          offOnsets()
          offClicks()
        }
      })
    },
  }
}
