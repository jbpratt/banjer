import { describe, expect, test } from 'vitest'
import { openMidi } from './neck.ts'
import { pcOf, pitchClass } from './pitch.ts'
import { describeSetup, keyName, setupsFor, soundingKey } from './setups.ts'
import type { JamSetup } from './setups.ts'
import { TUNINGS } from './tunings.ts'

const brief = (j: JamSetup) => [j.setup.tuning, j.setup.capo, j.fifth.method, j.fifth.semitones, j.fifth.name, j.fifth.degree]

describe('soundingKey', () => {
  test('capo moves the shape key, spelled with the smaller signature', () => {
    expect(soundingKey({ tuning: 'open-g', capo: 0 }, 'G')).toBe('G')
    expect(soundingKey({ tuning: 'open-g', capo: 2 }, 'G')).toBe('A')
    expect(soundingKey({ tuning: 'open-g', capo: 1 }, 'G')).toBe('Ab')
    expect(soundingKey({ tuning: 'open-g', capo: 3 }, 'G')).toBe('Bb')
    expect(soundingKey({ tuning: 'double-c', capo: 1 }, 'C')).toBe('Db')
    expect(soundingKey({ tuning: 'open-g', capo: 1 }, 'G', true)).toBe('G#')
    expect(keyName(6)).toBe('F#')
  })
})

describe('setupsFor A', () => {
  const a = setupsFor('A')
  const find = (tuning: string, capo: number) => a.find((j) => j.setup.tuning === tuning && j.setup.capo === capo)

  test('every setup sounds in A with the drone on 1 or 5', () => {
    for (const j of a) {
      expect(pitchClass(pcOf(j.shapeKey) + j.setup.capo)).toBe(pcOf('A'))
      expect(['1', '5']).toContain(j.fifth.degree)
      expect(openMidi(j.setup, 5)).toBe(j.fifth.midi)
      // A capo at 6+ clamps the open or retuned 5th string; a spike sits above it.
      const clamp = j.fifth.method === 'spike' ? 0 : Math.max(0, j.setup.capo - 5)
      expect(j.fifth.midi).toBe(TUNINGS[j.setup.tuning].strings[4] + clamp + j.fifth.semitones)
    }
  })

  test('open G capo 2, 5th spiked to A', () => {
    const j = find('open-g', 2)!
    expect(j.shapeKey).toBe('G')
    expect(brief(j)).toEqual(['open-g', 2, 'spike', 2, 'A4', '1'])
    expect(j.fifth.spikeFret).toBe(7)
    expect(j.alternatives.map((f) => [f.method, f.semitones])).toContainEqual(['retune', 2])
    expect(describeSetup(j)).toBe('Open G, capo 2, 5th string spiked at 7 (A4)')
  })

  test('sawmill capo 2 is A modal', () => {
    const j = find('sawmill', 2)!
    expect(brief(j)).toEqual(['sawmill', 2, 'spike', 2, 'A4', '1'])
    expect(j.modes).toContain('dorian')
    expect(setupsFor('A', 'major').some((s) => s.setup.tuning === 'sawmill')).toBe(false)
    expect(setupsFor('A', 'dorian').map((s) => s.setup.tuning)).toEqual(['sawmill'])
  })

  test('open G in D shapes capo 7 also reaches A, the 5th clamped by the capo', () => {
    const j = find('open-g', 7)!
    expect(j.shapeKey).toBe('D')
    expect(brief(j)).toEqual(['open-g', 7, 'open', 0, 'A4', '1'])
    expect(describeSetup(j)).toBe('Open G, capo 7, 5th string under the capo (A4)')
    // Spikes at or below the capo do nothing; none are offered.
    for (const f of [j.fifth, ...j.alternatives]) if (f.spikeFret !== undefined) expect(f.spikeFret).toBeGreaterThan(7)
  })

  test('a retune is a retune, not a spike', () => {
    const j = setupsFor('Bb').find((s) => s.setup.tuning === 'open-g' && s.setup.capo === 3)!
    expect(brief(j)).toEqual(['open-g', 3, 'retune', -2, 'F4', '5'])
    expect(j.setup).toEqual({ tuning: 'open-g', capo: 3, fifthRaise: 0, fifthTune: -2 })
    expect(describeSetup(j)).toBe('Open G, capo 3, 5th string tuned down 2 to F4')
  })

  test('sorted by capo', () => {
    const capos = a.map((j) => j.setup.capo)
    expect(capos).toEqual([...capos].sort((x, y) => x - y))
  })
})

describe('setupsFor D', () => {
  const d = setupsFor('D')

  test('no-capo setups first: double D, open D, and open G with the 5th to A', () => {
    const noCapo = d.filter((j) => j.setup.capo === 0)
    expect(noCapo.map((j) => j.setup.tuning)).toEqual(['double-d', 'open-d', 'open-g'])
    expect(brief(noCapo[0]!)).toEqual(['double-d', 0, 'open', 0, 'A4', '5'])
    expect(brief(noCapo[1]!)).toEqual(['open-d', 0, 'open', 0, 'F#4', '3'])
    const g = noCapo[2]!
    expect(g.shapeKey).toBe('D')
    expect(brief(g)).toEqual(['open-g', 0, 'spike', 2, 'A4', '5'])
  })

  test('double C capo 2, 5th to A: aDADE', () => {
    const j = d.find((s) => s.setup.tuning === 'double-c' && s.setup.capo === 2)!
    expect(brief(j)).toEqual(['double-c', 2, 'spike', 2, 'A4', '5'])
    const sounding = ([1, 2, 3, 4, 5] as const).map((s) => openMidi(j.setup, s))
    expect(sounding).toEqual(TUNINGS['double-d'].strings)
  })

  test('an open 5th under a capo sets fifthRaise 0 (open G, D shapes at capo 5 → G)', () => {
    const j = setupsFor('G').find((s) => s.setup.tuning === 'open-g' && s.setup.capo === 5)!
    expect(j.shapeKey).toBe('D')
    expect(j.setup.fifthRaise).toBe(0)
    expect(brief(j)).toEqual(['open-g', 5, 'open', 0, 'G4', '1'])
  })
})
