/**
 * Banjer domain contract. Every layer builds against these types.
 * Conventions are explained in docs/PRINCIPLES.md.
 */

// ── Pitch ──────────────────────────────────────────────────────────────────

/** MIDI note number. 60 = C4 (middle C), 69 = A4 (440 Hz). */
export type Midi = number

/** Pitch class 0–11 where C = 0, C♯/D♭ = 1, … B = 11. */
export type PitchClass = number

/** A spelled note name without octave. Used for keys, roots, and display. */
export type NoteName =
  | 'C' | 'C#' | 'Db' | 'D' | 'D#' | 'Eb' | 'E' | 'F'
  | 'F#' | 'Gb' | 'G' | 'G#' | 'Ab' | 'A' | 'A#' | 'Bb' | 'B'

// ── Instrument ─────────────────────────────────────────────────────────────

/** Banjo string number as in tab: 1 = highest long string, 5 = short drone string. */
export type StringNum = 1 | 2 | 3 | 4 | 5

/** Left-hand finger: 1 index, 2 middle, 3 ring, 4 pinky, 'T' thumb. */
export type Finger = 1 | 2 | 3 | 4 | 'T'

/**
 * A place on the neck, written as in tab.
 * - Strings 1–4: `fret` is relative to the capo (0 = open, or at the capo).
 * - String 5: 0 = open (at its nut or spike); otherwise the absolute neck fret, ≥ 6.
 */
export interface Position {
  string: StringNum
  fret: number
}

export type TuningId = 'open-g' | 'double-c' | 'sawmill' | 'standard-c' | 'double-d' | 'open-d'

export interface Tuning {
  id: TuningId
  name: string
  /** How players write it, string 5 → 1, e.g. "gDGBD". */
  short: string
  /** Open-string pitches; index 0 = string 1 … index 4 = string 5. */
  strings: readonly [Midi, Midi, Midi, Midi, Midi]
  /** Keys this tuning is usually played in without a capo. */
  homeKeys: readonly NoteName[]
}

/** How the instrument must be set up before playing an item. */
export interface Setup {
  tuning: TuningId
  /** Capo fret for strings 1–4. 0 = no capo. */
  capo: number
  /**
   * The 5th string's spike, in semitones: its nut moves from neck fret 5 to `5 + fifthRaise`,
   * raising the open pitch; fretted notes keep their neck-fret pitch. ≥ 0. Defaults to `capo`.
   */
  fifthRaise?: number
  /**
   * Semitones the 5th string is retuned (+ up, − down). Shifts every 5th-string pitch, open
   * and fretted; the nut stays put. Defaults to 0.
   *
   * The 5th string at neck fret n (n = its nut for open) sounds
   * `tuning + fifthTune + (n − 5)`. Its nut is `5 + fifthRaise`, except that a capo at 6 or
   * higher lies across the 5th string too, so the nut is at least the capo
   * (`fifthNut` in src/theory/neck.ts). Fretted positions lie above the nut.
   */
  fifthTune?: number
}

// ── Shapes and scales ──────────────────────────────────────────────────────

type PerString<T> = readonly [T, T, T, T, T]

export interface ChordShape {
  /** Unique id, by convention `${tuning}:${symbol}`, plus a suffix for alternates (`open-g:D7-alt`). */
  id: string
  tuning: TuningId
  /** Chord symbol, e.g. 'G', 'Em', 'D7'. */
  symbol: string
  /** Fret per string, index 0 = string 1. null = not played. Same fret rules as `Position`. */
  frets: PerString<number | null>
  fingers?: PerString<Finger | null>
  /** Inclusive string range held by one finger at `fret`. */
  barre?: { fret: number; from: StringNum; to: StringNum }
  /** Can be slid up the neck to make other chords. */
  movable?: boolean
  /** Short teaching note. */
  note?: string
}

export type ScaleId =
  | 'major'
  | 'natural-minor'
  | 'major-pentatonic'
  | 'minor-pentatonic'
  | 'mixolydian'
  | 'dorian'
  | 'blues'

/** The old-time modes a key can be in (src/theory/modes.ts has their definitions). */
export type ModeId = 'major' | 'mixolydian' | 'dorian' | 'aeolian'

// ── Tabs ───────────────────────────────────────────────────────────────────
//
// A tab as read from a PDF (src/import) and played (src/theory/timeline.ts, src/audio/tab).
// The reader reports what's printed and what it guessed; it never interprets form (parts are
// derived from repeats and endings in theory).

// Ticks: 48 per quarter note (TICKS_PER_QUARTER in src/theory/timeline.ts). Eighth = 24,
// sixteenth = 12, eighth triplet = 16, half = 96.

/** How a note is sounded. On the note it's on: the destination of a hammer, pull or slide. */
export type TabTechnique = 'hammer' | 'pull' | 'slide'

export interface TabNote {
  /** 1 = top tab line (high D in open G) … 5 = bottom line (the short drone string). */
  string: StringNum
  /** Strings 1–4: relative to the capo. String 5: 0 = open (at its nut), else absolute neck fret ≥ 6. */
  fret: number
  technique?: TabTechnique
  /** Continues the previous note on this string: no new attack. */
  tie?: boolean
  /** A dead (x) note: a percussive thump, no pitch. */
  muted?: boolean
}

export interface TabEvent {
  /** Onset, ticks from the start of the measure. */
  tick: number
  /**
   * The written note value in ticks (stems, beams, a circled digit = half note). A gap between
   * `tick + duration` and the next onset is a rest. Strings ring until damped regardless.
   */
  duration: number
  /** At most one per string; several = a pinch or chord. */
  notes: TabNote[]
  /** A clawhammer brush (down stroke across the notes). */
  brush?: boolean
  /** Horizontal position in the source page, PDF points from the left (for marking the original). */
  sourceX?: number
}

export interface TabMeasure {
  /** Printed measure number, 1-based in reading order. */
  number: number
  /** Length in ticks: from the time signature, or shorter for a pickup. */
  length: number
  events: TabEvent[]
  /** Begins with a repeat sign (|:). */
  repeatStart?: boolean
  /** Ends with a repeat sign (:|): go back to the nearest earlier repeatStart (or the start). */
  repeatEnd?: boolean
  /** Times the repeated section plays in all. Default 2. */
  repeatTimes?: number
  /**
   * Volta bracket(s) over this measure: [1] for "1.", [2] for "2.", [1, 2] for "1.–2.". An
   * ending on a measure that also has repeatStart belongs to the PREVIOUS repeat (Greasy Coat
   * m. 9: the A part's 2nd ending is also where B's repeat begins).
   */
  endings?: number[]
  /** A printed section mark over the measure ("A", "B", "Part 2"). */
  label?: string
  /**
   * Where it was read from: `page` is 1-based; x, y, width, height are PDF points from the
   * page's top-left, spanning barline to barline over the five lines.
   */
  source?: { page: number; staff: number; x: number; y: number; width: number; height: number }
}

export type TabField = 'title' | 'tuning' | 'capo' | 'timeSignature' | 'tempo' | 'key' | 'rhythm' | 'repeats' | 'notes'

export interface TabWarning {
  /** Stable, for "looks right" memory: e.g. 'rhythm:m7', 'tuning'. */
  id: string
  /** Plain words: "Couldn't read the rhythm in measure 7; spaced it evenly." */
  text: string
  field: TabField
  /** Measure number, when it's about one. */
  measure?: number
}

export interface Tab {
  title: string
  /** e.g. "A Modal - gDGCD Capo 2". */
  subtitle?: string
  author?: string
  setup: Setup
  /** Tuning as printed, e.g. "gDGCD". */
  tuningText?: string
  /** Key as printed ("A Modal" → tonic A, no mode); the app infers a missing mode. */
  key?: { tonic: NoteName; mode?: ModeId; text?: string }
  timeSignature: { beats: number; unit: number }
  /** Printed tempo, quarter-note bpm. */
  tempo?: number
  measures: TabMeasure[]
  /** Page sizes in PDF points, for drawing the original. */
  pages?: { width: number; height: number }[]
  /** Fields the reader filled in without seeing them printed. */
  guessed?: TabField[]
  warnings: TabWarning[]
}
