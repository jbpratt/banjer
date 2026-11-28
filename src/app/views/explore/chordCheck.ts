// What a mic chord check says about the selected shape, in the lab's words. Pure.
import type { ChordCheck, NoteVerdict } from '../../../audio/index.ts'
import type { Midi, PitchClass, Setup, StringNum } from '../../../domain/types.ts'
import { CHORD_FORMULAS, DEGREE_SEMITONES, chordDegree, openMidi, pcOf, pitchClass, prettyNote, spellInChord } from '../../../theory/index.ts'
import type { Frets4, SpelledNote } from '../../../theory/index.ts'
import { degreeText, voicingStrum } from './lab.ts'

/** What to listen for: strings 4 → 1 as fretted, and the open 5th string as an allowed extra. */
export function checkTargets(setup: Setup, frets: Frets4): { expected: Midi[]; drone: Midi } {
  return { expected: voicingStrum(setup, frets, false).inner, drone: openMidi(setup, 5) }
}

export interface Where {
  string: StringNum
  fret: number
}

export interface ToneReport {
  pc: PitchClass
  /** "F", "B♭". */
  name: string
  /** "R", "♭3", "♭7". */
  degree: string
  verdict: NoteVerdict
  /** The strings in the shape that carry it. */
  where: Where[]
  /** The 3rd, 7th, 6th or altered 5th: the notes that make the quality. */
  defining: boolean
}

export interface StringReport extends Where {
  name: string
  degree: string
  verdict: NoteVerdict
}

export interface CheckReport {
  /** Too quiet to judge: everything reads missing. */
  quiet: boolean
  /** One per chord tone in the shape, formula order. */
  tones: ToneReport[]
  /** Only strings whose pitch class no other string (or the drone) shares, string 4 → 1. */
  strings: StringReport[]
  /** Sentences about quality-defining tones that weren't clearly heard. */
  callouts: string[]
  /** Strong pitch classes outside the chord, spelled in it ("B" against a B♭ chord). */
  unexpected: string[]
  /** Chord tones no fretted string carries ("G (R)" when only the drone has it): not checked. */
  notInShape: string[]
}

const VERDICT_WORDS: Record<NoteVerdict, string> = { present: 'heard', faint: 'faint', missing: 'missing' }
export const verdictWord = (v: NoteVerdict) => VERDICT_WORDS[v]

/** "string 4 fret 3", "string 3 open". */
export function whereText(w: Where): string {
  return w.fret === 0 ? `string ${w.string} open` : `string ${w.string} fret ${w.fret}`
}

function listText(xs: readonly string[]): string {
  return xs.length <= 1 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`
}

/** Degrees that make the quality: everything but the root and a perfect 5th. */
export function definingDegrees(quality: string): string[] {
  return (CHORD_FORMULAS[quality] ?? []).filter((d) => d !== '1' && d !== '5')
}

export function chordCheckReport(frets: Frets4, root: SpelledNote, quality: string, check: ChordCheck): CheckReport {
  const defining = definingDegrees(quality)
  const strings = [4, 3, 2, 1] as const
  const nameOf = (pc: PitchClass) => prettyNote(spellInChord(root, quality, pc))
  const rawDegree = (pc: PitchClass) => chordDegree(quality, pitchClass(pc - pcOf(root)))
  const degreeOf = (pc: PitchClass) => {
    const d = rawDegree(pc)
    return d === null ? '?' : degreeText(d)
  }

  const where = new Map<PitchClass, Where[]>()
  check.notes.forEach((n, i) => {
    const string = strings[i]
    if (string === undefined) return
    const pc = pitchClass(n.midi)
    where.set(pc, [...(where.get(pc) ?? []), { string, fret: frets[string - 1]! }])
  })

  const order = (pc: PitchClass) => {
    const d = rawDegree(pc)
    const i = d === null ? -1 : (CHORD_FORMULAS[quality] ?? []).indexOf(d)
    return i < 0 ? 99 : i
  }
  const tones: ToneReport[] = [...check.pitchClasses]
    .sort((a, b) => order(a.pc) - order(b.pc))
    .map((p) => {
      const d = rawDegree(p.pc)
      return {
        pc: p.pc,
        name: nameOf(p.pc),
        degree: degreeOf(p.pc),
        verdict: p.verdict,
        where: where.get(p.pc) ?? [],
        defining: d !== null && defining.includes(d),
      }
    })

  const perString: StringReport[] = []
  check.notes.forEach((n, i) => {
    const string = strings[i]
    if (string === undefined || !n.distinct) return
    const pc = pitchClass(n.midi)
    perString.push({ string, fret: frets[string - 1]!, name: nameOf(pc), degree: degreeOf(pc), verdict: n.verdict })
  })

  const quiet = check.level < -60
  const callouts = quiet
    ? []
    : tones
        .filter((t) => t.defining && t.verdict !== 'present')
        .map((t) => `${t.name} (${t.degree}, ${listText(t.where.map(whereText))}) is ${verdictWord(t.verdict)}.`)

  const notInShape = (CHORD_FORMULAS[quality] ?? [])
    .map((d) => pitchClass(pcOf(root) + (DEGREE_SEMITONES[d] ?? 0)))
    .filter((pc) => !where.has(pc))
  return {
    quiet,
    tones,
    strings: perString,
    callouts,
    unexpected: quiet ? [] : check.unexpected.map(nameOf),
    notInShape: notInShape.map((pc) => `${nameOf(pc)} (${degreeOf(pc)})`),
  }
}
