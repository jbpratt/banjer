// Bum-ditty timing against the metronome. Pure: booked beat times and mic onset times in
// (AudioContext seconds) and facts out — where each stroke fell, the long-short-short split,
// and two common slips in words. No scores, nothing kept.
//
// One beat is one bum-ditty (clawhammer.md §4.3): the strike ("bum") on the beat, the brush
// ("dit") on the &, half a beat in, and the thumb ("ty") on the a, three quarters in: 2:1:1.

/** Where each stroke belongs, as a fraction of the beat. */
export const TARGET = { bum: 0, brush: 0.5, thumb: 0.75 } as const
/** The split it adds up to, percent. */
export const TARGET_SPLIT = { long: 50, short1: 25, short2: 25 } as const

/** A beat's window starts this far before it (an early bum) and ends this far before the next. */
const EARLY = 0.125
/** Strokes before this are the bum; after it, the ditty. */
const DITTY_FROM = 0.25
/** A lone ditty stroke before this is the brush, after it the thumb. */
const BRUSH_UNTIL = 0.625
/** Halfway between a triplet's brush (1/3) and the & (1/2): earlier counts as rushing. */
const RUSH_BELOW = 5 / 12
/** A thumb this close after the brush (fraction of a beat; the target gap is 0.25) is "with" it. */
const WITH_BRUSH = 0.1
/** Flags need at least this many beats. */
const MIN_BEATS = 3

export interface BeatTiming {
  /** Booked time of the beat's click (sub 0), seconds. */
  time: number
  /** The beat's length, seconds. */
  period: number
  /** 0-based beat in the bar. */
  beat: number
  /** Where each stroke landed, fraction of the beat from its click (latency removed); null if none heard. */
  bum: number | null
  brush: number | null
  thumb: number | null
  /** Attacks beyond those three. */
  extra: number
}

/** A stroke's offset from its target, ms: negative is early, positive late. */
export function offsetMs(b: BeatTiming, stroke: 'bum' | 'brush' | 'thumb'): number | null {
  const at = b[stroke]
  return at === null ? null : (at - TARGET[stroke]) * b.period * 1000
}

/**
 * Sort onsets into beats. `beats` are the booked on-beat clicks (sub 0) in order; `onsets` are
 * mic attack times; `latency` (seconds) is subtracted from each onset. A beat's window runs
 * from an eighth of a beat before its click to an eighth before the next. In it, the attack
 * nearest the click (before a quarter beat) is the bum; after that, two attacks are brush then
 * thumb, and a lone one is the brush before 5/8 of the beat, the thumb after.
 */
export function readBeats(
  beats: readonly { time: number; beat: number }[],
  onsets: readonly number[],
  latency: number,
  fallbackPeriod: number,
): BeatTiming[] {
  const heard = onsets.map((t) => t - latency).sort((a, b) => a - b)
  const out: BeatTiming[] = []
  let period = fallbackPeriod
  for (const [i, click] of beats.entries()) {
    const next = beats[i + 1]
    if (next && next.time > click.time) period = next.time - click.time
    const pos = heard.map((t) => (t - click.time) / period).filter((p) => p >= -EARLY && p < 1 - EARLY)
    const early = pos.filter((p) => p < DITTY_FROM)
    const ditty = pos.filter((p) => p >= DITTY_FROM)
    const bum = early.length ? early.reduce((a, b) => (Math.abs(b) < Math.abs(a) ? b : a)) : null
    let brush: number | null = null
    let thumb: number | null = null
    let extra = Math.max(0, early.length - 1)
    if (ditty.length === 1) {
      if (ditty[0]! < BRUSH_UNTIL) brush = ditty[0]!
      else thumb = ditty[0]!
    } else if (ditty.length >= 2) {
      brush = ditty[0]!
      const rest = ditty.slice(1)
      thumb = rest.reduce((a, b) => (Math.abs(b - TARGET.thumb) < Math.abs(a - TARGET.thumb) ? b : a))
      extra += rest.length - 1
    }
    out.push({ time: click.time, period, beat: click.beat, bum, brush, thumb, extra })
  }
  return out
}

/** Beats whose window has closed by `now` (with `margin` seconds for detection lag). */
export function closedBeats(beats: readonly BeatTiming[], now: number, latency: number, margin = 0.08): BeatTiming[] {
  return beats.filter((b) => b.time + (1 - EARLY) * b.period + latency + margin <= now)
}

/** Drop beats before the first one anything was heard in: the meter starts when you do. */
export function fromFirstHeard(beats: readonly BeatTiming[]): BeatTiming[] {
  const i = beats.findIndex((b) => b.bum !== null || b.brush !== null || b.thumb !== null)
  return i < 0 ? [] : beats.slice(i)
}

function median(xs: readonly number[]): number {
  const s = [...xs].sort((a, b) => a - b)
  const m = s.length >> 1
  return s.length & 1 ? s[m]! : (s[m - 1]! + s[m]!) / 2
}

export interface Split {
  /** Percent of bum → next bum: bum → brush, brush → thumb, thumb → next bum. Sums to 100. */
  long: number
  short1: number
  short2: number
  /** Beats it was measured over. */
  beats: number
}

/**
 * The long-short-short split, the median over beats where all three strokes and the next
 * beat's bum were heard. Rounded to whole percent summing to 100. Null with none.
 */
export function splitOf(beats: readonly BeatTiming[]): Split | null {
  const parts: [number, number, number][] = []
  for (const [i, b] of beats.entries()) {
    const n = beats[i + 1]
    if (!n || b.bum === null || b.brush === null || b.thumb === null || n.bum === null) continue
    const at = (p: number) => b.time + p * b.period
    const bum = at(b.bum)
    const next = n.time + n.bum * n.period
    const whole = next - bum
    if (whole <= 0) continue
    parts.push([(at(b.brush) - bum) / whole, (at(b.thumb) - at(b.brush)) / whole, (next - at(b.thumb)) / whole])
  }
  if (parts.length === 0) return null
  const m = [0, 1, 2].map((k) => median(parts.map((p) => p[k]!)))
  const sum = m[0]! + m[1]! + m[2]!
  const long = Math.round((m[0]! / sum) * 100)
  const short1 = Math.round((m[1]! / sum) * 100)
  return { long, short1, short2: 100 - long - short1, beats: parts.length }
}

export interface TimingFlags {
  /** Median brush position from the bum (or the click), fraction of a beat; null if no brushes. */
  brushAt: number | null
  /** The brush lands nearer a triplet (a third of the beat) than the &. */
  rushingDitty: boolean
  /** Beats with a brush where no separate thumb was heard after it, out of `brushBeats`. */
  thumbWithBrush: number
  brushBeats: number
  /** Most brush beats had no separate thumb: it may be landing with the brush. */
  thumbLandsWithBrush: boolean
}

/** The two common slips (clawhammer.md §8): rushing the ditty, and the thumb landing with the brush. */
export function timingFlags(beats: readonly BeatTiming[]): TimingFlags {
  const withBrush = beats.filter((b) => b.brush !== null)
  const brushAt = withBrush.length ? median(withBrush.map((b) => b.brush! - (b.bum ?? 0))) : null
  const together = withBrush.filter((b) => b.thumb === null || b.thumb - b.brush! < WITH_BRUSH).length
  return {
    brushAt,
    rushingDitty: brushAt !== null && withBrush.length >= MIN_BEATS && brushAt < RUSH_BELOW,
    thumbWithBrush: together,
    brushBeats: withBrush.length,
    thumbLandsWithBrush: withBrush.length >= MIN_BEATS && together * 2 > withBrush.length,
  }
}

/** Median offset per stroke over these beats, ms; null where none heard. */
export function medianOffsets(beats: readonly BeatTiming[]): Record<'bum' | 'brush' | 'thumb', number | null> {
  const m = (s: 'bum' | 'brush' | 'thumb') => {
    const xs = beats.map((b) => offsetMs(b, s)).filter((x): x is number => x !== null)
    return xs.length ? median(xs) : null
  }
  return { bum: m('bum'), brush: m('brush'), thumb: m('thumb') }
}

/** "+12 ms", "−8 ms", "0 ms". */
export function msText(ms: number): string {
  const r = Math.round(ms)
  return `${r > 0 ? '+' : r < 0 ? '−' : ''}${Math.abs(r)} ms`
}

/** "12 ms late", "8 ms early", "on time". */
export function msWords(ms: number): string {
  const r = Math.round(ms)
  return r === 0 ? 'on time' : `${Math.abs(r)} ms ${r < 0 ? 'early' : 'late'}`
}
