import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { Tab, TabMeasure } from '../../domain/types.ts'
import { SAMPLE_TAB } from '../../theory/sampleTab.ts'
import {
  beatWords,
  breakLines,
  eventAt,
  eventBox,
  eventWords,
  hitTest,
  layoutStaff,
  measureWords,
  noteValue,
  previousOnString,
  spokenNote,
  staffMetrics,
  stepCursor,
  xAt,
  type StaffLayout,
} from './tabLayout.ts'

const M = SAMPLE_TAB.measures
const desktop = staffMetrics(1232)
const phone = staffMetrics(358)

/** Every digit's knockout on one string of a line, left to right. */
function knocks(L: StaffLayout, line: number) {
  return L.measures
    .filter((m) => m.line === line)
    .flatMap((m) => m.events.flatMap((e) => e.notes.map((n) => ({ s: n.string, l: n.knock.x, r: n.knock.x + n.knock.w }))))
}

describe('metrics', () => {
  it('goes compact under 600 px and scales with the root font', () => {
    expect(staffMetrics(1232).compact).toBe(false)
    expect(staffMetrics(599).compact).toBe(true)
    expect(staffMetrics(1232, 20).lineGap).toBe(35)
  })
})

describe('note values', () => {
  it('reads plain, dotted and triplet values', () => {
    expect(noteValue(48)).toMatchObject({ base: 48, beams: 0, stem: 'full', circled: false, dots: 0 })
    expect(noteValue(24)).toMatchObject({ base: 24, beams: 1 })
    expect(noteValue(12)).toMatchObject({ base: 12, beams: 2 })
    expect(noteValue(96)).toMatchObject({ base: 96, stem: 'short', circled: true })
    expect(noteValue(192)).toMatchObject({ base: 192, stem: 'none', circled: true })
    expect(noteValue(72)).toMatchObject({ base: 48, dots: 1 })
    expect(noteValue(36)).toMatchObject({ base: 24, dots: 1, beams: 1 })
    expect(noteValue(16)).toMatchObject({ base: 24, tuplet: true, beams: 1 })
    expect(noteValue(40)).toMatchObject({ base: 24, dots: 0 })
  })
})

describe('spacing', () => {
  const L = layoutStaff(M, 1232, desktop)

  it('places events left to right, proportional to ticks', () => {
    const m1 = L.measures[0]!
    const xs = m1.events.map((e) => e.x)
    expect(xs).toEqual([...xs].sort((a, b) => a - b))
    // m. 1: quarter, eighth, eighth, quarter, … — the quarter's gap is twice an eighth's.
    const q = xs[1]! - xs[0]!
    const e8 = xs[2]! - xs[1]!
    expect(q / e8).toBeCloseTo(2, 1)
  })

  it('never lets digits collide, even for sixteenths at phone width', () => {
    const fast: TabMeasure = {
      number: 1,
      length: 96,
      events: Array.from({ length: 8 }, (_, i) => ({ tick: i * 12, duration: 12, notes: [{ string: 1 as const, fret: 10 + (i % 3) }] })),
    }
    for (const [w, met] of [[1232, desktop], [358, phone]] as const) {
      const F = layoutStaff([fast, fast], w, met)
      const k = knocks(F, 0)
      for (let i = 1; i < k.length; i++) expect(k[i]!.l).toBeGreaterThanOrEqual(k[i - 1]!.r)
    }
  })

  it('justifies full lines to the width and leaves a short last line ragged', () => {
    const W = 1232
    const four = layoutStaff([...M, ...M, ...M], W, desktop)
    const first = four.lines[0]!
    const lastBox = four.measures[first.measures[first.measures.length - 1]!]!
    expect(lastBox.x + lastBox.width).toBeCloseTo(W - 2, 5)
    const L1 = layoutStaff(M.slice(0, 1), W, desktop)
    const only = L1.measures[0]!
    expect(only.x + only.width).toBeLessThan(W / 2)
  })
})

describe('line breaks', () => {
  it('fills greedily with whole measures', () => {
    const plans = [100, 100, 100, 100, 100].map((w) => ({ fixed: 0, segs: [{ min: w, nat: w }] }))
    expect(breakLines(plans, 250)).toEqual([[0, 1], [2, 3], [4]])
    expect(breakLines([{ fixed: 0, segs: [{ min: 500, nat: 500 }] }], 250)).toEqual([[0]])
    // A little squeeze takes one more measure; a lot doesn't.
    const squeezy = [110, 110, 110].map((w) => ({ fixed: 0, segs: [{ min: 80, nat: w }] }))
    expect(breakLines(squeezy, 300)).toEqual([[0, 1, 2]])
    expect(breakLines(squeezy, 280)).toEqual([[0, 1], [2]])
  })

  it('wraps the sample tab to the width', () => {
    const wide = layoutStaff(M, 1232, desktop)
    const narrow = layoutStaff(M, 358, phone)
    expect(wide.lines[0]!.measures.length).toBe(4)
    expect(narrow.lines.every((l) => l.measures.length >= 1 && l.measures.length <= 2)).toBe(true)
    expect(narrow.lines.length).toBeGreaterThan(wide.lines.length)
    // Lines stack without overlapping.
    for (let i = 1; i < narrow.lines.length; i++) {
      const a = narrow.lines[i - 1]!
      expect(narrow.lines[i]!.top).toBeGreaterThanOrEqual(a.top + a.height)
    }
  })

  it('numbers every measure at its left barline', () => {
    const L = layoutStaff(M, 1232, desktop)
    expect(L.numbers.map((n) => n.text)).toEqual(['1', '2', '3', '4', '5', '6', '7'])
    for (const n of L.numbers) expect(n.x).toBeGreaterThan(L.measures[n.measure]!.x)
  })
})

describe('stems and beams', () => {
  const L = layoutStaff(M, 1232, desktop)

  it('beams eighths by the beat and stems quarters alone', () => {
    // m. 1: q e e q e e → beams over (2,3) and (5,6).
    const m1 = L.measures[0]!
    const beams = L.beams.filter((b) => b.line === m1.line && b.x1 >= m1.x && b.x2 <= m1.x + m1.width)
    expect(beams.map((b) => [b.x1, b.x2])).toEqual([
      [m1.events[1]!.x, m1.events[2]!.x],
      [m1.events[4]!.x, m1.events[5]!.x],
    ])
    expect(m1.events[0]!.stem).not.toBeNull()
    expect(m1.events[0]!.flag).toBe(0)
  })

  it('circles half and whole notes: short stem and none', () => {
    const half = L.measures[2]!.events[4]!
    expect(half.value.circled).toBe(true)
    expect(half.stem!.y2 - half.stem!.y1).toBeLessThan(L.metrics.stemLen)
    const whole = L.measures[6]!.events[0]!
    expect(whole.stem).toBeNull()
    expect(whole.notes[0]!.circled).toBe(true)
  })

  it('double-beams sixteenths and stubs a lone one', () => {
    const m: TabMeasure = {
      number: 1,
      length: 48,
      events: [
        { tick: 0, duration: 24, notes: [{ string: 1, fret: 0 }] },
        { tick: 24, duration: 12, notes: [{ string: 1, fret: 0 }] },
        { tick: 36, duration: 12, notes: [{ string: 1, fret: 0 }] },
      ],
    }
    const B = layoutStaff([m], 800, desktop)
    expect(B.beams.filter((b) => b.level === 1)).toHaveLength(1)
    const second = B.beams.filter((b) => b.level === 2)
    expect(second).toHaveLength(1)
    expect(second[0]!.x1).toBe(B.measures[0]!.events[1]!.x)
    const lone: TabMeasure = { ...m, events: [m.events[1]!, { tick: 36, duration: 12, notes: [] }].slice(0, 1) }
    expect(layoutStaff([lone], 800, desktop).measures[0]!.events[0]!.flag).toBe(2)
  })

  it('dots a dotted quarter', () => {
    const m: TabMeasure = { number: 1, length: 96, events: [{ tick: 0, duration: 72, notes: [{ string: 2, fret: 0 }] }, { tick: 72, duration: 24, notes: [{ string: 2, fret: 0 }] }] }
    const D = layoutStaff([m], 800, desktop)
    expect(D.measures[0]!.events[0]!.dots).toHaveLength(1)
    expect(D.measures[0]!.events[1]!.flag).toBe(1)
  })
})

describe('form marks', () => {
  it('draws repeat signs, the final bar, and a combined :||:', () => {
    const L = layoutStaff(M, 1232, desktop)
    const kinds = L.bars.map((b) => b.kind)
    expect(kinds[0]).toBe('repeatStart')
    // m. 3 ends a repeat and m. 4 starts one: combined, mid-line.
    expect(kinds).toContain('repeatBoth')
    // m. 7 is last.
    expect(kinds[kinds.length - 1]).toBe('final')
  })

  it('brackets each ending, hooks the 1st, and continues across a line break', () => {
    const L = layoutStaff(M, 1232, desktop)
    expect(L.voltas.map((v) => v.label)).toEqual(['1.', '2.', '1.', '2.'])
    expect(L.voltas[0]!.hookRight).toBe(true)
    expect(L.voltas[1]!.hookRight).toBe(false)

    const long: TabMeasure[] = M.map((m, i) => ({ ...m, endings: i === 2 || i === 3 ? [1] : undefined, repeatEnd: i === 3, repeatStart: false }))
    // Narrow enough that m. 3 and m. 4 fall on different lines.
    const N = layoutStaff(long, 358, phone)
    expect(N.measures[2]!.line).not.toBe(N.measures[3]!.line)
    const segs = N.voltas
    expect(segs).toHaveLength(2)
    expect(segs[0]).toMatchObject({ label: '1.', hookLeft: true, hookRight: false })
    expect(segs[1]!.label).toBeUndefined()
    expect(segs[1]).toMatchObject({ hookLeft: false, hookRight: true })
  })

  it('marks parts, preferring the parts prop', () => {
    expect(layoutStaff(M, 1232, desktop).parts.map((p) => [p.measure, p.text])).toEqual([[3, 'B']])
    const P = layoutStaff(M, 1232, desktop, { parts: [{ start: 0, label: 'A' }, { start: 3, label: 'B' }] })
    expect(P.parts.map((p) => [p.measure, p.text])).toEqual([[0, 'A'], [3, 'B']])
  })

  it('flags measures', () => {
    const F = layoutStaff(M, 1232, desktop, { flags: new Map([[2, "couldn't read the rhythm"]]) })
    expect(F.flags).toHaveLength(1)
    expect(F.flags[0]!.measure).toBe(2)
  })
})

describe('articulations', () => {
  it('arcs a hammer and a pull from the previous note on the string', () => {
    const L = layoutStaff(M, 1232, desktop)
    const h = L.arcs.find((a) => a.kind === 'hammer')!
    const m2 = L.measures[1]!
    expect(h).toMatchObject({ label: 'h', string: 3 })
    expect(h.x1).toBeCloseTo(m2.events[0]!.x + 1)
    expect(h.x2).toBeCloseTo(m2.events[1]!.x - 1)
    expect(L.arcs.find((a) => a.kind === 'pull')!.label).toBe('p')
    const s = L.arcs.find((a) => a.kind === 'slide')!
    expect(s.rising).toBe(true)
  })

  it('finds the previous note in an earlier measure and splits the arc across lines', () => {
    const ms: TabMeasure[] = [
      { number: 1, length: 192, events: [{ tick: 0, duration: 192, notes: [{ string: 2, fret: 0 }] }] },
      { number: 2, length: 192, events: [{ tick: 0, duration: 192, notes: [{ string: 2, fret: 2, technique: 'hammer' }] }] },
    ]
    expect(previousOnString(ms, 1, 0, 2)).toMatchObject({ measure: 0, event: 0 })
    const one = layoutStaff(ms, 1232, desktop)
    expect(one.arcs).toHaveLength(1)
    const split = layoutStaff(ms, 240, phone)
    expect(split.measures[0]!.line).not.toBe(split.measures[1]!.line)
    expect(split.arcs).toHaveLength(2)
    expect(split.arcs[0]).toMatchObject({ openEnd: true, line: 0 })
    expect(split.arcs[1]).toMatchObject({ openStart: true, line: 1, label: 'h' })
  })

  it('brackets a brush across the brushed strings', () => {
    const L = layoutStaff(M, 1232, desktop)
    const ev = L.measures[1]!.events[4]!
    const line = L.lines[ev.line]!
    expect(ev.brush).not.toBeNull()
    expect(ev.brush!.y1).toBeLessThan(line.stringY[0])
    expect(ev.brush!.y2).toBeGreaterThan(line.stringY[2])
    expect(ev.brush!.x).toBeLessThan(ev.notes[0]!.knock.x)
  })

  it('writes ties in parentheses', () => {
    const ms: TabMeasure[] = [
      { number: 1, length: 96, events: [{ tick: 0, duration: 48, notes: [{ string: 1, fret: 2 }] }, { tick: 48, duration: 48, notes: [{ string: 1, fret: 2, tie: true }] }] },
    ]
    const L = layoutStaff(ms, 800, desktop)
    expect(L.measures[0]!.events[1]!.notes[0]!.text).toBe('(2)')
    expect(L.arcs[0]!.kind).toBe('tie')
  })
})

describe('positions and hits', () => {
  const L = layoutStaff(M, 1232, desktop)

  it('maps ticks to x between onsets', () => {
    const m1 = L.measures[0]!
    expect(xAt(L, 0, 0)).toBe(m1.events[0]!.x)
    expect(xAt(L, 0, 24)).toBeCloseTo((m1.events[0]!.x + m1.events[1]!.x) / 2)
    expect(xAt(L, 0, 192)).toBeLessThan(m1.x + m1.width)
    expect(eventAt(M[0]!, 60)).toBe(1)
    expect(eventAt(M[0]!, 0)).toBe(0)
  })

  it('hits a note, else the measure', () => {
    const ev = eventBox(L, { measure: 1, event: 3 })!
    const line = L.lines[ev.line]!
    expect(hitTest(L, ev.x + 2, line.stringY[4])).toEqual({ measure: 1, event: 3 })
    expect(hitTest(L, L.measures[1]!.x + 4, line.labelBaseline)).toEqual({ measure: 1, event: null })
    expect(hitTest(L, 5, -500)).toBeNull()
  })

  it('steps the cursor across measures', () => {
    expect(stepCursor(M, { measure: 0, event: 5 }, 'next')).toEqual({ measure: 1, event: 0 })
    expect(stepCursor(M, { measure: 1, event: 0 }, 'prev')).toEqual({ measure: 0, event: 5 })
    expect(stepCursor(M, { measure: 1, event: 3 }, 'nextMeasure')).toEqual({ measure: 2, event: 0 })
    expect(stepCursor(M, { measure: 1, event: 3 }, 'prevMeasure')).toEqual({ measure: 1, event: 0 })
    expect(stepCursor(M, { measure: 1, event: 0 }, 'prevMeasure')).toEqual({ measure: 0, event: 0 })
    expect(stepCursor(M, null, 'last')).toEqual({ measure: 6, event: 0 })
  })
})

describe('words', () => {
  const ctx = { setup: SAMPLE_TAB.setup, tonality: { tonic: 'G' as const, mode: 'major' as const } }

  it('spells accidentals in words', () => {
    expect(spokenNote('C#')).toBe('C sharp')
    expect(spokenNote('Bb')).toBe('B flat')
  })

  it('announces the cursor in degrees, or names first', () => {
    expect(eventWords(M, { measure: 0, event: 0 }, ctx)).toBe('Measure 1, beat 1: string 3, open, 1, G')
    expect(eventWords(M, { measure: 0, event: 0 }, { ...ctx, labels: 'note' })).toBe('Measure 1, beat 1: string 3, open, G, 1')
    expect(eventWords(M, { measure: 1, event: 1 }, ctx)).toBe('Measure 2, beat 1 and: string 3, fret 2, 2, A, hammer-on from open')
    expect(eventWords(M, { measure: 1, event: 4 }, ctx)).toMatch(/^Measure 2, beat 3: brush: string 1, open/)
  })

  it('writes a measure as a sentence', () => {
    const s = measureWords(M, 3, ctx)
    expect(s).toMatch(/^Measure 4, B part, 2nd ending, repeat starts\. Beat 1: string 1, open, 5, D\./)
    expect(s).toContain('slide from fret 2')
    expect(s).toContain('half note')
    expect(measureWords(M, 2, ctx)).toMatch(/Repeat ends\.$/)
  })

  it('counts beats in the bar’s own beat, as describeEvent does', () => {
    // 6/8: eighth-note beats of 24 ticks. Tick 24 is beat 2, tick 36 is "beat 2 and".
    const m68: TabMeasure = {
      number: 1,
      length: 144,
      events: [
        { tick: 0, duration: 24, notes: [{ string: 3, fret: 0 }] },
        { tick: 24, duration: 12, notes: [{ string: 2, fret: 0 }] },
        { tick: 36, duration: 12, notes: [{ string: 1, fret: 0 }] },
      ],
    }
    const c = { ...ctx, timeSignature: { beats: 6, unit: 8 } }
    expect(eventWords([m68], { measure: 0, event: 1 }, c)).toMatch(/^Measure 1, beat 2: /)
    expect(eventWords([m68], { measure: 0, event: 2 }, c)).toMatch(/^Measure 1, beat 2 and: /)
    expect(measureWords([m68], 0, c)).toMatch(/Beat 1: [^.]*\. Beat 2: [^;]*; and: /)
    // 2/2: half-note beats; tick 96 is beat 2.
    expect(eventWords(M, { measure: 1, event: 4 }, { ...ctx, timeSignature: { beats: 2, unit: 2 } })).toMatch(/^Measure 2, beat 2: brush/)
    expect(beatWords(36, 24)).toBe('beat 2 and')
    expect(beatWords(12)).toBe('beat 1 e')
  })
})

// The real Greasy Coat transcription is local only (never committed); skip without it.
const GREASY = new URL('../../../fixtures/local/greasycoat.expected.json', import.meta.url)
describe.skipIf(!existsSync(GREASY))('Greasy Coat (local fixture)', () => {
  const tab = existsSync(GREASY) ? (JSON.parse(readFileSync(GREASY, 'utf8')) as Tab) : null

  it('lays out 4 bars a line at 1232 px, like the page', () => {
    const L = layoutStaff(tab!.measures, 1232, desktop)
    expect(L.lines.map((l) => l.measures.length)).toEqual([4, 4, 4, 4, 2])
    expect(L.voltas.map((v) => v.label)).toEqual(['1.', '2.', '1.', '2.'])
    expect(L.arcs.filter((a) => a.label === 'p')).toHaveLength(7)
    expect(L.arcs.filter((a) => a.label === 'h')).toHaveLength(9)
  })

  it('fits 1–3 bars a line on phones', () => {
    const P = layoutStaff(tab!.measures, 358, phone)
    expect(Math.max(...P.lines.map((l) => l.measures.length))).toBeLessThanOrEqual(2)
    const landscape = layoutStaff(tab!.measures, 800, staffMetrics(800))
    expect(landscape.lines[0]!.measures.length).toBe(3)
  })
})
