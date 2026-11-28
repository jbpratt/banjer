/**
 * What the open 5th string does to a chord. Clawhammer plays the drone on nearly every
 * beat whatever the left hand holds, so each chord either contains it, takes it as a
 * color tone, or rubs against it.
 */
import type { Midi, Setup } from '../domain/types.ts'
import { CHORD_QUALITIES, chordDegree, spellInChord } from './chords.ts'
import { openMidi } from './neck.ts'
import { pcOf, pitchClass } from './pitch.ts'
import type { SpelledNote } from './pitch.ts'
import { modeKey } from './modes.ts'
import type { ModeChord, ModeId } from './modes.ts'

/** 'chord': a chord tone. 'color': an extension that sounds intended. 'clash': a rub. */
export type DroneRole = 'chord' | 'color' | 'clash'

export interface DroneInterval {
  /** Sounding pitch of the open 5th string: capo clamp, spike and retune applied. */
  midi: Midi
  /** Semitones above the chord root, 0–11. */
  semitones: number
  /** Degree over the chord root: '1', 'b3', '5', 'b7', '9', '4', '11', '#5', 'b9'. */
  degree: string
  /** The drone spelled against the chord (`spellInChord`): by degree if a chord tone, else by the root's key. */
  note: SpelledNote
  role: DroneRole
}

/**
 * The open 5th string against `root` + `quality`.
 *
 * A chord tone is 'chord', labelled by the chord's own degree. Otherwise, by semitones
 * above the root:
 * - 1: ♭9, clash.
 * - 2: 9, color.
 * - 3: ♯9 and a clash over a major 3rd; else ♭3, color.
 * - 4: 3 and a clash over a minor 3rd; else (sus or power chords) color.
 * - 5: 4 over a major chord, 11 over a minor one; color.
 * - 6: ♯4, clash (a chord with a ♭5 already has it as a chord tone).
 * - 7: 5, clash (only reached by chords with a ♭5 and no 5th).
 * - 8: ♯5, clash (an aug chord already has it).
 * - 9: 6, color.
 * - 10: ♭7, color.
 * - 11: 7 (maj7), color; a clash over a chord with a ♭7.
 */
export function droneInterval(setup: Setup, root: SpelledNote, quality: string): DroneInterval {
  const midi = openMidi(setup, 5)
  const semitones = pitchClass(midi - pcOf(root))
  const intervals = CHORD_QUALITIES[quality] ?? []
  const has = (s: number) => intervals.includes(s)
  const note = spellInChord(root, quality, pitchClass(midi))
  const tone = chordDegree(quality, semitones)
  if (tone) return { midi, semitones, degree: tone, note, role: 'chord' }
  const [degree, role] = otherTone(semitones, has)
  return { midi, semitones, degree, note, role }
}

function otherTone(semitones: number, has: (s: number) => boolean): [string, DroneRole] {
  switch (semitones) {
    case 1: return ['b9', 'clash']
    case 2: return ['9', 'color']
    case 3: return has(4) ? ['#9', 'clash'] : ['b3', 'color']
    case 4: return ['3', has(3) ? 'clash' : 'color']
    case 5: return has(3) ? ['11', 'color'] : ['4', 'color']
    case 6: return ['#4', 'clash']
    case 7: return ['5', 'clash']
    case 8: return ['#5', 'clash']
    case 9: return ['6', 'color']
    case 10: return ['b7', 'color']
    default: return ['7', has(10) ? 'clash' : 'color']
  }
}

export interface DroneRowEntry {
  chord: ModeChord
  drone: DroneInterval
}

/** The drone against each diatonic triad of a key: one row for Keys (open G in G: 1 ♭7 ♯5 5 4 ♭3 ♭9). */
export function droneRow(setup: Setup, key: SpelledNote, mode: ModeId = 'major'): DroneRowEntry[] {
  return modeKey(key, mode).chords.map((chord) => ({ chord, drone: droneInterval(setup, chord.root, chord.triad) }))
}
