/**
 * The old-time modes as keys: major, mixolydian, dorian and aeolian on one tonic, each
 * with its diatonic chords numbered against the major scale (so G mixolydian's F chord is
 * ♭VII, not VII), and the scale steps that differ from major: the one-fret edits.
 */
import type { ScaleId } from '../domain/types.ts'
import { CHORD_QUALITIES } from './chords.ts'
import { pcOf, pitchClass, prettyNote, spellDegree } from './pitch.ts'
import type { SpelledNote } from './pitch.ts'
import { SCALES, scaleNotes, scalePitchClasses } from './scales.ts'
import type { DiatonicChord, KeyInfo } from './voicings.ts'

export type ModeId = 'major' | 'mixolydian' | 'dorian' | 'aeolian'

export interface ModeDef {
  id: ModeId
  name: string
  scale: ScaleId
  /** Minor 3rd over the tonic: spell chromatic notes like a minor key. */
  minor: boolean
}

export const MODES: Readonly<Record<ModeId, ModeDef>> = {
  major: { id: 'major', name: 'Major', scale: 'major', minor: false },
  mixolydian: { id: 'mixolydian', name: 'Mixolydian', scale: 'mixolydian', minor: false },
  dorian: { id: 'dorian', name: 'Dorian', scale: 'dorian', minor: true },
  aeolian: { id: 'aeolian', name: 'Aeolian (natural minor)', scale: 'natural-minor', minor: true },
}

/** Modes in the order a picker should show them: brightest to darkest. */
export const MODE_IDS: readonly ModeId[] = ['major', 'mixolydian', 'dorian', 'aeolian']

export interface ModeChord extends DiatonicChord {
  /** The chord root as a degree of the major scale: '1', 'b3', 'b7'. */
  degreeLabel: string
}

/** A scale step that differs from the major key on the same tonic. */
export interface ModeChange {
  /** 1–7. */
  degree: number
  /** The major key's note, e.g. F♯ in G. */
  major: SpelledNote
  /** The mode's note, e.g. F in G mixolydian. */
  note: SpelledNote
  /** The mode's degree label, e.g. 'b7'. */
  label: string
  /** Frets the note moves from major: −1 for every old-time mode. */
  semitones: number
}

export interface ModeKeyInfo extends KeyInfo {
  mode: ModeId
  chords: ModeChord[]
  /** Degrees that differ from major, low to high. Empty for major. */
  fromMajor: ModeChange[]
}

const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII'] as const

function matchQuality(intervals: number[], candidates: readonly string[]): string {
  const want = intervals.join(',')
  return candidates.find((q) => CHORD_QUALITIES[q]!.join(',') === want) ?? '?'
}

/**
 * A mode on `tonic`, in the same shape as `majorKey` so Keys can switch between them:
 * notes spelled by letter, W/H steps, and the triad and 7th chord on each degree.
 * Numerals count against major: G mixolydian is I ii iii° IV v vi ♭VII, G dorian
 * i ii ♭III IV v vi° ♭VII.
 */
export function modeKey(tonic: SpelledNote, mode: ModeId): ModeKeyInfo {
  const def = SCALES[MODES[mode].scale]
  const pcs = scalePitchClasses(tonic, def.id)
  const notes = scaleNotes(tonic, def.id)
  const major = scaleNotes(tonic, 'major')
  const steps = pcs.map((pc, i) => (pitchClass(pcs[(i + 1) % 7]! - pc) === 1 ? 'H' : 'W') as 'W' | 'H')
  const chords = pcs.map((pc, i): ModeChord => {
    const tones = [0, 2, 4, 6].map((k) => pitchClass(pcs[(i + k) % 7]! - pc))
    const triad = matchQuality(tones.slice(0, 3), ['', 'm', 'dim', 'aug'])
    const seventh = matchQuality(tones, ['maj7', '7', 'm7', 'm7b5', 'dim7'])
    const degreeLabel = def.degrees[i]!
    const accidental = prettyNote(degreeLabel.replace(/\d+$/, ''))
    const minorish = triad === 'm' || triad === 'dim'
    const base = accidental + (minorish ? ROMAN[i]!.toLowerCase() : ROMAN[i]!)
    const numeral = base + (triad === 'dim' ? '°' : triad === 'aug' ? '+' : '')
    const numeral7 = base + (seventh === 'maj7' ? 'maj7' : seventh === 'm7b5' ? 'ø7' : seventh === 'dim7' ? '°7' : '7')
    return { degree: i + 1, root: notes[i]!, triad, numeral, seventh, numeral7, degreeLabel }
  })
  const majorPcs = scalePitchClasses(tonic, 'major')
  const fromMajor = pcs.flatMap((pc, i): ModeChange[] => {
    const delta = ((pc - majorPcs[i]! + 18) % 12) - 6
    return delta === 0 ? [] : [{ degree: i + 1, major: major[i]!, note: notes[i]!, label: def.degrees[i]!, semitones: delta }]
  })
  return { key: tonic, notes, steps, chords, mode, fromMajor }
}

/**
 * The tonic of `mode` that shares the notes of `majorKey`: G major's notes are
 * D mixolydian, A dorian and E aeolian.
 */
export function modeTonic(majorKey: SpelledNote, mode: ModeId): SpelledNote {
  const offset: Record<ModeId, string> = { major: '1', mixolydian: '5', dorian: '2', aeolian: '6' }
  return spellDegree(majorKey, offset[mode])
}

/** Whether a pitch class is in the mode on `tonic`. */
export function inMode(tonic: SpelledNote, mode: ModeId, pc: number): boolean {
  return SCALES[MODES[mode].scale].intervals.includes(pitchClass(pc - pcOf(tonic)))
}
