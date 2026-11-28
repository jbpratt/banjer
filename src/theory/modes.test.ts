import { describe, expect, test } from 'vitest'
import { MODE_IDS, inMode, modeKey, modeTonic } from './modes.ts'
import { pcOf } from './pitch.ts'
import { majorKey } from './voicings.ts'

const numerals = (k: ReturnType<typeof modeKey>) => k.chords.map((c) => c.numeral)

describe('modeKey', () => {
  test('major matches majorKey', () => {
    for (const key of ['G', 'F#', 'Bb'] as const) {
      const m = modeKey(key, 'major')
      const base = majorKey(key)
      expect(m.notes).toEqual(base.notes)
      expect(m.steps).toEqual(base.steps)
      expect(m.chords.map(({ degreeLabel: _, ...c }) => c)).toEqual(base.chords)
      expect(m.fromMajor).toEqual([])
    }
  })

  test('G mixolydian: F natural, ♭VII', () => {
    const k = modeKey('G', 'mixolydian')
    expect(k.notes).toEqual(['G', 'A', 'B', 'C', 'D', 'E', 'F'])
    expect(k.steps.join('')).toBe('WWHWWHW')
    expect(numerals(k)).toEqual(['I', 'ii', 'iii°', 'IV', 'v', 'vi', '♭VII'])
    expect(k.chords.map((c) => c.numeral7)).toEqual(['I7', 'ii7', 'iiiø7', 'IVmaj7', 'v7', 'vi7', '♭VIImaj7'])
    expect(k.fromMajor).toEqual([{ degree: 7, major: 'F#', note: 'F', label: 'b7', semitones: -1 }])
  })

  test('A dorian: i ii ♭III IV v vi° ♭VII', () => {
    const k = modeKey('A', 'dorian')
    expect(k.notes).toEqual(['A', 'B', 'C', 'D', 'E', 'F#', 'G'])
    expect(numerals(k)).toEqual(['i', 'ii', '♭III', 'IV', 'v', 'vi°', '♭VII'])
    expect(k.chords.map((c) => c.root + c.triad)).toEqual(['Am', 'Bm', 'C', 'D', 'Em', 'F#dim', 'G'])
    expect(k.fromMajor.map((c) => c.label)).toEqual(['b3', 'b7'])
  })

  test('E aeolian spelled by letter; D♭ aeolian has F♭', () => {
    expect(numerals(modeKey('E', 'aeolian'))).toEqual(['i', 'ii°', '♭III', 'iv', 'v', '♭VI', '♭VII'])
    expect(modeKey('Db', 'aeolian').notes).toEqual(['Db', 'Eb', 'Fb', 'Gb', 'Ab', 'Bbb', 'Cb'])
  })

  test('relative tonics share the major key’s notes', () => {
    for (const mode of MODE_IDS) {
      const t = modeTonic('G', mode)
      expect(new Set(modeKey(t, mode).notes)).toEqual(new Set(majorKey('G').notes))
    }
    expect(modeTonic('G', 'mixolydian')).toBe('D')
    expect(inMode('D', 'mixolydian', pcOf('C'))).toBe(true)
    expect(inMode('D', 'mixolydian', pcOf('C#'))).toBe(false)
  })
})
