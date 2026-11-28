/**
 * Moving between tunings: how far each string is retuned, how a shape's frets change to
 * keep the same sound, and what the same frets make in the new tuning.
 */
import type { Midi, StringNum, TuningId } from '../domain/types.ts'
import { soundingMidi } from './neck.ts'
import { pcOf, pitchClass } from './pitch.ts'
import type { SpelledNote } from './pitch.ts'
import { SCALES } from './scales.ts'
import { TUNINGS } from './tunings.ts'
import { describeNotes } from './brush.ts'
import type { HeldFrets, SoundingNote } from './brush.ts'
import type { ChordCandidate } from './identify.ts'
import { MODES } from './modes.ts'
import type { ModeId } from './modes.ts'

type PerString = readonly [number, number, number, number, number]

/** Semitones each string moves from `from` to `to`, index 0 = string 1. Open G → double C: string 4 −2, string 2 +1. */
export function tuningOffsets(from: TuningId, to: TuningId): PerString {
  const a = TUNINGS[from].strings
  const b = TUNINGS[to].strings
  return a.map((m, i) => b[i]! - m) as unknown as PerString
}

/**
 * - 'same-sound': keep every pitch; each fret moves by −(string's offset). A fret that
 *   would go below the nut becomes null and its string is listed in `lost`.
 * - 'same-frets': keep the frets and hear what they make in the new tuning.
 */
export type TranslateMode = 'same-sound' | 'same-frets'

export interface Translation {
  /** Frets in the new tuning, strings 1–4. */
  frets: HeldFrets
  /** Sounding notes of the played strings in the new tuning (string 1 first). */
  notes: SoundingNote[]
  /** Strings that couldn't keep their pitch ('same-sound' only). */
  lost: StringNum[]
  /** What the played strings make, best first. */
  chords: ChordCandidate[]
}

/**
 * Carry a shape (strings 1–4) from one tuning to another, with the same capo on both.
 * Open G's C (2102) in double C, same sound: 2004. Same frets: E4 C♯4 G3 D3, no chord.
 */
export function translateFrets(
  frets: HeldFrets,
  from: TuningId,
  to: TuningId,
  mode: TranslateMode,
  capo = 0,
  key?: SpelledNote,
): Translation {
  const off = tuningOffsets(from, to)
  const lost: StringNum[] = []
  const out = frets.map((f, i) => {
    if (f === null || mode === 'same-frets') return f
    const g = f - off[i]!
    if (g < 0) {
      lost.push((i + 1) as StringNum)
      return null
    }
    return g
  }) as unknown as HeldFrets
  const setup = { tuning: to, capo }
  const played: { string: StringNum; midi: Midi }[] = []
  out.forEach((f, i) => {
    if (f === null) return
    const string = (i + 1) as StringNum
    played.push({ string, midi: soundingMidi(setup, { string, fret: f }) })
  })
  const { notes, chords } = describeNotes(played, key)
  return { frets: out, notes, lost, chords }
}

const CHROMATIC = ['1', 'b2', '2', 'b3', '3', '4', '#4', '5', 'b6', '6', 'b7', '7'] as const

/**
 * The open strings 4 → 1 as degrees of a key (the way you'd read the tuning against it),
 * plus the 5th string. Open G in G: 5 1 3 5, drone 1. Double C in C: 1 5 1 2, drone 5.
 * Notes outside the mode get chromatic labels ('b7', '#4').
 */
export function openDegrees(tuning: TuningId, key: SpelledNote, mode: ModeId = 'major'): { stack: string[]; fifth: string } {
  const def = SCALES[MODES[mode].scale]
  const label = (m: Midi) => {
    const s = pitchClass(m - pcOf(key))
    const i = def.intervals.indexOf(s)
    return i >= 0 ? def.degrees[i]! : CHROMATIC[s]!
  }
  const t = TUNINGS[tuning].strings
  return { stack: [t[3], t[2], t[1], t[0]].map((m) => label(m!)), fifth: label(t[4]) }
}
