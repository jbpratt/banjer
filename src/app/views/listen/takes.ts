// Pure helpers for recording takes in Listen: lining a take up with the loop on the
// AudioContext clock, cutting it from mic blocks, and the keys it's stored under.
// Takes are scratch (docs/PRINCIPLES.md): numbered per loop, no dates, no stats.
import { EAR_LIMITS } from '../../../audio/index.ts'
import type { LoopRegion } from '../../../audio/index.ts'

/** Latency when nothing is measured and nothing could be derived, seconds. */
export const DEFAULT_LATENCY_S = 0.04
/** Input latency on top of output latency, for the derived estimate (see audio/types.ts). */
export const INPUT_ALLOWANCE_S = 0.01
/** Audio kept on each side of a take, so "Line up" can slide it. */
export const TAKE_MARGIN_S = 0.2
/** "Line up" range, ms. */
export const NUDGE_MS = { min: -150, max: 150, step: 5 } as const
/** Takes kept per loop. */
export const TAKES_PER_LOOP = 6
/** Longest take: what the looper plays back in one go. */
export const MAX_TAKE_S = EAR_LIMITS.region.max

// ── Clock ─────────────────────────────────────────────────────────────────

/**
 * Maps performance.now() seconds to AudioContext seconds from mic blocks. A block arrives
 * after the context has rendered its last frame, so blockEnd − now is a lower bound on the
 * true offset; the largest seen (over the last `window` blocks) is the tightest.
 */
export interface ContextClock {
  observe(blockEndCtx: number, perfNow: number): void
  /** Blocks observed. */
  count(): number
  /** AudioContext seconds at performance time `perf`; NaN before any block. */
  at(perf: number): number
}

export function createContextClock(window = 200): ContextClock {
  const offsets: number[] = []
  return {
    observe(end, now) {
      offsets.push(end - now)
      if (offsets.length > window) offsets.shift()
    },
    count: () => offsets.length,
    at(perf) {
      if (offsets.length === 0) return NaN
      let best = -Infinity
      for (const o of offsets) if (o > best) best = o
      return perf + best
    },
  }
}

// ── Latency ───────────────────────────────────────────────────────────────

/** 'none': a take recorded with no cue (no loop, no count-in), so there's nothing to line up. */
export type LatencyKind = 'measured' | 'estimated' | 'default' | 'none'

export interface LatencyChoice {
  seconds: number
  kind: LatencyKind
}

/** `settings.micLatencyMs` if a measurement was saved (read defensively). */
export function measuredLatencyMs(settings: unknown): number | null {
  const v = (settings as { micLatencyMs?: unknown } | null)?.micLatencyMs
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v < 1000 ? v : null
}

/**
 * Round-trip latency for lining up a take: a measurement wins, then an estimate from the
 * output latency (plus an input allowance), then a default.
 */
export function chooseLatency(measuredMs: number | null, outputLatencyS: number | null): LatencyChoice {
  if (measuredMs !== null) return { seconds: measuredMs / 1000, kind: 'measured' }
  if (outputLatencyS !== null && Number.isFinite(outputLatencyS) && outputLatencyS >= 0 && outputLatencyS < 0.5)
    return { seconds: outputLatencyS + INPUT_ALLOWANCE_S, kind: 'estimated' }
  return { seconds: DEFAULT_LATENCY_S, kind: 'default' }
}

/**
 * The output latency the looper is allowing for, from one reading of `position()`: the loop
 * started at context time `startCtx`, and `position()` read `pos` at context time `nowCtx`.
 * position() is the source spot heard now, i.e. played at nowCtx − outputLatency. Null outside
 * the first pass (the reading has wrapped) or before the loop started.
 */
export function outputLatencyFrom(startCtx: number, nowCtx: number, pos: number, region: LoopRegion, speed: number): number | null {
  const into = (pos - region.start) / speed
  const pass = (region.end - region.start) / speed
  const elapsed = nowCtx - startCtx
  if (!(into > 0.001) || elapsed > pass * 0.9 || elapsed <= into) return null
  const lat = elapsed - into
  return lat < 0.5 ? lat : null
}

export function median(xs: readonly number[]): number | null {
  if (xs.length === 0) return null
  const s = [...xs].sort((a, b) => a - b)
  const m = s.length >> 1
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2
}

// ── Cutting a take ────────────────────────────────────────────────────────

/** Frames in one pass of the loop as the looper renders it: round(region frames / speed). */
export function passFrames(region: LoopRegion, speed: number, sampleRate: number): number {
  const a = Math.round(region.start * sampleRate)
  const b = Math.round(region.end * sampleRate)
  return Math.max(1, Math.round((b - a) / speed))
}

/** Seconds one pass of the loop plays for at `speed`: what a take of it lasts. */
export function passSeconds(region: LoopRegion, speed: number): number {
  return (region.end - region.start) / speed
}

/**
 * Why a loop can't be recorded over, or null. Takes are capped at MAX_TAKE_S of playing time
 * (the take player loops at most that much), and a take keeps whole passes, so one pass must
 * fit: a 60 s loop at 50% plays for 120 s.
 */
export function loopTakeProblem(region: LoopRegion, speed: number): string | null {
  const s = passSeconds(region, speed)
  if (s <= MAX_TAKE_S + 1e-6) return null
  return `At this speed one pass plays for ${Math.round(s)} s; takes are up to ${MAX_TAKE_S} s. Shorten the loop or speed it up to record.`
}

/** Whole passes to keep: the nearest to what was played, at least 1, within the cap. */
export function wholePasses(recordedFrames: number, pass: number, maxFrames: number): number {
  const most = Math.max(1, Math.floor(maxFrames / pass))
  return Math.min(most, Math.max(1, Math.round(recordedFrames / pass)))
}

export interface Chunk {
  startFrame: number
  samples: Float32Array
}

/** Frames [from, from + length) of the context clock, from mic chunks; gaps are silence. */
export function assemble(chunks: readonly Chunk[], from: number, length: number): Float32Array<ArrayBuffer> {
  const out = new Float32Array(Math.max(0, length))
  const to = from + out.length
  for (const c of chunks) {
    const a = Math.max(from, c.startFrame)
    const b = Math.min(to, c.startFrame + c.samples.length)
    for (let f = a; f < b; f++) out[f - from] = c.samples[f - c.startFrame]!
  }
  return out
}

/** The last frame (exclusive) the chunks cover; 0 when empty. */
export function chunksEnd(chunks: readonly Chunk[]): number {
  let end = 0
  for (const c of chunks) end = Math.max(end, c.startFrame + c.samples.length)
  return end
}

/** Drop chunks wholly before `frame` (the count-in), to bound memory while waiting. */
export function dropBefore(chunks: Chunk[], frame: number): void {
  let i = 0
  while (i < chunks.length && chunks[i]!.startFrame + chunks[i]!.samples.length <= frame) i++
  if (i > 0) chunks.splice(0, i)
}

/**
 * The mic frame where a take begins: the moment the cue (loop top or count-in downbeat) was
 * booked to play, plus the round-trip latency.
 */
export function takeStartFrame(cueCtx: number, latencyS: number, sampleRate: number): number {
  return Math.round((cueCtx + latencyS) * sampleRate)
}

/**
 * The part of a stored take to play: `length` frames from `pre` plus the nudge (positive =
 * more latency allowed: the take starts later in the capture, so it plays earlier). Beyond the
 * stored audio is silence.
 */
export function takeWindow(pcm: Float32Array, pre: number, length: number, nudgeMs: number, sampleRate: number): Float32Array<ArrayBuffer> {
  const start = pre + Math.round((nudgeMs / 1000) * sampleRate)
  const out = new Float32Array(length)
  const a = Math.max(0, start)
  const b = Math.min(pcm.length, start + length)
  for (let i = a; i < b; i++) out[i - start] = pcm[i]!
  return out
}

// ── PCM storage ───────────────────────────────────────────────────────────

/** 16-bit PCM for storage: half the size of float, as good as the mic. */
export function toInt16(x: Float32Array): Int16Array<ArrayBuffer> {
  const out = new Int16Array(x.length)
  for (let i = 0; i < x.length; i++) {
    const s = Math.max(-1, Math.min(1, x[i]!))
    out[i] = Math.round(s < 0 ? s * 32768 : s * 32767)
  }
  return out
}

export function fromInt16(x: Int16Array): Float32Array<ArrayBuffer> {
  const out = new Float32Array(x.length)
  for (let i = 0; i < x.length; i++) out[i] = x[i]! / (x[i]! < 0 ? 32768 : 32767)
  return out
}

// ── Keys ──────────────────────────────────────────────────────────────────

/** A take belongs to a loop of a source (its A–B, to the centisecond) or is free over the source. */
export function takeLoopKey(sourceKey: string, region: LoopRegion | null): string {
  return region ? `${sourceKey}|${region.start.toFixed(2)}-${region.end.toFixed(2)}` : `${sourceKey}|free`
}

/** The loop keys of every loop (and free takes) of a source, as an inclusive range. */
export function sourceKeyRange(sourceKey: string): [string, string] {
  return [`${sourceKey}|`, `${sourceKey}|\uffff`]
}

/**
 * Takes on this loop and free takes first (by kind, then number), and takes on other loops of
 * the source after, grouped by loop in time order.
 */
export function splitTakes(takes: readonly TakeMeta[], loopKey: string, freeKey: string): { here: TakeMeta[]; elsewhere: TakeMeta[] } {
  const here = takes
    .filter((t) => t.loop === loopKey || t.loop === freeKey)
    .sort((a, b) => (a.loop === b.loop ? a.n - b.n : a.kind === 'loop' ? -1 : 1))
  const elsewhere = takes
    .filter((t) => t.loop !== loopKey && t.loop !== freeKey)
    .sort((a, b) => (a.region?.start ?? 0) - (b.region?.start ?? 0) || (a.region?.end ?? 0) - (b.region?.end ?? 0) || a.n - b.n)
  return { here, elsewhere }
}

/** "…|12.50-20.00#3": the take's id, from its loop and number. */
export function takeId(loopKey: string, n: number): string {
  return `${loopKey}#${n}`
}

/** The first unused take number for a loop: 1, 2, … (gaps reused, so numbers stay small). */
export function nextTakeNumber(taken: readonly number[]): number {
  const s = new Set(taken)
  let n = 1
  while (s.has(n)) n++
  return n
}

/** What a take was recorded over: the loop and its settings, or free over the source. */
export interface TakeMeta {
  id: string
  loop: string
  n: number
  sampleRate: number
  /** Frames of margin before the take proper in the stored PCM. */
  pre: number
  /** Frames of the take proper (whole passes, for a loop take). */
  length: number
  kind: 'loop' | 'free'
  region: LoopRegion | null
  speed: number
  semitones: number
  cents: number
  passes: number
  latencyMs: number
  latencyKind: LatencyKind
  nudgeMs: number
}

/** Read a stored meta record defensively; null if it isn't one. */
export function parseTakeMeta(v: unknown): TakeMeta | null {
  const o = typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : null
  if (!o) return null
  const num = (k: string) => (typeof o[k] === 'number' && Number.isFinite(o[k]) ? (o[k] as number) : null)
  const str = (k: string) => (typeof o[k] === 'string' ? (o[k] as string) : null)
  const id = str('id')
  const loop = str('loop')
  const n = num('n')
  const sampleRate = num('sampleRate')
  const pre = num('pre')
  const length = num('length')
  if (!id || !loop || n === null || !sampleRate || pre === null || !length) return null
  const kind = o.kind === 'loop' ? 'loop' : 'free'
  const r = o.region as { start?: unknown; end?: unknown } | null
  const region =
    kind === 'loop' && r && typeof r.start === 'number' && typeof r.end === 'number' && r.end > r.start
      ? { start: r.start, end: r.end }
      : null
  const lk = o.latencyKind
  return {
    id,
    loop,
    n,
    sampleRate,
    pre,
    length,
    kind: region ? kind : 'free',
    region,
    speed: num('speed') ?? 1,
    semitones: num('semitones') ?? 0,
    cents: num('cents') ?? 0,
    passes: num('passes') ?? 1,
    latencyMs: num('latencyMs') ?? 0,
    latencyKind: lk === 'measured' || lk === 'estimated' || lk === 'none' ? lk : 'default',
    nudgeMs: Math.max(NUDGE_MS.min, Math.min(NUDGE_MS.max, num('nudgeMs') ?? 0)),
  }
}

// ── Playback ──────────────────────────────────────────────────────────────

export type TakePlay = 'take' | 'source' | 'both'

/** Levels for a balance 0 (source) … 1 (take): both full at the middle. */
export function balanceLevels(balance: number): { source: number; take: number } {
  const b = Math.max(0, Math.min(1, balance))
  return { source: Math.min(1, 2 * (1 - b)), take: Math.min(1, 2 * b) }
}

/** "Take 2 · 3 passes at 70%", "Take 1 · free, 12.4 s". */
export function takeLabel(t: Pick<TakeMeta, 'n' | 'kind' | 'passes' | 'speed' | 'length' | 'sampleRate'>): string {
  if (t.kind === 'free') return `Take ${t.n} · free, ${(t.length / t.sampleRate).toFixed(1)} s`
  const speed = t.speed === 1 ? '' : ` at ${Math.round(t.speed * 100)}%`
  return `Take ${t.n} · ${t.passes} pass${t.passes === 1 ? '' : 'es'}${speed}`
}

/** A safe download name: "Cluck Old Hen – take 2.wav". */
export function takeFileName(sourceName: string, n: number): string {
  const base = sourceName.replace(/\.[a-z0-9]{1,5}$/i, '').replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'Banjer'
  return `${base} – take ${n}.wav`
}
