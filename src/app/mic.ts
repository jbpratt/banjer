/**
 * Shared mic plumbing for views that listen: start/stop with typed failures, plain-language
 * fixes, a level meter, pitch subscriptions, and a gate that keeps the mic from hearing the
 * app's own sound. The pure helpers at the top are tested; the hooks wrap `getEngine().mic`.
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { MicError, MicSettings, PitchEvent, PitchTrackOptions } from '../audio/index.ts'
import { getEngine } from './audio.ts'

// ── Pure helpers ───────────────────────────────────────────────────────────────────────

/** What a failed start means and what to do about it, for a learner. */
export interface MicHelp {
  title: string
  fix: string
}

export function micErrorHelp(error: MicError, message = ''): MicHelp {
  switch (error) {
    case 'denied':
      return {
        title: 'Mic access is blocked',
        fix: 'Allow the microphone for this site (the lock or camera icon in the address bar, or the browser’s site settings), then press Start listening again.',
      }
    case 'insecure':
      return {
        title: 'The browser hides the mic on this address',
        fix: 'Open Banjer over https:// (or on localhost). Plain http:// pages can’t use the microphone.',
      }
    case 'no-device':
      return {
        title: 'No microphone found',
        fix: 'Plug in or turn on a mic (or a headset), check it is enabled in your system’s sound settings, then try again.',
      }
    case 'busy':
      return {
        title: 'The mic is in use or blocked by the system',
        fix: 'Close other apps or tabs using it (calls, recorders), check the system’s privacy settings allow this browser, then try again.',
      }
    case 'unsupported':
      return {
        title: 'This browser can’t listen',
        fix: 'Try a current Chrome, Edge, Firefox or Safari.',
      }
    case 'aborted':
      return { title: 'Stopped before the mic opened', fix: 'Press Start listening to try again.' }
    case 'failed':
      return { title: 'Couldn’t open the mic', fix: message ? `The browser said: ${message}` : 'Try again, or reload the page.' }
  }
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
/** Below this the pitch tracker ignores the input (its `minDb` default). */
export const LEVEL_GATE_DB = -55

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
 * The mic for one view. Stops the mic when the view unmounts (leaving the route), and
 * follows stops from anywhere else (the device going away).
 */
export function useMic(): MicControl {
  const running = useSyncExternalStore(subscribeRunning, getRunning, () => false)
  const [state, setState] = useState<MicState>(IDLE)

  const start = useCallback(async () => {
    setState((s) => ({ ...s, status: 'starting', error: null, message: '' }))
    const r = await getEngine().mic.start()
    if (r.ok) setState({ status: 'running', settings: r.settings, error: null, message: '' })
    else if (r.error === 'aborted') setState(IDLE)
    else setState({ status: 'error', settings: null, error: r.error, message: r.message })
  }, [])

  const stop = useCallback(() => {
    getEngine().mic.stop()
    setState(IDLE)
  }, [])

  useEffect(() => () => getEngine().mic.stop(), [])

  // Running is the engine's truth: a device unplugged mid-session reads as stopped.
  const status: MicStatus = running ? 'running' : state.status === 'running' ? 'idle' : state.status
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
