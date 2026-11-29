// Tabs in time: a Tab expanded into play order (repeats and voltas), with absolute ticks, sounding
// pitches, the beat grid and parts. Pure. Contract agreed 2026-11-28; implementation: audio lane.
import type { Midi, Setup, StringNum, Tab, TabMeasure, TabTechnique } from '../domain/types.ts'
import { soundingMidi } from './neck.ts'

/** Rhythm resolution: ticks per quarter note. Eighth = 24, sixteenth = 12, eighth triplet = 16. */
export const TICKS_PER_QUARTER = 48

/** Quarter-note bpm when the tab prints none. */
export const DEFAULT_TAB_BPM = 90

/** A span of play-order ticks, [start, end). */
export interface TickRange {
  start: number
  end: number
}

/** One measure as played, after repeats and voltas are expanded. */
export interface PlayedMeasure {
  /** Index into `tab.measures`. */
  measure: number
  /** Printed number (`TabMeasure.number`), for labels. */
  number: number
  /** 1-based pass through the repeat it belongs to; 1 outside repeats. */
  pass: number
  /** Play-order tick of its start. */
  start: number
  /** `TabMeasure.length`. */
  length: number
  /** Its events in `TabTimeline.events`: [firstEvent, endEvent). */
  firstEvent: number
  endEvent: number
}

/** One note to sound. */
export interface TimelineNote {
  string: StringNum
  /** As written: strings 1–4 relative to the capo; the 5th 0 = open, else its neck fret. */
  fret: number
  /** Sounding pitch under `tab.setup` (soundingMidi), before any transpose. */
  midi: Midi
  /** Sounded by the left hand (hammer, pull) or the slide: no pick attack. */
  technique?: TabTechnique
  /**
   * For a technique note: the pitch it comes from, i.e. the previous note on this string in
   * play order. Undefined when there is none (a hammer at the very start); the player then
   * articulates it plainly.
   */
  from?: Midi
  /** Written length in ticks, ties merged in. The player lets notes ring past it; this is for drawing. */
  duration: number
  /** Order within a brush, 0 first: the down stroke sounds the highest-numbered string first. */
  brushOrder?: number
  /** A dead (x) note (`TabNote.muted`): a short thump. `midi` is the fretted pitch it damps. */
  muted?: boolean
}

/** One onset in play order: a single note, a pinch, or a brush. */
export interface TimelineEvent {
  /** Play-order tick of the onset. */
  tick: number
  /** `TabEvent.duration`: the written note value in ticks. */
  duration: number
  /** Index into `TabTimeline.played`. */
  played: number
  /** Index into that measure's `events`, to find the glyph under the cursor. */
  source: number
  /** Notes that attack here. Tied continuations are merged into earlier notes, not listed. */
  notes: TimelineNote[]
  brush: boolean
}

/** A click position on the tab's beat grid. */
export interface GridClick {
  tick: number
  /** 0-based beat in the bar. A pickup starts on a later beat (aligned to its bar line). */
  beat: number
  /** 0 on the beat; 1.. for the off-beats (one in x/4, two in compound x/8). */
  sub: number
}

/**
 * A repeated section (A part, B part) with all its passes, or the whole tune if there are no
 * repeats. A pickup before the first part belongs to it.
 */
export interface TimelinePart {
  /** "A", "B", … in order of appearance. */
  label: string
  range: TickRange
}

export interface TabTimeline {
  setup: Setup
  timeSignature: { beats: number; unit: number }
  /** The tab's printed tempo, or DEFAULT_TAB_BPM. Quarter-note bpm. */
  tempo: number
  /** Ticks per beat: 48 in x/4, 24 in x/8, 72 in compound 6/8, 9/8, 12/8. */
  beatTicks: number
  /** Play order. */
  played: PlayedMeasure[]
  /** Sorted by tick. */
  events: TimelineEvent[]
  /** Every beat and off-beat of every played measure, sorted by tick. */
  clicks: GridClick[]
  parts: TimelinePart[]
  /** [0, end of the last played measure). */
  range: TickRange
  /** Distinct sounding pitches (before transpose), for prewarming. */
  pitches: Midi[]
  /** Problems found while expanding, in plain words (a repeat with no start, a tie to nothing). */
  warnings: string[]
}

/** Played measures past this multiple of the printed count mean the repeats don't resolve. */
const MAX_PLAYS = 4

/** Ticks in a full bar (tab.ts has barTicks too; it imports this file, so no import back). */
function barLength(ts: { beats: number; unit: number }): number {
  return Math.round((ts.beats * 4 * TICKS_PER_QUARTER) / ts.unit)
}

/** 6/8, 9/8, 12/8: beats of three eighths. */
function isCompound(ts: { beats: number; unit: number }): boolean {
  return ts.unit >= 8 && ts.beats > 3 && ts.beats % 3 === 0
}

/** One measure in play order, before ticks are assigned. */
interface Step {
  index: number
  pass: number
  /** First measure of a new part (a repeat section, or the stretch after one). */
  part: boolean
}

/**
 * Repeats and voltas into play order. `repeatStart` opens a section; `repeatEnd` jumps back to
 * it until it has played `repeatTimes` passes; a measure with `endings` plays only on those
 * passes. An ending on a measure that also opens a section belongs to the section before it
 * (it's checked on arrival, and ignored when that measure's own section jumps back to it).
 * After the last pass (and its ending), the next measure without an ending opens a new stretch.
 */
function expand(measures: readonly TabMeasure[], warn: (text: string) => void): Step[] {
  const out: Step[] = []
  const cap = MAX_PLAYS * measures.length
  const endingPlayed = new Set<number>()
  let i = 0
  let sectionStart = 0
  let pass = 1
  /** An ending was met (played or skipped) since the last jump back. */
  let seenEnding = false
  /** The section's last repeatEnd has been passed. */
  let closed = false
  let part = true
  const open = (at: number) => {
    sectionStart = at
    pass = 1
    seenEnding = false
    closed = false
    part = true
  }
  while (i < measures.length) {
    if (out.length >= cap) {
      warn(`The repeats don't resolve; playback stops after ${cap} measures.`)
      break
    }
    const m = measures[i]!
    const own = !!m.repeatStart && i === sectionStart
    const endings = m.endings && m.endings.length > 0 && !own ? m.endings : null
    if (endings) {
      seenEnding = true
      if (!endings.includes(pass)) {
        i++
        continue
      }
      endingPlayed.add(i)
    } else if (closed || (seenEnding && pass > 1)) {
      open(i)
    }
    if (m.repeatStart && i !== sectionStart) open(i)
    out.push({ index: i, pass, part })
    part = false
    if (m.repeatEnd) {
      const times = Math.max(1, Math.round(m.repeatTimes ?? 2))
      if (pass < times) {
        pass++
        seenEnding = false
        i = sectionStart
        continue
      }
      closed = true
    }
    i++
  }
  measures.forEach((m, k) => {
    if (m.endings && m.endings.length > 0 && !endingPlayed.has(k) && !out.some((s) => s.index === k)) {
      warn(`Measure ${m.number}'s ending (${m.endings.join(', ')}) never plays.`)
    }
  })
  return out
}

/** Expand a tab into play order. Pure; never throws on malformed repeats (it warns and caps). */
export function buildTimeline(tab: Tab): TabTimeline {
  const warnings = new Set<string>()
  const warn = (text: string) => void warnings.add(text)
  const ts = tab.timeSignature
  const bar = barLength(ts)
  const compound = isCompound(ts)
  const beatTicks = Math.round((4 * TICKS_PER_QUARTER) / ts.unit) * (compound ? 3 : 1)
  const subTick = beatTicks / (compound ? 3 : 2)

  const played: PlayedMeasure[] = []
  const events: TimelineEvent[] = []
  const clicks: GridClick[] = []
  const parts: TimelinePart[] = []
  const pitches = new Set<Midi>()
  /** The last note on each string in play order: ties extend it; techniques come from it. */
  const last = new Map<StringNum, { note: TimelineNote; tick: number; fret: number }>()
  let at = 0

  for (const step of expand(tab.measures, warn)) {
    const m = tab.measures[step.index]!
    const start = at
    if (step.part) {
      const prev = parts.at(-1)
      if (prev) prev.range.end = start
      parts.push({ label: String.fromCharCode(65 + parts.length), range: { start, end: start } })
    }
    const firstEvent = events.length
    const sorted = m.events.map((e, source) => ({ e, source })).sort((a, b) => a.e.tick - b.e.tick)
    for (const { e, source } of sorted) {
      const tick = start + e.tick
      const notes: TimelineNote[] = []
      for (const n of e.notes) {
        const prev = last.get(n.string)
        let technique = n.technique
        if (n.tie) {
          if (prev && prev.fret === n.fret) {
            prev.note.duration = Math.max(prev.note.duration, tick + e.duration - prev.tick)
            continue
          }
          if (prev) {
            technique = n.fret > prev.fret ? 'hammer' : 'pull'
            warn(
              `Measure ${m.number}: a tie on string ${n.string} changes fret (${prev.fret} to ${n.fret}); played as a ${technique === 'hammer' ? 'hammer-on' : 'pull-off'}.`,
            )
          } else {
            warn(`Measure ${m.number}: a tie on string ${n.string} follows nothing; played as a new note.`)
          }
        }
        const midi = soundingMidi(tab.setup, n)
        const note: TimelineNote = { string: n.string, fret: n.fret, midi, duration: e.duration }
        if (technique) {
          note.technique = technique
          if (prev) note.from = prev.note.midi
        }
        if (n.muted) note.muted = true
        notes.push(note)
        pitches.add(midi)
        last.set(n.string, { note, tick, fret: n.fret })
      }
      if (e.brush) {
        // A down stroke: string 4 → 1, then the thumb's 5th string.
        const rank = (s: StringNum) => (s === 5 ? 0 : s)
        const order = [...notes].sort((a, b) => rank(b.string) - rank(a.string))
        order.forEach((note, k) => (note.brushOrder = k))
      }
      events.push({ tick, duration: e.duration, played: played.length, source, notes, brush: !!e.brush })
    }
    played.push({
      measure: step.index,
      number: m.number,
      pass: step.pass,
      start,
      length: m.length,
      firstEvent,
      endEvent: events.length,
    })
    // A pickup (a short first measure) has its beats aligned to its end; any other measure,
    // crooked or not, to its start.
    const offset = step.index === 0 && m.length < bar ? bar - m.length : 0
    for (let p = Math.ceil(offset / subTick - 1e-9) * subTick; p < offset + m.length - 1e-9; p += subTick) {
      const beat = Math.floor(p / beatTicks + 1e-9)
      clicks.push({ tick: start + p - offset, beat, sub: Math.max(0, Math.round((p - beat * beatTicks) / subTick)) })
    }
    at += m.length
  }
  const lastPart = parts.at(-1)
  if (lastPart) lastPart.range.end = at
  // A pickup alone before the first part (a short first measure, then a repeat start) is the
  // lead-in to that part, not a part of its own.
  const lead = played[0]
  const second = parts[1]
  if (lead && second && lead.measure === 0 && lead.length < bar && second.range.start === lead.start + lead.length) {
    second.range.start = 0
    parts.shift()
    parts.forEach((p, k) => (p.label = String.fromCharCode(65 + k)))
  }

  return {
    setup: tab.setup,
    timeSignature: ts,
    tempo: tab.tempo !== undefined && Number.isFinite(tab.tempo) && tab.tempo > 0 ? tab.tempo : DEFAULT_TAB_BPM,
    beatTicks,
    played,
    events,
    clicks,
    parts,
    range: { start: 0, end: at },
    pitches: [...pitches].sort((a, b) => a - b),
    warnings: [...warnings],
  }
}

/** Seconds per tick at a quarter-note bpm. */
export function secondsPerTick(bpm: number): number {
  return 60 / (bpm * TICKS_PER_QUARTER)
}

/** Index of the last item in [lo, n) whose key is ≤ x, or lo − 1 if none. Keys ascend. */
function lastAtOrBefore(n: number, key: (i: number) => number, x: number, lo = 0): number {
  let a = lo
  let b = n - 1
  let found = lo - 1
  while (a <= b) {
    const mid = (a + b) >> 1
    if (key(mid) <= x) {
      found = mid
      a = mid + 1
    } else b = mid - 1
  }
  return found
}

/** The played measure holding `tick`, and the last event at or before it in that measure (null in a leading rest). Binary search. */
export function locate(tl: TabTimeline, tick: number): { played: number; event: number | null } {
  const ps = tl.played
  const played = Math.max(0, lastAtOrBefore(ps.length, (i) => ps[i]!.start, tick))
  const p = ps[played]
  if (!p || tick < p.start) return { played, event: null }
  const event = lastAtOrBefore(p.endEvent, (i) => tl.events[i]!.tick, tick, p.firstEvent)
  return { played, event: event >= p.firstEvent ? event : null }
}

const longest = new WeakMap<TabTimeline, number>()

/** The longest written note, which bounds how far back soundingAt must look. */
function longestNote(tl: TabTimeline): number {
  let d = longest.get(tl)
  if (d === undefined) {
    d = 0
    for (const e of tl.events) for (const n of e.notes) d = Math.max(d, n.duration)
    longest.set(tl, d)
  }
  return d
}

/** What's sounding as written at `tick`: per string, the last onset whose [tick, tick + duration) covers it. For the fretboard. */
export function soundingAt(tl: TabTimeline, tick: number): TimelineNote[] {
  const reach = longestNote(tl)
  const seen = new Set<StringNum>()
  const out: TimelineNote[] = []
  for (let i = lastAtOrBefore(tl.events.length, (k) => tl.events[k]!.tick, tick); i >= 0; i--) {
    const e = tl.events[i]!
    if (e.tick + reach <= tick || seen.size === 5) break
    for (const n of e.notes) {
      if (seen.has(n.string)) continue
      // A string holds its latest attack; an earlier, longer note on it was damped.
      seen.add(n.string)
      if (tick < e.tick + n.duration) out.push(n)
    }
  }
  return out.sort((a, b) => a.string - b.string)
}

/**
 * Play-order range from printed measure `first` through `last` (inclusive). In a repeat these
 * occur more than once: `occurrence` 0 is the first pass, 1 the second. Null if not found.
 *
 * A straight run (no jump back between them) is preferred. When the measures are never a
 * straight run in play order (SAMPLE_TAB's 3–4 plays 3, 1, 2, 4), it's the shortest span from
 * an occurrence of `first` to the end of an occurrence of `last` at or after it that plays
 * every printed measure from `first` to `last` (so 1–7 is the whole tune), else the shortest
 * span at all; `occurrence` doesn't apply there.
 */
export function rangeForMeasures(tl: TabTimeline, first: number, last: number, occurrence = 0): TickRange | null {
  if (last < first) return null
  const ps = tl.played
  let found = 0
  for (let i = 0; i < ps.length; i++) {
    if (ps[i]!.number !== first) continue
    // Run forward in play order, without a jump back, until `last`.
    let j = i
    while (ps[j]!.number !== last) {
      const next = ps[j + 1]
      if (!next || next.number < ps[j]!.number || next.number > last) break
      j++
    }
    const end = ps[j]!
    if (end.number !== last) continue
    if (found++ === occurrence) return { start: ps[i]!.start, end: end.start + end.length }
  }
  if (found > 0) return null
  // No straight run: the shortest span, preferring one that plays every measure between.
  const want = new Set(ps.map((p) => p.number).filter((n) => n >= first && n <= last))
  let best: { range: TickRange; full: boolean } | null = null
  for (let i = 0; i < ps.length; i++) {
    if (ps[i]!.number !== first) continue
    const seen = new Set<number>()
    for (let j = i; j < ps.length; j++) {
      const p = ps[j]!
      seen.add(p.number)
      if (p.number !== last) continue
      const range = { start: ps[i]!.start, end: p.start + p.length }
      const full = [...want].every((n) => seen.has(n))
      const shorter = !best || range.end - range.start < best.range.end - best.range.start
      if (!best || (full && !best.full) || (full === best.full && shorter)) best = { range, full }
    }
  }
  return best?.range ?? null
}

/**
 * The count-in before `start`: `bars` whole bars of beats ending at the bar line before
 * `start`, plus the beats from there up to `start` (so a pickup on beat 2 is counted
 * "1 2 | 1"). Ticks are below `start`; they are pre-roll, not tab positions.
 */
export function countInClicks(tl: TabTimeline, start: number, bars: number): GridClick[] {
  const n = Math.max(0, Math.floor(bars))
  if (n === 0 || tl.played.length === 0) return []
  const bar = barLength(tl.timeSignature)
  const beat = tl.beatTicks
  const perBar = Math.max(1, Math.round(bar / beat))
  const p = tl.played[locate(tl, start).played]!
  // The bar line at or before `start`; a pickup's lies before the tune, where its full bar would begin.
  const line = p.start - (p.measure === 0 && p.length < bar ? bar - p.length : 0)
  const out: GridClick[] = []
  for (let k = n; k >= 1; k--) for (let b = 0; b < perBar; b++) out.push({ tick: line - k * bar + b * beat, beat: b, sub: 0 })
  for (let t = line, b = 0; t < start - 1e-9; t += beat, b++) out.push({ tick: t, beat: b % perBar, sub: 0 })
  return out
}

