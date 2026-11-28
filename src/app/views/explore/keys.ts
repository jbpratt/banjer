/** Pure helpers for the Keys view's modes, drone map and jam-key finder. */
import type { Setup } from '../../../domain/types.ts'
import { droneInterval, MODES, openMidi, pitchClass, prettyNote, SCALES, spell, spellDegree, TUNINGS } from '../../../theory/index.ts'
import type { DroneInterval, DroneRole, FifthHandling, JamSetup, ModeChange, ModeChord, ModeId, ModeKeyInfo, SpelledNote } from '../../../theory/index.ts'
import type { Settings } from '../../settings.ts'
import { degreeWord } from './lab.ts'
import type { Strum } from './lab.ts'

/** "G mixolydian", "G major". */
export function keyModeTitle(key: SpelledNote, mode: ModeId): string {
  return `${prettyNote(key)} ${mode}`
}

/** "♭7: lower the 7th one fret (F♯ → F)": a degree that differs from major, as the edit that makes it. */
export function modeChangeText(c: ModeChange): string {
  const n = Math.abs(c.semitones)
  const frets = n === 1 ? 'one fret' : `${n} frets`
  const verb = c.semitones < 0 ? 'lower' : 'raise'
  return `${prettyNote(c.label)}: ${verb} the ${degreeWord(String(c.degree))} ${frets} (${prettyNote(c.major)} → ${prettyNote(c.note)})`
}

/** The major key with the same notes: A dorian → G, D mixolydian → G, E aeolian → G. */
export function parentMajor(tonic: SpelledNote, mode: ModeId): SpelledNote {
  const down: Record<ModeId, string> = { major: '1', mixolydian: '4', dorian: 'b7', aeolian: 'b3' }
  return spellDegree(tonic, down[mode])
}

/** The degrees each half step follows, as shown: major ['3', '7'], dorian ['2', '6']. */
export function halfStepsAfter(info: ModeKeyInfo): string[] {
  const { degrees } = SCALES[MODES[info.mode].scale]
  return info.steps.flatMap((s, i) => (s === 'H' ? [prettyNote(degrees[i]!)] : []))
}

/** The chord a mode is heard by: ♭VII in every old-time mode, none in major. */
export function signatureChord(info: ModeKeyInfo): ModeChord | null {
  return info.chords.find((c) => c.degreeLabel === 'b7') ?? null
}

export interface Cadence {
  /** The chord that leads home, and the quality it is strummed as. */
  from: ModeChord
  fromQuality: string
  /** The tonic chord. */
  to: ModeChord
  /** "V7 → I", "♭VII → i". */
  text: string
}

/** The move home: V7 → I in major, ♭VII → I (or i) in the modes. */
export function cadence(info: ModeKeyInfo): Cadence {
  const to = info.chords[0]!
  const sig = signatureChord(info)
  if (!sig) {
    const v = info.chords[4]!
    return { from: v, fromQuality: v.seventh, to, text: `${v.numeral7} → ${to.numeral}` }
  }
  return { from: sig, fromQuality: sig.triad, to, text: `${sig.numeral} → ${to.numeral}` }
}

/** The 7th chord that is a plain (dominant) 7: V7 in major, I7 in mixolydian, IV7 in dorian. */
export function dominantChord(info: ModeKeyInfo): ModeChord | undefined {
  return info.chords.find((c) => c.seventh === '7')
}

/** Shape + word for a drone role, so the map never leans on color: ● chord tone, ◆ color, ✕ clash. */
export const DRONE_ROLE: Readonly<Record<DroneRole, { glyph: string; word: string }>> = {
  chord: { glyph: '●', word: 'chord tone' },
  color: { glyph: '◆', word: 'color' },
  clash: { glyph: '✕', word: 'clash' },
}

/**
 * A key chip's strum with the open 5th string in it. Keys plays the drone over every chord,
 * as clawhammer does, so a color or clash is heard; an authored shape's own 5th string stays.
 */
export function withDrone(setup: Setup, s: Strum): Strum {
  return s.drone === null ? { ...s, drone: openMidi(setup, 5) } : s
}

export interface DroneCheck {
  drone: DroneInterval
  tonic: ModeChord
  clash: boolean
  /** "5th string G: ♭7 over A, a color tone." */
  text: string
}

/** What the current 5th string is over the key's I chord, stated as a fact. */
export function droneCheck(setup: Setup, info: ModeKeyInfo): DroneCheck {
  const tonic = info.chords[0]!
  const drone = droneInterval(setup, tonic.root, tonic.triad)
  const role = DRONE_ROLE[drone.role].word
  const over = `${prettyNote(drone.degree)} over ${prettyNote(tonic.root + tonic.triad)}`
  const clash = drone.role === 'clash'
  const text = clash
    ? `5th string ${prettyNote(drone.note)}: ${over}. It clashes with the ${tonic.numeral} chord.`
    : `5th string ${prettyNote(drone.note)}: ${over}, a ${role}.`
  return { drone, tonic, clash, text }
}

/** Settings that put a jam setup on every view: capo-linked or open when they can, else 'tuned'. */
export function jamSettings(j: JamSetup): Pick<Settings, 'tuning' | 'capo' | 'fifth' | 'fifthRaise'> {
  const { tuning, capo } = j.setup
  const raise = j.setup.fifthRaise ?? capo
  if (raise === capo) return { tuning, capo, fifth: 'capo', fifthRaise: 0 }
  if (raise === 0) return { tuning, capo, fifth: 'open', fifthRaise: 0 }
  return { tuning, capo, fifth: 'tuned', fifthRaise: raise }
}

/** Whether two setups sound the same: tuning, capo, and the 5th string's pitch. */
export function sameSetup(a: Setup, b: Setup): boolean {
  return a.tuning === b.tuning && a.capo === b.capo && openMidi(a, 5) === openMidi(b, 5)
}

/** "open", "spiked at 7", "up 2": how the 5th string gets to its note. */
export function fifthMethodText(f: FifthHandling): string {
  if (f.method === 'spike') return `spiked at ${f.spikeFret}`
  if (f.method === 'retune') return `${f.semitones > 0 ? 'up' : 'down'} ${Math.abs(f.semitones)}`
  return 'open'
}

export interface JamRow {
  tuning: string
  capo: string
  /** "5th spiked at 7 (A)". */
  fifth: string
  /** "drone on 1": the 5th string over the I chord. */
  drone: string
}

/** One jam setup as glanceable parts. */
export function jamRow(j: JamSetup): JamRow {
  const note = prettyNote(j.fifth.name.replace(/-?\d+$/, ''))
  return {
    tuning: TUNINGS[j.setup.tuning].name,
    capo: j.setup.capo ? `capo ${j.setup.capo}` : 'no capo',
    fifth: `5th ${fifthMethodText(j.fifth)} (${note})`,
    drone: `drone on ${prettyNote(j.fifth.degree)}`,
  }
}

/** The 5th-string option the Explore toolbar shows for a 'tuned' setting: "Up 2 (A)", spelled in `key`. */
export function tunedFifthLabel(setup: Setup, key: SpelledNote): string {
  const raise = setup.fifthRaise ?? setup.capo
  const name = prettyNote(spell(pitchClass(openMidi(setup, 5)), key))
  return raise === 0 ? `Open (${name})` : `${raise > 0 ? 'Up' : 'Down'} ${Math.abs(raise)} (${name})`
}

/** The key's major chords among I, IV, V and ♭VII, for the barre list: I IV V in major, I IV ♭VII in mixolydian. */
export function barreChords(info: ModeKeyInfo): ModeChord[] {
  return [0, 3, 4, 6].map((i) => info.chords[i]!).filter((c) => c.triad === '')
}
