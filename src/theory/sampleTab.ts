import type { Tab, TabEvent, TabNote } from '../domain/types.ts'

// An original 7-bar exercise tune (written for Banjer, free to use) that covers what the tab
// pipeline must handle without a real PDF: bum-ditty rhythm, the 5th-string thumb, a hammer,
// a pull, a slide, brushes, half and whole notes, AABB repeats with 1st/2nd endings, and a
// 2nd ending that is also where the B part's repeat begins (as in many TablEdit tabs).
//
// Play order: 1 2 3 · 1 2 4 · 5 6 · 4 5 7 (measure numbers).

const n = (string: TabNote['string'], fret: number, technique?: TabNote['technique']): TabNote =>
  technique ? { string, fret, technique } : { string, fret }
const ev = (tick: number, duration: number, notes: TabNote[], brush?: boolean): TabEvent =>
  brush ? { tick, duration, notes, brush } : { tick, duration, notes }

const BAR = 192

export const SAMPLE_TAB: Tab = {
  title: 'Practice Breakdown',
  subtitle: 'G - gDGBD',
  author: 'Banjer',
  setup: { tuning: 'open-g', capo: 0, fifthRaise: 0 },
  tuningText: 'gDGBD',
  key: { tonic: 'G', mode: 'major', text: 'G' },
  timeSignature: { beats: 4, unit: 4 },
  measures: [
    {
      number: 1,
      length: BAR,
      repeatStart: true,
      events: [ev(0, 48, [n(3, 0)]), ev(48, 24, [n(2, 0)]), ev(72, 24, [n(5, 0)]), ev(96, 48, [n(1, 0)]), ev(144, 24, [n(3, 0)]), ev(168, 24, [n(5, 0)])],
    },
    {
      number: 2,
      length: BAR,
      events: [
        ev(0, 24, [n(3, 0)]),
        ev(24, 24, [n(3, 2, 'hammer')]),
        ev(48, 24, [n(2, 0)]),
        ev(72, 24, [n(5, 0)]),
        ev(96, 48, [n(1, 0), n(2, 0), n(3, 0)], true),
        ev(144, 24, [n(4, 0)]),
        ev(168, 24, [n(5, 0)]),
      ],
    },
    {
      number: 3,
      length: BAR,
      endings: [1],
      repeatEnd: true,
      events: [ev(0, 24, [n(3, 2)]), ev(24, 24, [n(3, 0, 'pull')]), ev(48, 24, [n(4, 0)]), ev(72, 24, [n(5, 0)]), ev(96, 96, [n(3, 0)])],
    },
    {
      number: 4,
      length: BAR,
      endings: [2],
      repeatStart: true,
      label: 'B',
      events: [ev(0, 48, [n(1, 0)]), ev(48, 24, [n(1, 2)]), ev(72, 24, [n(1, 4, 'slide')]), ev(96, 96, [n(2, 0)])],
    },
    {
      number: 5,
      length: BAR,
      events: [ev(0, 48, [n(1, 4)]), ev(48, 24, [n(2, 3)]), ev(72, 24, [n(5, 0)]), ev(96, 48, [n(1, 2)]), ev(144, 24, [n(2, 0)]), ev(168, 24, [n(5, 0)])],
    },
    {
      number: 6,
      length: BAR,
      endings: [1],
      repeatEnd: true,
      events: [ev(0, 48, [n(3, 0)]), ev(48, 48, [n(4, 0)]), ev(96, 96, [n(1, 0), n(2, 0), n(3, 0)], true)],
    },
    {
      number: 7,
      length: BAR,
      endings: [2],
      events: [ev(0, 192, [n(3, 0)])],
    },
  ],
  warnings: [],
}

/** SAMPLE_TAB's play order, as measure numbers. */
export const SAMPLE_TAB_ORDER: readonly number[] = [1, 2, 3, 1, 2, 4, 5, 6, 4, 5, 7]
