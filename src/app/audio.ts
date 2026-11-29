import { useSyncExternalStore } from 'react'
import { createAudioEngine } from '../audio/index.ts'
import type { AudioEngine, AuditionOptions, MetronomeConfig } from '../audio/index.ts'
import type { Midi } from '../domain/types.ts'

let engine: AudioEngine | null = null

/** The one engine for the whole app, created on first use. */
export function getEngine(): AudioEngine {
  return (engine ??= createAudioEngine())
}

/** Play a strum (one or more scheduled audition calls, e.g. from `strumPlan`). */
export function playSteps(steps: readonly (AuditionOptions & { midis: readonly Midi[] })[]): void {
  const e = getEngine()
  for (const { midis, ...opts } of steps) if (midis.length > 0) e.audition(midis, opts)
}

/** Unlock audio on the first pointer or key gesture. Returns a remover for the listeners. */
export function installUnlock(): () => void {
  const remove = () => {
    window.removeEventListener('pointerdown', unlock, true)
    window.removeEventListener('keydown', unlock, true)
  }
  const unlock = () => {
    remove()
    void getEngine().unlock().catch(() => {})
  }
  window.addEventListener('pointerdown', unlock, true)
  window.addEventListener('keydown', unlock, true)
  // Removing must not unlock: StrictMode runs this cleanup at mount, with no gesture.
  return remove
}

/** Whether a key event belongs to a text field or other control that uses Escape itself. */
function inField(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  return target.isContentEditable || target.closest('input, textarea, select') !== null
}

/**
 * Escape silences every note still ringing or scheduled (not the metronome). It never
 * prevents the event, so the metronome panel's own Escape-to-close still works; inside a
 * field, Escape is left alone. Returns a remover.
 */
export function installEscapeStop(): () => void {
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || e.defaultPrevented || inField(e.target)) return
    engine?.stop()
  }
  window.addEventListener('keydown', onKey)
  return () => window.removeEventListener('keydown', onKey)
}

// ── Screen wake lock while the metronome or a tab plays ────────────────────

let wakeLock: WakeLockSentinel | null = null
let wantWakeLock = false
/** Who wants the screen on besides the metronome (a playing tab). */
const wakeHolders = new Set<string>()
/** A request in flight, so start → stop → start doesn't send a second one. */
let wakeLockPending = false

function requestWakeLock(): void {
  if (!wantWakeLock || wakeLock || wakeLockPending || typeof navigator === 'undefined' || !('wakeLock' in navigator)) return
  if (document.visibilityState !== 'visible') return
  wakeLockPending = true
  navigator.wakeLock
    .request('screen')
    .then((lock) => {
      wakeLockPending = false
      // Unwanted by now (stopped while pending), or one is already held: let this one go.
      if (!wantWakeLock || wakeLock) {
        void lock.release().catch(() => {})
        return
      }
      wakeLock = lock
      // The browser drops the lock when the page is hidden; visibilitychange asks again.
      lock.addEventListener('release', () => {
        if (wakeLock === lock) wakeLock = null
      })
    })
    .catch(() => {
      wakeLockPending = false
    })
}

function releaseWakeLock(): void {
  if (wakeHolders.size > 0) return
  wantWakeLock = false
  const lock = wakeLock
  wakeLock = null
  void lock?.release().catch(() => {})
}

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && (wakeHolders.size > 0 || engine?.metronome.isRunning())) requestWakeLock()
  })
}

/**
 * Keep the screen on while `holder` wants it (a tab playing on a music stand), alongside the
 * metronome's own hold. Released once no holder and no running metronome wants it.
 */
export function holdWakeLock(holder: string, on: boolean): void {
  if (on) {
    wakeHolders.add(holder)
    wantWakeLock = true
    requestWakeLock()
    return
  }
  if (!wakeHolders.delete(holder) || wakeHolders.size > 0) return
  if (!engine?.metronome.isRunning()) releaseWakeLock()
}

// ── Metronome ──────────────────────────────────────────────────────────────

const metronomeListeners = new Set<() => void>()

function subscribeMetronome(fn: () => void): () => void {
  metronomeListeners.add(fn)
  // Ticks catch a stop from anywhere (onTick(null)); start/stop below notify at once.
  const off = getEngine().metronome.onTick(() => fn())
  return () => {
    metronomeListeners.delete(fn)
    off()
  }
}

const getMetronomeRunning = () => getEngine().metronome.isRunning()

function notifyMetronome(): void {
  for (const fn of metronomeListeners) fn()
}

/** Live "is the metronome running". Re-renders only when that changes, not per click. */
export function useMetronomeRunning(): boolean {
  return useSyncExternalStore(subscribeMetronome, getMetronomeRunning, () => false)
}

// While a playing tab holds the click (its own beat grid, via the metronome's lease), the dock
// shows the tab's tempo instead of its own.
let tabClockBpm: number | null = null
const tabClockListeners = new Set<() => void>()

/** The tab player calls this with its tempo while it holds the click, and null when it lets go. */
export function setTabClock(bpm: number | null): void {
  const next = bpm === null ? null : Math.round(bpm)
  if (next === tabClockBpm) return
  tabClockBpm = next
  for (const fn of tabClockListeners) fn()
  // The lease changes metronome.isRunning() without the dock's own start/stop.
  notifyMetronome()
}

/** The tempo of the tab holding the click, or null. */
export function useTabClock(): number | null {
  return useSyncExternalStore(
    (fn) => {
      tabClockListeners.add(fn)
      return () => tabClockListeners.delete(fn)
    },
    () => tabClockBpm,
    () => null,
  )
}

/** Start the click from a gesture; unlocks audio too, without waiting for it. Keeps the screen on. */
export function startMetronome(config: MetronomeConfig): void {
  const e = getEngine()
  void e.unlock().catch(() => {})
  e.metronome.start(config)
  wantWakeLock = true
  requestWakeLock()
  notifyMetronome()
}

export function stopMetronome(): void {
  getEngine().metronome.stop()
  releaseWakeLock()
  notifyMetronome()
}

if (import.meta.hot) {
  // A new engine module means a new engine; silence the old one.
  import.meta.hot.dispose(() => {
    engine?.stop()
    engine?.metronome.stop()
    wakeHolders.clear()
    releaseWakeLock()
  })
}
