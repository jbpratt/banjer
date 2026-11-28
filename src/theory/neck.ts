import type { Midi, Position, Setup, StringNum } from '../domain/types.ts'
import { TUNINGS } from './tunings.ts'

/** Frets on a typical 5-string neck. */
export const FRET_COUNT = 22

/** The 5th string starts at this neck fret. */
export const FIFTH_STRING_START = 5

/** Neck frets with position-marker inlays. 12 is the double inlay. */
export const INLAYS: readonly number[] = [3, 5, 7, 10, 12, 15, 17, 19, 22]
export const DOUBLE_INLAYS: readonly number[] = [12]

export const STRINGS: readonly StringNum[] = [1, 2, 3, 4, 5]

/** Semitones the 5th string's spike moves its nut up (`Setup.fifthRaise`, default the capo). */
export function fifthRaise(setup: Setup): number {
  return setup.fifthRaise ?? setup.capo
}

/** Semitones the 5th string is retuned from the tuning (`Setup.fifthTune`, default 0). */
export function fifthTune(setup: Setup): number {
  return setup.fifthTune ?? 0
}

/** Whether a full capo also clamps the 5th string: from neck fret 6 up it lies across it. */
export function capoClampsFifth(setup: Setup): boolean {
  return setup.capo > FIFTH_STRING_START
}

/**
 * Neck fret where the 5th string's sounding length starts: its own nut (5), the spike
 * (5 + spike), or a capo at 6 or higher, whichever is highest.
 */
export function fifthNut(setup: Setup): number {
  const spike = FIFTH_STRING_START + Math.max(0, fifthRaise(setup))
  return capoClampsFifth(setup) ? Math.max(spike, setup.capo) : spike
}

/** Open-string pitch for a string under this setup (capo, spike and retune applied). */
export function openMidi(setup: Setup, string: StringNum): Midi {
  if (string === 5) return fifthAt(setup, fifthNut(setup))
  return TUNINGS[setup.tuning].strings[string - 1]! + setup.capo
}

/** The 5th string's pitch stopped at a neck fret: its retuned pitch moved up from fret 5. */
function fifthAt(setup: Setup, neck: number): Midi {
  return TUNINGS[setup.tuning].strings[4] + fifthTune(setup) + (neck - FIFTH_STRING_START)
}

/**
 * Sounding pitch of a tab position.
 * A fretted 5th string sounds at its neck fret: the spike doesn't change it, a retune does.
 */
export function soundingMidi(setup: Setup, pos: Position): Midi {
  if (pos.string === 5) return pos.fret === 0 ? openMidi(setup, 5) : fifthAt(setup, pos.fret)
  return openMidi(setup, pos.string) + pos.fret
}

/**
 * Absolute neck fret where a position is played, for drawing.
 * For an open string this is its nut: 0, the capo, or the 5th string's nut, spike or capo.
 */
export function neckFret(setup: Setup, pos: Position): number {
  if (pos.string === 5) return pos.fret === 0 ? fifthNut(setup) : pos.fret
  return setup.capo + pos.fret
}

/** Whether a tab position exists on this setup's neck. A fretted 5th string lies above its nut. */
export function isValidPosition(setup: Setup, pos: Position, maxFret = FRET_COUNT): boolean {
  if (!Number.isInteger(pos.fret) || pos.fret < 0) return false
  if (pos.string === 5) {
    if (pos.fret === 0) return fifthNut(setup) <= maxFret
    return pos.fret > fifthNut(setup) && pos.fret <= maxFret
  }
  return setup.capo + pos.fret <= maxFret
}

/**
 * Every position whose neck fret falls in `[lo, hi]` (absolute, inclusive) and whose
 * sounding pitch passes `keep`. Open strings count when their nut is in range.
 */
export function positionsWhere(
  setup: Setup,
  [lo, hi]: readonly [number, number],
  keep: (midi: Midi) => boolean,
): Position[] {
  const out: Position[] = []
  for (const string of STRINGS) {
    const first = string === 5 ? fifthNut(setup) : setup.capo
    for (let neck = Math.max(lo, first); neck <= Math.min(hi, FRET_COUNT); neck++) {
      const fret = neck === first ? 0 : string === 5 ? neck : neck - setup.capo
      const pos: Position = { string, fret }
      if (keep(soundingMidi(setup, pos))) out.push(pos)
    }
  }
  return out
}

/** Every position that sounds exactly `midi`. */
export function positionsForMidi(setup: Setup, midi: Midi, frets: readonly [number, number] = [0, FRET_COUNT]): Position[] {
  return positionsWhere(setup, frets, (m) => m === midi)
}

/**
 * Relative x-coordinate (0 at nut, 1 at bridge) of a neck fret, equal-tempered.
 * Useful for physically plausible fretboard drawing.
 */
export function fretX(fret: number): number {
  return 1 - 2 ** (-fret / 12)
}
