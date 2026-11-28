/** Pure helpers for the Scales view's harmonics overlay: chime markers, rows, and text. */
import type { Setup, StringNum } from '../../../domain/types.ts'
import { FRET_COUNT, harmonics, pitchClass, prettyNote, spelledName } from '../../../theory/index.ts'
import type { Harmonic, SpelledNote } from '../../../theory/index.ts'
import type { FretMarker } from '../../../ui/instrument/types.ts'
import { intervalText, spokenNote } from '../../markers.ts'

export interface Chime extends Harmonic {
  /** Spelled for the scale or chord on screen. */
  note: SpelledNote
  /** 'R', '3', '♭7': against the root on screen. */
  degree: string
}

const HARMONIC_WORD: Readonly<Record<number, string>> = {
  2: 'octave',
  3: 'octave and a 5th',
  4: 'two octaves',
  5: 'two octaves and a 3rd',
}

/** "an octave up", for a row heading. */
export function harmonicWord(n: number): string {
  return HARMONIC_WORD[n] ?? `harmonic ${n}`
}

/** Whole cents, with a real minus sign: "−14¢". Zero for the in-tune harmonics. */
export function centsText(cents: number): string {
  const c = Math.round(cents)
  return c === 0 ? '0¢' : `${c < 0 ? '−' : '+'}${Math.abs(c)}¢`
}

/**
 * Chimes whose node sits on a fret wire from `frets[0]` to `frets[1]` (absolute neck frets),
 * spelled by `name` and numbered against `rootPc`. Kept to the fretboard (`FRET_COUNT`).
 */
export function chimesIn(
  setup: Setup,
  frets: readonly [number, number],
  rootPc: number,
  name: (pc: number) => SpelledNote,
): Chime[] {
  const [lo, hi] = [Math.min(...frets), Math.max(...frets)]
  return harmonics(setup, FRET_COUNT)
    .filter((h) => h.neckFret >= Math.max(1, lo) && h.neckFret <= hi)
    .map((h) => {
      const pc = pitchClass(h.nearest)
      return { ...h, note: name(pc), degree: intervalText(rootPc, pc) }
    })
}

/** "D6", "F♯6": the chime's pitch with octave, spelled as on screen. */
export function chimeName(c: Chime): string {
  return prettyNote(spelledName(c.nearest, c.note))
}

/**
 * Chime markers over the wires: labelled like the board (degree or note), with the other
 * label to peek at, and the harmonic (and its cents, when out of tune) read out.
 */
export function chimeMarkers(chimes: readonly Chime[], kind: 'note' | 'interval'): FretMarker[] {
  return chimes.map((c): FretMarker => {
    const note = prettyNote(c.note)
    const flat = Math.round(c.cents) !== 0 ? `, ${Math.abs(Math.round(c.cents))} cents ${c.cents < 0 ? 'flat' : 'sharp'}` : ''
    return {
      pos: c.pos,
      role: 'chime',
      label: kind === 'note' ? note : c.degree,
      altLabel: kind === 'note' ? c.degree : note,
      spoken: spokenNote(c.note),
      stateText: `touch over the wire, ${harmonicWord(c.harmonic)} up${flat}`,
      midi: c.midi,
    }
  })
}

export interface ChimeRow {
  /** Frets above the string's own nut, capo or spike. */
  fret: number
  harmonic: number
  /** Cents off equal temperament, the same for every string at this node. */
  cents: number
  /** Strings 4 → 1 (low to high): what a chord chime across them sounds. */
  chimes: Chime[]
}

/**
 * Strings 1–4 grouped by node, low fret first, each row's chimes strings 4 → 1. The 5th
 * string's nodes sit elsewhere on the neck, so it gets its own list (`fifthChimes`).
 */
export function chimeRows(chimes: readonly Chime[]): ChimeRow[] {
  const rows = new Map<number, ChimeRow>()
  for (const c of chimes) {
    if (c.pos.string === 5) continue
    let row = rows.get(c.fret)
    if (!row) rows.set(c.fret, (row = { fret: c.fret, harmonic: c.harmonic, cents: c.cents, chimes: [] }))
    row.chimes.push(c)
  }
  for (const r of rows.values()) r.chimes.sort((a, b) => b.pos.string - a.pos.string)
  return [...rows.values()].sort((a, b) => a.fret - b.fret)
}

export function fifthChimes(chimes: readonly Chime[]): Chime[] {
  return chimes.filter((c) => c.pos.string === 5).sort((a, b) => a.neckFret - b.neckFret)
}

/** "String 1, chime at fret 12: D6 (R), an octave up." Cents when out of tune. */
export function chimeTapText(c: Chime): string {
  const where = c.pos.string === 5 ? `5th string, chime at neck fret ${c.neckFret}` : `String ${c.pos.string as StringNum}, chime at fret ${c.pos.fret}`
  const off = Math.round(c.cents) !== 0 ? `, ${centsText(c.cents)} from the fretted note` : ''
  return `${where}: ${chimeName(c)} (${c.degree}), ${harmonicWord(c.harmonic)} up${off}.`
}
