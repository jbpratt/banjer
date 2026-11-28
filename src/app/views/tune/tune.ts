/** Pure helpers for the Tune view: the tuner, the note lens, and echo prompts. */
import type { Midi, PitchClass, Position, Setup, StringNum } from '../../../domain/types.ts'
import {
  CHORD_FORMULAS,
  FIFTH_STRING_START,
  fifthRaise,
  neckFret,
  openMidi,
  pcOf,
  pitchClass,
  prettyNote,
  SCALES,
  scaleNotes,
  spell,
  spellDegree,
} from '../../../theory/index.ts'
import type { SpelledNote, TunerTarget } from '../../../theory/index.ts'
import type { FretMarker, PitchRingProps, RingNote } from '../../../ui/instrument/types.ts'
import { intervalText, spokenNote } from '../../markers.ts'
import { parseRoute } from '../../routes.ts'
import type { LabelMode } from '../../settings.ts'
import { degreeText, degreeWord, resolveChord, resolveKey } from '../explore/lab.ts'

// ── Tuner ──────────────────────────────────────────────────────────────────────────────

/** Strings as players read a tuning (gDGBD): the short 5th string first. */
export const TUNER_ORDER: readonly StringNum[] = [5, 4, 3, 2, 1]

/** Within this many cents reads as in tune. */
export const IN_TUNE_CENTS = 3
/** The needle's full swing either way. */
export const NEEDLE_CENTS = 50
/** Searched either side of the chosen string's target, semitones. */
export const TRACK_RANGE = 7

export function centsOff(midi: number, target: Midi): number {
  return (midi - target) * 100
}

export interface CentsDisplay {
  /** Rounded cents. */
  cents: number
  /** '+4¢', '−12¢', '0¢'. */
  text: string
  inTune: boolean
  /** 'In tune', '4¢ sharp', '1.3 semitones flat'. */
  word: string
  /** What to do with the peg, or null in tune. */
  advice: 'tune down' | 'tune up' | null
  /** Needle position, −1 (50¢ flat) to 1 (50¢ sharp), clamped. */
  needle: number
  /** Further off than the needle shows. */
  offScale: boolean
}

export function centsDisplay(rawCents: number): CentsDisplay {
  const cents = Math.round(rawCents)
  const abs = Math.abs(cents)
  const inTune = Math.abs(rawCents) <= IN_TUNE_CENTS
  const sign = cents > 0 ? '+' : cents < 0 ? '−' : ''
  const side = cents > 0 ? 'sharp' : 'flat'
  const word = inTune ? 'In tune' : abs >= 100 ? `${(abs / 100).toFixed(1)} semitones ${side}` : `${abs}¢ ${side}`
  return {
    cents,
    text: `${sign}${abs}¢`,
    inTune,
    word,
    advice: inTune ? null : cents > 0 ? 'tune down' : 'tune up',
    needle: Math.max(-1, Math.min(1, rawCents / NEEDLE_CENTS)),
    offScale: Math.abs(rawCents) > NEEDLE_CENTS,
  }
}

/** The target closest to a heard pitch (ties go to the lower string number, as listed). */
export function nearestTarget(targets: readonly TunerTarget[], midi: number): TunerTarget | null {
  let best: TunerTarget | null = null
  for (const t of targets) if (!best || Math.abs(midi - t.midi) < Math.abs(midi - best.midi)) best = t
  return best
}

/** The search range for auto-pick: every target ± TRACK_RANGE. */
export function autoRange(targets: readonly TunerTarget[]): { minMidi: Midi; maxMidi: Midi } {
  const ms = targets.map((t) => t.midi)
  return { minMidi: Math.min(...ms) - TRACK_RANGE, maxMidi: Math.max(...ms) + TRACK_RANGE }
}

export interface HeldReading {
  /** Median cents off the string's target over the stable stretch. */
  cents: number
  /** The heard pitch, fractional MIDI. */
  midi: number
}

export interface TunerState {
  /** The string the recent readings belong to. */
  string: StringNum | null
  /** Recent readings' cents for `string`, oldest first, at most STABLE_COUNT. */
  recent: number[]
  /** The latest reading (null in silence), for the live needle. */
  live: { string: StringNum; cents: number; midi: number } | null
  /** The last stable reading per string, kept after the note stops. */
  held: Partial<Record<StringNum, HeldReading>>
}

/** Readings (~21 ms apart) that must agree before one is held: about 130 ms. */
export const STABLE_COUNT = 6
/** How far the agreeing readings may spread, cents. */
export const STABLE_SPREAD = 6

export const EMPTY_TUNER: TunerState = { string: null, recent: [], live: null, held: {} }

export type TunerAction =
  | { type: 'reading'; string: StringNum; target: Midi; midi: number }
  /** The note stopped (silence, noise, or a new pluck). */
  | { type: 'gap' }
  /** Forget held readings for these strings (they were retuned), or all of them. */
  | { type: 'forget'; strings?: readonly StringNum[] }

function median(xs: readonly number[]): number {
  const s = [...xs].sort((a, b) => a - b)
  const m = s.length >> 1
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2
}

export function tunerReducer(state: TunerState, action: TunerAction): TunerState {
  switch (action.type) {
    case 'reading': {
      const cents = centsOff(action.midi, action.target)
      const recent = (state.string === action.string ? [...state.recent, cents] : [cents]).slice(-STABLE_COUNT)
      const live = { string: action.string, cents, midi: action.midi }
      const stable = recent.length === STABLE_COUNT && Math.max(...recent) - Math.min(...recent) <= STABLE_SPREAD
      if (!stable) return { ...state, string: action.string, recent, live }
      const c = median(recent)
      const held = { ...state.held, [action.string]: { cents: Math.round(c * 10) / 10, midi: action.target + c / 100 } }
      return { string: action.string, recent, live, held }
    }
    case 'gap':
      return state.live === null && state.recent.length === 0 ? state : { ...state, string: null, recent: [], live: null }
    case 'forget': {
      if (!action.strings) return EMPTY_TUNER
      const held = { ...state.held }
      for (const s of action.strings) delete held[s]
      return { ...state, held }
    }
  }
}

/** "Capo 2 · 5th string spiked at fret 7 (A)", spelled in the targets' key. */
export function setupText(setup: Setup, fifthTarget: TunerTarget | undefined): string {
  const capo = setup.capo === 0 ? 'No capo' : `Capo ${setup.capo}`
  const raise = fifthRaise(setup)
  const tune = setup.fifthTune ?? 0
  const name = fifthTarget ? prettyNote(fifthTarget.name.replace(/-?\d+$/, '')) : ''
  const fifth =
    tune !== 0
      ? `5th string tuned ${tune > 0 ? 'up' : 'down'} ${Math.abs(tune)} (${name})`
      : raise === 0
        ? `5th string open (${name})`
        : `5th string up ${raise} (spike at fret ${FIFTH_STRING_START + raise}, ${name})`
  return `${capo} · ${fifth}`
}

// ── Note lens ──────────────────────────────────────────────────────────────────────────

/** The nearest equal-tempered note to a heard pitch and how far off it is. */
export function nearestNote(midi: number): { midi: Midi; cents: number } {
  const m = Math.round(midi)
  return { midi: m, cents: (midi - m) * 100 }
}

/**
 * Positions sounding a note, nearest the previous one first: by neck fret, then string. With
 * no previous position, lowest on the neck first (open strings and first position).
 */
export function rankCandidates(setup: Setup, positions: readonly Position[], previous: Position | null): Position[] {
  const at = previous ? neckFret(setup, previous) : 0
  const ps = previous?.string ?? 1
  const cost = (p: Position) => Math.abs(neckFret(setup, p) - at) * 2 + Math.abs(p.string - ps)
  return [...positions].sort((a, b) => cost(a) - cost(b) || neckFret(setup, a) - neckFret(setup, b) || a.string - b.string)
}

/**
 * Settles a stream of rounded notes: a note counts once it reads the same SETTLE_COUNT times
 * in a row. `fresh` marks the reading that settled it (a new note, or the same one re-plucked
 * after a gap), so a view can react once per note.
 */
export interface SettleState {
  candidate: Midi | null
  count: number
  settled: Midi | null
  fresh: boolean
}

export const SETTLE_COUNT = 4
export const EMPTY_SETTLE: SettleState = { candidate: null, count: 0, settled: null, fresh: false }

export function settleNote(state: SettleState, note: Midi | null): SettleState {
  if (note === null) return { ...state, candidate: null, count: 0, fresh: false }
  const count = note === state.candidate ? state.count + 1 : 1
  const fresh = count === SETTLE_COUNT
  return { candidate: note, count, settled: fresh ? note : state.settled, fresh }
}

// ── Explore context ────────────────────────────────────────────────────────────────────

export interface ExploreContext {
  key: SpelledNote
  chord: { root: SpelledNote; quality: string }
}

/** The key and chord last shown in Explore, from its remembered hashes. */
export function exploreContext(keysHash: string | undefined, chordsHash: string | undefined): ExploreContext {
  const k = keysHash ? parseRoute(keysHash) : null
  const c = chordsHash ? parseRoute(chordsHash) : null
  const key = resolveKey(k?.view === 'explore' && k.mode === 'keys' ? k.subject : undefined).value
  const chord = resolveChord(c?.view === 'explore' && c.mode === 'chords' ? c.subject : undefined).value
  return { key, chord }
}

// ── Echo ───────────────────────────────────────────────────────────────────────────────

export type EchoKind = 'same' | 'degree' | 'chord'

export interface EchoPrompt {
  kind: EchoKind
  /** The ask: "Play back the note you hear, any octave", "Play the 6th of G major". */
  text: string
  targetPc: PitchClass
  /** The answer, spelled in context. Revealed after an answer for 'same'. */
  target: SpelledNote
  /** The note the app plays ('same' only). */
  playMidi?: Midi
  /** The degree asked for ('degree', 'chord'). */
  degree?: string
}

/** A playable range for prompts: the 4th string open up to the 7th fret of the 1st. */
export function echoRange(setup: Setup): [Midi, Midi] {
  return [openMidi(setup, 4), openMidi(setup, 1) + 7]
}

/** The chord degrees an echo asks for: its 3rd and 7th (or 6th), else every non-root tone. */
export function chordEchoDegrees(quality: string): string[] {
  const f = CHORD_FORMULAS[quality] ?? []
  const picked = f.filter((d) => /^(b|#)?3$|^(bb|b)?7$|^6$/.test(d))
  return picked.length > 0 ? picked : f.filter((d) => d !== '1')
}

const pick = <T>(xs: readonly T[], rand: () => number): T => xs[Math.min(xs.length - 1, Math.floor(rand() * xs.length))]!

/**
 * A new prompt of `kind`. Avoids repeating the previous prompt's answer when there is any
 * other choice. `rand` is Math.random in the app, seeded in tests.
 */
export function makePrompt(kind: EchoKind, setup: Setup, ctx: ExploreContext, rand: () => number, previous?: EchoPrompt): EchoPrompt {
  const notPrev = <T>(xs: T[], pc: (x: T) => PitchClass): T[] => {
    const rest = previous ? xs.filter((x) => pc(x) !== previous.targetPc) : xs
    return rest.length > 0 ? rest : xs
  }
  switch (kind) {
    case 'same': {
      const [lo, hi] = echoRange(setup)
      const midis = notPrev(
        Array.from({ length: hi - lo + 1 }, (_, i) => lo + i),
        (m) => pitchClass(m),
      )
      const m = pick(midis, rand)
      return { kind, text: 'Play back the note you hear, in any octave.', targetPc: pitchClass(m), target: spell(pitchClass(m), ctx.key), playMidi: m }
    }
    case 'degree': {
      const notes = scaleNotes(ctx.key, 'major')
      const degrees = notPrev(
        ['1', '2', '3', '4', '5', '6', '7'],
        (d) => pcOf(notes[Number(d) - 1]!),
      )
      const d = pick(degrees, rand)
      const target = notes[Number(d) - 1]!
      return { kind, text: `Play the ${degreeWord(d)} of ${prettyNote(ctx.key)} major.`, targetPc: pcOf(target), target, degree: d }
    }
    case 'chord': {
      const { root, quality } = ctx.chord
      const degrees = notPrev(chordEchoDegrees(quality), (d) => pcOf(spellDegree(root, d)))
      const d = pick(degrees, rand)
      const target = spellDegree(root, d)
      return { kind, text: `Play the ${degreeWord(d)} of ${prettyNote(root + quality)}.`, targetPc: pcOf(target), target, degree: d }
    }
  }
}

export interface EchoAnswer {
  match: boolean
  /** The note heard, spelled as the target when it matches, else in the key. */
  played: SpelledNote
  midi: Midi
  /** "That's C, the ♭7 of D7." / "You played B. The ♭7 of D7 is C." */
  text: string
}

function askedFor(p: EchoPrompt, ctx: ExploreContext): string {
  if (p.kind === 'degree') return `the ${degreeWord(p.degree!)} of ${prettyNote(ctx.key)} major`
  if (p.kind === 'chord') return `the ${degreeWord(p.degree!)} of ${prettyNote(ctx.chord.root + ctx.chord.quality)}`
  return 'the note played'
}

/** Whether a heard note answers the prompt: by pitch class, any octave. A fact, not a grade. */
export function checkEcho(prompt: EchoPrompt, ctx: ExploreContext, midi: Midi): EchoAnswer {
  const match = pitchClass(midi) === prompt.targetPc
  const played = match ? prompt.target : spell(pitchClass(midi), ctx.key)
  const what = askedFor(prompt, ctx)
  let text: string
  if (match) {
    const octaves = prompt.playMidi !== undefined ? Math.round((midi - prompt.playMidi) / 12) : 0
    const where = octaves === 0 ? '' : ` ${Math.abs(octaves) === 1 ? 'an octave' : `${Math.abs(octaves)} octaves`} ${octaves > 0 ? 'up' : 'down'}`
    text = prompt.kind === 'same' ? `That’s ${prettyNote(played)}, the same note${where}.` : `That’s ${prettyNote(played)}, ${what}.`
  } else {
    text = `You played ${prettyNote(played)}. ${what[0]!.toUpperCase()}${what.slice(1)} is ${prettyNote(prompt.target)}.`
  }
  return { match, played, midi, text }
}

// ── Board and ring for a heard note ────────────────────────────────────────────────────

/**
 * Markers for every position of a heard note: all hollow and equal, except the first of
 * `ranked` (nearest the previous note), filled. Labels are degrees of `key` or note names.
 */
export function heardMarkers(midi: Midi, ranked: readonly Position[], key: SpelledNote, labels: LabelMode): FretMarker[] {
  const note = spell(pitchClass(midi), key)
  const degree = intervalText(pcOf(key), pitchClass(midi))
  const name = prettyNote(note)
  return ranked.map((pos, i) => ({
    pos,
    role: i === 0 ? 'chord' : 'scale',
    label: labels === 'note' ? name : degree,
    altLabel: labels === 'note' ? degree : name,
    spoken: spokenNote(note),
    ...(i === 0 ? { state: 'active' as const, stateText: 'nearest the last note' } : { stateText: 'also here' }),
  }))
}

/** The key's major scale on a pitch ring with the heard note filled (added if chromatic). */
export function heardRing(key: SpelledNote, heardPc: PitchClass | null): PitchRingProps {
  const tonic = pcOf(key)
  const notes: RingNote[] = SCALES.major.degrees.map((d) => {
    const n = spellDegree(key, d)
    const semis = pitchClass(pcOf(n) - tonic)
    return { semis, name: prettyNote(n), label: degreeText(d), role: semis === 0 ? 'root' : 'scale' }
  })
  let heard: RingNote | undefined
  if (heardPc !== null) {
    const semis = pitchClass(heardPc - tonic)
    heard = notes.find((n) => n.semis === semis)
    if (!heard) {
      heard = { semis, name: prettyNote(spell(heardPc, key)), label: intervalText(tonic, heardPc), role: 'chord' }
      notes.push(heard)
      notes.sort((a, b) => a.semis - b.semis)
    } else if (heard.role !== 'root') heard.role = 'chord'
  }
  const scale = notes.filter((n) => SCALES.major.intervals.includes(n.semis)).map((n) => n.name)
  const heardText = heard ? `; heard ${heard.name}, ${heard.label === 'R' ? 'the root' : heard.label}` : ''
  return {
    notes,
    title: `${prettyNote(key)} major`,
    ...(heard ? { subtitle: `heard ${heard.name} (${heard.label})` } : {}),
    label: `${prettyNote(key)} major: ${scale.join(' ')}${heardText}`,
  }
}
