/**
 * Natural harmonics ("chimes"): touch a string lightly at k/n of its length and it rings
 * its nth harmonic, open pitch + 12·log2(n) semitones. Equal-tempered frets sit close to
 * these nodes, so each node is listed at its nearest fret.
 */
import type { Midi, Position, Setup, StringNum } from '../domain/types.ts'
import { FIFTH_STRING_START, STRINGS, fifthRaise, openMidi } from './neck.ts'
import { noteName } from './pitch.ts'
import type { SpelledNote } from './pitch.ts'

export interface HarmonicNode {
  /** Frets above the string's own nut (or capo, or spike). */
  fret: number
  /** Exact node position in (fractional) frets: −12·log2(1 − k/n). */
  exactFret: number
  /** Which harmonic: 2 = octave, 3 = octave + 5th, 4 = two octaves, 5 = two octaves + major 3rd. */
  harmonic: number
}

const NODE_FRACTIONS: readonly [k: number, n: number][] = [
  [1, 5], [1, 4], [1, 3], [2, 5], [1, 2], [3, 5], [2, 3], [3, 4],
]

/**
 * Nodes from the string's own nut: 12 (2nd harmonic), 7 and 19 (3rd), 5 and 24 (4th),
 * 4, 9 and 16 (5th; it sounds about 13.7 cents flat of equal temperament).
 */
export const HARMONIC_NODES: readonly HarmonicNode[] = NODE_FRACTIONS.map(([k, n]) => {
  const exactFret = -12 * Math.log2(1 - k / n)
  return { fret: Math.round(exactFret), exactFret, harmonic: n }
})

export interface Harmonic extends HarmonicNode {
  /** Where to touch, written as in tab (strings 1–4 relative to the capo; string 5 at its neck fret). */
  pos: Position
  /** Absolute neck fret of the node. */
  neckFret: number
  /** Sounding pitch as a fractional MIDI number (the 5th harmonic isn't a whole semitone). */
  midi: number
  /** Nearest equal-tempered pitch. */
  nearest: Midi
  /** Cents from `nearest`: 0 except the 5th harmonic, ≈ −13.7. */
  cents: number
  /** `nearest` with octave, spelled in `key` when given. */
  name: string
}

/**
 * Harmonics on one string up to absolute neck fret `maxFret`. The default 24 includes the
 * nodes past the 22nd fret, over the head; pass `FRET_COUNT` to keep to the fretboard.
 * The 5th string's length starts at its nut or spike (neck fret 5 + `fifthRaise`), so
 * with no spike its 12, 7 and 5 nodes sit at neck frets 17, 12 and 10.
 */
export function harmonicsOn(setup: Setup, string: StringNum, maxFret = 24, key?: SpelledNote): Harmonic[] {
  const start = string === 5 ? FIFTH_STRING_START + fifthRaise(setup) : setup.capo
  const open = openMidi(setup, string)
  return HARMONIC_NODES.flatMap((node): Harmonic[] => {
    const neckFret = start + node.fret
    if (neckFret > maxFret) return []
    const midi = open + 12 * Math.log2(node.harmonic)
    const nearest = Math.round(midi)
    return [{
      ...node,
      pos: { string, fret: string === 5 ? neckFret : node.fret },
      neckFret,
      midi,
      nearest,
      cents: (midi - nearest) * 100,
      name: noteName(nearest, key),
    }]
  })
}

/** Harmonics on every string, string 1 first, each string low node to high. */
export function harmonics(setup: Setup, maxFret = 24, key?: SpelledNote): Harmonic[] {
  return STRINGS.flatMap((s) => harmonicsOn(setup, s, maxFret, key))
}
