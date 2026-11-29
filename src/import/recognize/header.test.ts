import { describe, expect, it } from 'vitest'
import { findAuthor, findCapo, findFifthRaise, findKey, findTempo, findTuning, isDate, labelsToTuningText } from './header.ts'

describe('header parsing', () => {
  it('maps printed tuning letters to a TuningId', () => {
    expect(findTuning('A Modal - gDGCD Capo 2')).toEqual({ tuning: 'sawmill', text: 'gDGCD', exact: true })
    expect(findTuning('Tuning: f#DF#AD')).toEqual({ tuning: 'open-d', text: 'f#DF#AD', exact: true })
    expect(findTuning('aDADE')?.tuning).toBe('double-d')
    expect(findTuning('gCGCD')?.tuning).toBe('double-c')
    expect(findTuning('Double C tuning')).toMatchObject({ tuning: 'double-c', exact: true })
    expect(findTuning('Sawmill')).toMatchObject({ tuning: 'sawmill' })
    expect(findTuning('gDGBE')).toMatchObject({ tuning: 'open-g', exact: false })
    expect(findTuning('Greasy Coat')).toBeNull()
  })

  it('reads string labels top to bottom as a tuning', () => {
    expect(labelsToTuningText(['D', 'C', 'G', 'D', 'G'])).toBe('gDGCD')
    expect(labelsToTuningText(['D', 'B', 'G'])).toBeNull()
  })

  it('reads capo and 5th-string notes', () => {
    expect(findCapo('gDGCD Capo 2')).toBe(2)
    expect(findCapo('capo on IV')).toBe(4)
    expect(findCapo('no capo here')).toBeNull()
    expect(findFifthRaise('5th string capo at 7')).toBe(2)
    expect(findFifthRaise('5th string to 9')).toBe(4)
    expect(findFifthRaise('gDGCD Capo 2')).toBeNull()
  })

  it('reads a key only as printed, with a mode only when it says one', () => {
    expect(findKey('A Modal - gDGCD Capo 2', '')).toEqual({ tonic: 'A', text: 'A Modal' })
    expect(findKey('D Mixolydian - aDADE', '')).toEqual({ tonic: 'D', mode: 'mixolydian', text: 'D Mixolydian' })
    expect(findKey('Am - gDGCD', '')).toEqual({ tonic: 'A', mode: 'aeolian', text: 'Am' })
    expect(findKey('Bb Major', '')).toEqual({ tonic: 'Bb', mode: 'major', text: 'Bb Major' })
    expect(findKey('G - gDGBD', '')).toEqual({ tonic: 'G', text: 'G' })
    expect(findKey('A Fiddle Tune', '')).toBeNull()
    expect(findKey(undefined, 'Key of D')).toEqual({ tonic: 'D', text: 'D' })
  })

  it('reads author credits, tempos, and dates', () => {
    expect(findAuthor('Tab by Someone Else')).toBe('Someone Else')
    expect(findAuthor('arr. by A. Picker')).toBe('A. Picker')
    expect(findAuthor('02/24/13')).toBeNull()
    expect(isDate('02/24/13')).toBe(true)
    expect(findTempo('♩ = 96')).toBe(96)
    expect(findTempo('Tempo: 120')).toBe(120)
    expect(findTempo('110 bpm')).toBe(110)
    expect(findTempo('Capo 2')).toBeNull()
  })
})
