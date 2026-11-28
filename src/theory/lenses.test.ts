import { describe, expect, test } from 'vitest'
import type { Setup, StringNum } from '../domain/types.ts'
import { brushNotes } from './brush.ts'
import type { HeldFrets } from './brush.ts'
import { isVoicingOf } from './chords.ts'
import { HARMONIC_NODES, harmonics, harmonicsOn } from './harmonics.ts'
import { chordCandidates } from './identify.ts'
import { openMidi, soundingMidi } from './neck.ts'
import { midiToHz, noteName, pcOf, pitchClass } from './pitch.ts'
import { openDegrees, translateFrets, tuningOffsets } from './translate.ts'
import { retunePlan, tunerTargets } from './tuner.ts'
import { TUNINGS } from './tunings.ts'

const OPEN_G: Setup = { tuning: 'open-g', capo: 0 }

/** Pitch classes the brush (strings 1–2) plus open drone sound, computed from the tuning. */
function expectedBrush(setup: Setup, frets: HeldFrets): number[] {
  const out: number[] = []
  for (const i of [0, 1]) {
    const f = frets[i]
    if (f !== null && f !== undefined) out.push(pitchClass(soundingMidi(setup, { string: (i + 1) as StringNum, fret: f })))
  }
  out.push(pitchClass(openMidi(setup, 5)))
  return out
}

describe('brush lens, open G', () => {
  test.each([
    ['C', [2, 1, 0, 2], ['E', 'C', 'G'], 'C'],
    ['Am', [2, 1, 2, 2], ['E', 'C', 'G'], 'C'],
    ['E', [2, 0, 1, 2], ['E', 'B', 'G'], 'Em'],
  ] as const)('%s shape brushes %j', (_, frets, notes, chord) => {
    const r = brushNotes(OPEN_G, frets)
    expect(r.notes.map((n) => pitchClass(n.midi))).toEqual(expectedBrush(OPEN_G, frets))
    expect(r.notes.map((n) => n.note)).toEqual(notes)
    expect(r.notes.map((n) => pcOf(n.note))).toEqual(notes.map((n) => pcOf(n)))
    expect(r.chords[0]?.symbol).toBe(chord)
  })

  test('D7 0120 brushes D C G: no F♯, so it reads as a sus chord', () => {
    const r = brushNotes(OPEN_G, [0, 1, 2, 0])
    expect(r.notes.map((n) => pitchClass(n.midi))).toEqual(expectedBrush(OPEN_G, [0, 1, 2, 0]))
    expect(r.notes.map((n) => n.note)).toEqual(['D', 'C', 'G'])
    expect(r.notes.some((n) => pitchClass(n.midi) === pcOf('F#'))).toBe(false)
    expect(r.chords.map((c) => c.symbol)).toEqual(['Csus2', 'Gsus4', 'D7sus4'])
    expect(r.chords[2]?.omitsFifth).toBe(true)
  })

  test('reach 3 adds string 3; drone off drops the 5th string', () => {
    const am = brushNotes(OPEN_G, [2, 1, 2, 2], { reach: 3 })
    expect(am.notes.map((n) => n.string)).toEqual([1, 2, 3, 5])
    expect(am.chords[0]?.symbol).toBe('Am7')
    expect(brushNotes(OPEN_G, [2, 1, 2, 2], { drone: false }).notes.map((n) => n.string)).toEqual([1, 2])
    expect(brushNotes(OPEN_G, [null, 1, 0, 2]).notes.map((n) => n.string)).toEqual([2, 5])
  })

  test('candidates prefer the root in the bass and spell roots in a key', () => {
    expect(chordCandidates([64, 60, 67]).map((c) => [c.symbol, c.rootInBass])).toEqual([['C', true]])
    expect(chordCandidates([66, 70, 61], 'Gb')[0]?.symbol).toBe('Gb')
    expect(chordCandidates([])).toEqual([])
  })
})

describe('tuning translator', () => {
  test('offsets: open G → double C lowers string 4 two, raises string 2 one', () => {
    const off = tuningOffsets('open-g', 'double-c')
    expect(off).toEqual(TUNINGS['double-c'].strings.map((m, i) => m - TUNINGS['open-g'].strings[i]!))
    expect(off).toEqual([0, 1, 0, -2, 0])
  })

  test('same sound keeps every pitch', () => {
    const c = [2, 1, 0, 2] as const
    const t = translateFrets(c, 'open-g', 'double-c', 'same-sound')
    expect(t.frets).toEqual([2, 0, 0, 4])
    const before = c.map((f, i) => soundingMidi(OPEN_G, { string: (i + 1) as StringNum, fret: f }))
    expect(t.notes.map((n) => n.midi)).toEqual(before)
    expect(t.chords[0]?.symbol).toBe('C')
    expect(t.lost).toEqual([])
  })

  test('same sound drops a string that would go below the nut', () => {
    const t = translateFrets([0, 0, 0, 0], 'open-g', 'double-c', 'same-sound')
    expect(t.frets).toEqual([0, null, 0, 2])
    expect(t.lost).toEqual([2])
  })

  test('same frets: open G’s open strings in double C make a Csus2 (C G C D)', () => {
    const t = translateFrets([0, 0, 0, 0], 'open-g', 'double-c', 'same-frets')
    expect(t.frets).toEqual([0, 0, 0, 0])
    expect(t.notes.map((n) => n.midi)).toEqual([...TUNINGS['double-c'].strings.slice(0, 4)])
    expect(t.chords[0]?.symbol).toBe('Csus2')
    const c = translateFrets([2, 1, 0, 2], 'open-g', 'double-c', 'same-frets')
    expect(c.chords).toEqual([])
  })

  test('open strings as degrees of a key', () => {
    expect(openDegrees('open-g', 'G')).toEqual({ stack: ['5', '1', '3', '5'], fifth: '1' })
    expect(openDegrees('double-c', 'C')).toEqual({ stack: ['1', '5', '1', '2'], fifth: '5' })
    expect(openDegrees('sawmill', 'G', 'mixolydian')).toEqual({ stack: ['5', '1', '4', '5'], fifth: '1' })
    expect(openDegrees('open-g', 'D')).toEqual({ stack: ['1', '4', '6', '1'], fifth: '4' })
  })
})

describe('harmonics', () => {
  test('nodes sit at the usual frets', () => {
    expect(HARMONIC_NODES.map((n) => [n.fret, n.harmonic])).toEqual([
      [4, 5], [5, 4], [7, 3], [9, 5], [12, 2], [16, 5], [19, 3], [24, 4],
    ])
  })

  test('open G fret-7 chimes on strings 1–4 make a D chord', () => {
    const chimes = harmonics(OPEN_G).filter((h) => h.pos.string !== 5 && h.pos.fret === 7)
    expect(chimes).toHaveLength(4)
    chimes.forEach((h) => expect(h.midi).toBeCloseTo(TUNINGS['open-g'].strings[h.pos.string - 1]! + 12 * Math.log2(3)))
    expect(isVoicingOf(chimes.map((h) => h.nearest), 'D')).toBe(true)
    expect(chimes.map((h) => h.name)).toEqual(['A5', 'F#5', 'D5', 'A4'])
  })

  test('5th harmonic is about 13.7 cents flat', () => {
    const h = harmonicsOn(OPEN_G, 1).find((x) => x.fret === 4)!
    expect(h.nearest).toBe(TUNINGS['open-g'].strings[0] + 28)
    expect(h.cents).toBeCloseTo(-13.69, 1)
  })

  test('the 5th string measures from neck fret 5 (or its spike)', () => {
    const fifth = harmonicsOn(OPEN_G, 5)
    const byNode = (f: number) => fifth.find((h) => h.fret === f)!
    expect([byNode(12).neckFret, byNode(7).neckFret, byNode(5).neckFret]).toEqual([17, 12, 10])
    expect(byNode(12).pos).toEqual({ string: 5, fret: 17 })
    expect(byNode(12).nearest).toBe(TUNINGS['open-g'].strings[4] + 12)
    expect(fifth.every((h) => h.neckFret <= 24)).toBe(true)
    const spiked = harmonicsOn({ tuning: 'open-g', capo: 2 }, 5)
    expect(spiked.find((h) => h.fret === 12)!.neckFret).toBe(19)
    expect(spiked.find((h) => h.fret === 12)!.nearest).toBe(TUNINGS['open-g'].strings[4] + 2 + 12)
  })

  test('a retuned 5th string keeps its nodes; only the pitch moves', () => {
    for (const fifthTune of [-3, -2, 1, 2]) {
      const fifth = harmonicsOn({ tuning: 'open-g', capo: 3, fifthRaise: 0, fifthTune }, 5)
      const byNode = (f: number) => fifth.find((h) => h.fret === f)!
      expect([byNode(12).neckFret, byNode(7).neckFret, byNode(5).neckFret]).toEqual([17, 12, 10])
      expect(byNode(12).nearest).toBe(TUNINGS['open-g'].strings[4] + fifthTune + 12)
    }
  })

  test('maxFret defaults to the fretboard', () => {
    expect(harmonics(OPEN_G).every((h) => h.neckFret <= 22)).toBe(true)
    expect(harmonicsOn(OPEN_G, 1, 24).some((h) => h.neckFret === 24)).toBe(true)
  })

  test('capo shifts strings 1–4; tab fret stays relative', () => {
    const h = harmonicsOn({ tuning: 'open-g', capo: 2 }, 1).find((x) => x.fret === 12)!
    expect(h.pos).toEqual({ string: 1, fret: 12 })
    expect(h.neckFret).toBe(14)
  })
})

describe('tuner', () => {
  test('open G targets', () => {
    const t = tunerTargets(OPEN_G)
    expect(t.map((x) => x.midi)).toEqual([...TUNINGS['open-g'].strings])
    expect(t.map((x) => x.name)).toEqual(TUNINGS['open-g'].strings.map((m) => noteName(m)))
    expect(t.map((x) => x.name)).toEqual(['D4', 'B3', 'G3', 'D3', 'G4'])
    expect(t[4]!.hz).toBeCloseTo(midiToHz(67))
    expect(t[4]!.hz).toBeCloseTo(392, 0)
  })

  test('capo and fifthRaise apply; spelling follows the sounding key', () => {
    const t = tunerTargets({ tuning: 'open-g', capo: 3 })
    expect(t.map((x) => x.midi)).toEqual(TUNINGS['open-g'].strings.map((m) => m + 3))
    expect(t.map((x) => x.name)).toEqual(['F4', 'D4', 'Bb3', 'F3', 'Bb4'])
    const d = tunerTargets({ tuning: 'open-d', capo: 0 })
    expect(d[2]!.name).toBe('F#3')
    expect(tunerTargets({ tuning: 'double-c', capo: 2, fifthRaise: 2 })[4]!.name).toBe('A4')
    expect(tunerTargets({ tuning: 'open-g', capo: 3, fifthRaise: 0, fifthTune: -2 })[4]!.name).toBe('F4')
  })

  test('retune plans', () => {
    expect(retunePlan('open-g', 'double-c').text).toBe('Double C: string 4 D→C down 2, string 2 B→C up 1')
    expect(retunePlan('open-g', 'open-d').text).toBe('Open D: string 5 G→F♯ down 1, string 3 G→F♯ down 1, string 2 B→A down 2')
    const dc = TUNINGS['double-c'].strings
    const saw = TUNINGS.sawmill.strings
    expect(retunePlan('double-c', 'sawmill').steps).toEqual([
      { string: 4, fromMidi: dc[3], toMidi: saw[3], from: 'C', to: 'D', direction: 'up', semitones: saw[3] - dc[3] },
    ])
    expect(retunePlan('open-g', 'open-g').text).toBe('Open G: no change')
  })
})
