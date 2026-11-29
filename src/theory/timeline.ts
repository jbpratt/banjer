// Tabs in time: a Tab expanded into play order (repeats and voltas), with absolute ticks, sounding
// pitches, the beat grid and parts. Pure. Contract agreed 2026-11-28; implementation: audio lane.
import type { Midi, Setup, StringNum, Tab, TabTechnique } from '../domain/types.ts'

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

/** A repeated section (A part, B part) with all its passes, or the whole tune if there are no repeats. */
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

/** Expand a tab into play order. Pure; never throws on malformed repeats (it warns and caps). */
export function buildTimeline(tab: Tab): TabTimeline {
  void [tab]
  throw new Error('not implemented yet (tabs: audio lane)')
}

/** Seconds per tick at a quarter-note bpm. */
export function secondsPerTick(bpm: number): number {
  return 60 / (bpm * TICKS_PER_QUARTER)
}

/** The played measure holding `tick`, and the last event at or before it in that measure (null in a leading rest). Binary search. */
export function locate(tl: TabTimeline, tick: number): { played: number; event: number | null } {
  void [tl, tick]
  throw new Error('not implemented yet (tabs: audio lane)')
}

/** What's sounding as written at `tick`: per string, the last onset whose [tick, tick + duration) covers it. For the fretboard. */
export function soundingAt(tl: TabTimeline, tick: number): TimelineNote[] {
  void [tl, tick]
  throw new Error('not implemented yet (tabs: audio lane)')
}

/**
 * Play-order range from printed measure `first` through `last` (inclusive). In a repeat these
 * occur more than once: `occurrence` 0 is the first pass, 1 the second. Null if not found.
 */
export function rangeForMeasures(tl: TabTimeline, first: number, last: number, occurrence?: number): TickRange | null {
  void [tl, first, last, occurrence]
  throw new Error('not implemented yet (tabs: audio lane)')
}

/**
 * The count-in before `start`: `bars` whole bars of beats ending at the bar line before
 * `start`, plus the beats from there up to `start` (so a pickup on beat 2 is counted
 * "1 2 | 1"). Ticks are below `start`; they are pre-roll, not tab positions.
 */
export function countInClicks(tl: TabTimeline, start: number, bars: number): GridClick[] {
  void [tl, start, bars]
  throw new Error('not implemented yet (tabs: audio lane)')
}
