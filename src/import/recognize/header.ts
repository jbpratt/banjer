// Header text → metadata: tuning, capo, key, tempo, author. Pure string work.
import type { ModeId, NoteName, TuningId } from '../../domain/types.ts'
import { TUNINGS } from '../../theory/tunings.ts'

const PC: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }

/** "f#DF#AD" → pitch classes, strings 5→1. */
function tuningPcs(text: string): number[] | null {
  const tokens = text.match(/[A-Ga-g](?:#|♯|b(?=[A-G]|$)|♭)?/g)
  if (!tokens || tokens.join('') !== text) return null
  return tokens.map((t) => {
    const base = PC[(t[0] ?? 'C').toUpperCase()] ?? 0
    const acc = t.slice(1)
    return (base + (acc === '#' || acc === '♯' ? 1 : acc === 'b' || acc === '♭' ? -1 : 0) + 12) % 12
  })
}

const SHORT_PCS: [TuningId, number[]][] = (Object.keys(TUNINGS) as TuningId[]).map((id) => [id, tuningPcs(TUNINGS[id].short) ?? []])

export interface TuningMatch {
  tuning: TuningId
  /** As printed. */
  text: string
  /** Printed letters matched a known tuning exactly (or by its name). */
  exact: boolean
}

const NAMED: [RegExp, TuningId][] = [
  [/\bopen\s+g\b/i, 'open-g'],
  [/\bsawmill\b|\bmountain\s+minor\b|\bg\s+modal\b/i, 'sawmill'],
  [/\bdouble\s+c\b/i, 'double-c'],
  [/\bdouble\s+d\b/i, 'double-d'],
  [/\bstandard\s+c\b|\bc\s+tuning\b/i, 'standard-c'],
  [/\bopen\s+d\b/i, 'open-d'],
]

/** Tuning letters (lowercase 5th string first, "gDGCD") or a tuning's name. */
export function findTuning(text: string): TuningMatch | null {
  const re = /(?<![A-Za-z#♯♭])([a-g](?:#|♯|♭)?(?:[A-G](?:#|♯|b|♭)?){4})(?![A-Za-z#♯♭])/g
  for (const m of text.matchAll(re)) {
    const printed = m[1] ?? ''
    const pcs = tuningPcs(printed)
    if (!pcs || pcs.length !== 5) continue
    return matchPcs(pcs, printed)
  }
  for (const [re2, id] of NAMED) {
    const m = re2.exec(text)
    if (m) return { tuning: id, text: m[0], exact: true }
  }
  return null
}

/** Best tuning for pitch classes (strings 5→1); exact if all five agree. */
export function matchPcs(pcs: number[], text: string): TuningMatch {
  let best: TuningId = 'open-g'
  let bestScore = -1
  for (const [id, want] of SHORT_PCS) {
    // Weight the long strings over the drone; ties go to the earlier (commoner) tuning.
    const score = want.reduce((acc, pc, i) => acc + (pc === pcs[i] ? (i === 0 ? 1 : 2) : 0), 0)
    if (score > bestScore) {
      best = id
      bestScore = score
    }
  }
  return { tuning: best, text, exact: bestScore === 9 }
}

/** String labels top to bottom (string 1 → 5), e.g. D C G D G → "gDGCD". */
export function labelsToTuningText(labels: string[]): string | null {
  if (labels.length !== 5) return null
  const rev = [...labels].reverse()
  const first = rev[0] ?? ''
  const text = first.charAt(0).toLowerCase() + first.slice(1) + rev.slice(1).map((l) => l.charAt(0).toUpperCase() + l.slice(1)).join('')
  return tuningPcs(text) ? text : null
}

export function samePcs(a: string, b: string): boolean {
  const x = tuningPcs(a)
  const y = tuningPcs(b)
  return !!x && !!y && x.length === y.length && x.every((v, i) => v === y[i])
}

const ROMAN: Record<string, number> = { I: 1, II: 2, III: 3, IV: 4, V: 5, VI: 6, VII: 7, VIII: 8, IX: 9, X: 10, XI: 11, XII: 12 }

export function findCapo(text: string): number | null {
  const m = /\bcapo\s*(?:on\s+|at\s+|:\s*)?(?:fret\s*)?(\d{1,2}|[IVX]{1,4})\b/i.exec(text)
  if (!m) return null
  const v = m[1] ?? ''
  const n = /^\d+$/.test(v) ? Number(v) : (ROMAN[v.toUpperCase()] ?? NaN)
  return Number.isFinite(n) && n >= 0 && n <= 12 ? n : null
}

/** "5th string to A", "5th string capo at 7", "5th spiked at 7" → raise in semitones. */
export function findFifthRaise(text: string): number | null {
  const m = /\b5th(?:\s+string)?\s+(?:(?:is\s+)?(?:spiked|capo(?:ed)?|spike)\s*(?:at|to|on)?\s*(?:fret\s*)?(\d{1,2})|(?:to|at)\s+(?:fret\s*)?(\d{1,2})\b)/i.exec(text)
  const fret = Number(m?.[1] ?? m?.[2] ?? NaN)
  return Number.isFinite(fret) && fret >= 6 && fret <= 12 ? fret - 5 : null
}

const NOTE_NAMES = new Set<string>(['C', 'C#', 'Db', 'D', 'D#', 'Eb', 'E', 'F', 'F#', 'Gb', 'G', 'G#', 'Ab', 'A', 'A#', 'Bb', 'B'])

export interface KeyMatch {
  tonic: NoteName
  mode?: ModeId
  text: string
}

const MODES: [RegExp, ModeId | null][] = [
  [/^(?:major|maj|ionian)$/i, 'major'],
  [/^(?:minor|min|m|aeolian)$/i, 'aeolian'],
  [/^(?:mixolydian|mixo)$/i, 'mixolydian'],
  [/^dorian$/i, 'dorian'],
  [/^modal$/i, null],
]

function keyFrom(letter: string, acc: string | undefined, word: string | undefined, text: string): KeyMatch | null {
  const a = acc === '#' || acc === '♯' ? '#' : acc === 'b' || acc === '♭' ? 'b' : ''
  const tonic = letter.toUpperCase() + a
  if (!NOTE_NAMES.has(tonic)) return null
  const out: KeyMatch = { tonic: tonic as NoteName, text: text.trim() }
  if (word) {
    const hit = MODES.find(([re]) => re.test(word))
    if (hit?.[1]) out.mode = hit[1]
  }
  return out
}

const MODE_WORDS = 'major|maj|minor|min|modal|mixolydian|mixo|dorian|aeolian|ionian|m'

/** A key at the start of a subtitle ("A Modal - gDGCD"), or "Key of D" / "Key: Am" anywhere. */
export function findKey(subtitle: string | undefined, all: string): KeyMatch | null {
  const keyed = new RegExp(`\\bkey(?:\\s+of|\\s*:)?\\s+([A-G])(#|♯|b|♭)?(?:\\s*(${MODE_WORDS})\\b)?`, 'i').exec(all)
  if (keyed) {
    const k = keyFrom(keyed[1] ?? '', keyed[2], keyed[3], keyed[0].replace(/^key(?:\s+of|\s*:)?\s+/i, ''))
    if (k) return k
  }
  if (!subtitle) return null
  const m = new RegExp(`^\\s*([A-G])(#|♯|b|♭)?(?:\\s*(${MODE_WORDS}))?(?=$|[\\s\\-–—,:;(/])`, 'i').exec(subtitle)
  if (!m || !/^[A-G]$/.test(m[1] ?? '')) return null
  // A bare letter only counts when the rest looks like setup ("G - gDGBD"), not prose ("A Fiddle Tune").
  const rest = subtitle.slice(m[0].length)
  if (!m[3] && rest.trim() && !findTuning(rest) && findCapo(rest) === null) return null
  return keyFrom(m[1] ?? '', m[2], m[3], m[0])
}

export function findTempo(text: string): number | null {
  const m = /(?:♩|\bq|\btempo|\bbpm)\s*[=:]?\s*(\d{2,3})\b|\b(\d{2,3})\s*bpm\b/i.exec(text)
  const v = Number(m?.[1] ?? m?.[2] ?? NaN)
  return Number.isFinite(v) && v >= 20 && v <= 400 ? v : null
}

export function findAuthor(line: string): string | null {
  const m = /^(?:tab(?:bed)?|tablature|arr(?:anged)?\.?|transcribed|transcription)\s+by\s*:?\s+(.+)$/i.exec(line.trim())
  return m?.[1]?.trim() || null
}

export const isDate = (s: string): boolean => /^\s*\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}\s*$/.test(s)
