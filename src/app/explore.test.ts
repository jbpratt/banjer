import { describe, expect, it } from 'vitest'
import { SHAPES } from '../../content/index.ts'
import type { Setup } from '../domain/types.ts'
import { DEFAULT_SCALES, parseExploreMemory } from './exploreMemory.ts'
import { formatRoute, parseRoute } from './routes.ts'
import { DEFAULT_SETTINGS, exploreSetup, parseSettings } from './settings.ts'
import {
  BRUSH_MS,
  BRUSH_THUMB_MS,
  STRUM_MS,
  capoShapeSymbol,
  capoText,
  chordStrum,
  defaultShapeFor,
  isShapeOf,
  keepCard,
  keyTapText,
  labCards,
  labTapText,
  shapeStrum,
  strumLength,
  strumPlan,
} from './views/explore/lab.ts'

const OPEN_G: Setup = { tuning: 'open-g', capo: 0 }
const CAPO_2: Setup = { tuning: 'open-g', capo: 2, fifthRaise: 2 }

describe('settings: labels, capo, strum', () => {
  it('migrates the old label modes to degrees, keeping notes', () => {
    const labels = (v: unknown) => parseSettings(JSON.stringify({ labels: v })).labels
    expect(labels('note')).toBe('note')
    expect(['auto', 'interval', 'finger', 'none', 'degree', 'bogus', 3, undefined].map(labels)).toEqual(Array(8).fill('degree'))
  })
  it('parses capo, 5th string and strum defensively', () => {
    const p = (v: object) => parseSettings(JSON.stringify(v))
    expect(p({ capo: 2, fifth: 'open', strum: 'brush' })).toMatchObject({ capo: 2, fifth: 'open', strum: 'brush' })
    for (const bad of [-1, 10, 2.5, 'two', null]) expect(p({ capo: bad }).capo).toBe(0)
    expect(p({ fifth: 'spike', strum: 'flatpick' })).toMatchObject({ fifth: DEFAULT_SETTINGS.fifth, strum: DEFAULT_SETTINGS.strum })
    expect(DEFAULT_SETTINGS).toMatchObject({ labels: 'degree', capo: 0, fifth: 'capo', strum: 'down' })
  })
  it('builds the setup: the 5th string follows the capo or stays open', () => {
    expect(exploreSetup({ tuning: 'open-g', capo: 2, fifth: 'capo' })).toEqual({ tuning: 'open-g', capo: 2, fifthRaise: 2 })
    expect(exploreSetup({ tuning: 'double-c', capo: 3, fifth: 'open' })).toEqual({ tuning: 'double-c', capo: 3, fifthRaise: 0 })
  })
})

describe('routes with a query', () => {
  it('strips the query before reading the subject', () => {
    expect(parseRoute('#/explore/chords/D7?x')).toEqual({ view: 'explore', mode: 'chords', subject: 'D7' })
    expect(parseRoute('#/explore/keys/G?')).toEqual({ view: 'explore', mode: 'keys', subject: 'G' })
  })
  it('reads ?t= and ?capo=, ignoring bad values', () => {
    expect(parseRoute('#/explore/chords/A?t=double-c&capo=2')).toEqual({
      view: 'explore',
      mode: 'chords',
      subject: 'A',
      setup: { tuning: 'double-c', capo: 2 },
    })
    expect(parseRoute('#/explore/keys/A?capo=0')).toMatchObject({ setup: { capo: 0 } })
    expect(parseRoute('#/explore?t=open-d')).toEqual({ view: 'explore', setup: { tuning: 'open-d' } })
    for (const q of ['t=banjolele', 'capo=12', 'capo=-1', 'capo=2.5', 'capo=', 't=toString'])
      expect(parseRoute(`#/explore/chords/A?${q}`)).toEqual({ view: 'explore', mode: 'chords', subject: 'A' })
  })
  it('never writes the query', () => {
    expect(formatRoute(parseRoute('#/explore/chords/D7?t=open-g&capo=2'))).toBe('#/explore/chords/D7')
  })
})

describe('explore memory', () => {
  it('keeps the last valid hash per mode and the last mode', () => {
    const m = parseExploreMemory(
      JSON.stringify({ last: 'keys', hashes: { chords: '#/explore/chords/D7', keys: '#/explore/keys/Bb', scales: '#/explore/keys/G' } }),
    )
    expect(m.last).toBe('keys')
    expect(m.hashes).toEqual({ chords: '#/explore/chords/D7', keys: '#/explore/keys/Bb' })
  })
  it('falls back for junk', () => {
    for (const raw of [null, '{', '[]', '"x"', JSON.stringify({ last: 'today', hashes: 3, scales: 'x' })]) {
      expect(parseExploreMemory(raw)).toEqual({ last: null, hashes: {}, scales: DEFAULT_SCALES })
    }
  })
  it('keeps the Scales choices', () => {
    const scales = { what: 'chord', root: 'Bb', scale: 'dorian', quality: 'm7', frets: [2, 9] }
    expect(parseExploreMemory(JSON.stringify({ scales })).scales).toEqual(scales)
    expect(parseExploreMemory(JSON.stringify({ scales: { root: 'H', scale: 'lydian', frets: [-1, 40] } })).scales).toEqual(DEFAULT_SCALES)
  })
})

describe('keeping the selected shape', () => {
  const formOf = (setup: Setup, root: Parameters<typeof labCards>[1], q: string, i: number) => labCards(setup, root, q)[i]!.form
  it('keeps the same major form across a quality change', () => {
    const g = labCards(OPEN_G, 'G', '')
    const f = g.findIndex((c) => c.form.nickname === 'F shape')
    const g7 = labCards(OPEN_G, 'G', '7')
    expect(g7[keepCard(g[f]!.form, g7)]!.form.frets).toEqual(g[f]!.form.frets)
  })
  it('stays near the hand when the form can’t reach the quality', () => {
    // Open G can't lower its 3rd below the nut; the nearest Gm shape is the F shape at 3–5.
    const gm = labCards(OPEN_G, 'G', 'm')
    const open = formOf(OPEN_G, 'G', '', 0)
    expect(gm.find((c) => c.form.frets.join() === open.frets.join())?.voicing).toBeNull()
    const kept = gm[keepCard(open, gm)]!
    expect(kept.voicing).not.toBeNull()
    expect(Math.min(...gm.filter((c) => c.voicing).map((c) => c.form.position))).toBe(kept.form.position)
  })
  it('keeps the same stack across a root change, nearest where the hand was', () => {
    const g = labCards(OPEN_G, 'G', '')
    const fShape = g.find((c) => c.form.nickname === 'F shape')!.form // 1 3 5 1 at 3–5
    const a = labCards(OPEN_G, 'A', '')
    const kept = a[keepCard(fShape, a)]!
    expect(kept.form.stack).toBe(fShape.stack)
    expect(kept.form.position).toBe(fShape.position + 2)
  })
  it('starts on the first playable card with nothing to keep', () => {
    const gm = labCards(OPEN_G, 'G', 'm')
    expect(keepCard(null, gm)).toBe(gm.findIndex((c) => c.voicing))
  })
})

describe('strums', () => {
  const g = { inner: [50, 55, 59, 62], drone: 67 }
  it('plays down, up and arpeggio as one stroke', () => {
    expect(strumPlan(g, 'down')).toEqual([{ midis: [67, 50, 55, 59, 62], strumMs: STRUM_MS, delayMs: 0 }])
    expect(strumPlan(g, 'up', 100)).toEqual([{ midis: [62, 59, 55, 50, 67], strumMs: STRUM_MS, delayMs: 100 }])
    expect(strumPlan(g, 'arpeggio')[0]).toMatchObject({ midis: [67, 50, 55, 59, 62], strumMs: 250 })
  })
  it('brushes 4 → 1 quickly, then thumbs the 5th after a gap', () => {
    expect(strumPlan(g, 'brush', 10)).toEqual([
      { midis: [50, 55, 59, 62], strumMs: BRUSH_MS, delayMs: 10 },
      { midis: [67], strumMs: 0, delayMs: 10 + 3 * BRUSH_MS + BRUSH_THUMB_MS },
    ])
    expect(strumPlan({ inner: [50, 55], drone: null }, 'brush')).toHaveLength(1)
  })
  it('measures a strum to its last note', () => {
    expect(strumLength(g, 'down')).toBe(4 * STRUM_MS)
    expect(strumLength(g, 'arpeggio')).toBe(1000)
    expect(strumLength(g, 'brush')).toBe(3 * BRUSH_MS + BRUSH_THUMB_MS)
  })
})

describe('capo', () => {
  it('names the shape under the capo', () => {
    expect(capoShapeSymbol('A', '', 2)).toBe('G')
    expect(capoShapeSymbol('A', '7', 2)).toBe('G7')
    expect(capoShapeSymbol('F#', 'm', 1)).toBe('Fm')
    expect(capoShapeSymbol('Bb', '', 3)).toBe('G')
    expect(capoShapeSymbol('D', '', 1)).toBe('C#')
    expect(capoText('A', '', 2)).toBe('G shape, capo 2')
    expect(capoText('A', '', 0)).toBeNull()
  })
  it('derives the same frets for the sounding chord, relative to the capo', () => {
    const a = labCards(CAPO_2, 'A', '7').map((c) => c.voicing?.frets)
    expect(a).toEqual(labCards(OPEN_G, 'G', '7').map((c) => c.voicing?.frets))
  })
  it('finds authored shapes for the sounding chord', () => {
    const gShape = SHAPES.find((s) => s.id === 'open-g:G')!
    expect(isShapeOf(CAPO_2, gShape, 'A', '')).toBe(true)
    expect(isShapeOf(CAPO_2, gShape, 'G', '')).toBe(false)
    expect(defaultShapeFor(CAPO_2, SHAPES, 'E', '7')?.id).toBe('open-g:D7')
    expect(defaultShapeFor(OPEN_G, SHAPES, 'D', '7')?.id).toBe('open-g:D7')
  })
  it('strums the authored default, else the lab’s first voicing', () => {
    expect(chordStrum(OPEN_G, SHAPES, 'G', '')).toEqual(shapeStrum(OPEN_G, SHAPES.find((s) => s.id === 'open-g:G')!))
    // A at capo 2 is the open G shape: all open strings, each two frets up, spike too.
    expect(chordStrum(CAPO_2, SHAPES, 'A', '')).toEqual({ inner: [52, 57, 61, 64], drone: 69 })
    // No authored Bm7b5 in open G: the lab's first derived voicing.
    const lab = chordStrum(OPEN_G, SHAPES, 'B', 'm7b5')
    expect(lab?.inner).toHaveLength(4)
  })
})

describe('tap announcements', () => {
  it('spells and numbers a chord-lab tap', () => {
    expect(labTapText(OPEN_G, { string: 2, fret: 1 }, 'D', '7')).toBe('String 2, fret 1, C (♭7)')
    expect(labTapText(OPEN_G, { string: 3, fret: 3 }, 'G', 'm')).toBe('String 3, fret 3, B♭ (♭3)')
    expect(labTapText(OPEN_G, { string: 3, fret: 1 }, 'G', '')).toBe('String 3, fret 1, A♭')
  })
  it('spells and numbers a key tap, capo-aware', () => {
    expect(keyTapText(OPEN_G, { string: 3, fret: 2 }, 'G')).toBe('String 3, fret 2, A (2)')
    expect(keyTapText(CAPO_2, { string: 3, fret: 2 }, 'A')).toBe('String 3, fret 2, B (2)')
    expect(keyTapText(OPEN_G, { string: 1, fret: 3 }, 'F#')).toBe('String 1, fret 3, E♯ (7)')
    expect(keyTapText(OPEN_G, { string: 1, fret: 1 }, 'G')).toBe('String 1, fret 1, E♭')
  })
})
