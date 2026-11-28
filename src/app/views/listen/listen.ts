// Pure helpers for the Listen view: link parsing, loop-region math, and saved loops.
import { EAR_LIMITS } from '../../../audio/index.ts'
import type { LoopRegion } from '../../../audio/index.ts'

/** The speeds the view offers: slow enough to hear every note, never faster than the tune. */
export const SPEED = { min: 0.4, max: 1 } as const
export const SPEED_PRESETS: readonly number[] = [0.4, 0.5, 0.6, 0.7, 0.75, 0.8, 0.9, 1]
export const SEMITONES = EAR_LIMITS.semitones
export const CENTS = EAR_LIMITS.cents
export const REGION = EAR_LIMITS.region

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

// ── Links ────────────────────────────────────────────────────────────────

/** What a `#/listen?src=…` link asks for. Only URL sources can be linked. */
export interface ListenLink {
  src: string
  a?: number
  b?: number
  speed?: number
  semi?: number
  cents?: number
}

/** An http(s) URL, or null. */
export function audioUrl(s: string): string | null {
  const t = s.trim()
  if (!t) return null
  try {
    const u = new URL(t)
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null
  } catch {
    return null
  }
}

function num(q: URLSearchParams, key: string): number | undefined {
  const v = q.get(key)
  if (v === null || v.trim() === '') return undefined
  const n = Number(v)
  return Number.isFinite(n) ? n : undefined
}

/** Parse the query after `#/listen?`. Null without a usable `src`; bad numbers are dropped. */
export function parseListenQuery(query: string | undefined): ListenLink | null {
  if (!query) return null
  const q = new URLSearchParams(query)
  const src = audioUrl(q.get('src') ?? '')
  if (!src) return null
  const out: ListenLink = { src }
  const a = num(q, 'a')
  const b = num(q, 'b')
  if (a !== undefined && a >= 0) out.a = a
  if (b !== undefined && b >= 0) out.b = b
  const speed = num(q, 'speed')
  if (speed !== undefined && speed > 0) out.speed = clamp(speed, SPEED.min, SPEED.max)
  const semi = num(q, 'semi')
  if (semi !== undefined) out.semi = clamp(Math.round(semi), SEMITONES.min, SEMITONES.max)
  const cents = num(q, 'cents')
  if (cents !== undefined) out.cents = clamp(Math.round(cents), CENTS.min, CENTS.max)
  return out
}

/** The navigation a view last applied, and for which looper. */
export interface SeenLink<L> {
  looper: L | null
  /** The app's navigation count when it was applied (one per hashchange). */
  nav: number | null
}

/**
 * Whether the route's query is a link to apply: once per navigation per looper (a new looper
 * applies it afresh), so following the same link again re-applies it, while re-renders and the
 * view's own quiet address rewrites (no hashchange) never do. Returns what to remember and the
 * parsed link (null when the query isn't a usable link), or null to do nothing.
 */
export function linkUpdate<L>(
  seen: SeenLink<L>,
  looper: L,
  nav: number,
  query: string | undefined,
): { seen: SeenLink<L>; link: ListenLink | null } | null {
  if (seen.looper === looper && seen.nav === nav) return null
  return { seen: { looper, nav }, link: parseListenQuery(query) }
}

const round = (v: number, places: number) => String(Number(v.toFixed(places)))

/** The query for a link, defaults left out: `src=…&a=12.5&b=20&speed=0.7&semi=-2`. */
export function formatListenQuery(link: ListenLink): string {
  const q = new URLSearchParams({ src: link.src })
  if (link.a !== undefined) q.set('a', round(link.a, 2))
  if (link.b !== undefined) q.set('b', round(link.b, 2))
  if (link.speed !== undefined && link.speed !== 1) q.set('speed', round(link.speed, 2))
  if (link.semi) q.set('semi', String(Math.round(link.semi)))
  if (link.cents) q.set('cents', String(Math.round(link.cents)))
  return q.toString()
}

// ── Sources ──────────────────────────────────────────────────────────────

export type Source = { kind: 'url'; url: string; name: string } | { kind: 'file'; name: string; size: number }

/** What saved loops are kept under: the URL, or a file's name and size. */
export function sourceKey(s: Source): string {
  return s.kind === 'url' ? `url:${s.url}` : `file:${s.name}:${s.size}`
}

/** A short display name for a URL: its file name, else its host. */
export function urlName(url: string): string {
  try {
    const u = new URL(url)
    const last = u.pathname.split('/').filter(Boolean).pop()
    return last ? decodeURIComponent(last) : u.host
  } catch {
    return url
  }
}

// ── Region math ──────────────────────────────────────────────────────────

/** Which part of the region a press grabs: an edge, the middle, or empty wave (a new region). */
export type Grab = 'start' | 'end' | 'move' | 'new'

export interface RegionEdit {
  region: LoopRegion
  /** The drag hit the 90 s cap (or the 50 ms floor) and the moving edge stopped there. */
  capped: boolean
}

/** Seconds at x px across a wave `width` px wide showing [0, duration). */
export function xToTime(x: number, width: number, duration: number): number {
  if (width <= 0 || duration <= 0) return 0
  return clamp((x / width) * duration, 0, duration)
}

export function timeToX(t: number, width: number, duration: number): number {
  if (duration <= 0) return 0
  return clamp(t / duration, 0, 1) * width
}

/** What a press at x grabs: an edge within `slop` px wins, then the inside, else a new region. */
export function hitTest(x: number, region: LoopRegion, width: number, duration: number, slop = 10): Grab {
  const a = timeToX(region.start, width, duration)
  const b = timeToX(region.end, width, duration)
  const da = Math.abs(x - a)
  const db = Math.abs(x - b)
  if (da <= slop || db <= slop) return da < db ? 'start' : db < da ? 'end' : x < a ? 'start' : 'end'
  if (x > a && x < b) return 'move'
  return 'new'
}

/**
 * The region after dragging from time `t0` to `t`. Edges stop at the source, at the 50 ms
 * floor, and at the 90 s cap; the edge being dragged is the one that stops. A move keeps the
 * length. A new region runs from the press to the pointer.
 */
export function dragRegion(grab: Grab, from: LoopRegion, t0: number, t: number, duration: number): RegionEdit {
  const { min, max } = REGION
  const d = Math.max(0, duration)
  const tt = clamp(t, 0, d)
  switch (grab) {
    case 'start': {
      const lo = Math.max(0, from.end - max)
      const hi = Math.max(0, from.end - min)
      const s = clamp(tt, lo, hi)
      return { region: { start: s, end: from.end }, capped: tt < lo || tt > hi }
    }
    case 'end': {
      const lo = Math.min(d, from.start + min)
      const hi = Math.min(d, from.start + max)
      const e = clamp(tt, lo, hi)
      return { region: { start: from.start, end: e }, capped: tt > hi || tt < lo }
    }
    case 'move': {
      const len = from.end - from.start
      const s = clamp(from.start + (tt - t0), 0, Math.max(0, d - len))
      return { region: { start: s, end: s + len }, capped: false }
    }
    case 'new': {
      const anchor = clamp(t0, 0, d)
      let s = Math.min(anchor, tt)
      let e = Math.max(anchor, tt)
      let capped = false
      if (e - s > max) {
        capped = true
        if (tt > anchor) e = s + max
        else s = e - max
      }
      if (e - s < min) {
        e = Math.min(d, s + min)
        s = Math.max(0, e - min)
      }
      return { region: { start: s, end: e }, capped }
    }
  }
}

/** The region with one edge nudged by `delta` seconds (keyboard), under the same rules. */
export function nudgeRegion(region: LoopRegion, edge: 'start' | 'end', delta: number, duration: number): RegionEdit {
  return dragRegion(edge, region, 0, region[edge] + delta, duration)
}

/** "1:05.3": minutes, seconds, tenths. */
export function formatTime(seconds: number): string {
  const t = Math.max(0, Math.round(seconds * 10) / 10)
  const m = Math.floor(t / 60)
  const s = (t - m * 60).toFixed(1).padStart(4, '0')
  return `${m}:${s}`
}

/** A spoken length: "7.8 seconds", "1 minute 30 seconds". */
export function spokenTime(seconds: number): string {
  const t = Math.max(0, Math.round(seconds * 10) / 10)
  const m = Math.floor(t / 60)
  const s = Number((t - m * 60).toFixed(1))
  const sec = `${s} second${s === 1 ? '' : 's'}`
  return m === 0 ? sec : `${m} minute${m === 1 ? '' : 's'}${s ? ` ${sec}` : ''}`
}

/** "+2", "0", "−3": a signed number with a real minus sign. */
export function signed(n: number): string {
  return n > 0 ? `+${n}` : n < 0 ? `−${-n}` : '0'
}

// ── Saved loops (scratch: a name and a region per source, nothing else) ─────

export interface SavedLoop {
  name: string
  start: number
  end: number
}

/** Saved loops per source key, oldest source first. */
export type LoopStore = Record<string, SavedLoop[]>

export const LOOP_LIMITS = { name: 40, perSource: 20, sources: 50 } as const

const obj = (v: unknown): Record<string, unknown> | null =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null

function parseLoop(raw: unknown): SavedLoop | null {
  const v = obj(raw)
  if (!v) return null
  const name = typeof v.name === 'string' ? v.name.trim().slice(0, LOOP_LIMITS.name) : ''
  const { start, end } = v
  if (!name || typeof start !== 'number' || typeof end !== 'number') return null
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) return null
  return { name, start, end }
}

/** Read stored loops defensively: bad entries are dropped, limits enforced. */
export function parseLoopStore(raw: string | null): LoopStore {
  let v: Record<string, unknown> | null = null
  try {
    v = raw ? obj(JSON.parse(raw)) : null
  } catch {
    v = null
  }
  const out: LoopStore = {}
  if (!v) return out
  const keys = Object.keys(v).filter((k) => /^(url|file):/.test(k))
  for (const k of keys.slice(-LOOP_LIMITS.sources)) {
    const list = Array.isArray(v[k]) ? (v[k] as unknown[]) : []
    const loops: SavedLoop[] = []
    for (const l of list) {
      const p = parseLoop(l)
      if (p && !loops.some((x) => x.name === p.name) && loops.length < LOOP_LIMITS.perSource) loops.push(p)
    }
    if (loops.length > 0) out[k] = loops
  }
  return out
}

/**
 * Save a loop under `key`, replacing one of the same name. The source moves to the end (the
 * most recently used), and the oldest sources beyond the limit are dropped.
 */
export function withLoop(store: LoopStore, key: string, loop: SavedLoop): LoopStore {
  const name = loop.name.trim().slice(0, LOOP_LIMITS.name)
  if (!name) return store
  const prev = store[key] ?? []
  const i = prev.findIndex((l) => l.name === name)
  const next = { name, start: loop.start, end: loop.end }
  const loops = i >= 0 ? prev.map((l, j) => (j === i ? next : l)) : [...prev, next].slice(-LOOP_LIMITS.perSource)
  const out: LoopStore = {}
  for (const [k, v] of Object.entries(store)) if (k !== key) out[k] = v
  out[key] = loops
  const keys = Object.keys(out)
  for (const k of keys.slice(0, Math.max(0, keys.length - LOOP_LIMITS.sources))) delete out[k]
  return out
}

export function withoutLoop(store: LoopStore, key: string, name: string): LoopStore {
  const loops = (store[key] ?? []).filter((l) => l.name !== name)
  const out: LoopStore = { ...store }
  if (loops.length > 0) out[key] = loops
  else delete out[key]
  return out
}

/** "A part", "B part", … then "Loop 8": the first not taken. */
export function suggestLoopName(loops: readonly SavedLoop[]): string {
  const taken = new Set(loops.map((l) => l.name))
  for (const c of 'ABCDEFG') if (!taken.has(`${c} part`)) return `${c} part`
  for (let n = loops.length + 1; ; n++) if (!taken.has(`Loop ${n}`)) return `Loop ${n}`
}
