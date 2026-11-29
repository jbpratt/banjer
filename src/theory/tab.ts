// Pure helpers over a Tab for the Tabs view: the learner's fixes. More helpers (key inference,
// transpose readout, form warnings, event descriptions) land here from the player lane.
import type { ModeId, NoteName, Setup, Tab, TabMeasure } from '../domain/types.ts'
import { TICKS_PER_QUARTER } from './timeline.ts'

/** Repeat and volta marks on one measure, as the learner set them. */
export interface FormMarks {
  repeatStart?: boolean
  repeatEnd?: boolean
  repeatTimes?: number
  endings?: number[]
}

/** The learner's fixes to what the reader produced. Stored beside the untouched reader output. */
export interface TabEdits {
  title?: string
  setup?: Setup
  timeSignature?: { beats: number; unit: number }
  /** Full speed, quarter-note bpm. */
  tempo?: number
  key?: { tonic: NoteName; mode: ModeId }
  /** Form marks by measure index, replacing what was read. */
  form?: Record<number, FormMarks>
  /** Warning ids marked "looks right". */
  checked?: string[]
}

/** Ticks in a full bar of this time signature. */
export function barTicks(ts: { beats: number; unit: number }): number {
  return Math.round((ts.beats * 4 * TICKS_PER_QUARTER) / ts.unit)
}

/**
 * The tab with the learner's fixes applied. Pure; the reader's output is never changed. A new
 * time signature resizes full bars (a pickup keeps its length).
 */
export function applyEdits(tab: Tab, edits: TabEdits): Tab {
  const oldBar = barTicks(tab.timeSignature)
  const ts = edits.timeSignature ?? tab.timeSignature
  const newBar = barTicks(ts)
  const measures = tab.measures.map((m, i): TabMeasure => {
    let out: TabMeasure = m
    if (newBar !== oldBar && m.length === oldBar) out = { ...out, length: newBar }
    const form = edits.form?.[i]
    if (form) {
      const { repeatStart: _a, repeatEnd: _b, repeatTimes: _c, endings: _d, ...rest } = out
      void [_a, _b, _c, _d]
      out = { ...rest, ...form }
    }
    return out
  })
  return {
    ...tab,
    title: edits.title ?? tab.title,
    setup: edits.setup ?? tab.setup,
    timeSignature: ts,
    ...(edits.tempo !== undefined ? { tempo: edits.tempo } : {}),
    ...(edits.key ? { key: { ...tab.key, tonic: edits.key.tonic, mode: edits.key.mode } } : {}),
    measures,
  }
}
