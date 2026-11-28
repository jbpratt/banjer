/**
 * The drone in the metronome dock: off, the tonic, or tonic and 5th, on a note you pick (or
 * the last Explore chord root or key). Like the click it lives in the shell, so it keeps
 * sounding across routes. Only the level is saved; the note is picked per session.
 */
import { useSyncExternalStore } from 'react'
import type { Midi } from '../domain/types.ts'
import { isSpelledNote, pcOf, pitchClass } from '../theory/index.ts'
import type { SpelledNote } from '../theory/index.ts'
import { getEngine } from './audio.ts'
import { exploreHash, scalesState } from './exploreMemory.ts'
import { parseRoute } from './routes.ts'
import { readStorage, writeStorage } from './storage.ts'

export type DroneMode = 'off' | 'tonic' | 'fifth'

/** The note a chord symbol or key name starts with ("Bbm7" → "Bb"), or null. */
export function subjectRoot(subject: string | undefined): SpelledNote | null {
  const m = subject?.match(/^[A-G](?:##|bb|#|b)?/)
  return m && isSpelledNote(m[0]) ? m[0] : null
}

/** The root of wherever Explore was last: a chord's root, a key, or the Scales root. */
export function exploreRoot(hash: string | undefined, scalesRoot: SpelledNote): SpelledNote | null {
  if (!hash) return null
  const r = parseRoute(hash)
  if (r.view !== 'explore') return null
  if (r.mode === 'scales') return scalesRoot
  return subjectRoot(r.subject)
}

/**
 * Drone pitches for a root: the tonic between D3 and C♯4 (around the banjo's 4th and 3rd
 * strings in open G, where a fiddle's low strings sit), plus the 5th above it.
 */
export function droneMidis(root: SpelledNote, mode: DroneMode): Midi[] {
  if (mode === 'off') return []
  const pc = pitchClass(pcOf(root))
  const tonic = 50 + pitchClass(pc - 2)
  return mode === 'fifth' ? [tonic, tonic + 7] : [tonic]
}

export function parseDroneLevel(raw: string | null): number {
  try {
    const v: unknown = raw ? JSON.parse(raw) : null
    const level = typeof v === 'object' && v !== null ? (v as { level?: unknown }).level : undefined
    return typeof level === 'number' && Number.isFinite(level) ? Math.min(1, Math.max(0, level)) : DEFAULT_LEVEL
  } catch {
    return DEFAULT_LEVEL
  }
}

const KEY = 'banjer:drone'
const DEFAULT_LEVEL = 0.6

export interface DroneState {
  mode: DroneMode
  /** The picked note; null follows Explore until the drone starts. */
  root: SpelledNote | null
  level: number
}

let state: DroneState = { mode: 'off', root: null, level: parseDroneLevel(readStorage(KEY)) }
let levelApplied = false
const listeners = new Set<() => void>()

function set(next: DroneState): void {
  state = next
  for (const fn of listeners) fn()
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

export function useDrone(): DroneState {
  return useSyncExternalStore(subscribe, () => state, () => state)
}

/** The note the drone plays (or would): the pick, else Explore's last root, else G. */
export function droneRoot(s: DroneState = state): SpelledNote {
  return s.root ?? exploreRoot(exploreHash(), scalesState().root) ?? 'G'
}

function engineDrone() {
  const d = getEngine().drone
  if (!levelApplied) {
    d.setLevel(state.level)
    levelApplied = true
  }
  return d
}

/** Change mode from a gesture. Starting fixes the note, so it no longer follows Explore. */
export function setDroneMode(mode: DroneMode): void {
  if (mode === state.mode) return
  const root = droneRoot()
  const d = engineDrone()
  if (mode === 'off') d.stop()
  else {
    void getEngine().unlock().catch(() => {})
    if (d.isRunning()) d.setMidis(droneMidis(root, mode))
    else d.start(droneMidis(root, mode))
  }
  set({ ...state, mode, root: mode === 'off' ? state.root : root })
}

export function setDroneRoot(root: SpelledNote): void {
  if (state.mode !== 'off') engineDrone().setMidis(droneMidis(root, state.mode))
  set({ ...state, root })
}

export function setDroneLevel(level: number): void {
  const l = Math.min(1, Math.max(0, level))
  engineDrone().setLevel(l)
  writeStorage(KEY, JSON.stringify({ level: l }))
  set({ ...state, level: l })
}
