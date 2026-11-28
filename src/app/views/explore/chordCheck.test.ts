import { describe, expect, it } from 'vitest'
import type { ChordCheck } from '../../../audio/index.ts'
import type { Setup } from '../../../domain/types.ts'
import { checkTargets, chordCheckReport, definingDegrees, whereText } from './chordCheck.ts'

const OPEN_G: Setup = { tuning: 'open-g', capo: 0, fifthRaise: 0 }
/** G7 in open G: F on string 4 fret 3, then G B D open. Strings 1–4. */
const G7 = [0, 0, 0, 3] as const

function check(p: Partial<ChordCheck>): ChordCheck {
  return { notes: [], pitchClasses: [], unexpected: [], level: -20, ...p }
}

describe('chord check', () => {
  it('listens for strings 4 → 1 with the open 5th as the drone', () => {
    expect(checkTargets(OPEN_G, G7)).toEqual({ expected: [53, 55, 59, 62], drone: 67 })
    expect(checkTargets({ tuning: 'open-g', capo: 2, fifthRaise: 2 }, G7)).toEqual({ expected: [55, 57, 61, 64], drone: 69 })
  })

  it('calls the quality-defining notes everything but the root and a perfect 5th', () => {
    expect(definingDegrees('')).toEqual(['3'])
    expect(definingDegrees('7')).toEqual(['3', 'b7'])
    expect(definingDegrees('m7b5')).toEqual(['b3', 'b5', 'b7'])
  })

  it('names a faint ♭7 with its string and fret', () => {
    const r = chordCheckReport(
      G7,
      'G',
      '7',
      check({
        notes: [
          { midi: 53, score: 0.3, verdict: 'faint', distinct: true },
          { midi: 55, score: 0.9, verdict: 'present', distinct: false },
          { midi: 59, score: 0.8, verdict: 'present', distinct: true },
          { midi: 62, score: 0.7, verdict: 'present', distinct: true },
        ],
        pitchClasses: [
          { pc: 5, score: 0.3, verdict: 'faint' },
          { pc: 7, score: 0.9, verdict: 'present' },
          { pc: 11, score: 0.8, verdict: 'present' },
          { pc: 2, score: 0.7, verdict: 'present' },
        ],
        unexpected: [10],
      }),
    )
    expect(r.tones.map((t) => `${t.name} ${t.degree} ${t.verdict}`)).toEqual(['G R present', 'B 3 present', 'D 5 present', 'F ♭7 faint'])
    expect(r.tones.filter((t) => t.defining).map((t) => t.name)).toEqual(['B', 'F'])
    expect(r.callouts).toEqual(['F (♭7, string 4 fret 3) is faint.'])
    // String 3's G shares the drone's pitch class, so it gets no per-string verdict.
    expect(r.strings.map((s) => s.string)).toEqual([4, 2, 1])
    expect(r.unexpected).toEqual(['B♭'])
    expect(r.quiet).toBe(false)
    expect(r.notInShape).toEqual([])
  })

  it('lists every string of a doubled tone', () => {
    // Gm in open G, strings 1–4: 0 3 3 0 → D D B♭ D; the G is the drone's.
    const r = chordCheckReport(
      [0, 3, 3, 0],
      'G',
      'm',
      check({
        notes: [
          { midi: 50, score: 0.9, verdict: 'present', distinct: false },
          { midi: 58, score: 0.1, verdict: 'missing', distinct: true },
          { midi: 62, score: 0.8, verdict: 'present', distinct: false },
          { midi: 62, score: 0.8, verdict: 'present', distinct: false },
        ],
        pitchClasses: [
          { pc: 2, score: 0.9, verdict: 'present' },
          { pc: 10, score: 0.1, verdict: 'missing' },
        ],
      }),
    )
    expect(r.tones.find((t) => t.name === 'D')!.where.map(whereText)).toEqual(['string 4 open', 'string 2 fret 3', 'string 1 open'])
    expect(r.callouts).toEqual(['B♭ (♭3, string 3 fret 3) is missing.'])
    expect(r.notInShape).toEqual(['G (R)'])
  })

  it('says nothing about notes when the strum was too quiet', () => {
    const r = chordCheckReport(G7, 'G', '7', check({ level: -70, pitchClasses: [{ pc: 5, score: 0, verdict: 'missing' }], unexpected: [1] }))
    expect(r).toMatchObject({ quiet: true, callouts: [], unexpected: [] })
  })
})
