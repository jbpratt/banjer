/**
 * The app's one mic owner. Views share the engine's mic through leases: `acquireMic` starts
 * (or joins) it, each lease's `release` lets go, and the mic stops when the last holder does,
 * so leaving one view never cuts another off (the dock's timing meter keeps listening while
 * you leave Tune). Also: plain-language failures, a level meter, pitch subscriptions, the
 * latency the timing meter corrects by, and a gate that keeps the mic from hearing the app.
 * The pure helpers and the share are tested; the hooks wrap `getEngine().mic`.
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { Mic, MicError, MicSettings, PitchEvent, PitchTrackOptions } from '../audio/index.ts'
import { getEngine } from './audio.ts'
import type { Settings } from './settings.ts'

// ── Pure helpers ───────────────────────────────────────────────────────────────────────

/** What a failed start means and what to do about it, for a learner. */
export interface MicHelp {
  title: string
  fix: string
}

/**
 * `retry` names the control that starts the mic where the message shows ("Record"); without
 * it the fix just says "try again".
 */
export function micErrorHelp(error: MicError, message = '', retry?: string): MicHelp {
  const again = retry ? `press ${retry} again` : 'try again'
  switch (error) {
    case 'denied':
      return {
        title: 'Mic access is blocked',
        fix: `Allow the microphone for this site (the lock or camera icon in the address bar, or the browser’s site settings), then ${again}.`,
      }
    case 'insecure':
      return {
        title: 'The browser hides the mic on this address',
        fix: 'Open Banjer over https:// (or on localhost). Plain http:// pages can’t use the microphone.',
      }
    case 'no-device':
      return {
        title: 'No microphone found',
        fix: `Plug in or turn on a mic (or a headset), check it is enabled in your system’s sound settings, then ${again}.`,
      }
    case 'busy':
      return {
        title: 'The mic is in use or blocked by the system',
        fix: `Close other apps or tabs using it (calls, recorders), check the system’s privacy settings allow this browser, then ${again}.`,
      }
    case 'unsupported':
      return {
        title: 'This browser can’t listen',
        fix: 'Try a current Chrome, Edge, Firefox or Safari.',
      }
    case 'aborted':
      return { title: 'Stopped before the mic opened', fix: retry ? `Press ${retry} to try again.` : 'Start the mic again to try.' }
    case 'failed':
      return { title: 'Couldn’t open the mic', fix: message ? `The browser said: ${message}` : 'Try again, or reload the page.' }
  }
}

/** One line for a failed start: the help's title and fix. */
export function micErrorText(error: MicError, message = '', retry?: string): string {
  const h = micErrorHelp(error, message, retry)
  return `${h.title}. ${h.fix}`
}

/** The latency to correct onsets by, seconds, and whether it was measured. */
export function micLatency(s: Pick<Settings, 'micLatencyMs' | 'micLatencySource'>): { seconds: number; ms: number; measured: boolean } {
  const ms = s.micLatencyMs ?? 40
  return { seconds: ms / 1000, ms: Math.round(ms), measured: s.micLatencyMs !== null && s.micLatencySource === 'measured' }
}

/** A warning when the browser is processing the mic, or null when the input is raw. */
export function rawInputWarning(settings: MicSettings | null): string | null {
  if (!settings || settings.raw) return null
  const on = [
    settings.echoCancellation && 'echo cancellation',
    settings.noiseSuppression && 'noise suppression',
    settings.autoGainControl && 'auto gain',
  ].filter(Boolean)
  const what = on.length > 0 ? on.join(', ') : 'some processing'
  return `The browser is applying ${what} to the mic, which can swallow sustained notes and blur readings. If readings drop out, try another browser or turn it off in the system’s mic settings.`
}

/** The level meter's floor, dBFS. */
export const LEVEL_FLOOR_DB = -70
/**
 * The meter's "quiet" mark, a rough guide only: the pitch tracker gates on the room's own noise
 * floor (a note 12 dB above it), not a fixed level.
 */
export const LEVEL_GATE_DB = -62

/** RMS level of a block in dBFS, floored at LEVEL_FLOOR_DB. */
export function blockDb(samples: ArrayLike<number>): number {
  let sum = 0
  for (let i = 0; i < samples.length; i++) sum += samples[i]! * samples[i]!
  const rms = Math.sqrt(sum / Math.max(1, samples.length))
  return rms > 0 ? Math.max(LEVEL_FLOOR_DB, 20 * Math.log10(rms)) : LEVEL_FLOOR_DB
}

/** dBFS → 0–1 for a meter, linear in dB from the floor to 0 dBFS. */
export function levelFraction(db: number): number {
  return Math.min(1, Math.max(0, (db - LEVEL_FLOOR_DB) / -LEVEL_FLOOR_DB))
}

/**
 * Keeps the mic deaf while the app sounds. `hold(ms, now)` closes it until `now + ms` (holds
 * only extend); `isOpen(now)` says whether readings may count. Times are performance.now()
 * ms, judged when a reading arrives (60–80 ms after the sound), so a tail of the app's own
 * note heard just before the gate opens still arrives inside it.
 */
export interface PlaybackGate {
  hold(ms: number, now: number): void
  isOpen(now: number): boolean
  /** When the gate opens, ms; 0 when it never closed. */
  until(): number
}

export function createPlaybackGate(): PlaybackGate {
  let until = 0
  return {
    hold(ms, now) {
      until = Math.max(until, now + ms)
    },
    isOpen: (now) => now >= until,
    until: () => until,
  }
}

// ── Sharing ────────────────────────────────────────────────────────────────────────────

/** A hold on the mic. `release` is idempotent, and a no-op once the mic has stopped anyway. */
export type MicLease =
  | { ok: true; settings: MicSettings; release: () => void }
  | { ok: false; error: MicError; message: string }

export type MicPort = Pick<Mic, 'start' | 'stop' | 'onStateChange'>

export interface MicShare {
  /** Start (or join) the mic from a gesture. Release a successful lease when done. */
  acquire(): Promise<MicLease>
  /** Leases held or being opened. */
  holders(): number
}

/**
 * Ref-counted access to one mic. Leases still opening count, so a holder letting go can't
 * stop the mic under a start in flight. The mic stopping for any reason (the device going
 * away) lapses every lease.
 */
export function createMicShare(mic: MicPort): MicShare {
  let held = new Set<symbol>()
  mic.onStateChange((running) => {
    if (!running) held = new Set()
  })
  return {
    async acquire() {
      const id = Symbol('mic lease')
      held.add(id)
      const r = await mic.start()
      if (!r.ok) {
        held.delete(id)
        return r
      }
      // Lapsed while opening (a stop, then someone reopened it): join the new holders.
      held.add(id)
      return {
        ok: true,
        settings: r.settings,
        release: () => {
          if (held.delete(id) && held.size === 0) mic.stop()
        },
      }
    },
    holders: () => held.size,
  }
}

const shares = new WeakMap<MicPort, MicShare>()

/** Start (or join) the shared mic, the engine's by default. Call from a gesture. */
export function acquireMic(mic: MicPort = getEngine().mic): Promise<MicLease> {
  let share = shares.get(mic)
  if (!share) shares.set(mic, (share = createMicShare(mic)))
  return share.acquire()
}

/**
 * The headphone fallback for calibration: output + base latency plus ~10 ms for input, in ms,
 * read from the engine's own context (call it from a gesture). 40 ms when the browser reports
 * nothing.
 */
export async function estimateLatencyMs(): Promise<number> {
  try {
    const engine = getEngine()
    await engine.unlock()
    let t = engine.timing()
    // outputLatency is only filled in once the context has run a moment.
    if (t.outputLatency === 0) {
      await new Promise((r) => setTimeout(r, 50))
      t = engine.timing()
    }
    const out = t.outputLatency + t.baseLatency
    return out > 0 ? Math.round(out * 1000 + 10) : 40
  } catch {
    return 40
  }
}

// ── Hooks ──────────────────────────────────────────────────────────────────────────────

export type MicStatus = 'idle' | 'starting' | 'running' | 'error'

export interface MicState {
  status: MicStatus
  /** The last successful start's settings (kept while running). */
  settings: MicSettings | null
  /** Set when status is 'error'. */
  error: MicError | null
  message: string
}

export interface MicControl extends MicState {
  /** Ask for the mic. Call from a click (a user gesture). */
  start: () => Promise<void>
  stop: () => void
}

const IDLE: MicState = { status: 'idle', settings: null, error: null, message: '' }

function subscribeRunning(fn: () => void): () => void {
  return getEngine().mic.onStateChange(fn)
}
const getRunning = () => getEngine().mic.isRunning()

/**
 * The mic for one view, as a lease on the shared mic: released when the view stops or
 * unmounts, and shown as stopped when the mic stops anywhere else (the device going away).
 * Another holder keeping the mic open doesn't make this view "running".
 */
export function useMic(): MicControl {
  const running = useSyncExternalStore(subscribeRunning, getRunning, () => false)
  const [state, setState] = useState<MicState>(IDLE)
  const lease = useRef<(() => void) | null>(null)
  const attempt = useRef(0)

  const start = useCallback(async () => {
    if (lease.current) return
    const id = ++attempt.current
    setState((s) => ({ ...s, status: 'starting', error: null, message: '' }))
    const r = await acquireMic()
    if (id !== attempt.current) {
      // Stopped or unmounted while opening.
      if (r.ok) r.release()
      return
    }
    if (r.ok) {
      lease.current = r.release
      setState({ status: 'running', settings: r.settings, error: null, message: '' })
    } else if (r.error === 'aborted') setState(IDLE)
    else setState({ status: 'error', settings: null, error: r.error, message: r.message })
  }, [])

  const release = useCallback(() => {
    attempt.current++
    lease.current?.()
    lease.current = null
  }, [])

  const stop = useCallback(() => {
    release()
    setState(IDLE)
  }, [release])

  useEffect(() => release, [release])

  // The mic stopping anywhere lapses the lease.
  useEffect(() => {
    if (!running && state.status === 'running') {
      lease.current = null
      setState(IDLE)
    }
  }, [running, state.status])

  const status: MicStatus = state.status === 'running' && !running ? 'idle' : state.status
  return { ...state, status, start, stop }
}

/** Live mic level in dBFS, updated once per animation frame while `active`. */
export function useMicLevel(active: boolean): number {
  const [db, setDb] = useState(LEVEL_FLOOR_DB)
  useEffect(() => {
    if (!active) {
      setDb(LEVEL_FLOOR_DB)
      return
    }
    let peak = LEVEL_FLOOR_DB
    let frame = 0
    const off = getEngine().mic.subscribe((b) => {
      peak = Math.max(peak, blockDb(b.samples))
    })
    const tick = () => {
      setDb(peak)
      peak = LEVEL_FLOOR_DB
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => {
      off()
      cancelAnimationFrame(frame)
    }
  }, [active])
  return db
}

/**
 * Pitch events (and nulls when a note stops) while `active`. `fn` may change every render;
 * the subscription only restarts when the tracking options do.
 */
export function useMicPitch(active: boolean, opts: PitchTrackOptions | undefined, fn: (pitch: PitchEvent | null) => void): void {
  const ref = useRef(fn)
  useEffect(() => {
    ref.current = fn
  })
  const key = JSON.stringify(opts ?? {})
  useEffect(() => {
    if (!active) return
    const o = JSON.parse(key) as PitchTrackOptions
    return getEngine().mic.onPitch((p) => ref.current(p), o)
  }, [active, key])
}
