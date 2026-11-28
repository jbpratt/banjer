import { describe, expect, test } from 'vitest'
import type { Setup } from '../domain/types.ts'
import { droneInterval, droneRow } from './drone.ts'
import { openMidi } from './neck.ts'
import { pcOf, pitchClass } from './pitch.ts'
import { TUNINGS } from './tunings.ts'

const OPEN_G: Setup = { tuning: 'open-g', capo: 0 }
const DOUBLE_C: Setup = { tuning: 'double-c', capo: 0 }
const OPEN_D: Setup = { tuning: 'open-d', capo: 0 }

const at = (setup: Setup, symbol: [string, string]) => {
  const d = droneInterval(setup, symbol[0] as 'G', symbol[1])
  return [d.degree, d.role]
}

describe('drone pitch comes from the tuning', () => {
  test('open G and double C drone g; open D drones f♯', () => {
    expect(pitchClass(TUNINGS['open-g'].strings[4])).toBe(pcOf('G'))
    expect(pitchClass(TUNINGS['double-c'].strings[4])).toBe(pcOf('G'))
    expect(pitchClass(TUNINGS['open-d'].strings[4])).toBe(pcOf('F#'))
    expect(droneInterval(OPEN_G, 'G', '').midi).toBe(TUNINGS['open-g'].strings[4])
  })
  test('capo and fifthRaise move it', () => {
    const a: Setup = { tuning: 'open-g', capo: 2 }
    expect(droneInterval(a, 'A', '').midi).toBe(openMidi(a, 5))
    expect(at(a, ['A', ''])).toEqual(['1', 'chord'])
    expect(at({ ...a, fifthRaise: 0 }, ['A', ''])).toEqual(['b7', 'color'])
  })
})

describe('open G, key of G', () => {
  test.each([
    ['G', '', '1', 'chord'],
    ['A', 'm', 'b7', 'color'],
    ['B', 'm', '#5', 'clash'],
    ['C', '', '5', 'chord'],
    ['D', '', '4', 'color'],
    ['E', 'm', 'b3', 'chord'],
    ['F', '', '9', 'color'],
    ['A', '', 'b7', 'color'],
  ])('%s%s → %s %s', (root, quality, degree, role) => {
    expect(at(OPEN_G, [root, quality])).toEqual([degree, role])
  })
  test('the drone is spelled as G against every chord', () => {
    expect(droneInterval(OPEN_G, 'B', 'm').note).toBe('G')
    expect(droneInterval(OPEN_G, 'A', 'm').note).toBe('G')
  })
  test('row over the diatonic triads', () => {
    expect(droneRow(OPEN_G, 'G').map((r) => [r.chord.numeral, r.drone.degree, r.drone.role])).toEqual([
      ['I', '1', 'chord'],
      ['ii', 'b7', 'color'],
      ['iii', '#5', 'clash'],
      ['IV', '5', 'chord'],
      ['V', '4', 'color'],
      ['vi', 'b3', 'chord'],
      ['vii°', 'b9', 'clash'],
    ])
  })
  test('mixolydian row includes ♭VII with the 9', () => {
    const row = droneRow(OPEN_G, 'G', 'mixolydian')
    expect(row[6]!.chord.numeral).toBe('♭VII')
    expect(row[6]!.drone.degree).toBe('9')
  })
})

describe('double C, key of C', () => {
  test('I = 5, ii = 11, V = 1', () => {
    expect(at(DOUBLE_C, ['C', ''])).toEqual(['5', 'chord'])
    expect(at(DOUBLE_C, ['D', 'm'])).toEqual(['11', 'color'])
    expect(at(DOUBLE_C, ['G', ''])).toEqual(['1', 'chord'])
  })
})

describe('open D (f♯ drone), key of D', () => {
  test('I = 3, IV = maj7 color, V = 6 color', () => {
    expect(at(OPEN_D, ['D', ''])).toEqual(['3', 'chord'])
    expect(at(OPEN_D, ['G', ''])).toEqual(['7', 'color'])
    expect(at(OPEN_D, ['A', ''])).toEqual(['6', 'color'])
  })
})

describe('the clash rules', () => {
  test('a maj7 drone clashes with a ♭7 chord; a major 3rd clashes over minor', () => {
    expect(at(OPEN_D, ['G', '7'])).toEqual(['7', 'clash'])
    expect(at(OPEN_G, ['E', ''])).toEqual(['#9', 'clash'])
    expect(at(OPEN_G, ['D#', 'm'])).toEqual(['3', 'clash'])
    expect(at(OPEN_G, ['F#', ''])).toEqual(['b9', 'clash'])
    expect(at(OPEN_G, ['C#', ''])).toEqual(['#4', 'clash'])
    expect(at(OPEN_G, ['C#', 'dim'])).toEqual(['b5', 'chord'])
    expect(at(OPEN_G, ['B', 'aug'])).toEqual(['#5', 'chord'])
  })
})
