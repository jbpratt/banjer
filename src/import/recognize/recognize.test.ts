import { describe, expect, it } from 'vitest'
import type { Tab, TabEvent, TabMeasure, TabNote } from '../../domain/types.ts'
import { SAMPLE_TAB } from '../../theory/sampleTab.ts'
import { TabReadError } from '../errors.ts'
import { musical } from '../test/compare.ts'
import { drawTab, type DrawOptions } from '../test/draw.ts'
import { PrimitiveSink } from '../test/sinks.ts'
import { recognizeTab } from './index.ts'

function read(tab: Tab, opts: DrawOptions = {}, info = {}) {
  const sink = new PrimitiveSink()
  drawTab(tab, sink, opts)
  return recognizeTab(sink.doc(info))
}

const n = (string: TabNote['string'], fret: number, extra: Partial<TabNote> = {}): TabNote => ({ string, fret, ...extra })
const ev = (tick: number, duration: number, notes: TabNote[]): TabEvent => ({ tick, duration, notes })
const bar = (number: number, events: TabEvent[], extra: Partial<TabMeasure> = {}): TabMeasure => ({ number, length: 192, events, ...extra })

/** A small tab around some measures, with SAMPLE_TAB's header. */
const tabOf = (measures: TabMeasure[], extra: Partial<Tab> = {}): Tab => ({ ...SAMPLE_TAB, measures, ...extra })

describe('recognizeTab on SAMPLE_TAB drawn TablEdit-style', () => {
  const tab = read(SAMPLE_TAB)

  it('reads every measure, note, technique, repeat and ending back', () => {
    expect(musical(tab)).toEqual(musical(SAMPLE_TAB))
  })

  it('keeps the volta on the repeat-start bar (m. 4: 2nd ending and start of B)', () => {
    expect(tab.measures[3]).toMatchObject({ number: 4, repeatStart: true, endings: [2], label: 'B' })
  })

  it('says what it guessed', () => {
    expect(tab.guessed).toEqual(['timeSignature'])
    expect(tab.warnings.map((w) => w.id)).toEqual(['brushes'])
    expect(tab.warnings[0]?.text).toBe('Read brushes from the arrows beside chords (measures 2, 6); check them.')
  })

  it('boxes each measure on its page, barline to barline, and places events inside', () => {
    expect(tab.pages).toEqual([{ width: 612, height: 792 }])
    const [m1, m2] = tab.measures
    expect(m1?.source).toMatchObject({ page: 1, staff: 1, x: 48, y: 120, height: 32 })
    expect(m2?.source?.x).toBeCloseTo((m1?.source?.x ?? 0) + (m1?.source?.width ?? 0), 2)
    expect(tab.measures[4]?.source).toMatchObject({ page: 1, staff: 2 })
    for (const m of tab.measures) {
      for (const e of m.events) {
        expect(e.sourceX).toBeGreaterThan(m.source?.x ?? Infinity)
        expect(e.sourceX).toBeLessThan((m.source?.x ?? 0) + (m.source?.width ?? 0))
      }
    }
  })
})

describe('recognizeTab rhythm', () => {
  it('reads sixteenths (two beams), dotted notes and triplets', () => {
    const t = tabOf([
      bar(1, [ev(0, 12, [n(3, 0)]), ev(12, 12, [n(2, 0)]), ev(24, 24, [n(1, 0)]), ev(48, 72, [n(3, 2)]), ev(120, 24, [n(5, 0)]), ev(144, 16, [n(1, 0)]), ev(160, 16, [n(2, 0)]), ev(176, 16, [n(3, 0)])]),
      bar(2, [ev(0, 36, [n(3, 0)]), ev(36, 12, [n(2, 1)]), ev(48, 144, [n(1, 0)])]),
    ])
    const r = read(t)
    expect(musical(r).measures).toEqual(musical(t).measures)
    expect(r.warnings.map((w) => w.id)).toEqual(['flags'])
  })

  it('reads a flag on a lone eighth, with a warning', () => {
    const t = tabOf([bar(1, [ev(0, 48, [n(3, 0)]), ev(48, 24, [n(2, 0)]), ev(72, 48, [n(1, 0)]), ev(120, 24, [n(5, 0)]), ev(144, 48, [n(3, 0)])])])
    const r = read(t)
    expect(musical(r).measures).toEqual(musical(t).measures)
    expect(r.warnings.map((w) => w.id)).toEqual(['flags'])
  })

  it('places a rest where its mark is, and warns', () => {
    const t = tabOf([
      bar(1, [ev(0, 48, [n(3, 0)]), ev(48, 24, [n(2, 0)]), ev(72, 24, [n(5, 0)]), ev(96, 96, [n(1, 0)])]),
      bar(2, [ev(0, 48, [n(3, 0)]), ev(96, 48, [n(2, 0)]), ev(144, 48, [n(1, 0)])]),
      bar(3, [ev(0, 48, [n(3, 0)]), ev(48, 24, [n(2, 0)]), ev(72, 24, [n(5, 0)]), ev(96, 96, [n(1, 0)])]),
    ])
    const r = read(t, { rests: true })
    expect(musical(r).measures).toEqual(musical(t).measures)
    expect(r.warnings.map((w) => w.id)).toEqual(['rhythm:m2'])
    expect(r.warnings[0]?.text).toBe('Read a rest of 1 beat in measure 2; check it.')
  })

  it('falls back to spacing when the rhythm is hidden, and warns per measure', () => {
    const t = tabOf([bar(1, [ev(0, 48, [n(3, 0)]), ev(48, 48, [n(2, 0)]), ev(96, 48, [n(1, 0)]), ev(144, 48, [n(5, 0)])])])
    const r = read(t, { noRhythm: true })
    expect(r.measures[0]?.events.map((e) => e.duration)).toEqual([48, 48, 48, 48])
    expect(r.warnings.map((w) => w.id)).toContain('rhythm:m1')
  })

  it('uses a printed time signature, and takes a short first measure as a pickup', () => {
    const t = tabOf(
      [
        { number: 1, length: 48, events: [ev(0, 24, [n(3, 0)]), ev(24, 24, [n(2, 0)])] },
        { number: 2, length: 144, events: [ev(0, 48, [n(1, 0)]), ev(48, 48, [n(2, 0)]), ev(96, 48, [n(3, 0)])] },
        { number: 3, length: 144, events: [ev(0, 144, [n(1, 0)])] },
      ],
      { timeSignature: { beats: 3, unit: 4 } },
    )
    const r = read(t, { timeSignature: true })
    expect(r.timeSignature).toEqual({ beats: 3, unit: 4 })
    expect(r.guessed).toBeUndefined()
    expect(r.measures.map((m) => m.length)).toEqual([48, 144, 144])
    expect(r.warnings).toEqual([])
  })

  it('warns about a measure that doesn’t add up', () => {
    const t = tabOf([
      bar(1, [ev(0, 96, [n(3, 0)]), ev(96, 96, [n(1, 0)])]),
      bar(2, [ev(0, 48, [n(3, 0)]), ev(48, 48, [n(2, 0)])]),
      bar(3, [ev(0, 96, [n(3, 0)]), ev(96, 96, [n(1, 0)])]),
      bar(4, [ev(0, 192, [n(3, 0)])]),
    ])
    const r = read(t)
    expect(r.measures[1]?.length).toBe(96)
    expect(r.warnings.map((w) => w.id)).toEqual(['rhythm:m2'])
  })
})

describe('recognizeTab notes and techniques', () => {
  it('reads chords, two-digit frets, ties, muted notes and slides drawn as lines', () => {
    const t = tabOf([
      bar(1, [ev(0, 48, [n(1, 12), n(2, 10)]), ev(48, 48, [n(1, 12, { tie: true }), n(2, 10)]), ev(96, 48, [n(3, 0, { muted: true })]), ev(144, 24, [n(1, 2)]), ev(168, 24, [n(1, 4, { technique: 'slide' })])]),
    ])
    const r = read(t, { slides: 'line' })
    expect(musical(r).measures).toEqual(musical(t).measures)
    expect(r.warnings.map((w) => w.id)).toEqual(['slides'])
  })

  it('reads a slur with no label by its direction, with a warning', () => {
    const t = tabOf([bar(1, [ev(0, 96, [n(2, 2)]), ev(96, 96, [n(2, 0, { technique: 'pull' })])])])
    const sink = new PrimitiveSink()
    drawTab(t, sink)
    const page = sink.pages[0]
    if (page) page.texts = page.texts.filter((x) => x.text !== 'P')
    const r = recognizeTab(sink.doc())
    expect(r.measures[0]?.events[1]?.notes).toEqual([n(2, 0, { technique: 'pull' })])
    expect(r.warnings.map((w) => w.id)).toEqual(['notes:slur:m1'])
  })

  it('carries a hammer-on across a system break', () => {
    const t = tabOf([
      bar(1, [ev(0, 192, [n(3, 0)])]),
      bar(2, [ev(0, 96, [n(3, 2, { technique: 'hammer' })]), ev(96, 96, [n(1, 0)])]),
    ])
    const r = read(t, { perSystem: 1 })
    expect(musical(r).measures).toEqual(musical(t).measures)
    expect(r.warnings).toEqual([])
  })
})

describe('recognizeTab structure', () => {
  const twoParts = (): TabMeasure[] => [
    bar(1, [ev(0, 192, [n(3, 0)])], { repeatStart: true }),
    bar(2, [ev(0, 192, [n(2, 0)])], { repeatEnd: true, repeatTimes: 3 }),
    bar(3, [ev(0, 192, [n(1, 0)])], { repeatStart: true }),
    bar(4, [ev(0, 192, [n(2, 0)])], { endings: [1, 2], repeatEnd: true }),
    bar(5, [ev(0, 192, [n(3, 0)])], { endings: [3] }),
  ]

  it('reads mid-system repeat starts, repeat counts, and multi-number endings', () => {
    const r = read(tabOf(twoParts()), { perSystem: 5, repeatText: 'x3' })
    const shape = r.measures.map(({ number, repeatStart, repeatEnd, repeatTimes, endings }) => ({ number, repeatStart, repeatEnd, repeatTimes, endings }))
    expect(shape).toEqual([
      { number: 1, repeatStart: true, repeatEnd: undefined, repeatTimes: undefined, endings: undefined },
      { number: 2, repeatStart: undefined, repeatEnd: true, repeatTimes: 3, endings: undefined },
      { number: 3, repeatStart: true, repeatEnd: undefined, repeatTimes: undefined, endings: undefined },
      { number: 4, repeatStart: undefined, repeatEnd: true, repeatTimes: 3, endings: [1, 2] },
      { number: 5, repeatStart: undefined, repeatEnd: undefined, repeatTimes: undefined, endings: [3] },
    ])
    expect(r.warnings).toEqual([])
  })

  it('reads several staves per page and several pages, in order', () => {
    const many: TabMeasure[] = Array.from({ length: 30 }, (_, i) => bar(i + 1, [ev(0, 96, [n(((i % 4) + 1) as TabNote['string'], i % 3)]), ev(96, 96, [n(1, 0)])]))
    const t = tabOf(many)
    const r = read(t, { perSystem: 3, systemsPerPage: 4 })
    expect(musical(r).measures).toEqual(musical(t).measures)
    expect(r.pages).toHaveLength(3)
    expect(r.measures[12]?.source).toMatchObject({ page: 2, staff: 1 })
    expect(r.measures[29]?.source).toMatchObject({ page: 3, staff: 2 })
    expect(r.warnings).toEqual([])
  })

  it('ignores a standard-notation staff above the tab', () => {
    const r = read(SAMPLE_TAB, { notation: true })
    expect(musical(r)).toEqual(musical(SAMPLE_TAB))
  })

  it('warns when printed measure numbers disagree with the count', () => {
    const r = read(SAMPLE_TAB, { numberOffset: 1 })
    expect(r.warnings.map((w) => w.id)).toContain('numbers')
    expect(r.measures.map((m) => m.number)).toEqual([1, 2, 3, 4, 5, 6, 7])
  })
})

describe('recognizeTab header', () => {
  it('reads title, subtitle, author, tuning, capo and key', () => {
    const t = { ...SAMPLE_TAB, subtitle: 'A Dorian - gDGCD Capo 2' }
    const r = read(t)
    expect(r).toMatchObject({ title: 'Practice Breakdown', subtitle: 'A Dorian - gDGCD Capo 2', author: 'Banjer', tuningText: 'gDGCD', setup: { tuning: 'sawmill', capo: 2, fifthRaise: 2 }, key: { tonic: 'A', mode: 'dorian', text: 'A Dorian' } })
    // The string labels (open G) disagree with the printed tuning.
    expect(r.warnings.map((w) => w.id)).toContain('tuning:labels')
  })

  it('warns on an unknown tuning and picks the closest', () => {
    const r = read({ ...SAMPLE_TAB, subtitle: 'G - gDGBE' })
    expect(r.setup.tuning).toBe('open-g')
    expect(r.warnings.find((w) => w.id === 'tuning')?.text).toMatch(/doesn’t know the tuning “gDGBE”/)
  })

  it('falls back to the string labels when no tuning is printed', () => {
    const r = read({ ...SAMPLE_TAB, subtitle: undefined, tuningText: undefined }, { headerLines: [] })
    expect(r.setup.tuning).toBe('open-g')
    expect(r.tuningText).toBeUndefined()
    expect(r.warnings.filter((w) => w.field === 'tuning')).toEqual([])
  })

  it('reads a printed tempo', () => {
    expect(read(SAMPLE_TAB, { aboveFirst: '♩ = 96' }).tempo).toBe(96)
  })

  it('takes the title from the PDF Info, then the file name, when none is printed', () => {
    const sink = new PrimitiveSink()
    drawTab(SAMPLE_TAB, sink)
    const p = sink.pages[0]
    if (p) p.texts = p.texts.filter((x) => x.y > 100)
    expect(recognizeTab(sink.doc({ title: 'From Info' })).title).toBe('From Info')
    expect(recognizeTab(sink.doc(), { fileName: 'My_Tune.pdf' }).title).toBe('My Tune')
  })

  it('notes a PDF not made by TablEdit', () => {
    const r = read(SAMPLE_TAB, {}, { creator: 'Some Other App' })
    expect(r.warnings.map((w) => w.id)).toContain('creator')
  })
})

describe('recognizeTab errors', () => {
  const code = (f: () => unknown) => {
    try {
      f()
    } catch (e) {
      return e instanceof TabReadError ? e.code : 'other'
    }
    return 'none'
  }

  it('no text at all → no-text', () => {
    expect(code(() => recognizeTab({ pages: [{ width: 612, height: 792, texts: [], segments: [], fills: [], curves: [] }], fonts: {}, info: {} }))).toBe('no-text')
  })

  it('text but no staff → no-tab', () => {
    const doc = { pages: [{ width: 612, height: 792, texts: [{ text: 'Hello', x: 50, y: 50, width: 30, size: 12, font: 'H' }], segments: [], fills: [], curves: [] }], fonts: {}, info: {} }
    expect(code(() => recognizeTab(doc))).toBe('no-tab')
  })

  it('a 4-line staff → no-tab, naming the instrument', () => {
    const sink = new PrimitiveSink()
    drawTab(SAMPLE_TAB, sink)
    const p = sink.pages[0]
    if (!p) throw new Error('no page')
    // Drop each staff's bottom line.
    const bottoms = new Set([152, 246.4])
    p.segments = p.segments.filter((s) => !(Math.abs(s.y1 - s.y2) < 0.01 && bottoms.has(Math.round(s.y1 * 10) / 10) && Math.abs(s.x2 - s.x1) > 100))
    let err: unknown
    try {
      recognizeTab(sink.doc())
    } catch (e) {
      err = e
    }
    expect(err).toBeInstanceOf(TabReadError)
    expect((err as TabReadError).code).toBe('no-tab')
    expect((err as TabReadError).message).toMatch(/4-string/)
  })
})
