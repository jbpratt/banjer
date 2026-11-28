/**
 * Tuner targets and retuning plans, spelled in the tuning's key.
 */
import type { Midi, Setup, StringNum, TuningId } from '../domain/types.ts'
import { STRINGS, openMidi } from './neck.ts'
import { midiToHz, pitchClass, prettyNote, spell, spelledName } from './pitch.ts'
import type { SpelledNote } from './pitch.ts'
import { TUNINGS } from './tunings.ts'
import { soundingKey } from './setups.ts'

export interface TunerTarget {
  string: StringNum
  /** Open-string pitch with capo, 5th-string spike and retune applied. */
  midi: Midi
  /** Spelled in the setup's sounding home key: 'D4', 'Bb3' at open G capo 3. */
  name: string
  /** At A4 = 440. */
  hz: number
}

/** The key a setup's open strings are spelled in: its first home key moved up by the capo. */
function setupKey(setup: Setup): SpelledNote {
  return soundingKey(setup, TUNINGS[setup.tuning].homeKeys[0]!)
}

/** What each open string should read on a tuner, string 1 first. */
export function tunerTargets(setup: Setup, a4 = 440): TunerTarget[] {
  const key = setupKey(setup)
  return STRINGS.map((string) => {
    const midi = openMidi(setup, string)
    return { string, midi, name: spelledName(midi, spell(pitchClass(midi), key)), hz: midiToHz(midi, a4) }
  })
}

export interface RetuneStep {
  string: StringNum
  fromMidi: Midi
  toMidi: Midi
  /** Without octave, each spelled in its tuning's home key: 'B' → 'C'. */
  from: SpelledNote
  to: SpelledNote
  direction: 'up' | 'down'
  /** Always positive. */
  semitones: number
}

export interface RetunePlan {
  /** Strings that change, 5 → 1 (the order tunings are written). */
  steps: RetuneStep[]
  /** "Double C: string 4 D→C down 2, string 2 B→C up 1", or "Open G: no change". */
  text: string
}

/** How to get from one tuning to another, string by string. */
export function retunePlan(from: TuningId, to: TuningId): RetunePlan {
  const a = TUNINGS[from]
  const b = TUNINGS[to]
  const keyA = a.homeKeys[0]!
  const keyB = b.homeKeys[0]!
  const steps: RetuneStep[] = []
  for (const string of [...STRINGS].reverse()) {
    const fromMidi = a.strings[string - 1]!
    const toMidi = b.strings[string - 1]!
    if (fromMidi === toMidi) continue
    steps.push({
      string,
      fromMidi,
      toMidi,
      from: spell(pitchClass(fromMidi), keyA),
      to: spell(pitchClass(toMidi), keyB),
      direction: toMidi > fromMidi ? 'up' : 'down',
      semitones: Math.abs(toMidi - fromMidi),
    })
  }
  const body = steps.length
    ? steps.map((s) => `string ${s.string} ${prettyNote(s.from)}→${prettyNote(s.to)} ${s.direction} ${s.semitones}`).join(', ')
    : 'no change'
  return { steps, text: `${b.name}: ${body}` }
}
