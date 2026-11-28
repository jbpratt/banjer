import { describe, expect, it } from 'vitest'
import type { Midi } from '../../domain/types.ts'
import { mulberry32, renderPluck } from '../dsp.ts'
import { CHORD_WINDOW, scoreChord, type ChordCheck } from './chord.ts'
import { addNoise, mixInto, strum } from './fixtures.ts'

const SR = 48000
const DRONE = 67
/** Open-G voicings, strings 1–4. */
const CHORDS: Record<string, Midi[]> = {
  G: [62, 59, 55, 50],
  G7: [65, 59, 55, 50],
  Gm: [62, 62, 58, 50],
}
const B = 11
const BFLAT = 10
const F = 5

interface Take {
  detune?: number[]
  gains?: number[]
  staggerMs?: number
  noise?: number
  drone?: boolean
  seed?: number
}

/** A strum at 300 ms (strings 4 → 1), the drone ringing from 100 ms; returns the analysis window. */
function take(chord: readonly Midi[], t: Take = {}): Float32Array {
  const order = [...chord].reverse()
  const x = strum(order, SR, 300, 800, {
    staggerMs: t.staggerMs ?? 8,
    gains: t.gains ? [...t.gains].reverse() : undefined,
    detune: t.detune ? [...t.detune].reverse() : undefined,
  })
  if (t.drone !== false) mixInto(x, renderPluck(DRONE, 'bright', SR), 0.1 * SR, 0.4)
  addNoise(x, t.noise ?? 0.002, t.seed ?? 3)
  const from = Math.round(((300 + CHORD_WINDOW.startMs) / 1000) * SR)
  const to = Math.round(((300 + CHORD_WINDOW.endMs) / 1000) * SR)
  return x.slice(from, to)
}

const check = (played: string, expected: string, t?: Take): ChordCheck =>
  scoreChord(take(CHORDS[played]!, t), SR, CHORDS[expected]!, DRONE)

const missing = (c: ChordCheck) => c.pitchClasses.filter((p) => p.verdict === 'missing').map((p) => p.pc)
const allPresent = (c: ChordCheck) => c.pitchClasses.every((p) => p.verdict === 'present')

/** Did the check get it right? Same chord: all present, nothing unexpected. Else: flagged. */
function correct(c: ChordCheck, played: string, expected: string): boolean {
  if (played === expected) return allPresent(c) && c.unexpected.length === 0
  const want = new Set(CHORDS[expected]!.map((m) => m % 12))
  const got = new Set(CHORDS[played]!.map((m) => m % 12))
  const lacking = [...want].filter((pc) => !got.has(pc))
  const extra = [...got].filter((pc) => !want.has(pc) && pc !== DRONE % 12)
  return lacking.every((pc) => missing(c).includes(pc)) && extra.every((pc) => c.unexpected.includes(pc))
}

describe('scoreChord', () => {
  it('hears a clean G as G, with the drone ringing', () => {
    const c = check('G', 'G')
    expect(c.pitchClasses.map((p) => p.verdict)).toEqual(['present', 'present', 'present'])
    expect(c.unexpected).toEqual([])
    // D4 and D3 share a pitch class; B3 and G3 stand alone (G3 shares one with the drone).
    expect(c.notes.map((n) => n.distinct)).toEqual([false, true, false, false])
  })

  it('tells G, G7 and Gm apart', () => {
    expect(missing(check('G', 'G7'))).toEqual([F])
    expect(check('G7', 'G').unexpected).toEqual([F])
    // This Gm voicing has no G string; the drone's G doesn't stand in for one.
    expect(missing(check('Gm', 'G'))).toEqual([B, 7])
    expect(check('Gm', 'G').unexpected).toEqual([BFLAT])
    expect(missing(check('G', 'Gm'))).toEqual([BFLAT])
    expect(check('G', 'Gm').unexpected).toEqual([B])
    expect(allPresent(check('G7', 'G7'))).toBe(true)
    expect(allPresent(check('Gm', 'Gm'))).toBe(true)
  })

  it('never counts the drone as a chord tone', () => {
    // A G with its G3 string muted: the drone's G4 is not evidence for G3.
    const c = scoreChord(take([62, 59, 50]), SR, CHORDS.G!, DRONE)
    expect(c.notes[2]!.verdict).toBe('missing')
    expect(c.unexpected).toEqual([])
  })

  it('reports silence as all missing', () => {
    const c = scoreChord(new Float32Array(8000), SR, CHORDS.G!, DRONE)
    expect(c.notes.every((n) => n.verdict === 'missing')).toBe(true)
    expect(c.level).toBe(-Infinity)
  })

  it('stays accurate across mistuning, uneven strums and noise', () => {
    const rand = mulberry32(42)
    const names = Object.keys(CHORDS)
    let right = 0
    let total = 0
    const misses: string[] = []
    for (let trial = 0; trial < 10; trial++) {
      for (const played of names) {
        const t: Take = {
          detune: [0, 1, 2, 3].map(() => (rand() - 0.5) * 0.3),
          gains: [0, 1, 2, 3].map(() => 0.25 + 0.3 * rand()),
          staggerMs: 4 + 10 * rand(),
          noise: 0.001 + 0.006 * rand(),
          seed: trial + 1,
        }
        for (const expected of names) {
          total++
          const c = check(played, expected, t)
          if (correct(c, played, expected)) right++
          else misses.push(`${played}→${expected} ${c.pitchClasses.map((p) => `${p.pc}:${p.score.toFixed(2)}`).join(' ')} unexpected=${c.unexpected}`)
        }
      }
    }
    // Measured 88/90; the misses are G7 checked as Gm, where F4 hides under Bb3's partials
    // (still flagged wrong: Bb is missing).
    expect(right / total, misses.join('\n')).toBeGreaterThanOrEqual(0.9)
  })
})
