import type { ChordShape, Finger, ModeId, NoteName, Position, Setup, StringNum, TabMeasure } from '../../domain/types.ts'

/**
 * What a marker on the fretboard means.
 * - root: the root of the current key, scale, or chord
 * - chord: a chord tone
 * - scale: a scale tone
 * - melody: a single highlighted note (e.g. a selected position)
 * - thumb: the 5th-string drone / thumb note
 * - muted: a string that should not sound
 * - chime: a natural harmonic, drawn over the fret wire where the string is touched
 */
export type MarkerRole = 'root' | 'chord' | 'scale' | 'melody' | 'thumb' | 'muted' | 'chime'

/**
 * - active: sounding now
 * - next: the upcoming note, as a quiet ghost
 * - dim: context, de-emphasized
 * - undefined: normal (e.g. a scale shown at rest)
 */
export type MarkerState = 'active' | 'next' | 'dim'

export interface FretMarker {
  pos: Position
  role: MarkerRole
  /** Text inside the marker: note name, interval, or finger. At most 2 characters. */
  label?: string
  /**
   * The label not chosen: the note when `label` is a degree, the degree when it is a note.
   * Shown in its place while the position is hovered or keyboard-focused.
   */
  altLabel?: string
  state?: MarkerState
  /** Left-hand finger to show with the marker. */
  finger?: Finger
  /**
   * The note as a screen reader should say it, spelled for the key: "B flat", "F sharp".
   * Without it the board spells from the label when that is a note name, else with sharps.
   */
  spoken?: string
  /**
   * What this marker's state means here, read after the note: "selected shape", "other
   * position", "moved from here". Defaults: active "sounding", next "upcoming", dim "context".
   */
  stateText?: string
  /**
   * The pitch it sounds, when that isn't the fretted note at `pos` (a chime rings its
   * harmonic; may be fractional). Used for its spoken octave.
   */
  midi?: number
}

/** The clawhammer brush, drawn in the strike zone: which strings the nail hits, and the thumb. */
export interface BrushHighlight {
  /** Brushed strings, e.g. [1, 2]. */
  strings: readonly StringNum[]
  /** The thumb drops on the 5th string too. Default true. */
  thumb?: boolean
}

export interface FretboardProps {
  /** Tuning, capo, and spike; drives open-string names and capo/spike drawing. */
  setup: Setup
  markers: readonly FretMarker[]
  /** Inclusive range of absolute neck frets to draw. Default [0, 12]. */
  frets?: readonly [number, number]
  /** Mirror horizontally for left-handed players. */
  leftHanded?: boolean
  /** Label open strings with note names at the nut. Default true. */
  showOpenNames?: boolean
  /**
   * Inclusive range of absolute neck frets to bring into view when the board is too wide for
   * its container and scrolls (phones), e.g. the selected shape; 0 means the nut, and brings
   * the open-string names into view with it. Without it the board centres on active markers,
   * or on the un-dimmed ones when the rest are dimmed and they sit within a few frets;
   * otherwise it starts at the nut.
   */
  focus?: readonly [number, number]
  /** Called when a position is clicked or tapped, e.g. to audition the note. */
  onSelect?: (pos: Position) => void
  /**
   * Called when a chime marker (over a fret wire) is clicked, tapped, or chosen with Enter or
   * Space. Chimes join the board's arrow-key model: left and right step along a string
   * through cells and wires alike.
   */
  onSelectChime?: (marker: FretMarker) => void
  /** Mark the strings a clawhammer brush hits (and the thumb) in the strike zone. */
  brush?: BrushHighlight
  /** Accessible description of what is shown, e.g. "G major scale, frets 0 to 7". */
  label: string
  /** Show the role key (root, chord…) above the board. Default true; off when the page shows it elsewhere. */
  legend?: boolean
  className?: string
}

export interface ChordDiagramProps {
  shape: ChordShape
  /** 'current' = playing now; 'next' = coming up. Default 'none'. */
  emphasis?: 'current' | 'next' | 'none'
  size?: 'sm' | 'md' | 'lg'
  /** Show left-hand finger numbers. Default true. */
  showFingers?: boolean
  /**
   * Text for the row under the box (lg only), index 0 = string 1, shown as given. Overrides
   * the computed intervals, e.g. to spell ♯5 or 𝄫7 for the chord's quality.
   */
  intervalLabels?: readonly (string | null)[]
  /** Strings whose note to call out (e.g. the notes that moved from the major shape). */
  highlight?: readonly StringNum[]
  /**
   * Fret rows to draw, at least the shape's own. Pass the max over a set of diagrams shown
   * side by side so their boxes and label rows line up.
   */
  rows?: number
  className?: string
}

/** One note on a PitchRing. */
export interface RingNote {
  /** Semitones above the ring's tonic, 0–11. */
  semis: number
  /** Spelled name shown outside the ring: 'F♯'. */
  name: string
  /** Shown inside the marker: a degree ('5', '♭7') or 'R'. */
  label: string
  /** root ■, chord ●, scale ○: the fretboard's marker vocabulary. */
  role: 'root' | 'chord' | 'scale'
}

export interface PitchRingProps {
  /** In scale order from the tonic, which sits at 12 o'clock. */
  notes: readonly RingNote[]
  /** Draw the steps between consecutive notes (a scale), half steps marked. */
  steps?: boolean
  /** Semitones of a chord's tones in stacking order (1 3 5 7), joined as a polygon. */
  chord?: readonly number[]
  title: string
  subtitle?: string
  /** One-sentence summary for screen readers: "G major: G A B C D E F♯; D7 highlighted: D F♯ A C". */
  label: string
}

// ── Tab staff ────────────────────────────────────────────────────────────────

/** An event in the printed measures: index into `measures`, then into its `events`. */
export interface TabCursor { measure: number; event: number }

export interface TabStaffProps {
  /** Printed order. Index is identity; `number` is what's shown. */
  measures: readonly TabMeasure[]
  /** For spoken names and degrees in the cursor's announcement. */
  setup: Setup
  tonality?: { tonic: NoteName; mode: ModeId }
  labels?: 'degree' | 'note'
  /**
   * Semitones the tab sounds transposed. Names (open strings, announcements) are of the
   * sounding pitch, spelled in `tonality`, which should then be the sounding key, as the board's.
   */
  transpose?: number
  /** Beats in the announcement count the bar's beat (an eighth in 6/8). Default: quarters. */
  timeSignature?: { beats: number; unit: number }
  /** Section letters at section starts (from tabParts). */
  parts?: readonly { start: number; label: string }[]
  /** Where play starts (stopped) or what is sounding (playing). */
  cursor: TabCursor | null
  playing: boolean
  /**
   * Heard position, polled per animation frame while playing (like Waveform's `position`):
   * the printed measure index and the tick within it.
   */
  position?: () => { measure: number; tick: number } | null
  /**
   * While playing, scroll the page so the playing line stays in view: each time play reaches
   * a new line, that line moves to the top of the visible area (a page turn). Off when false.
   */
  follow?: boolean
  /** Pixels covered at the top of the viewport (a sticky board), read when following. */
  coveredTop?: () => number
  /**
   * Fit the staff into this many CSS px of height (an expanded view) by drawing it smaller, down
   * to 70 %, with more measures per line. Too long to fit even then: full size, and it scrolls.
   */
  fitHeight?: number
  /** Looped measures, inclusive indices. */
  loop?: { from: number; to: number } | null
  /** A pending selection (dragging / Shift+arrows). */
  selection?: { from: number; to: number } | null
  /** Measures to flag, index → short reason ("couldn't read the rhythm"). */
  flags?: ReadonlyMap<number, string>
  onSeek?: (at: TabCursor) => void
  onSelect?: (range: { from: number; to: number }) => void
  /** Accessible name: "Greasy Coat, 18 measures". */
  label: string
  className?: string
}
