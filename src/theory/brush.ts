/**
 * The brush lens: what a clawhammer brush actually sounds. The nail brushes the top
 * strings (1–2, sometimes 1–3) of whatever the left hand holds, and the thumb adds the
 * open 5th string, so the ear hears that small set, not the whole chord box.
 */
import type { Midi, Setup, StringNum } from '../domain/types.ts'
import { spellInChord } from './chords.ts'
import { openMidi, soundingMidi } from './neck.ts'
import { pitchClass, spell, spelledName } from './pitch.ts'
import type { SpelledNote } from './pitch.ts'
import { chordCandidates } from './identify.ts'
import type { ChordCandidate } from './identify.ts'

/** Frets held on strings 1–4 (index 0 = string 1), relative to the capo; null = not played. */
export type HeldFrets = readonly [number | null, number | null, number | null, number | null]

export interface BrushOptions {
  /** Brush strings 1–2 (default) or 1–3. */
  reach?: 2 | 3
  /** Add the open 5th string (default true). */
  drone?: boolean
  /** Spell candidate roots in this key. */
  key?: SpelledNote
}

export interface SoundingNote {
  string: StringNum
  midi: Midi
  /** Spelled against the best candidate chord (or the key, or sharps, when none). */
  note: SpelledNote
  /** With octave: 'E4'. */
  name: string
}

export interface BrushResult {
  /** Brushed strings in order (1, 2[, 3]), then the drone. Unplayed strings are skipped. */
  notes: SoundingNote[]
  /** Chords the set identifies as, best first (`chordCandidates`). */
  chords: ChordCandidate[]
}

/**
 * What the brush plus drone sounds over a held shape, and what chord that set is.
 * In open G the C shape 2102 brushes E C, plus the g drone: a C chord. Am 2122 brushes the
 * same E C, so the brush also says C; the A only sounds when string 3 or 4 is played.
 */
export function brushNotes(setup: Setup, frets: HeldFrets, opts: BrushOptions = {}): BrushResult {
  const reach = opts.reach ?? 2
  const strings: { string: StringNum; midi: Midi }[] = []
  for (let i = 0; i < reach; i++) {
    const fret = frets[i]
    if (fret === null || fret === undefined) continue
    const string = (i + 1) as StringNum
    strings.push({ string, midi: soundingMidi(setup, { string, fret }) })
  }
  if (opts.drone ?? true) strings.push({ string: 5, midi: openMidi(setup, 5) })
  return describeNotes(strings, opts.key)
}

/** Spell a set of sounding (string, midi) pairs and identify their chord. */
export function describeNotes(strings: readonly { string: StringNum; midi: Midi }[], key?: SpelledNote): BrushResult {
  const chords = chordCandidates(strings.map((s) => s.midi), key)
  const best = chords[0]
  const notes = strings.map(({ string, midi }): SoundingNote => {
    const pc = pitchClass(midi)
    const note = best ? spellInChord(best.root, best.quality, pc) : key ? spell(pc, key) : spell(pc)
    return { string, midi, note, name: spelledName(midi, note) }
  })
  return { notes, chords }
}
