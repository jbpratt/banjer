/**
 * Name a set of sounding pitches as chords, returning every candidate rather than one
 * answer: a clawhammer brush plus drone is often three notes that read two ways
 * (D C G is Csus2 or Gsus4).
 */
import type { Midi, PitchClass } from '../domain/types.ts'
import { CHORD_QUALITIES, simplestRoot } from './chords.ts'
import { DEFAULT_ROOTS, pitchClass, spell } from './pitch.ts'
import type { SpelledNote } from './pitch.ts'

export interface ChordCandidate {
  root: SpelledNote
  quality: string
  /** 'C', 'Gsus4', 'D7sus4'. */
  symbol: string
  /** The chord's perfect 5th isn't sounding (allowed for chords of three or more tones). */
  omitsFifth: boolean
  /** The root is the lowest sounding pitch: a root-position name. */
  rootInBass: boolean
}

/**
 * Every chord in `CHORD_QUALITIES` whose tones are exactly the sounding pitch classes, the
 * 5th optional (the rule `isVoicingOf` uses). The root must sound. Best first: complete
 * chords, then root in the bass, then the simpler quality (`CHORD_QUALITIES` order).
 * Roots are spelled in `key` when given, else the simplest spelling of the chord.
 */
export function chordCandidates(midis: readonly Midi[], key?: SpelledNote): ChordCandidate[] {
  if (midis.length === 0) return []
  const played = new Set(midis.map(pitchClass))
  const bass = pitchClass(Math.min(...midis))
  const qualities = Object.entries(CHORD_QUALITIES)
  const found: { c: ChordCandidate; rank: number[] }[] = []
  for (const root of played) {
    qualities.forEach(([quality, intervals], qi) => {
      const tones = new Set(intervals.map((i) => pitchClass(root + i)))
      const fifth = pitchClass(root + 7)
      if (![...played].every((pc) => tones.has(pc))) return
      const missing = [...tones].filter((pc) => !played.has(pc))
      if (missing.length > 1 || (missing.length === 1 && (missing[0] !== fifth || tones.size <= 2))) return
      const omitsFifth = missing.length === 1
      const name = rootName(root, quality, key)
      found.push({
        c: { root: name, quality, symbol: name + quality, omitsFifth, rootInBass: root === bass },
        rank: [omitsFifth ? 1 : 0, root === bass ? 0 : 1, qi],
      })
    })
  }
  found.sort((a, b) => a.rank[0]! - b.rank[0]! || a.rank[1]! - b.rank[1]! || a.rank[2]! - b.rank[2]!)
  return found.map((f) => f.c)
}

function rootName(pc: PitchClass, quality: string, key?: SpelledNote): SpelledNote {
  return key ? spell(pc, key) : simplestRoot(DEFAULT_ROOTS[pc]!, quality)
}
