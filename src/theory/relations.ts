/** How chords relate to keys: which major keys a chord belongs to, and as what. */
import type { SpelledNote } from './pitch.ts'
import { majorKey } from './voicings.ts'

/** The fifteen major keys with a key signature (C♭ to C♯); theoretical keys like G♯ are left out. */
export const SIGNATURE_KEYS: readonly SpelledNote[] = [
  'C', 'G', 'D', 'A', 'E', 'B', 'F#', 'C#', 'F', 'Bb', 'Eb', 'Ab', 'Db', 'Gb', 'Cb',
]

export interface KeyRelation {
  key: SpelledNote
  /** Scale degree of the chord's root, 1–7. */
  degree: number
  /** 'V7', 'ii', 'IV'. */
  numeral: string
  /** Whether the chord is the key's diatonic 7th (rather than its triad). */
  seventh: boolean
}

/** I first, then V and IV (the three chords of most old-time tunes), then vi, ii, iii, vii. */
const DEGREE_ORDER: readonly number[] = [1, 5, 4, 6, 2, 3, 7]

/**
 * The major keys where `root` + `quality` is a diatonic triad or diatonic 7th, best home
 * first (I, V, IV, then vi, ii, iii, vii). Matches by spelling, as the key spells it: D7 is
 * V7 in G; D♯m is not in a key that spells it E♭m. Empty when no key stacks it (G6, Gsus4).
 */
export function keysContaining(root: SpelledNote, quality: string): KeyRelation[] {
  const out: KeyRelation[] = []
  for (const key of SIGNATURE_KEYS) {
    for (const c of majorKey(key).chords) {
      if (c.root !== root) continue
      if (c.triad === quality) out.push({ key, degree: c.degree, numeral: c.numeral, seventh: false })
      else if (c.seventh === quality) out.push({ key, degree: c.degree, numeral: c.numeral7, seventh: true })
    }
  }
  return out.sort((a, b) => DEGREE_ORDER.indexOf(a.degree) - DEGREE_ORDER.indexOf(b.degree))
}
