import { describe, expect, it } from 'vitest'
import { SAMPLE_TAB, SAMPLE_TAB_ORDER } from '../../../theory/sampleTab.ts'
import { buildTimeline, formWarnings, prettyNote, simplifyNote, transposeInfo } from '../../../theory/index.ts'
import { noteNames } from '../../../ui/instrument/tabLayout.ts'
import type { PlayedMeasure, TabTimeline, TimelineEvent } from '../../../theory/index.ts'
import {
  applyQuery,
  boardFrets,
  boardMarkers,
  checkWarning,
  editField,
  editForm,
  editForms,
  editSetup,
  fifthWithCapo,
  brushOf,
  clampSpeed,
  clickRevoked,
  cursorAfterStop,
  cursorAt,
  exploreHref,
  loopLabel,
  loopMeasures,
  loopRange,
  loopWords,
  openWarnings,
  parseLoop,
  partRange,
  positionText,
  positionWords,
  seekTick,
  setupLine,
  speedBpm,
  speedText,
  staffFlags,
  startCursor,
  stepSpeed,
} from './player.ts'
import { DEFAULT_TAB_PREFS } from './tabTypes.ts'

/**
 * SAMPLE_TAB in play order, by hand (the real buildTimeline is the audio lane's): 1 2 3 · 1 2 4
 * is A (m. 4 is A's 2nd ending and also B's repeat start), then 5 6 · 4 5 7 is B.
 */
function sampleTimeline(): TabTimeline {
  const passes = [1, 1, 1, 2, 2, 2, 1, 1, 2, 2, 2]
  const played: PlayedMeasure[] = []
  const events: TimelineEvent[] = []
  SAMPLE_TAB_ORDER.forEach((number, i) => {
    const measure = SAMPLE_TAB.measures.findIndex((m) => m.number === number)
    const m = SAMPLE_TAB.measures[measure]!
    const start = i * 192
    const firstEvent = events.length
    m.events.forEach((e, source) =>
      events.push({ tick: start + e.tick, duration: e.duration, played: i, source, notes: [], brush: !!e.brush }),
    )
    played.push({ measure, number, pass: passes[i]!, start, length: 192, firstEvent, endEvent: events.length })
  })
  return {
    setup: SAMPLE_TAB.setup,
    timeSignature: SAMPLE_TAB.timeSignature,
    tempo: 90,
    beatTicks: 48,
    played,
    events,
    clicks: [],
    parts: [
      { label: 'A', range: { start: 0, end: 6 * 192 } },
      { label: 'B', range: { start: 6 * 192, end: 11 * 192 } },
    ],
    range: { start: 0, end: 11 * 192 },
    pitches: [],
    warnings: [],
  }
}

describe('speed', () => {
  it('clamps, steps by 5 %, and reads as % with bpm', () => {
    expect(clampSpeed(0.1)).toBe(0.25)
    expect(clampSpeed(2)).toBe(1.5)
    expect(clampSpeed(Number.NaN)).toBe(1)
    expect(stepSpeed(0.7, 1)).toBe(0.75)
    expect(stepSpeed(0.72, -1)).toBe(0.65)
    expect(stepSpeed(0.25, -1)).toBe(0.25)
    expect(speedBpm(90, 0.7)).toBe(63)
    expect(speedBpm(90, 0.1)).toBe(20)
    expect(speedText(100, 0.7)).toBe('70% · 70 bpm')
  })
})

describe('links', () => {
  it('reads loop= as a part, the whole tune, or measures', () => {
    expect(parseLoop('b')).toEqual({ part: 'B' })
    expect(parseLoop('all')).toEqual({ part: 'all' })
    expect(parseLoop('18-9')).toEqual({ from: 9, to: 18 })
    expect(parseLoop('5')).toEqual({ from: 5, to: 5 })
    expect(parseLoop('nope')).toBeNull()
    expect(parseLoop(undefined)).toBeNull()
  })

  it('applies a query over the saved prefs', () => {
    expect(applyQuery(DEFAULT_TAB_PREFS, null)).toBe(DEFAULT_TAB_PREFS)
    expect(applyQuery(DEFAULT_TAB_PREFS, { speed: 0.6, semi: 14, loop: 'B' })).toEqual({
      ...DEFAULT_TAB_PREFS,
      speed: 0.6,
      semi: 12,
      loop: { part: 'B' },
      loopOn: true,
    })
    expect(startCursor(SAMPLE_TAB.measures, 5)).toEqual({ measure: 4, event: 0 })
    expect(startCursor(SAMPLE_TAB.measures, 99)).toEqual({ measure: 0, event: 0 })
  })
})

describe('play order', () => {
  const tl = sampleTimeline()

  it('reads the position as measure, part and pass', () => {
    expect(positionText(tl, 0)).toBe('m. 1 · A, 1st time')
    expect(positionText(tl, 5)).toBe('m. 4 · A, 2nd time')
    expect(positionText(tl, 8)).toBe('m. 4 · B, 2nd time')
    expect(positionWords(tl, 6)).toBe('measure 5, B part, 1st time')
  })

  it('maps a timeline event back to the printed cursor', () => {
    const p = tl.played[3]!
    expect(cursorAt(tl, 3, p.firstEvent + 2)).toEqual({ measure: 0, event: 2 })
    expect(cursorAt(tl, 3, null)).toEqual({ measure: 0, event: 0 })
  })

  it('rests the cursor where it was heard after a stop, and back at the top after the end', () => {
    const at = { played: 10, event: tl.played[10]!.firstEvent }
    expect(cursorAfterStop(tl, at, false, null)).toEqual({ measure: 6, event: 0 })
    expect(cursorAfterStop(tl, null, false, null)).toBeNull()
    expect(cursorAfterStop(tl, at, true, null)).toEqual({ measure: 0, event: 0 })
    expect(cursorAfterStop(tl, at, true, partRange(tl, 'B'))).toEqual({ measure: 4, event: 0 })
  })

  it('seeks to the occurrence in the current pass, else the first in the loop', () => {
    // m. 1, event 3 (tick 96): first time at 96, second time at 3 bars + 96.
    expect(seekTick(tl, { measure: 0, event: 3 }, null, null)).toBe(96)
    expect(seekTick(tl, { measure: 0, event: 3 }, 4, null)).toBe(3 * 192 + 96)
    // m. 4 in the B loop: its first occurrence inside B is the 9th played measure.
    expect(seekTick(tl, { measure: 3, event: 0 }, null, partRange(tl, 'B'))).toBe(8 * 192)
  })

  it('resolves loops to ranges and printed measures', () => {
    expect(partRange(tl, 'b')).toEqual({ start: 1152, end: 2112 })
    expect(partRange(tl, 'all')).toEqual(tl.range)
    expect(partRange(tl, 'C')).toBeNull()
    expect(loopMeasures(tl, partRange(tl, 'B'))).toEqual({ from: 3, to: 6 })
    expect(loopLabel({ part: 'B' })).toBe('B part')
    expect(loopLabel({ from: 9, to: 12 })).toBe('m. 9–12')
    expect(loopLabel(null)).toBe('Whole tune')
    expect(loopWords(tl, SAMPLE_TAB.measures, { part: 'B' })).toBe('B part, measures 4 to 7')
    expect(loopWords(tl, SAMPLE_TAB.measures, { from: 2, to: 3 })).toBe('measures 2 to 3')
  })

  it('plays every measure loop that is in the tune, and none that isn’t', () => {
    const real = buildTimeline(SAMPLE_TAB)
    expect(loopRange(real, { from: 3, to: 4 })).toEqual({ start: 2 * 192, end: 6 * 192 })
    expect(loopRange(real, { from: 6, to: 7 })).toEqual({ start: 7 * 192, end: 11 * 192 })
    expect(loopRange(real, { from: 1, to: 7 })).toEqual(real.range)
    expect(loopRange(real, { part: 'B' })).toEqual(partRange(real, 'B'))
    expect(loopRange(real, { part: 'Z' })).toEqual(real.range)
    expect(loopRange(real, null)).toEqual(real.range)
    // Not in the tune: the view turns looping off.
    expect(loopRange(real, { from: 8, to: 12 })).toBeNull()
  })
})

describe('click', () => {
  it('follows the player when the dock takes the click back, and only then', () => {
    expect(clickRevoked(true, false, true)).toBe(true) // revoked mid-tune: pref goes off
    expect(clickRevoked(true, false, false)).toBe(false) // we turned it off ourselves
    expect(clickRevoked(undefined, false, true)).toBe(false) // first state, before setClick lands
    expect(clickRevoked(false, false, true)).toBe(false)
    expect(clickRevoked(false, true, true)).toBe(false)
  })
})

describe('warnings', () => {
  it('lists reader, form and timeline warnings, minus the checked ones', () => {
    const tab = { ...SAMPLE_TAB, warnings: [{ id: 'timeSignature', text: 'No time signature printed.', field: 'timeSignature' as const }] }
    const ws = openWarnings(tab, ['A tie to nothing.'])
    expect(ws.map((w) => w.id)).toEqual(['timeSignature', 'form:ending-repeat:m4', 'timeline:A tie to nothing.'])
    expect(openWarnings(tab, [], ['timeSignature', 'form:ending-repeat:m4'])).toEqual([])
    expect([...staffFlags(tab.measures, ws)]).toEqual([[3, ws[1]!.text]])
  })
})

describe('edits from Details', () => {
  it('sets a field, and drops it when it is back to what was read', () => {
    const e = editField(SAMPLE_TAB, {}, 'title', 'Breakdown')
    expect(e).toEqual({ title: 'Breakdown' })
    expect(editField(SAMPLE_TAB, e, 'title', SAMPLE_TAB.title)).toEqual({})
    expect(editField(SAMPLE_TAB, { tempo: 120 }, 'tempo', undefined)).toEqual({})
    expect(editField(SAMPLE_TAB, {}, 'setup', { tuning: 'open-g', capo: 0 })).toEqual({})
  })

  it('keeps a spike on the capo, or leaves the 5th open', () => {
    const spiked = { tuning: 'sawmill' as const, capo: 2, fifthRaise: 2 }
    expect(editSetup(spiked, { capo: 4 })).toEqual({ tuning: 'sawmill', capo: 4, fifthRaise: 4 })
    expect(editSetup(spiked, { fifth: 'open' })).toEqual({ tuning: 'sawmill', capo: 2, fifthRaise: 0 })
    expect(editSetup({ tuning: 'sawmill', capo: 2, fifthRaise: 0 }, { capo: 3 })).toEqual({ tuning: 'sawmill', capo: 3, fifthRaise: 0 })
    expect(fifthWithCapo({ tuning: 'open-g', capo: 3 })).toBe(true)
  })

  it('replaces form marks per measure, applies a fix, and remembers "looks right"', () => {
    const e = editForm(SAMPLE_TAB, {}, 3, { endings: [2] })
    expect(e).toEqual({ form: { 3: { endings: [2] } } })
    expect(editForm(SAMPLE_TAB, e, 3, { repeatStart: true, endings: [2] })).toEqual({})
    const fix = formWarnings(SAMPLE_TAB)[0]!.fix!
    expect(editForms(SAMPLE_TAB, {}, fix.form)).toEqual({ form: { 3: { endings: [2] }, 4: { repeatStart: true } } })
    expect(checkWarning(checkWarning({}, 'a'), 'a')).toEqual({ checked: ['a'] })
  })
})

describe('header and board', () => {
  const key = { tonic: 'A' as const, mode: 'dorian' as const }
  const sawmill = { tuning: 'sawmill' as const, capo: 2, fifthRaise: 2 }

  it('writes the setup line and the Explore link', () => {
    expect(setupLine(sawmill, key)).toBe('A dorian · Sawmill gDGCD · capo 2 · 5th a')
    expect(exploreHref(sawmill, key)).toBe('#/explore/keys/A/dorian?t=sawmill&capo=2')
    expect(exploreHref({ ...sawmill, capo: 11 }, key)).toBe('#/explore/keys/A/dorian?t=sawmill')
  })

  it('labels the sounding notes by degree in the sounding key, frets unchanged', () => {
    const tab = { ...SAMPLE_TAB, setup: sawmill }
    // String 3 fret 3 in sawmill capo 2 sounds C (♭3 of A); +2 → D in B dorian, still ♭3.
    const ms = boardMarkers(tab, { active: [{ string: 3, fret: 3 }], next: [{ string: 5, fret: 0 }], dim: [{ string: 3, fret: 3 }] }, key, 0, 'degree')
    expect(ms).toEqual([
      { pos: { string: 3, fret: 3 }, role: 'melody', label: '♭3', altLabel: 'C', spoken: 'C', midi: 60, state: 'active' },
      { pos: { string: 5, fret: 0 }, role: 'thumb', label: '1', altLabel: 'A', spoken: 'A', midi: 69, state: 'next' },
    ])
    const up = boardMarkers(tab, { active: [{ string: 3, fret: 3 }], next: [], dim: [] }, { tonic: 'B', mode: 'dorian' }, 2, 'note')
    expect(up[0]).toMatchObject({ pos: { string: 3, fret: 3 }, label: 'D', altLabel: '♭3', midi: 62 })
  })

  it('spells the staff in the sounding key under a transpose, as the board does', () => {
    // A dorian at −1 sounds in A♭ dorian: flats on both, never G♯ on one and A♭ on the other.
    const tab = { ...SAMPLE_TAB, setup: sawmill }
    for (const semi of [-1, 1, 2, 5]) {
      const sound = { tonic: transposeInfo(sawmill, semi, key).key, mode: key.mode }
      const ctx = { setup: sawmill, tonality: { tonic: simplifyNote(sound.tonic), mode: sound.mode }, transpose: semi, labels: 'note' as const }
      for (const m of tab.measures)
        for (const e of m.events)
          for (const n of e.notes) {
            const [marker] = boardMarkers(tab, { active: [n], next: [], dim: [] }, sound, semi, 'note')
            expect(prettyNote(noteNames(n, ctx).name)).toBe(marker!.label)
          }
    }
  })

  it('sizes the board window and shows a brush', () => {
    expect(boardFrets(SAMPLE_TAB, SAMPLE_TAB.setup)).toEqual([0, 7])
    expect(boardFrets(SAMPLE_TAB, { ...SAMPLE_TAB.setup, capo: 4 })).toEqual([0, 10])
    expect(brushOf([{ string: 1, fret: 0 }, { string: 2, fret: 0 }], true)).toEqual({ strings: [1, 2], thumb: false })
    expect(brushOf([{ string: 1, fret: 0 }], false)).toBeUndefined()
  })
})
