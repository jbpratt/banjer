import { describe, expect, it } from 'vitest'
import { SAMPLE_TAB } from './sampleTab.ts'
import { applyEdits, barTicks } from './tab.ts'

describe('applyEdits', () => {
  it('leaves the tab alone with no edits, and never mutates it', () => {
    const before = JSON.stringify(SAMPLE_TAB)
    expect(applyEdits(SAMPLE_TAB, {})).toEqual(SAMPLE_TAB)
    applyEdits(SAMPLE_TAB, { title: 'X', form: { 3: { repeatStart: false } }, timeSignature: { beats: 2, unit: 4 } })
    expect(JSON.stringify(SAMPLE_TAB)).toBe(before)
  })

  it('replaces header facts and form marks', () => {
    const t = applyEdits(SAMPLE_TAB, { title: 'Breakdown', tempo: 120, setup: { tuning: 'open-g', capo: 2 }, form: { 3: { endings: [2] } } })
    expect(t).toMatchObject({ title: 'Breakdown', tempo: 120, setup: { capo: 2 } })
    expect(t.measures[3]).not.toHaveProperty('repeatStart')
    expect(t.measures[3]!.endings).toEqual([2])
  })

  it('resizes full bars for a new time signature', () => {
    expect(barTicks({ beats: 6, unit: 8 })).toBe(144)
    const t = applyEdits(SAMPLE_TAB, { timeSignature: { beats: 2, unit: 4 } })
    expect(t.measures.every((m) => m.length === 96)).toBe(true)
  })
})
