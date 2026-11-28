/**
 * Pure text and strums for the chord lab's brush lens and tuning translator: what a
 * bum-ditty actually sounds over a held shape, and how a shape carries to another tuning.
 */
import type { ChordShape, Setup, StringNum, TuningId } from '../../../domain/types.ts'
import {
  CHORD_FORMULAS,
  TUNINGS,
  brushNotes,
  chordDegree,
  chordNotes,
  fifthRaise,
  fifthTune,
  openDegrees,
  openMidi,
  pcOf,
  pitchClass,
  prettyNote,
  soundingMidi,
  spellInChord,
  translateFrets,
  tuningOffsets,
} from '../../../theory/index.ts'
import type { ChordCandidate, HeldFrets, SoundingNote, SpelledNote, TranslateMode } from '../../../theory/index.ts'
import { degreeWord } from './lab.ts'
import type { Strum } from './lab.ts'

export type BrushReach = 2 | 3

export interface MissingTone {
  note: SpelledNote
  degree: string
  /** Unbrushed strings of the shape (3, 4) that do sound it when struck. */
  strings: StringNum[]
}

export interface BrushLens {
  /** Brushed strings, string 1 first. */
  strings: StringNum[]
  /** Brushed notes then the drone, spelled for the chord on screen where they belong to it. */
  notes: SoundingNote[]
  /** 'C', 'Csus2 or Gsus4', or 'no chord'. */
  chordText: string
  /** The brush alone names the chord on screen (5th optional). */
  whole: boolean
  /** Tones of the chord the brush doesn't sound (its 5th is optional, so never listed). */
  missing: MissingTone[]
  /** The drone isn't a tone of the chord on screen. */
  droneRubs: boolean
  /** "Brush + drone: E C G → C". */
  line: string
  /** "No F♯ (3rd) in the brush: string 3 has it, so it sounds only when struck." Null when nothing's lost. */
  lostText: string | null
  /** For "Hear the brush": the brushed strings high-numbered first, then the thumb. */
  strum: Strum
}

/** Chord names for a set of candidates, the target's spelling kept when it is one of them. */
function candidateText(chords: readonly ChordCandidate[], root: SpelledNote, quality: string, max = 2): string {
  if (chords.length === 0) return 'no chord'
  return chords
    .slice(0, max)
    .map((c) => prettyNote(c.quality === quality && pcOf(c.root) === pcOf(root) ? root + quality : c.symbol))
    .join(' or ')
}

function spellFor(n: SoundingNote, root: SpelledNote, quality: string): SoundingNote {
  const pc = pitchClass(n.midi)
  if (!chordDegree(quality, pitchClass(pc - pcOf(root)))) return n
  return { ...n, note: spellInChord(root, quality, pc) }
}

const list = (xs: readonly string[]) =>
  xs.length <= 1 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`

/**
 * What the brush (strings 1–2 or 1–3) plus the open 5th sounds over `frets` (strings 1–4,
 * capo-relative), named, and what of `root`+`quality` it leaves out.
 */
export function brushLens(setup: Setup, frets: HeldFrets, root: SpelledNote, quality: string, reach: BrushReach = 2): BrushLens {
  const res = brushNotes(setup, frets, { reach, drone: true, key: root })
  const notes = res.notes.map((n) => spellFor(n, root, quality))
  const strings = notes.filter((n) => n.string !== 5).map((n) => n.string)
  const sounding = new Set(notes.map((n) => pitchClass(n.midi)))
  const whole = res.chords.some((c) => c.quality === quality && pcOf(c.root) === pcOf(root))
  const missing: MissingTone[] = []
  const spelled = chordNotes(root, quality)
  for (const [k, d] of (CHORD_FORMULAS[quality] ?? []).entries()) {
    if (d === '5') continue
    const note = spelled[k]!
    const pc = pcOf(note)
    if (sounding.has(pc)) continue
    const on: StringNum[] = []
    for (let i = reach; i < 4; i++) {
      const f = frets[i]
      if (f === null || f === undefined) continue
      const s = (i + 1) as StringNum
      if (pitchClass(soundingMidi(setup, { string: s, fret: f })) === pc) on.push(s)
    }
    missing.push({ note, degree: d, strings: on })
  }
  const droneRubs = chordDegree(quality, pitchClass(openMidi(setup, 5) - pcOf(root))) === null
  const chordText = candidateText(res.chords, root, quality)
  const line = `Brush + drone: ${notes.map((n) => prettyNote(n.note)).join(' ')} → ${chordText}`
  const inner = notes.filter((n) => n.string !== 5).map((n) => n.midi).reverse()
  const drone = notes.find((n) => n.string === 5)?.midi ?? null
  return { strings, notes, chordText, whole, missing, droneRubs, line, lostText: lostText(missing), strum: { inner, drone } }
}

function toneText(m: MissingTone): string {
  return `${prettyNote(m.note)} (${degreeWord(m.degree)})`
}

/** "No F♯ (3rd) in the brush: string 3 has it, so it sounds only when struck." */
export function lostText(missing: readonly MissingTone[]): string | null {
  if (missing.length === 0) return null
  const head = `No ${list(missing.map(toneText))} in the brush`
  const held = missing.filter((m) => m.strings.length > 0)
  if (held.length === 0) return `${head}, and not in the shape at all.`
  const where = held.map((m) => `${prettyNote(m.note)} is on string ${list(m.strings.map(String))}`)
  const tail = held.length === missing.length ? '' : `; ${list(missing.filter((m) => m.strings.length === 0).map((m) => prettyNote(m.note)))} isn't held at all`
  return `${head}: ${list(where)}, so ${held.length > 1 ? 'they sound' : 'it sounds'} only when struck${tail}.`
}

/** A library shape's held strings 1–4. */
export function shapeHeld(shape: ChordShape): HeldFrets {
  const [a, b, c, d] = shape.frets
  return [a ?? null, b ?? null, c ?? null, d ?? null]
}

// ── Tuning translator ─────────────────────────────────────────────────────

const MINUS = '−'

/** "string 4 −2, string 2 +1", strings 4 → 1 then the 5th; "no retuning" when equal. */
export function retuneText(from: TuningId, to: TuningId): string {
  const off = tuningOffsets(from, to)
  const parts: string[] = []
  for (const s of [4, 3, 2, 1, 5] as const) {
    const o = off[s - 1]!
    if (o !== 0) parts.push(`string ${s} ${o > 0 ? '+' : MINUS}${Math.abs(o)}`)
  }
  return parts.length === 0 ? 'no retuning' : parts.join(', ')
}

/** "Open G: 5 1 3 5, drone 5" — the open strings 4 → 1 as degrees of `root`'s major key. */
export function openDegreesText(tuning: TuningId, root: SpelledNote): string {
  const { stack, fifth } = openDegrees(tuning, root)
  return `${TUNINGS[tuning].name}: ${stack.map(prettyNote).join(' ')}, drone ${prettyNote(fifth)}`
}

export interface TranslatedForm {
  mode: TranslateMode
  /** Strings 1–4 in the new tuning; null when a string can't keep its pitch. */
  frets: HeldFrets
  /** Same sound: every string kept its pitch. Same frets: always true. */
  reachable: boolean
  lost: StringNum[]
  /** 'C', 'Csus2 or Gsus4', 'no chord'. */
  chordText: string
  /** "E C G D", string 1 first. */
  notesText: string
  /** One line for the card. */
  text: string
  /** For a diagram in the new tuning (5th string open when it fits the chord it makes). */
  shape: ChordShape | null
  /** Strings 4 → 1 in the new tuning, plus its drone when that is a tone of the chord made. */
  strum: Strum
}

/** The other tuning's setup: same capo, 5th-string spike and retune. */
export function setupIn(setup: Setup, tuning: TuningId): Setup {
  const tune = fifthTune(setup)
  return { tuning, capo: setup.capo, fifthRaise: fifthRaise(setup), ...(tune ? { fifthTune: tune } : {}) }
}

/**
 * Carry the lab's selected form (strings 1–4) to `to`, keeping the sound or the frets, and
 * say what it makes there.
 */
export function translateForm(
  setup: Setup,
  frets: HeldFrets,
  root: SpelledNote,
  quality: string,
  to: TuningId,
  mode: TranslateMode,
): TranslatedForm {
  const t = translateFrets(frets, setup.tuning, to, mode, setup.capo)
  const target = setupIn(setup, to)
  const reachable = t.lost.length === 0
  // Same sound keeps the chord on screen, so spell it that way; same frets is whatever it makes.
  const notes = mode === 'same-sound' ? t.notes.map((n) => spellFor(n, root, quality)) : t.notes
  const chordText = mode === 'same-sound' ? candidateText(t.chords, root, quality, 1) : candidateText(t.chords, root, quality)
  const notesText = notes.map((n) => prettyNote(n.note)).join(' ')
  const best = t.chords[0]
  const dronePc = pitchClass(openMidi(target, 5))
  const droneFits = best ? chordDegree(best.quality, pitchClass(dronePc - pcOf(best.root))) !== null : false
  const inner: number[] = []
  for (const s of [4, 3, 2, 1] as const) {
    const f = t.frets[s - 1]
    if (f !== null && f !== undefined) inner.push(soundingMidi(target, { string: s, fret: f }))
  }
  const strum: Strum = { inner, drone: droneFits ? openMidi(target, 5) : null }
  const fretText = t.frets.map((f) => f ?? 'x').join(' ')
  let text: string
  if (mode === 'same-sound') {
    text = reachable
      ? `Frets ${fretText} (strings 1–4): ${notesText}, still ${chordText}.`
      : `Not reachable: string ${list(t.lost.map(String))} would have to go below the nut.`
  } else {
    text = `Frets ${fretText} (strings 1–4) make ${notesText}: ${chordText === 'no chord' ? 'no chord' : chordText}.`
  }
  const symbol = mode === 'same-sound' ? root + quality : best ? best.symbol : 'no chord'
  const shape: ChordShape | null =
    reachable
      ? { id: `tr:${to}:${mode}:${fretText}`, tuning: to, symbol, frets: [t.frets[0], t.frets[1], t.frets[2], t.frets[3], droneFits ? 0 : null] }
      : null
  return { mode, frets: t.frets, reachable, lost: t.lost, chordText, notesText, text, shape, strum }
}

/** Tunings to compare against: every other one, the current first excluded. */
export function compareTunings(current: TuningId): TuningId[] {
  return (Object.keys(TUNINGS) as TuningId[]).filter((t) => t !== current)
}

/** A sensible first tuning to compare against: double C from open G, else open G. */
export function defaultCompare(current: TuningId): TuningId {
  return current === 'open-g' ? 'double-c' : 'open-g'
}
