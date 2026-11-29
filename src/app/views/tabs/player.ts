// Pure helpers for the tab player screen: prefs from a link, loops and seeks in play order,
// the position readout, and the fretboard's markers. No React, no audio.
import type { ModeId, Setup, StringNum, Tab, TabMeasure, TabWarning } from '../../../domain/types.ts'
import { TAB_LIMITS } from '../../../audio/index.ts'
import { MODES, TUNINGS, degreeLabel, formMarks, formWarnings, neckFret, openMidi, pitchClass, prettyNote, rangeForMeasures, soundingMidi, spellInKey } from '../../../theory/index.ts'
import type { FormMarks, FormWarning, SpelledNote, TabEdits, TabTimeline, TickRange } from '../../../theory/index.ts'
import type { BrushHighlight, FretMarker, TabCursor } from '../../../ui/instrument/types.ts'
import { formatRoute } from '../../routes.ts'
import type { TabPrefs, TabQuery } from './tabTypes.ts'

export type Key = { tonic: SpelledNote; mode: ModeId }
export type Labels = 'degree' | 'note'

// ── Speed ────────────────────────────────────────────────────────────────────

/** Fraction of full speed. */
export const SPEED = { min: 0.25, max: 1.5 } as const
export const SPEED_PRESETS: readonly number[] = [0.4, 0.5, 0.6, 0.7, 0.75, 0.8, 0.9, 1]
export const SEMI = TAB_LIMITS.semitones
export const COUNT_IN_CHOICES: readonly number[] = [0, 1, 2]

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

export function clampSpeed(speed: number): number {
  return Number.isFinite(speed) ? Math.round(clamp(speed, SPEED.min, SPEED.max) * 100) / 100 : 1
}

/** Speed −/+ 5 %, from the keyboard. */
export function stepSpeed(speed: number, dir: 1 | -1): number {
  return clampSpeed(Math.round(speed * 20 + dir) / 20)
}

/** The bpm a speed plays at: full speed × speed, within the player's limits. */
export function speedBpm(fullBpm: number, speed: number): number {
  return Math.round(clamp(fullBpm * speed, TAB_LIMITS.bpm.min, TAB_LIMITS.bpm.max))
}

/** "70% · 63 bpm". */
export function speedText(fullBpm: number, speed: number): string {
  return `${Math.round(speed * 100)}% · ${speedBpm(fullBpm, speed)} bpm`
}

// ── Links ────────────────────────────────────────────────────────────────────

/** A link's `loop=`: a part letter, "all", or printed measures "9-18". Null if unreadable. */
export function parseLoop(s: string | undefined): TabPrefs['loop'] {
  if (!s) return null
  const t = s.trim()
  if (/^all$/i.test(t)) return { part: 'all' }
  if (/^[a-z]$/i.test(t)) return { part: t.toUpperCase() }
  const m = /^(\d+)\s*[-–]\s*(\d+)$/.exec(t) ?? /^(\d+)$/.exec(t)
  if (!m) return null
  const a = Number(m[1])
  const b = Number(m[2] ?? m[1])
  return { from: Math.min(a, b), to: Math.max(a, b) }
}

/** Prefs with a link's query applied over them. A loop in the link turns looping on. */
export function applyQuery(prefs: TabPrefs, query: TabQuery | null): TabPrefs {
  if (!query) return prefs
  const out = { ...prefs }
  if (query.speed !== undefined) out.speed = clampSpeed(query.speed)
  if (query.semi !== undefined && Number.isFinite(query.semi)) out.semi = Math.round(clamp(query.semi, SEMI.min, SEMI.max))
  const loop = parseLoop(query.loop)
  if (loop) {
    out.loop = loop
    out.loopOn = true
  }
  return out
}

/** The printed-order index of a printed measure number, or null. */
export function measureIndex(measures: readonly TabMeasure[], number: number): number | null {
  const i = measures.findIndex((m) => m.number === number)
  return i >= 0 ? i : null
}

/** Where the cursor starts: `at=` (a printed measure number) or the top. */
export function startCursor(measures: readonly TabMeasure[], at: number | undefined): TabCursor {
  const i = at === undefined ? null : measureIndex(measures, at)
  return { measure: i ?? 0, event: 0 }
}

// ── Play order ───────────────────────────────────────────────────────────────

/** The part (A, B, …) a played measure falls in. */
export function partOf(tl: TabTimeline, played: number): TabTimeline['parts'][number] | undefined {
  const p = tl.played[played]
  if (!p) return undefined
  return tl.parts.find((part) => p.start >= part.range.start && p.start < part.range.end)
}

const ORDINALS = ['', '1st', '2nd', '3rd', '4th'] as const

/** "m. 10 · B, 1st time"; just "m. 10" outside repeats or with one part. */
export function positionText(tl: TabTimeline, played: number): string {
  const p = tl.played[played]
  if (!p) return ''
  const part = partOf(tl, played)
  const repeats = part ? tl.played.some((q) => q.pass > 1 && q.start >= part.range.start && q.start < part.range.end) : false
  const pass = repeats ? `, ${ORDINALS[p.pass] ?? `${p.pass}th`} time` : ''
  return part && tl.parts.length > 1 ? `m. ${p.number} · ${part.label}${pass}` : `m. ${p.number}${pass}`
}

/** "measure 10, B part, 1st time", for the live region. */
export function positionWords(tl: TabTimeline, played: number): string {
  const p = tl.played[played]
  if (!p) return ''
  const part = partOf(tl, played)
  const repeats = part ? tl.played.some((q) => q.pass > 1 && q.start >= part.range.start && q.start < part.range.end) : false
  return [`measure ${p.number}`, part && tl.parts.length > 1 ? `${part.label} part` : '', repeats ? `${ORDINALS[p.pass] ?? `${p.pass}th`} time` : '']
    .filter(Boolean)
    .join(', ')
}

/** The printed cursor for a played measure and a timeline event (null: the measure's start). */
export function cursorAt(tl: TabTimeline, played: number, event: number | null): TabCursor {
  const p = tl.played[played]
  if (!p) return { measure: 0, event: 0 }
  const e = event === null ? undefined : tl.events[event]
  return { measure: p.measure, event: e && e.played === played ? e.source : 0 }
}

/**
 * Where the cursor rests once playback stops. Stopped by hand: where it was heard. Reached the
 * end: back to the loop's start (or the top), so Play plays the tune again, not its last note.
 */
export function cursorAfterStop(
  tl: TabTimeline,
  at: { played: number; event: number | null } | null,
  ended: boolean,
  loop: TickRange | null,
): TabCursor | null {
  if (ended) {
    const i = playedOfTick(tl, loop?.start ?? 0)
    return i === null ? { measure: 0, event: 0 } : cursorAt(tl, i, null)
  }
  return at ? cursorAt(tl, at.played, at.event) : null
}

/**
 * The play-order tick to start from for a printed cursor. A measure plays more than once in a
 * repeat: take the occurrence in the current pass (same pass as `current`), else the first one
 * inside the loop, else the first.
 */
export function seekTick(tl: TabTimeline, cursor: TabCursor, current: number | null, loop: TickRange | null): number {
  const hits = tl.played.map((p, i) => ({ p, i })).filter(({ p }) => p.measure === cursor.measure)
  if (hits.length === 0) return loop?.start ?? 0
  const inLoop = (s: number) => !loop || (s >= loop.start && s < loop.end)
  const now = current === null ? undefined : tl.played[current]
  const pick =
    (now && hits.find(({ p }) => p.pass === now.pass && inLoop(p.start))) ?? hits.find(({ p }) => inLoop(p.start)) ?? hits[0]!
  for (let e = pick.p.firstEvent; e < pick.p.endEvent; e++) {
    const ev = tl.events[e]!
    if (ev.source === cursor.event) return ev.tick
  }
  return pick.p.start
}

/** The index of the played measure an event belongs to. */
export function playedOfTick(tl: TabTimeline, tick: number): number | null {
  for (let i = tl.played.length - 1; i >= 0; i--) if (tl.played[i]!.start <= tick) return i
  return null
}

/** The printed measures a play-order range covers, as inclusive indices (for the staff's loop band). */
export function loopMeasures(tl: TabTimeline, range: TickRange | null): { from: number; to: number } | null {
  if (!range) return null
  const ms = tl.played.filter((p) => p.start < range.end && p.start + p.length > range.start).map((p) => p.measure)
  return ms.length ? { from: Math.min(...ms), to: Math.max(...ms) } : null
}

/** A loop pref resolved against the timeline: a part's range or the whole tune. Measure ranges go through rangeForMeasures. */
export function partRange(tl: TabTimeline, part: string): TickRange | null {
  if (part === 'all') return tl.range
  return tl.parts.find((p) => p.label.toUpperCase() === part.toUpperCase())?.range ?? null
}

/**
 * The play-order range a loop pref plays: a part (an unknown letter: the whole tune), or
 * printed measures through rangeForMeasures. Null when the measures can't be looped (they
 * aren't in the tune): the view must then turn looping off, never show a loop that isn't playing.
 */
export function loopRange(tl: TabTimeline, loop: TabPrefs['loop']): TickRange | null {
  const l = loop ?? { part: 'all' }
  if ('part' in l) return partRange(tl, l.part) ?? tl.range
  return rangeForMeasures(tl, l.from, l.to)
}

/**
 * Whether the player's click went off by itself (the dock's metronome took the click back)
 * while the tab's Click pref is on: the pref must follow, so the button stays truthful and the
 * next M or tap turns it on again.
 */
export function clickRevoked(wasOn: boolean | undefined, isOn: boolean | undefined, pref: boolean): boolean {
  return pref && wasOn === true && isOn === false
}

/** "B part", "Whole tune", "m. 9–12". */
export function loopLabel(loop: TabPrefs['loop']): string {
  if (!loop) return 'Whole tune'
  if ('part' in loop) return loop.part === 'all' ? 'Whole tune' : `${loop.part} part`
  return loop.from === loop.to ? `m. ${loop.from}` : `m. ${loop.from}–${loop.to}`
}

/** "B part, measures 10 to 18", for the live region. */
export function loopWords(tl: TabTimeline | null, measures: readonly TabMeasure[], loop: TabPrefs['loop']): string {
  if (loop && 'from' in loop) return loop.from === loop.to ? `measure ${loop.from}` : `measures ${loop.from} to ${loop.to}`
  const label = loopLabel(loop)
  const range = tl && loop && 'part' in loop ? partRange(tl, loop.part) : tl?.range ?? null
  const span = tl ? loopMeasures(tl, range) : null
  if (!span) return label
  const a = measures[span.from]?.number
  const b = measures[span.to]?.number
  return a === undefined || b === undefined ? label : `${label}, measures ${a} to ${b}`
}

// ── Warnings ─────────────────────────────────────────────────────────────────

/** A warning as the panel lists it. */
export type PanelWarning = TabWarning & Pick<FormWarning, 'fix'>

/** The reader's warnings, then the form's, then the timeline's, minus those marked "looks right". */
export function openWarnings(tab: Tab, timelineWarnings: readonly string[], checked: readonly string[] = []): PanelWarning[] {
  const all: PanelWarning[] = [
    ...tab.warnings,
    ...formWarnings(tab),
    ...timelineWarnings.map((text): PanelWarning => ({ id: `timeline:${text}`, text, field: 'repeats' })),
  ]
  const seen = new Set<string>()
  return all.filter((w) => {
    if (checked.includes(w.id) || seen.has(w.id)) return false
    seen.add(w.id)
    return true
  })
}

/** Flags for the staff: printed index → reason. */
export function staffFlags(measures: readonly TabMeasure[], warnings: readonly PanelWarning[]): Map<number, string> {
  const out = new Map<number, string>()
  for (const w of warnings) {
    if (w.measure === undefined) continue
    const i = measureIndex(measures, w.measure)
    if (i !== null && !out.has(i)) out.set(i, w.text)
  }
  return out
}

// ── Header and links ─────────────────────────────────────────────────────────

/** "A dorian". */
export function keyText(key: Key): string {
  return `${prettyNote(key.tonic)} ${key.mode === 'aeolian' ? 'aeolian' : MODES[key.mode].name.toLowerCase()}`
}

/** "A dorian · Sawmill gDGCD · capo 2 · 5th a". */
export function setupLine(setup: Setup, key: Key): string {
  const t = TUNINGS[setup.tuning]
  const name = t.name.replace(/\s*\(.*\)$/, '')
  const fifth = prettyNote(spellInKey(key, pitchClass(openMidi(setup, 5)))).toLowerCase()
  return [keyText(key), `${name} ${t.short}`, setup.capo ? `capo ${setup.capo}` : 'no capo', `5th ${fifth}`].join(' · ')
}

/** Explore's key view in this key, with the board set to this setup (`?t=&capo=`, capo 0–9 only). */
export function exploreHref(setup: Setup, key: Key): string {
  const base = formatRoute({ view: 'explore', mode: 'keys', subject: key.tonic, keyMode: key.mode })
  const q = new URLSearchParams({ t: setup.tuning })
  if (setup.capo >= 0 && setup.capo <= 9) q.set('capo', String(setup.capo))
  return `${base}?${q.toString()}`
}

// ── Fretboard ────────────────────────────────────────────────────────────────

/** A note to show: where, and its pitch under the tab's own setup. */
export interface BoardNote {
  string: StringNum
  fret: number
  muted?: boolean
}

/** Neck frets the board draws: [0, max(7, highest + 2)] over every note in the tab. */
export function boardFrets(tab: Tab, setup: Setup): [number, number] {
  let hi = 0
  for (const m of tab.measures) for (const e of m.events) for (const n of e.notes) hi = Math.max(hi, neckFret(setup, n))
  return [0, Math.max(7, hi + 2)]
}

/**
 * Markers for what's sounding (active), the next event (next, a ghost) and the rest of the
 * measure (dim). Labels are degrees of the sounding key, or its note names; the frets stay
 * the tab's under a transpose, so only the names move. Strings 1–4 are melody, the 5th thumb.
 */
export function boardMarkers(
  tab: Tab,
  groups: { active: readonly BoardNote[]; next: readonly BoardNote[]; dim: readonly BoardNote[] },
  key: Key,
  semi: number,
  labels: Labels,
): FretMarker[] {
  const sounding: Key = { tonic: key.tonic, mode: key.mode }
  const seen = new Set<string>()
  const out: FretMarker[] = []
  const add = (n: BoardNote, state: FretMarker['state']) => {
    const id = `${n.string}:${n.fret}`
    if (seen.has(id)) return
    seen.add(id)
    const pos = { string: n.string, fret: n.fret }
    if (n.muted) {
      out.push({ pos, role: 'muted', ...(state ? { state } : {}) })
      return
    }
    const midi = soundingMidi(tab.setup, pos) + semi
    const note = spellInKey(sounding, pitchClass(midi))
    const degree = degreeLabel(sounding, midi)
    const name = prettyNote(note)
    const [label, altLabel] = labels === 'note' ? [name, degree] : [degree, name]
    out.push({ pos, role: n.string === 5 ? 'thumb' : 'melody', label, altLabel, spoken: spokenName(note), midi, ...(state ? { state } : {}) })
  }
  for (const n of groups.active) add(n, 'active')
  for (const n of groups.next) add(n, 'next')
  for (const n of groups.dim) add(n, 'dim')
  return out
}

const ACCIDENTAL_WORDS: Readonly<Record<string, string>> = { '#': ' sharp', b: ' flat', '##': ' double sharp', bb: ' double flat' }
const spokenName = (n: SpelledNote) => n[0]! + (ACCIDENTAL_WORDS[n.slice(1)] ?? '')

/** The board's brush: the brushed long strings, and the thumb when the 5th is in it. */
export function brushOf(notes: readonly BoardNote[], brush: boolean): BrushHighlight | undefined {
  if (!brush) return undefined
  const strings = notes.filter((n) => n.string !== 5).map((n) => n.string)
  return { strings, thumb: notes.some((n) => n.string === 5) }
}

// ── Edits (Details) ──────────────────────────────────────────────────────────

const sameSetup = (a: Setup, b: Setup) =>
  a.tuning === b.tuning && a.capo === b.capo && (a.fifthRaise ?? a.capo) === (b.fifthRaise ?? b.capo) && (a.fifthTune ?? 0) === (b.fifthTune ?? 0)

/** Whether the 5th string is spiked along with the capo (Details' "Spiked with capo"). */
export function fifthWithCapo(setup: Setup): boolean {
  return (setup.fifthRaise ?? setup.capo) === setup.capo
}

type HeaderField = 'title' | 'setup' | 'timeSignature' | 'tempo' | 'key'

/** Edits with one header field set, or dropped when it's back to what was read ("Reset to what was read"). */
export function editField<K extends HeaderField>(parsed: Tab, edits: TabEdits, field: K, value: TabEdits[K] | undefined): TabEdits {
  const out = { ...edits }
  const read: Partial<TabEdits> = {
    title: parsed.title,
    setup: parsed.setup,
    timeSignature: parsed.timeSignature,
    ...(parsed.tempo !== undefined ? { tempo: parsed.tempo } : {}),
    ...(parsed.key?.mode ? { key: { tonic: parsed.key.tonic, mode: parsed.key.mode } } : {}),
  }
  const same =
    value === undefined || (field === 'setup' ? sameSetup(value as Setup, parsed.setup) : JSON.stringify(value) === JSON.stringify(read[field]))
  if (same) delete out[field]
  else out[field] = value
  return out
}

/**
 * The setup with a change from Details. A spike that follows the capo keeps following it;
 * `fifth` sets it: spiked with the capo, or open.
 */
export function editSetup(setup: Setup, patch: { tuning?: Setup['tuning']; capo?: number; fifth?: 'capo' | 'open' }): Setup {
  const capo = patch.capo ?? setup.capo
  const withCapo = patch.fifth ? patch.fifth === 'capo' : fifthWithCapo(setup)
  const { fifthTune } = setup
  return { tuning: patch.tuning ?? setup.tuning, capo, fifthRaise: withCapo ? capo : 0, ...(fifthTune ? { fifthTune } : {}) }
}

function normalMarks(m: FormMarks): FormMarks {
  const out: FormMarks = {}
  if (m.repeatStart) out.repeatStart = true
  if (m.repeatEnd) out.repeatEnd = true
  if (m.repeatTimes !== undefined) out.repeatTimes = m.repeatTimes
  if (m.endings?.length) out.endings = [...m.endings].sort((a, b) => a - b)
  return out
}

/** Edits with one measure's form marks replaced, or dropped when they match what was read. */
export function editForm(parsed: Tab, edits: TabEdits, index: number, marks: FormMarks): TabEdits {
  const form = { ...edits.form }
  const m = parsed.measures[index]
  const next = normalMarks(marks)
  if (m && JSON.stringify(formMarks(m)) === JSON.stringify(next)) delete form[index]
  else form[index] = next
  const out = { ...edits }
  if (Object.keys(form).length) out.form = form
  else delete out.form
  return out
}

/** Edits with several measures' marks set at once (a warning's fix). */
export function editForms(parsed: Tab, edits: TabEdits, marks: Record<number, FormMarks>): TabEdits {
  return Object.entries(marks).reduce((e, [i, m]) => editForm(parsed, e, Number(i), m), edits)
}

/** Edits with a warning marked "looks right". */
export function checkWarning(edits: TabEdits, id: string): TabEdits {
  const checked = edits.checked ?? []
  return checked.includes(id) ? edits : { ...edits, checked: [...checked, id] }
}
