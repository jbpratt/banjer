import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { Setup, Tab, TabEvent, TabMeasure, TabNote } from '../domain/types.ts'
import { soundingMidi } from './neck.ts'
import { SAMPLE_TAB, SAMPLE_TAB_ORDER } from './sampleTab.ts'
import {
  buildTimeline,
  countInClicks,
  DEFAULT_TAB_BPM,
  locate,
  rangeForMeasures,
  secondsPerTick,
  soundingAt,
  type TabTimeline,
} from './timeline.ts'

const BAR = 192
const note = (string: TabNote['string'], fret: number, more: Partial<TabNote> = {}): TabNote => ({ string, fret, ...more })
const ev = (tick: number, duration: number, notes: TabNote[], brush = false): TabEvent => ({ tick, duration, notes, ...(brush ? { brush } : {}) })
/** A measure with one quarter on string 3 per beat, unless events are given. */
const bar = (number: number, marks: Partial<TabMeasure> = {}): TabMeasure => ({
  number,
  length: BAR,
  events: [0, 48, 96, 144].map((t) => ev(t, 48, [note(3, 0)])),
  ...marks,
})
const tab = (measures: TabMeasure[], more: Partial<Tab> = {}): Tab => ({
  title: 't',
  setup: { tuning: 'open-g', capo: 0 },
  timeSignature: { beats: 4, unit: 4 },
  measures,
  warnings: [],
  ...more,
})
const order = (tl: TabTimeline) => tl.played.map((p) => p.number)
const passes = (tl: TabTimeline) => tl.played.map((p) => p.pass)

describe('buildTimeline: play order', () => {
  it('plays a linear tab in order, with a pickup adding up', () => {
    const tl = buildTimeline(tab([{ number: 1, length: 48, events: [ev(0, 48, [note(1, 0)])] }, bar(2), bar(3)]))
    expect(order(tl)).toEqual([1, 2, 3])
    expect(tl.played.map((p) => p.start)).toEqual([0, 48, 240])
    expect(tl.range).toEqual({ start: 0, end: 432 })
    expect(tl.events.map((e) => e.tick).slice(0, 3)).toEqual([0, 48, 96])
    expect(tl.events.every((e, i, a) => i === 0 || e.tick >= a[i - 1]!.tick)).toBe(true)
    expect(tl.tempo).toBe(DEFAULT_TAB_BPM)
    expect(tl.parts).toEqual([{ label: 'A', range: { start: 0, end: 432 } }])
    expect(tl.warnings).toEqual([])
  })

  it('repeats from the top without a repeatStart, as many times as asked', () => {
    expect(order(buildTimeline(tab([bar(1), bar(2, { repeatEnd: true }), bar(3)])))).toEqual([1, 2, 1, 2, 3])
    const three = buildTimeline(tab([bar(1), bar(2, { repeatEnd: true, repeatTimes: 3 }), bar(3)]))
    expect(order(three)).toEqual([1, 2, 1, 2, 1, 2, 3])
    expect(passes(three)).toEqual([1, 1, 2, 2, 3, 3, 1])
  })

  it('repeats only the marked section', () => {
    const tl = buildTimeline(tab([bar(1), bar(2, { repeatStart: true }), bar(3, { repeatEnd: true }), bar(4)]))
    expect(order(tl)).toEqual([1, 2, 3, 2, 3, 4])
    expect(passes(tl)).toEqual([1, 1, 1, 2, 2, 1])
  })

  it('plays voltas on their passes', () => {
    const tl = buildTimeline(tab([bar(1), bar(2), bar(3, { endings: [1], repeatEnd: true }), bar(4, { endings: [2] }), bar(5)]))
    expect(order(tl)).toEqual([1, 2, 3, 1, 2, 4, 5])
    expect(passes(tl)).toEqual([1, 1, 1, 2, 2, 2, 1])
    const both = buildTimeline(tab([bar(1), bar(2, { endings: [1, 2], repeatEnd: true, repeatTimes: 3 }), bar(3, { endings: [3] }), bar(4)]))
    expect(order(both)).toEqual([1, 2, 1, 2, 1, 3, 4])
  })

  it('carries on past a final ending with no repeat sign, and the pass resets after it', () => {
    const tl = buildTimeline(tab([bar(1, { repeatStart: true }), bar(2, { endings: [1], repeatEnd: true }), bar(3, { endings: [2] }), bar(4), bar(5, { repeatEnd: true })]))
    // m. 5's repeat has no start: it goes back to just after the A part's endings.
    expect(order(tl)).toEqual([1, 2, 1, 3, 4, 5, 4, 5])
    expect(passes(tl)).toEqual([1, 1, 2, 2, 1, 1, 2, 2])
  })

  it('gives an ending on a repeatStart measure to the repeat before it', () => {
    expect(order(buildTimeline(SAMPLE_TAB))).toEqual(SAMPLE_TAB_ORDER)
    const tl = buildTimeline(SAMPLE_TAB)
    expect(passes(tl)).toEqual([1, 1, 1, 2, 2, 1, 1, 1, 2, 2, 2])
    expect(tl.parts.map((p) => p.label)).toEqual(['A', 'B'])
    expect(tl.parts[0]!.range).toEqual({ start: 0, end: 5 * BAR })
    expect(tl.parts[1]!.range).toEqual({ start: 5 * BAR, end: 11 * BAR })
    expect(tl.warnings).toEqual([])
  })

  it('caps malformed repeats with a warning', () => {
    const tl = buildTimeline(tab([bar(1), bar(2, { repeatEnd: true, repeatTimes: 1000 })]))
    expect(tl.played).toHaveLength(8)
    expect(tl.warnings).toEqual([expect.stringMatching(/repeats don't resolve/)])
  })

  it('warns about an ending that never plays', () => {
    const tl = buildTimeline(tab([bar(1), bar(2, { endings: [1], repeatEnd: true }), bar(3, { endings: [3] })]))
    expect(order(tl)).toEqual([1, 2, 1])
    expect(tl.warnings).toEqual([expect.stringMatching(/Measure 3's ending/)])
  })
})

describe('buildTimeline: notes', () => {
  it('merges ties into the note before, across a bar line and across the repeat jump', () => {
    const tl = buildTimeline(
      tab([
        { number: 1, length: BAR, events: [ev(0, 96, [note(2, 0, { tie: true })]), ev(96, 96, [note(1, 2)])] },
        { number: 2, length: BAR, repeatEnd: true, events: [ev(0, 96, [note(1, 2, { tie: true })]), ev(96, 96, [note(2, 0)])] },
      ]),
    )
    // Pass 1's first tie has nothing before it: a plain note, and a warning.
    expect(tl.warnings).toEqual([expect.stringMatching(/follows nothing/)])
    const onsets = tl.events.map((e) => e.notes.map((n) => [e.tick, n.string, n.duration]))
    expect(onsets).toEqual([
      [[0, 2, 96]],
      [[96, 1, 192]], // tied over the bar line
      [], // the tie itself: no onset
      [[288, 2, 192]], // tied across the jump back into pass 2's first beat
      [],
      [[480, 1, 192]],
      [],
      [[672, 2, 96]],
    ])
  })

  it('plays a tie to another fret as a hammer or pull, with a warning', () => {
    const tl = buildTimeline(tab([{ number: 1, length: BAR, events: [ev(0, 48, [note(1, 0)]), ev(48, 48, [note(1, 2, { tie: true })]), ev(96, 48, [note(1, 0, { tie: true })])] }]))
    expect(tl.events.map((e) => e.notes[0]!.technique)).toEqual([undefined, 'hammer', 'pull'])
    expect(tl.warnings).toHaveLength(2)
  })

  it('takes a technique’s source from the string’s previous note in play order', () => {
    const tl = buildTimeline(SAMPLE_TAB)
    const hammer = tl.events.find((e) => e.notes[0]?.technique === 'hammer')!.notes[0]!
    expect(hammer).toMatchObject({ string: 3, fret: 2, midi: 57, from: 55 })
    const slides = tl.events.filter((e) => e.notes[0]?.technique === 'slide').map((e) => e.notes[0]!)
    expect(slides.map((n) => [n.midi, n.from])).toEqual([
      [66, 64],
      [66, 64],
    ])
    // A hammer at the very top of a repeat comes from pass 1's last note on the string.
    const t2 = buildTimeline(
      tab([
        { number: 1, length: BAR, repeatEnd: true, events: [ev(0, 96, [note(1, 2, { technique: 'hammer' })]), ev(96, 96, [note(1, 5)])] },
      ]),
    )
    expect(t2.events.filter((e) => e.notes.length).map((e) => e.notes[0]!.from)).toEqual([undefined, undefined, 67, undefined])
  })

  it('applies the setup to every pitch', () => {
    const at = (setup: Setup, string: TabNote['string'], fret: number) =>
      buildTimeline(tab([{ number: 1, length: BAR, events: [ev(0, 48, [note(string, fret)])] }], { setup })).events[0]!.notes[0]!.midi
    const cases: [Setup, TabNote['string'], number][] = [
      [{ tuning: 'sawmill', capo: 2 }, 3, 3],
      [{ tuning: 'sawmill', capo: 2 }, 5, 0],
      [{ tuning: 'double-c', capo: 0 }, 4, 2],
      [{ tuning: 'open-g', capo: 0 }, 5, 7],
      [{ tuning: 'open-g', capo: 2, fifthRaise: 2 }, 5, 0],
      [{ tuning: 'open-g', capo: 0, fifthTune: -2 }, 5, 0],
    ]
    for (const [setup, string, fret] of cases) expect(at(setup, string, fret)).toBe(soundingMidi(setup, { string, fret }))
    // By hand: sawmill capo 2 string 3 fret 3 is C4; its spiked 5th is A4.
    expect(at({ tuning: 'sawmill', capo: 2 }, 3, 3)).toBe(60)
    expect(at({ tuning: 'sawmill', capo: 2 }, 5, 0)).toBe(69)
  })

  it('orders a brush 4 → 1, then the 5th, and only in brushes', () => {
    const tl = buildTimeline(tab([{ number: 1, length: BAR, events: [ev(0, 96, [note(1, 0), note(5, 0), note(3, 0), note(2, 0)], true), ev(96, 96, [note(1, 0), note(5, 0)])] }]))
    expect(tl.events[0]!.notes.map((n) => [n.string, n.brushOrder])).toEqual([
      [1, 2],
      [5, 3],
      [3, 0],
      [2, 1],
    ])
    expect(tl.events[0]!.brush).toBe(true)
    expect(tl.events[1]!.notes.every((n) => n.brushOrder === undefined)).toBe(true)
  })

  it('marks muted notes and lists distinct pitches', () => {
    const tl = buildTimeline(tab([{ number: 1, length: BAR, events: [ev(0, 48, [note(1, 0, { muted: true })]), ev(48, 48, [note(1, 0)])] }]))
    expect(tl.events[0]!.notes[0]!.muted).toBe(true)
    expect(tl.events[1]!.notes[0]!.muted).toBeUndefined()
    expect(buildTimeline(SAMPLE_TAB).pitches).toEqual([50, 55, 57, 59, 62, 64, 66, 67])
  })
})

describe('buildTimeline: beat grid', () => {
  const clicks = (tl: TabTimeline) => tl.clicks.map((c) => [c.tick, c.beat, c.sub])

  it('aligns a pickup’s beats to its bar line', () => {
    const tl = buildTimeline(tab([{ number: 1, length: 48, events: [] }, { number: 2, length: 96, events: [] }], { timeSignature: { beats: 2, unit: 4 } }))
    expect(clicks(tl)).toEqual([
      [0, 1, 0],
      [24, 1, 1],
      [48, 0, 0],
      [72, 0, 1],
      [96, 1, 0],
      [120, 1, 1],
    ])
  })

  it('beats 6/8 in dotted quarters with three eighths each', () => {
    const tl = buildTimeline(tab([{ number: 1, length: 144, events: [] }], { timeSignature: { beats: 6, unit: 8 } }))
    expect(tl.beatTicks).toBe(72)
    expect(clicks(tl)).toEqual([
      [0, 0, 0],
      [24, 0, 1],
      [48, 0, 2],
      [72, 1, 0],
      [96, 1, 1],
      [120, 1, 2],
    ])
  })

  it('gives a crooked bar its own beats from its start', () => {
    const tl = buildTimeline(
      tab([{ number: 1, length: 96, events: [] }, { number: 2, length: 144, events: [] }, { number: 3, length: 96, events: [] }], { timeSignature: { beats: 2, unit: 4 } }),
    )
    const beats = tl.clicks.filter((c) => c.sub === 0).map((c) => [c.tick, c.beat])
    expect(beats).toEqual([
      [0, 0],
      [48, 1],
      [96, 0],
      [144, 1],
      [192, 2],
      [240, 0],
      [288, 1],
    ])
  })
})

describe('timeline queries', () => {
  const tl = buildTimeline(SAMPLE_TAB)

  it('locates the measure and event at a tick', () => {
    expect(locate(tl, 0)).toEqual({ played: 0, event: 0 })
    expect(locate(tl, 60)).toEqual({ played: 0, event: 1 })
    expect(locate(tl, BAR)).toEqual({ played: 1, event: tl.played[1]!.firstEvent })
    expect(locate(tl, tl.range.end)).toEqual({ played: 10, event: tl.events.length - 1 })
    expect(locate(tl, -50)).toEqual({ played: 0, event: null })
    const rest = buildTimeline(tab([{ number: 1, length: BAR, events: [ev(96, 96, [note(1, 0)])] }]))
    expect(locate(rest, 40)).toEqual({ played: 0, event: null })
    expect(locate(rest, 100)).toEqual({ played: 0, event: 0 })
  })

  it('reports what sounds as written: the drone through its value, a tie keeps a note lit', () => {
    const t = buildTimeline(
      tab([{ number: 1, length: BAR, events: [ev(0, 192, [note(5, 0)]), ev(0, 48, [note(1, 0)]), ev(48, 48, [note(1, 2)]), ev(96, 48, [note(1, 2, { tie: true })])] }]),
    )
    expect(soundingAt(t, 10).map((n) => n.string)).toEqual([1, 5])
    expect(soundingAt(t, 120).map((n) => [n.string, n.fret])).toEqual([
      [1, 2],
      [5, 0],
    ])
    expect(soundingAt(t, 150).map((n) => n.string)).toEqual([5])
    expect(soundingAt(t, 192)).toEqual([])
  })

  it('finds a measure range on each pass', () => {
    expect(rangeForMeasures(tl, 1, 2)).toEqual({ start: 0, end: 2 * BAR })
    expect(rangeForMeasures(tl, 1, 2, 1)).toEqual({ start: 3 * BAR, end: 5 * BAR })
    expect(rangeForMeasures(tl, 4, 5, 1)).toEqual({ start: 8 * BAR, end: 10 * BAR })
    expect(rangeForMeasures(tl, 1, 2, 2)).toBeNull()
    expect(rangeForMeasures(tl, 1, 3, 1)).toBeNull() // pass 2 skips m. 3
    expect(rangeForMeasures(tl, 9, 10)).toBeNull()
    expect(rangeForMeasures(tl, 3, 1)).toBeNull()
  })

  it('loops measures that are never a straight run in play order', () => {
    // Play order 1 2 3 1 2 4 5 6 4 5 7.
    expect(rangeForMeasures(tl, 3, 4)).toEqual({ start: 2 * BAR, end: 6 * BAR }) // 3, 1, 2, 4
    expect(rangeForMeasures(tl, 6, 7)).toEqual({ start: 7 * BAR, end: 11 * BAR }) // 6, 4, 5, 7
    expect(rangeForMeasures(tl, 1, 7)).toEqual({ start: 0, end: 11 * BAR }) // every bar: the whole tune
    expect(rangeForMeasures(tl, 2, 7)).toEqual({ start: BAR, end: 11 * BAR })
    expect(rangeForMeasures(tl, 7, 9)).toBeNull()
  })

  it('folds a pickup into the first part', () => {
    const pickup: TabMeasure = { number: 0, length: 48, events: [{ tick: 0, duration: 48, notes: [{ string: 1, fret: 0 }] }] }
    const t = buildTimeline({ ...SAMPLE_TAB, measures: [pickup, ...SAMPLE_TAB.measures] })
    expect(order(t)).toEqual([0, ...SAMPLE_TAB_ORDER])
    expect(t.parts).toEqual([
      { label: 'A', range: { start: 0, end: 48 + 5 * BAR } },
      { label: 'B', range: { start: 48 + 5 * BAR, end: 48 + 11 * BAR } },
    ])
  })

  it('counts in a bar before a downbeat, and up to a pickup', () => {
    expect(countInClicks(tl, 0, 1).map((c) => [c.tick, c.beat])).toEqual([
      [-192, 0],
      [-144, 1],
      [-96, 2],
      [-48, 3],
    ])
    expect(countInClicks(tl, 0, 0)).toEqual([])
    expect(countInClicks(tl, 0, 2)).toHaveLength(8)
    const pickup = buildTimeline(tab([{ number: 1, length: 48, events: [] }, { number: 2, length: 96, events: [] }], { timeSignature: { beats: 2, unit: 4 } }))
    // "1 2 | 1", then the tune's beat 2.
    expect(countInClicks(pickup, 0, 1).map((c) => [c.tick, c.beat])).toEqual([
      [-144, 0],
      [-96, 1],
      [-48, 0],
    ])
    // From mid-measure: a bar, then the beats from the bar line up to the start.
    expect(countInClicks(tl, BAR + 96, 1).map((c) => c.tick)).toEqual([0, 48, 96, 144, 192, 240])
  })

  it('times ticks at a quarter-note bpm', () => {
    expect(secondsPerTick(60) * 48).toBeCloseTo(1, 12)
  })
})

// The real test tab, local only (never committed). Skips cleanly when it isn't there.
const GREASY = new URL('../../fixtures/local/greasycoat.expected.json', import.meta.url)

describe.skipIf(!existsSync(GREASY))('Greasy Coat (local fixture)', () => {
  // Read lazily: Vitest still runs a skipped describe's body to collect its tests.
  const raw = existsSync(GREASY) ? (JSON.parse(readFileSync(GREASY, 'utf8')) as Tab & { warnings: unknown[] }) : null
  const tl = raw ? buildTimeline({ ...raw, warnings: [] }) : (undefined as never)
  const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i)

  it('plays 1–8, 1–7, 9–17, 9–16, 18', () => {
    expect(order(tl)).toEqual([...range(1, 8), ...range(1, 7), ...range(9, 17), ...range(9, 16), 18])
    expect(tl.played).toHaveLength(33)
    expect(tl.range.end).toBe(33 * BAR)
    expect(tl.parts.map((p) => [p.label, p.range.start / BAR, p.range.end / BAR])).toEqual([
      ['A', 0, 15],
      ['B', 15, 33],
    ])
    expect(tl.warnings).toEqual([])
  })

  it('sounds in the sawmill capo-2 setup', () => {
    const [first, pull, , drone] = tl.events
    expect(first!.notes[0]).toMatchObject({ string: 3, fret: 3, midi: 60 }) // C4
    expect(pull!.notes[0]).toMatchObject({ technique: 'pull', midi: 57, from: 60 }) // A3 from C4
    expect(drone!.notes[0]).toMatchObject({ string: 5, midi: 69 }) // the spiked 5th: A4
    expect(tl.setup).toEqual({ tuning: 'sawmill', capo: 2, fifthRaise: 2 })
  })
})
