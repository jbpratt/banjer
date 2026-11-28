/**
 * Where you were in Explore, kept in localStorage so the header and tab links return there
 * after Settings or a reload: the last route per mode, the mode you were last in, and the
 * Scales view's choices (which have no route of their own).
 */
import type { ScaleId } from '../domain/types.ts'
import { SCALES, isSpelledNote } from '../theory/index.ts'
import type { SpelledNote } from '../theory/index.ts'
import { formatRoute, parseRoute } from './routes.ts'
import type { ExploreMode, Route } from './routes.ts'
import { readStorage, writeStorage } from './storage.ts'

export interface ScalesState {
  what: 'scale' | 'chord'
  root: SpelledNote
  scale: ScaleId
  /** Chord quality when showing chord tones. */
  quality: string
  /** Neck frets shown, low and high. */
  frets: [number, number]
}

export interface ExploreMemory {
  last: ExploreMode | null
  /** The last hash per mode, as `formatRoute` writes it. */
  hashes: Partial<Record<ExploreMode, string>>
  scales: ScalesState
}

export const DEFAULT_SCALES: ScalesState = { what: 'scale', root: 'G', scale: 'major-pentatonic', quality: '', frets: [0, 12] }

const MODES: readonly ExploreMode[] = ['chords', 'keys', 'scales']
const FRET_MAX = 22

const obj = (v: unknown): Record<string, unknown> | null => (typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : null)
const fret = (v: unknown, d: number) => (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= FRET_MAX ? v : d)

function parseScales(raw: unknown): ScalesState {
  const v = obj(raw)
  const d = DEFAULT_SCALES
  if (!v) return { ...d, frets: [...d.frets] }
  const frets = Array.isArray(v.frets) ? v.frets : []
  return {
    what: v.what === 'chord' ? 'chord' : 'scale',
    root: typeof v.root === 'string' && isSpelledNote(v.root) ? v.root : d.root,
    scale: typeof v.scale === 'string' && Object.hasOwn(SCALES, v.scale) ? (v.scale as ScaleId) : d.scale,
    quality: typeof v.quality === 'string' && v.quality.length <= 8 ? v.quality : d.quality,
    frets: [fret(frets[0], d.frets[0]), fret(frets[1], d.frets[1])],
  }
}

/** Read stored memory defensively: a hash is kept only if it parses back to its own mode. */
export function parseExploreMemory(raw: string | null): ExploreMemory {
  let v: Record<string, unknown> | null = null
  try {
    v = raw ? obj(JSON.parse(raw)) : null
  } catch {
    v = null
  }
  const hashes: Partial<Record<ExploreMode, string>> = {}
  const h = obj(v?.hashes)
  for (const m of MODES) {
    const x = h?.[m]
    if (typeof x !== 'string') continue
    const r = parseRoute(x)
    if (r.view === 'explore' && r.mode === m) {
      hashes[m] = formatRoute({ view: 'explore', mode: m, ...(r.subject ? { subject: r.subject } : {}), ...(r.keyMode ? { keyMode: r.keyMode } : {}) })
    }
  }
  const last = MODES.find((m) => m === v?.last) ?? null
  return { last, hashes, scales: parseScales(v?.scales) }
}

const KEY = 'banjer:explore'
let memory: ExploreMemory = parseExploreMemory(readStorage(KEY))

function save(next: ExploreMemory): void {
  memory = next
  writeStorage(KEY, JSON.stringify(memory))
}

type KeyMode = Extract<Route, { view: 'explore' }>['keyMode']

/** Remember the route now showing in `mode` (with the key's mode, in Keys). */
export function rememberExplore(mode: ExploreMode, subject: string | undefined, keyMode?: KeyMode): void {
  const hash = formatRoute({ view: 'explore', mode, ...(subject ? { subject } : {}), ...(keyMode ? { keyMode } : {}) })
  if (memory.last === mode && memory.hashes[mode] === hash) return
  save({ ...memory, last: mode, hashes: { ...memory.hashes, [mode]: hash } })
}

/** The last route in `mode`, or in whichever mode you were last in. */
export function exploreHash(mode?: ExploreMode): string | undefined {
  const m = mode ?? memory.last
  return m ? memory.hashes[m] : undefined
}

export function scalesState(): ScalesState {
  return memory.scales
}

export function rememberScales(s: ScalesState): void {
  save({ ...memory, scales: s })
}
