// Pure wording and links for the recording matcher's result.
import type { KeyCandidate, MatchMode, RecordingAnalysis } from '../../../audio/ear/analysis.ts'
import { describeSetup, keyName, MODES, prettyNote, setupsFor } from '../../../theory/index.ts'
import type { JamSetup, SpelledNote } from '../../../theory/index.ts'
import { formatRoute } from '../../routes.ts'
import { CENTS, signed } from './listen.ts'

/** Within this many cents the recording counts as at A440. */
export const IN_TUNE_CENTS = 3

/** "+34¢ sharp", "−12¢ flat", "In tune (A440)". */
export function tuningText(cents: number): string {
  const c = Math.round(cents)
  if (Math.abs(c) < IN_TUNE_CENTS) return 'In tune (A440)'
  return `${signed(c)}¢ ${c > 0 ? 'sharp' : 'flat'}`
}

/** Fine pitch that brings the recording to A440: the offset's opposite, within the looper's range. */
export function correctionCents(cents: number): number {
  return Math.max(CENTS.min, Math.min(CENTS.max, -Math.round(cents)))
}

export interface KeyGuess {
  tonic: SpelledNote
  mode: MatchMode
  /** "A mixolydian", "D major". */
  name: string
  /** `#/explore/keys/A/mixolydian`. */
  href: string
}

export function keyGuess(c: KeyCandidate): KeyGuess {
  const tonic = keyName(c.tonic, MODES[c.mode].minor)
  return {
    tonic,
    mode: c.mode,
    name: `${prettyNote(tonic)} ${c.mode}`,
    href: formatRoute({ view: 'explore', mode: 'keys', subject: tonic, keyMode: c.mode }),
  }
}

export interface MatchSummary {
  tuning: string
  correction: number
  best: KeyGuess | null
  /** "likely" or "maybe": how far the best leads. */
  sureness: 'likely' | 'maybe'
  runnerUp: KeyGuess | null
  /** The first way to play in the best key, if any tuning reaches it. */
  setup: JamSetup | null
  setupText: string | null
}

/** Confidence at or above this reads "likely". */
export const LIKELY = 0.3

export function summarize(a: RecordingAnalysis): MatchSummary {
  const [first, second] = a.candidates
  const best = first ? keyGuess(first) : null
  const setup = best ? (setupsFor(best.tonic, best.mode)[0] ?? null) : null
  return {
    tuning: tuningText(a.tuningCents),
    correction: correctionCents(a.tuningCents),
    best,
    sureness: a.confidence >= LIKELY ? 'likely' : 'maybe',
    runnerUp: second ? keyGuess(second) : null,
    setup,
    setupText: setup ? describeSetup(setup) : null,
  }
}
