/**
 * Getting to a jam key: which tuning, capo, and 5th-string handling sound in a key.
 * The left hand plays the tuning's shapes (the shape key); the capo moves them up;
 * the 5th string has to be brought along separately, by spike or retune.
 */
import type { Midi, Setup, TuningId } from '../domain/types.ts'
import { fifthNut, openMidi } from './neck.ts'
import { DEFAULT_ROOTS, accidentalCount, noteName, pcOf, pitchClass, plainNames, prettyNote } from './pitch.ts'
import type { SpelledNote } from './pitch.ts'
import { scaleNotes } from './scales.ts'
import { TUNINGS } from './tunings.ts'
import { droneInterval } from './drone.ts'
import { MODES } from './modes.ts'
import type { ModeId } from './modes.ts'

/** Total sharps or flats in the key signature: G 1, D♭ 5, G♯ 8. */
function signatureSize(key: SpelledNote, minor: boolean): number {
  return scaleNotes(key, minor ? 'natural-minor' : 'major').reduce((n, note) => n + accidentalCount(note), 0)
}

/**
 * The plain spelling of a pitch class as a key with the smaller key signature: A♭ over
 * G♯ (4 flats vs 8 sharps), G♯ minor over A♭ minor. Ties take `DEFAULT_ROOTS` (D♭, F♯).
 */
export function keyName(pc: number, minor = false): SpelledNote {
  const fallback = DEFAULT_ROOTS[pitchClass(pc)]!
  return plainNames(pc).reduce<SpelledNote>((best, n) => {
    const d = signatureSize(n, minor) - signatureSize(best, minor)
    return d < 0 ? n : best
  }, fallback)
}

/** The key a shape key sounds in under the capo: G shapes at capo 2 sound in A, at capo 1 in A♭. */
export function soundingKey(setup: Setup, shapeKey: SpelledNote, minor = false): SpelledNote {
  return setup.capo === 0 ? shapeKey : keyName(pcOf(shapeKey) + setup.capo, minor)
}

/** Keys each tuning is played in from its own shapes, and the modes it suits. */
export interface TuningKey {
  tuning: TuningId
  /** The key the left hand plays in, before any capo. */
  shapeKey: SpelledNote
  modes: readonly ModeId[]
}

/**
 * The home keys, plus open G's D (its V: D tunes out of G tuning with the 5th to A).
 * Sawmill's Gsus4 drone suits the modal tunes, not major.
 */
export const TUNING_KEYS: readonly TuningKey[] = [
  { tuning: 'open-g', shapeKey: 'G', modes: ['major', 'mixolydian'] },
  { tuning: 'open-g', shapeKey: 'D', modes: ['major', 'mixolydian'] },
  { tuning: 'double-c', shapeKey: 'C', modes: ['major', 'mixolydian'] },
  { tuning: 'sawmill', shapeKey: 'G', modes: ['mixolydian', 'dorian', 'aeolian'] },
  { tuning: 'standard-c', shapeKey: 'C', modes: ['major'] },
  { tuning: 'double-d', shapeKey: 'D', modes: ['major', 'mixolydian'] },
  { tuning: 'open-d', shapeKey: 'D', modes: ['major'] },
]

export type FifthMethod = 'open' | 'spike' | 'retune'

export interface FifthHandling {
  method: FifthMethod
  /** Neck fret of the railroad spike, for 'spike': 7, 9 or 10. */
  spikeFret?: number
  /**
   * The spike's or retune's semitones (`Setup.fifthRaise` or `Setup.fifthTune`): + up, − down;
   * 0 for open. A capo at 6+ clamps the 5th string on top of this (`midi` includes it).
   */
  semitones: number
  /** Sounding pitch of the open 5th string. */
  midi: Midi
  /** Spelled with octave in the key: 'A4'. */
  name: string
  /** Degree of the drone over the I chord: '1', '5', '3'. */
  degree: string
}

export interface JamSetup {
  /** Tuning, capo, an explicit `fifthRaise` (the spike, 0 if none) and, for a retune, `fifthTune`. */
  setup: Setup
  shapeKey: SpelledNote
  /** The sounding key, spelled as asked. */
  key: SpelledNote
  modes: readonly ModeId[]
  /** The best 5th-string handling: drone on 1 or 5, then open, spike, retune, smallest change. */
  fifth: FifthHandling
  /** Other handlings that put the drone on 1 or 5. */
  alternatives: FifthHandling[]
}

/** Spikes at neck frets 7, 9, 10 raise the 5th string 2, 4, 5 semitones. */
const SPIKES: readonly [fret: number, raise: number][] = [[7, 2], [9, 4], [10, 5]]
const RETUNES: readonly number[] = [1, 2, -1, -2, -3]
const MAX_CAPO = 7

const METHOD_RANK: Readonly<Record<FifthMethod, number>> = { open: 0, spike: 1, retune: 2 }

/**
 * Ways to play in `key`: each tuning × capo 0–7 whose shape key sounds in `key`, with the
 * 5th string handled so it drones on 1 or 5 of the key. An open 5th that is already a
 * chord tone of I (open D's F♯ in D) is kept. Retunes stay within up 2 / down 3 semitones.
 * With `mode`, only tunings that suit it. Sorted by capo (none first), then the 5th string
 * (open before spike before retune), then tuning. A capo at 6 or 7 clamps the 5th string
 * too: open, it sounds from the capo, and only a spike above the capo changes that.
 */
export function setupsFor(key: SpelledNote, mode?: ModeId): JamSetup[] {
  const out: { j: JamSetup; rank: number[] }[] = []
  TUNING_KEYS.forEach((tk, ti) => {
    if (mode && !tk.modes.includes(mode)) return
    const minor = MODES[mode ?? tk.modes[0]!].minor
    for (let capo = 0; capo <= MAX_CAPO; capo++) {
      if (pitchClass(pcOf(tk.shapeKey) + capo) !== pcOf(key)) continue
      const options: { f: FifthHandling; setup: Setup }[] = []
      const consider = (method: FifthMethod, semitones: number, spikeFret?: number) => {
        const setup: Setup = { tuning: tk.tuning, capo, fifthRaise: method === 'spike' ? semitones : 0 }
        if (method === 'retune') setup.fifthTune = semitones
        if (spikeFret !== undefined && spikeFret <= fifthNut({ ...setup, fifthRaise: 0 })) return
        const d = droneInterval(setup, key, minor ? 'm' : '')
        const fits = d.degree === '1' || d.degree === '5' || (method === 'open' && d.role === 'chord')
        if (!fits) return
        const midi = openMidi(setup, 5)
        options.push({ f: { method, ...(spikeFret ? { spikeFret } : {}), semitones, midi, name: noteName(midi, key, minor), degree: d.degree }, setup })
      }
      consider('open', 0)
      for (const [fret, raise] of SPIKES) consider('spike', raise, fret)
      for (const r of RETUNES) consider('retune', r)
      if (options.length === 0) continue
      const rank = (f: FifthHandling) => [f.degree === '1' || f.degree === '5' ? 0 : 1, METHOD_RANK[f.method], Math.abs(f.semitones)]
      options.sort((a, b) => cmp(rank(a.f), rank(b.f)))
      const [best, ...rest] = options as [(typeof options)[number], ...typeof options]
      const fifth = best.f
      out.push({
        j: { setup: best.setup, shapeKey: tk.shapeKey, key, modes: tk.modes, fifth, alternatives: rest.map((o) => o.f) },
        rank: [capo, METHOD_RANK[fifth.method], ti],
      })
    }
  })
  return out.sort((a, b) => cmp(a.rank, b.rank)).map((o) => o.j)
}

function cmp(a: readonly number[], b: readonly number[]): number {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i]! - b[i]!
  return 0
}

/** "Open G, capo 2, 5th string spiked at 7 (A4)". */
export function describeSetup(j: JamSetup): string {
  const parts = [TUNINGS[j.setup.tuning].name, j.setup.capo ? `capo ${j.setup.capo}` : 'no capo']
  const f = j.fifth
  if (f.method === 'spike') parts.push(`5th string spiked at ${f.spikeFret} (${prettyNote(f.name)})`)
  else if (f.method === 'retune') parts.push(`5th string tuned ${f.semitones > 0 ? 'up' : 'down'} ${Math.abs(f.semitones)} to ${prettyNote(f.name)}`)
  else if (j.setup.capo > 5) parts.push(`5th string under the capo (${prettyNote(f.name)})`)
  return parts.join(', ')
}
