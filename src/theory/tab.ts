// Pure helpers over a Tab for the Tabs view: the learner's fixes, key inference, the transpose
// readout, form warnings and play-order text, and events as spoken words.
import type { Midi, ModeId, NoteName, Setup, Tab, TabEvent, TabMeasure, TabNote, TabTechnique, TabWarning } from '../domain/types.ts'
import { MODE_IDS, MODES } from './modes.ts'
import { soundingMidi } from './neck.ts'
import { intervalLabel, pcOf, pitchClass, prettyNote, spell, spellDegree } from './pitch.ts'
import type { SpelledNote } from './pitch.ts'
import { SCALES } from './scales.ts'
import { keyName, TUNING_KEYS } from './setups.ts'
import { TICKS_PER_QUARTER, buildTimeline } from './timeline.ts'
import { TUNINGS } from './tunings.ts'

/** Repeat and volta marks on one measure, as the learner set them. */
export interface FormMarks {
  repeatStart?: boolean
  repeatEnd?: boolean
  repeatTimes?: number
  endings?: number[]
}

/** The learner's fixes to what the reader produced. Stored beside the untouched reader output. */
export interface TabEdits {
  title?: string
  setup?: Setup
  timeSignature?: { beats: number; unit: number }
  /** Full speed, quarter-note bpm. */
  tempo?: number
  key?: { tonic: NoteName; mode: ModeId }
  /** Form marks by measure index, replacing what was read. */
  form?: Record<number, FormMarks>
  /** Warning ids marked "looks right". */
  checked?: string[]
}

/** Ticks in a full bar of this time signature. */
export function barTicks(ts: { beats: number; unit: number }): number {
  return Math.round((ts.beats * 4 * TICKS_PER_QUARTER) / ts.unit)
}

/**
 * The tab with the learner's fixes applied. Pure; the reader's output is never changed. A new
 * time signature resizes full bars (a pickup keeps its length).
 */
export function applyEdits(tab: Tab, edits: TabEdits): Tab {
  const oldBar = barTicks(tab.timeSignature)
  const ts = edits.timeSignature ?? tab.timeSignature
  const newBar = barTicks(ts)
  const measures = tab.measures.map((m, i): TabMeasure => {
    let out: TabMeasure = m
    if (newBar !== oldBar && m.length === oldBar) out = { ...out, length: newBar }
    const form = edits.form?.[i]
    if (form) {
      const { repeatStart: _a, repeatEnd: _b, repeatTimes: _c, endings: _d, ...rest } = out
      void [_a, _b, _c, _d]
      out = { ...rest, ...form }
    }
    return out
  })
  return {
    ...tab,
    title: edits.title ?? tab.title,
    setup: edits.setup ?? tab.setup,
    timeSignature: ts,
    ...(edits.tempo !== undefined ? { tempo: edits.tempo } : {}),
    ...(edits.key ? { key: { ...tab.key, tonic: edits.key.tonic, mode: edits.key.mode } } : {}),
    measures,
  }
}

// ── Key ──────────────────────────────────────────────────────────────────────

/** The key the player labels degrees in, and what was guessed to get it. */
export interface InferredKey {
  tonic: SpelledNote
  mode: ModeId
  /** Which half wasn't printed (or set in Details). */
  guessed: ('tonic' | 'mode')[]
  /** Why the mode is a guess between close modes: "no 6th in the tune". */
  reason?: string
}

/** The steps that tell the old-time modes apart, in semitones over the tonic: 3rd, 6th, 7th. */
const MODE_STEPS: Readonly<Record<ModeId, readonly [number, number, number]>> = {
  major: [4, 9, 11],
  mixolydian: [4, 9, 10],
  dorian: [3, 9, 10],
  aeolian: [3, 8, 10],
}
const STEP_NAMES = ['3rd', '6th', '7th'] as const

/** How often each sounding pitch class attacks in the tab. */
function pitchCounts(tab: Tab): number[] {
  const counts = new Array<number>(12).fill(0)
  for (const m of tab.measures)
    for (const e of m.events)
      for (const n of e.notes) if (!n.muted && !n.tie) counts[pitchClass(soundingMidi(tab.setup, n))]! += 1
  return counts
}

/** The tune's landing note: the lowest long-string note of its last event. */
function lastNote(tab: Tab): TabNote | undefined {
  for (let i = tab.measures.length - 1; i >= 0; i--) {
    const events = tab.measures[i]!.events
    for (let j = events.length - 1; j >= 0; j--) {
      const notes = events[j]!.notes.filter((n) => !n.muted)
      const long = notes.filter((n) => n.string !== 5)
      const pick = (long.length ? long : notes).reduce<TabNote | undefined>(
        (lo, n) => (lo === undefined || soundingMidi(tab.setup, n) < soundingMidi(tab.setup, lo) ? n : lo),
        undefined,
      )
      if (pick) return pick
    }
  }
  return undefined
}

/**
 * The key to label the tab in. The tonic is the printed one, else the tuning's shape key moved
 * by the capo (sawmill at capo 2: A), else the last melody note. A missing mode comes from the
 * tune's 3rd, 6th and 7th (the mode with the fewest notes outside it); ties go to the modes the
 * tuning suits, in `TUNING_KEYS` order, so a sawmill tune with ♭3 and ♭7 but no 6th reads dorian.
 */
export function inferKey(tab: Tab): InferredKey {
  const guessed: InferredKey['guessed'] = []
  let tonicPc: number
  if (tab.key) tonicPc = pcOf(tab.key.tonic)
  else {
    guessed.push('tonic')
    const home = TUNING_KEYS.find((k) => k.tuning === tab.setup.tuning)
    const last = home ? undefined : lastNote(tab)
    const fallback = pcOf(TUNINGS[tab.setup.tuning].homeKeys[0] ?? 'G') + tab.setup.capo
    tonicPc = pitchClass(home ? pcOf(home.shapeKey) + tab.setup.capo : last ? soundingMidi(tab.setup, last) : fallback)
  }

  let mode: ModeId
  let reason: string | undefined
  if (tab.key?.mode) mode = tab.key.mode
  else {
    guessed.push('mode')
    const counts = pitchCounts(tab)
    const at = (semis: number) => counts[pitchClass(tonicPc + semis)]!
    const suited = TUNING_KEYS.filter((k) => k.tuning === tab.setup.tuning).flatMap((k) => k.modes)
    const order = [...new Set([...suited, ...MODE_IDS])]
    const outside = (m: ModeId) => [3, 4, 8, 9, 10, 11].reduce((sum, s) => (MODE_STEPS[m].includes(s) ? sum : sum + at(s)), 0)
    const best = order.reduce((b, m) => (outside(m) < outside(b) ? m : b), order[0]!)
    mode = best
    // A step the tune never plays can't tell the tied modes apart: say which.
    const tied = order.filter((m) => outside(m) === outside(best))
    const missing = STEP_NAMES.filter((_, i) => {
      const choices = new Set(tied.map((m) => MODE_STEPS[m][i]!))
      return choices.size > 1 && [...choices].every((s) => at(s) === 0)
    })
    if (missing.length) reason = `no ${missing.join(' or ')} in the tune`
  }

  const tonic = tab.key ? (tab.key.tonic as SpelledNote) : keyName(tonicPc, MODES[mode].minor)
  return { tonic, mode, guessed, ...(reason ? { reason } : {}) }
}

/** A pitch class spelled in a key: by the mode's own degree when it's in the mode (A dorian's 6th is F♯), else the key's chromatic spelling. */
export function spellInKey(key: { tonic: SpelledNote; mode: ModeId }, pc: number): SpelledNote {
  const def = SCALES[MODES[key.mode].scale]
  const i = def.intervals.indexOf(pitchClass(pc - pcOf(key.tonic)))
  return i >= 0 ? spellDegree(key.tonic, def.degrees[i]!) : spell(pitchClass(pc), key.tonic, MODES[key.mode].minor)
}

/** A pitch as a degree of the key, as a marker shows it: "1", "♭3", "♭5". */
export function degreeLabel(key: { tonic: SpelledNote; mode: ModeId }, midi: Midi): string {
  const def = SCALES[MODES[key.mode].scale]
  const semis = pitchClass(midi - pcOf(key.tonic))
  const i = def.intervals.indexOf(semis)
  return prettyNote(i >= 0 ? def.degrees[i]! : intervalLabel(0, semis))
}

// ── Transpose ────────────────────────────────────────────────────────────────

export interface TransposeInfo {
  /** "+2 · same as capo 4 · sounds in B". */
  text: string
  /** "same as capo 4 · sounds in B": the readout beside a stepper that already shows "+2". */
  detail: string
  /** The board's setup: the capo moved by the transpose within 0–12, the spike along with it. */
  setup: Setup
  /** Semitones every string is retuned on top (+ up, − down) where the capo can't reach. */
  retune: number
  /** The key it sounds in. */
  key: SpelledNote
}

/** The highest capo the readout offers before it says "and tune up". */
export const CAPO_TRANSPOSE_MAX = 12

const signedNum = (n: number) => (n > 0 ? `+${n}` : n < 0 ? `−${-n}` : '0')

/**
 * Transpose as a capo move: the frets and degrees stay, the capo and the key move. Below the
 * nut (or past capo 12) the rest is a retune of every string.
 */
export function transposeInfo(setup: Setup, semi: number, key: { tonic: SpelledNote; mode: ModeId }): TransposeInfo {
  const want = setup.capo + semi
  const capo = Math.min(CAPO_TRANSPOSE_MAX, Math.max(0, want))
  const retune = want - capo
  const raise = setup.fifthRaise ?? setup.capo
  let fifth: Pick<Setup, 'fifthRaise' | 'fifthTune'>
  if (raise === setup.capo) fifth = { fifthRaise: capo, ...(setup.fifthTune ? { fifthTune: setup.fifthTune } : {}) }
  else {
    // A spike set apart from the capo moves by as much; below its nut, retune the rest.
    const moved = raise + (capo - setup.capo)
    const tune = (setup.fifthTune ?? 0) + Math.min(0, moved)
    fifth = { fifthRaise: Math.max(0, moved), ...(tune ? { fifthTune: tune } : {}) }
  }
  const sounds = keyName(pcOf(key.tonic) + semi, MODES[key.mode].minor)
  const capoText = capo === 0 ? 'no capo' : `capo ${capo}`
  const retuneText = retune === 0 ? '' : ` and tune ${retune < 0 ? 'down' : 'up'} ${Math.abs(retune)}`
  const detail = `${semi === 0 ? capoText : `same as ${capoText}${retuneText}`} · sounds in ${prettyNote(sounds)}`
  return { text: `${signedNum(semi)} · ${detail}`, detail, setup: { tuning: setup.tuning, capo, ...fifth }, retune, key: sounds }
}

// ── Form ─────────────────────────────────────────────────────────────────────

/** A measure's form marks as they stand: the whole set, as `TabEdits.form` replaces them. */
export function formMarks(m: TabMeasure): FormMarks {
  const out: FormMarks = {}
  if (m.repeatStart) out.repeatStart = true
  if (m.repeatEnd) out.repeatEnd = true
  if (m.repeatTimes !== undefined) out.repeatTimes = m.repeatTimes
  if (m.endings?.length) out.endings = [...m.endings]
  return out
}

/** A form warning, with its one-click fix when there is one. */
export interface FormWarning extends TabWarning {
  fix?: { label: string; form: Record<number, FormMarks> }
}

const ORDINALS = ['', '1st', '2nd', '3rd', '4th'] as const
const ordinal = (n: number) => ORDINALS[n] ?? `${n}th`

/**
 * Each measure's part letter, from the timeline's parts (one source of truth: a pickup folds
 * into A): the part where the measure first plays, else the letter of the measure before it.
 */
function partLetters(tab: Tab): string[] {
  const tl = buildTimeline(tab)
  const first = new Map<number, number>()
  for (const p of tl.played) if (!first.has(p.measure)) first.set(p.measure, p.start)
  let prev = 'A'
  return tab.measures.map((_, i) => {
    const start = first.get(i)
    const part = start === undefined ? undefined : tl.parts.find((q) => start >= q.range.start && start < q.range.end)
    prev = part?.label ?? prev
    return prev
  })
}

/**
 * Suspicious form, from the marks as they stand (so the list follows the learner's fixes):
 * - an ending that also starts a repeat (Greasy Coat m. 9): the next part goes back to it, so
 *   its second time runs a bar longer. Fix: start the repeat a bar later.
 * - a 1st ending with no repeat sign to end it.
 * - a repeat start with no repeat end before the next one.
 */
export function formWarnings(tab: Tab): FormWarning[] {
  const ms = tab.measures
  const letters = partLetters(tab)
  const out: FormWarning[] = []
  ms.forEach((m, i) => {
    const next = ms[i + 1]
    if (i > 0 && m.repeatStart && m.endings?.length) {
      const endings = m.endings.map(ordinal).join(' and ')
      const w: FormWarning = {
        id: `form:ending-repeat:m${m.number}`,
        field: 'repeats',
        measure: m.number,
        text: `Measure ${m.number} is a ${endings} ending and also starts a repeat, so ${letters[i]}'s second time starts at ${m.number} and runs a bar longer.`,
      }
      if (next && !next.repeatStart) {
        const { repeatStart: _, ...rest } = formMarks(m)
        void _
        w.fix = { label: `Start ${letters[i]} at ${next.number}`, form: { [i]: rest, [i + 1]: { ...formMarks(next), repeatStart: true } } }
      }
      out.push(w)
    }
    // A run of 1st-ending measures must close with a repeat sign.
    if (m.endings?.includes(1) && !ms[i - 1]?.endings?.includes(1)) {
      let j = i
      while (!ms[j]!.repeatEnd && ms[j + 1]?.endings?.includes(1)) j++
      if (!ms[j]!.repeatEnd)
        out.push({
          id: `form:ending-no-repeat:m${m.number}`,
          field: 'repeats',
          measure: m.number,
          text: `Measure ${m.number} is a 1st ending, but no repeat sign ends it, so it plays straight on.`,
        })
    }
    if (m.repeatStart) {
      let j = i
      let ended = !!m.repeatEnd
      while (!ended && ms[j + 1] && !ms[j + 1]!.repeatStart) ended = !!ms[++j]!.repeatEnd
      if (!ended)
        out.push({
          id: `form:repeat-no-end:m${m.number}`,
          field: 'repeats',
          measure: m.number,
          text: `A repeat starts at measure ${m.number} but never ends, so that part plays once.`,
        })
    }
  })
  return out
}

/** A play order of printed measure numbers, as runs: "1–8, 1–7, 9–17, 9–16, 18". */
export function playOrderText(numbers: readonly number[]): string {
  const runs: string[] = []
  let start: number | undefined
  let prev: number | undefined
  const flush = () => {
    if (start !== undefined) runs.push(start === prev ? `${start}` : `${start}–${prev}`)
  }
  for (const n of numbers) {
    if (prev !== undefined && n === prev + 1) {
      prev = n
      continue
    }
    flush()
    start = prev = n
  }
  flush()
  return runs.join(', ')
}

// ── Spoken events ────────────────────────────────────────────────────────────

const ACCIDENTAL_WORDS: Readonly<Record<string, string>> = { '#': ' sharp', b: ' flat', '##': ' double sharp', bb: ' double flat' }
const spokenName = (n: SpelledNote) => n[0]! + (ACCIDENTAL_WORDS[n.slice(1)] ?? '')
const spokenDegree = (label: string) =>
  label.replace(/^𝄫/u, 'double flat ').replace(/^𝄪/u, 'double sharp ').replace(/^♭/, 'flat ').replace(/^♯/, 'sharp ')

const TECHNIQUE_WORDS: Readonly<Record<TabTechnique, string>> = { hammer: 'hammer-on', pull: 'pull-off', slide: 'slide' }

/** "beat 1", "beat 2 and", "beat 3 e", "beat 4 a", from a tick within the measure. */
export function beatText(tick: number, beatTicks: number): string {
  const beat = Math.floor(tick / beatTicks) + 1
  const frac = (tick % beatTicks) / beatTicks
  if (frac === 0) return `beat ${beat}`
  if (frac === 0.5) return `beat ${beat} and`
  if (frac === 0.25) return `beat ${beat} e`
  if (frac === 0.75) return `beat ${beat} a`
  return `after beat ${beat}`
}

export interface DescribeContext {
  setup: Setup
  key: { tonic: SpelledNote; mode: ModeId }
  /** Which to say first. Default 'degree'. */
  labels?: 'degree' | 'note'
  /** The event before it, to say where a hammer, pull or slide comes from. */
  previous?: TabEvent
  /** Prefix "Measure 1, beat 1: ", from the printed number and the time signature. */
  at?: { measure: number; timeSignature: { beats: number; unit: number } }
}

/**
 * An event in words for a screen reader: "Measure 1, beat 1: string 3, fret 3, flat 3, C".
 * Notes are spelled for the key with accidentals in words; a hammer, pull or slide says where
 * it comes from ("hammer-on from open").
 */
export function describeEvent(ev: TabEvent, ctx: DescribeContext): string {
  const fretWord = (f: number) => (f === 0 ? 'open' : `fret ${f}`)
  const notes = ev.notes.map((n) => {
    const where = `string ${n.string}, ${fretWord(n.fret)}`
    if (n.muted) return `${where}, muted`
    const midi = soundingMidi(ctx.setup, n)
    const name = spokenName(spellInKey(ctx.key, midi))
    const degree = spokenDegree(degreeLabel(ctx.key, midi))
    const pitch = ctx.labels === 'note' ? `${name}, ${degree}` : `${degree}, ${name}`
    let tail = ''
    if (n.tie) tail = ', held'
    else if (n.technique) {
      const from = ctx.previous?.notes.find((p) => p.string === n.string)
      tail = `, ${TECHNIQUE_WORDS[n.technique]}${from ? ` from ${fretWord(from.fret)}` : ''}`
    }
    return `${where}, ${pitch}${tail}`
  })
  const body = (ev.brush ? 'brush: ' : '') + (notes.length ? notes.join('; ') : 'rest')
  if (!ctx.at) return body
  const ts = ctx.at.timeSignature
  return `Measure ${ctx.at.measure}, ${beatText(ev.tick, barTicks(ts) / ts.beats)}: ${body}`
}
