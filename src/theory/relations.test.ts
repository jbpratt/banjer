import { describe, expect, it } from 'vitest'
import { SIGNATURE_KEYS, keysContaining, majorKey } from './index.ts'

const brief = (root: Parameters<typeof keysContaining>[0], q: string) => keysContaining(root, q).map((r) => `${r.numeral} in ${r.key}`)

describe('keysContaining', () => {
  it('finds a major triad as I, V and IV, best home first', () => {
    expect(brief('G', '')).toEqual(['I in G', 'V in C', 'IV in D'])
    expect(brief('D', '')).toEqual(['I in D', 'V in G', 'IV in A'])
  })
  it('finds the dominant 7th only as V7', () => {
    expect(keysContaining('D', '7')).toEqual([{ key: 'G', degree: 5, numeral: 'V7', seventh: true }])
  })
  it('orders minor chords vi, ii, iii', () => {
    expect(brief('A', 'm')).toEqual(['vi in C', 'ii in G', 'iii in F'])
    expect(brief('E', 'm7')).toEqual(['vi7 in G', 'ii7 in D', 'iii7 in C'])
  })
  it('finds maj7 as I and IV, half-diminished as vii', () => {
    expect(brief('C', 'maj7')).toEqual(['Imaj7 in C', 'IVmaj7 in G'])
    expect(brief('F#', 'm7b5')).toEqual(['viiø7 in G'])
    expect(brief('F#', 'dim')).toEqual(['vii° in G'])
  })
  it('matches by spelling and skips chords no key stacks', () => {
    expect(brief('Bb', '7')).toEqual(['V7 in Eb'])
    expect(brief('A#', '7')).toEqual([])
    expect(brief('G', '6')).toEqual([])
    expect(brief('G', 'sus4')).toEqual([])
    expect(brief('G', 'dim7')).toEqual([])
  })
  it('only looks in keys with a signature, all free of double accidentals', () => {
    expect(SIGNATURE_KEYS).toHaveLength(15)
    for (const k of SIGNATURE_KEYS) expect(majorKey(k).notes.some((n) => n.length > 2)).toBe(false)
  })
})
