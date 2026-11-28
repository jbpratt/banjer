import { describe, expect, it } from 'vitest'
import type { Setup } from '../domain/types.ts'
import { pcOf, spellInScale } from '../theory/index.ts'
import {
  brushLens,
  compareTunings,
  defaultCompare,
  lostText,
  openDegreesText,
  retuneText,
  shapeHeld,
  translateForm,
} from './views/explore/brushLens.ts'
import { brushNote } from './views/explore/ChordLenses.tsx'
import { centsText, chimeMarkers, chimeRows, chimeTapText, chimesIn, fifthChimes } from './views/explore/chimes.ts'
import { BRUSH_MS, strumPlan } from './views/explore/lab.ts'

const G: Setup = { tuning: 'open-g', capo: 0 }

describe('brush lens', () => {
  it('names what the brush and drone sound over C 2102', () => {
    const b = brushLens(G, [2, 1, 0, 2], 'C', '')
    expect(b.line).toBe('Brush + drone: E C G → C')
    expect(b.strings).toEqual([1, 2])
    expect(b.whole).toBe(true)
    expect(b.missing).toEqual([])
    expect(b.droneRubs).toBe(false)
  })

  it('says Am 2122 brushes a C: the root is on string 3', () => {
    const b = brushLens(G, [2, 1, 2, 2], 'A', 'm')
    expect(b.line).toBe('Brush + drone: E C G → C')
    expect(b.whole).toBe(false)
    expect(b.lostText).toBe('No A (root) in the brush: A is on string 3, so it sounds only when struck.')
    // Brushing 1–3 picks the A up.
    const b3 = brushLens(G, [2, 1, 2, 2], 'A', 'm', 3)
    expect(b3.strings).toEqual([1, 2, 3])
    expect(b3.missing).toEqual([])
    expect(b3.line).toBe('Brush + drone: E C A G → Am7 or C6')
  })

  it('says when the brush loses D7’s F♯, and that the g drone rubs', () => {
    const b = brushLens(G, [0, 1, 2, 0], 'D', '7')
    expect(b.line).toBe('Brush + drone: D C G → Csus2 or Gsus4')
    expect(b.missing.map((m) => [m.note, m.degree])).toEqual([['F#', '3']])
    expect(b.lostText).toBe('No F♯ (3rd) in the brush, and not in the shape at all.')
    expect(b.droneRubs).toBe(true)
  })

  it('finds the defining note on string 4 for D7 0124', () => {
    // string 4 fret 4 = F♯
    const b = brushLens(G, [0, 1, 2, 4], 'D', '7')
    expect(b.lostText).toBe('No F♯ (3rd) in the brush: F♯ is on string 4, so it sounds only when struck.')
  })

  it('spells by letter in the chord on screen', () => {
    // Gm 8 8 7 5 under open G: B♭ on string 1.
    const b = brushLens(G, [8, 8, 7, 5], 'G', 'm')
    expect(b.notes[0]!.note).toBe('Bb')
    expect(b.line).toBe('Brush + drone: B♭ G G → Gm')
  })

  it('plays the brushed strings high-numbered first, then the thumb', () => {
    const b = brushLens(G, [2, 1, 0, 2], 'C', '')
    expect(b.strum).toEqual({ inner: [60, 64], drone: 67 })
    const plan = strumPlan(b.strum, 'brush')
    expect(plan[0]).toMatchObject({ midis: [60, 64], strumMs: BRUSH_MS })
    expect(plan[1]?.midis).toEqual([67])
  })

  it('reads library shapes, skipping unplayed strings', () => {
    expect(shapeHeld({ id: 'x', tuning: 'open-g', symbol: 'C', frets: [2, 1, null, 2, 0] })).toEqual([2, 1, null, 2])
    expect(brushNote(brushLens(G, [2, 1, 0, 2], 'C', ''))).toBe('Brush + drone: E C G → C.')
    expect(brushNote(brushLens(G, [0, 1, 2, 0], 'D', '7'))).toBe('Brush + drone: D C G → Csus2 or Gsus4; no F♯.')
  })

  it('joins several missing tones', () => {
    expect(
      lostText([
        { note: 'F#', degree: '3', strings: [3] },
        { note: 'C', degree: 'b7', strings: [4] },
      ]),
    ).toBe('No F♯ (3rd) and C (♭7) in the brush: F♯ is on string 3 and C is on string 4, so they sound only when struck.')
    expect(lostText([])).toBeNull()
  })
})

describe('tuning translator', () => {
  it('describes the retune and the open strings', () => {
    expect(retuneText('open-g', 'double-c')).toBe('string 4 −2, string 2 +1')
    expect(retuneText('open-g', 'open-g')).toBe('no retuning')
    expect(openDegreesText('open-g', 'G')).toBe('Open G: 5 1 3 5, drone 1')
    expect(openDegreesText('double-c', 'C')).toBe('Double C: 1 5 1 2, drone 5')
  })

  it('carries C 2102 to double C: same sound 2004, same frets no chord', () => {
    const s = translateForm(G, [2, 1, 0, 2], 'C', '', 'double-c', 'same-sound')
    expect(s.frets).toEqual([2, 0, 0, 4])
    expect(s.reachable).toBe(true)
    expect(s.text).toBe('Frets 2 0 0 4 (strings 1–4): E C G E, still C.')
    expect(s.shape?.frets).toEqual([2, 0, 0, 4, 0])
    expect(s.strum).toEqual({ inner: [52, 55, 60, 64], drone: 67 })
    const f = translateForm(G, [2, 1, 0, 2], 'C', '', 'double-c', 'same-frets')
    expect(f.frets).toEqual([2, 1, 0, 2])
    expect(f.text).toBe('Frets 2 1 0 2 (strings 1–4) make E C♯ G D: no chord.')
    expect(f.chordText).toBe('no chord')
  })

  it('says when the same sound is out of reach', () => {
    const s = translateForm(G, [0, 0, 0, 0], 'G', '', 'double-c', 'same-sound')
    expect(s.reachable).toBe(false)
    expect(s.lost).toEqual([2])
    expect(s.shape).toBeNull()
    expect(s.text).toBe('Not reachable: string 2 would have to go below the nut.')
  })

  it('offers every other tuning, double C first from open G', () => {
    expect(compareTunings('open-g')).not.toContain('open-g')
    expect(defaultCompare('open-g')).toBe('double-c')
    expect(defaultCompare('double-c')).toBe('open-g')
  })
})

describe('chimes', () => {
  const name = (pc: number) => spellInScale('G', 'major', pc)
  const all = chimesIn(G, [0, 22], pcOf('G'), name)

  it('keeps to the window and the fretboard', () => {
    expect(all.every((c) => c.neckFret >= 1 && c.neckFret <= 22)).toBe(true)
    expect(chimesIn(G, [10, 13], pcOf('G'), name).map((c) => c.neckFret).every((n) => n >= 10 && n <= 13)).toBe(true)
  })

  it('fret 12 and 5 chime the open chord; fret 7 a 5th up', () => {
    const rows = chimeRows(all)
    const at = (f: number) => rows.find((r) => r.fret === f)!.chimes.map((c) => c.note)
    expect(rows.map((r) => r.fret)).toEqual([4, 5, 7, 9, 12, 16, 19])
    expect(at(12)).toEqual(['D', 'G', 'B', 'D'])
    expect(at(5)).toEqual(['D', 'G', 'B', 'D'])
    expect(at(7)).toEqual(['A', 'D', 'F#', 'A'])
  })

  it('marks the 5th-harmonic nodes about 14 cents flat', () => {
    const row = chimeRows(all).find((r) => r.fret === 4)!
    expect(centsText(row.cents)).toBe('−14¢')
    expect(centsText(0)).toBe('0¢')
  })

  it('puts the 5th string at its own nodes', () => {
    expect(fifthChimes(all).map((c) => c.neckFret)).toEqual([9, 10, 12, 14, 17, 21])
  })

  it('builds chime markers with both labels and the harmonic read out', () => {
    const c = all.find((x) => x.pos.string === 1 && x.fret === 4)!
    const [m] = chimeMarkers([c], 'interval')
    expect(m).toMatchObject({ role: 'chime', pos: { string: 1, fret: 4 }, label: '7', altLabel: 'F♯', spoken: 'F sharp' })
    expect(m!.midi).toBeCloseTo(62 + 12 * Math.log2(5), 6)
    expect(m!.stateText).toBe('touch over the wire, two octaves and a 3rd up, 14 cents flat')
    expect(chimeMarkers([c], 'note')[0]).toMatchObject({ label: 'F♯', altLabel: '7' })
  })

  it('describes a tapped chime', () => {
    const c = all.find((x) => x.pos.string === 1 && x.fret === 12)!
    expect(chimeTapText(c)).toBe('String 1, chime at fret 12: D5 (5), octave up.')
  })
})
