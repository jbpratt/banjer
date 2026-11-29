import { describe, expect, it } from 'vitest'
import type { Tab, TabMeasure } from '../../domain/types.ts'
import { SAMPLE_TAB } from '../../theory/sampleTab.ts'
import { buildTimeline, secondsPerTick, type TabTimeline } from '../../theory/timeline.ts'
import { mulberry32 } from '../dsp.ts'
import type { PlannedTick } from '../metronome.ts'
import type { TabClick } from '../types.ts'
import { frontierTime, planWindow, playheadAt, reloop, retempo, startPlan, tickAt, type PlannedNote, type TabPlan } from './plan.ts'

const BAR = 192
const OPTS = { brushGap: 0.015, brushShare: 0.5 }
const NO_CLICK: TabClick = { on: false, subdivision: 1, accent: true }
const CLICK: TabClick = { on: true, subdivision: 1, accent: true }

/** `bars` bars of 4/4 quarter notes on string 3. */
function quarters(bars: number): TabTimeline {
  const measures: TabMeasure[] = Array.from({ length: bars }, (_, i) => ({
    number: i + 1,
    length: BAR,
    events: [0, 48, 96, 144].map((tick) => ({ tick, duration: 48, notes: [{ string: 3 as const, fret: i % 5 }] })),
  }))
  const tab: Tab = { title: 't', setup: { tuning: 'open-g', capo: 0 }, timeSignature: { beats: 4, unit: 4 }, measures, warnings: [] }
  return buildTimeline(tab)
}

/** Plan in steps the way the player's timer does. */
function run(tl: TabTimeline, plan: TabPlan, from: number, to: number, step: number | (() => number) = 0.025, horizon = 0.15) {
  const notes: PlannedNote[] = []
  const clicks: PlannedTick[] = []
  let p = plan
  let ended = false
  for (let now = from; now < to - 1e-9; now += typeof step === 'number' ? step : step()) {
    const r = planWindow(tl, p, now, now + horizon, OPTS)
    notes.push(...r.notes)
    clicks.push(...r.clicks)
    p = r.plan
    ended = r.ended
  }
  return { notes, clicks, plan: p, ended }
}

const tickOf = (tl: TabTimeline, n: PlannedNote) => tl.events[n.event]!.tick

describe('planWindow', () => {
  it('books every event once on the closed-form time, with no drift over ten minutes', () => {
    const tl = quarters(300) // 10 minutes at 120 bpm
    const spt = secondsPerTick(120)
    const plan = startPlan(tl, 0.05, 0, 120, null, NO_CLICK, 0)
    const rand = mulberry32(7)
    const { notes, ended } = run(tl, plan, 0, 601, () => 0.01 + rand() * 0.05)
    expect(ended).toBe(true)
    expect(notes).toHaveLength(tl.events.length)
    expect(new Set(notes.map((n) => n.event)).size).toBe(tl.events.length)
    const worst = Math.max(...notes.map((n) => Math.abs(n.time - (0.05 + tickOf(tl, n) * spt))))
    expect(worst).toBeLessThan(1e-9)
  })

  it('changes tempo mid-bar from the frontier, without moving booked notes', () => {
    const tl = quarters(8)
    const spt = secondsPerTick(120)
    const a = run(tl, startPlan(tl, 0, 0, 120, null, NO_CLICK, 0), 0, 1.0)
    expect(a.notes.every((n) => Math.abs(n.time - tickOf(tl, n) * spt) < 1e-12)).toBe(true)
    const ft = frontierTime(a.plan)
    const frontier = a.plan.frontier
    expect(frontier % BAR).not.toBe(0) // mid-bar
    const slow = retempo(a.plan, 60)
    expect(tickAt(slow, ft - 1e-6)).toBeCloseTo(tickAt(slow, ft + 1e-6), 3)
    const b = run(tl, slow, 1.0, 3)
    expect(b.notes.length).toBeGreaterThan(0)
    for (const n of b.notes) expect(n.time).toBeCloseTo(ft + (tickOf(tl, n) - frontier) * secondsPerTick(60), 12)
    // Nothing booked twice across the change.
    const all = [...a.notes, ...b.notes].map((n) => n.event)
    expect(new Set(all).size).toBe(all.length)
  })

  it('wraps a loop exactly: loop.start sounds at loop.end’s time', () => {
    const tl = quarters(4)
    const spt = secondsPerTick(100)
    const loop = { start: BAR, end: 2 * BAR }
    const { notes } = run(tl, startPlan(tl, 1, BAR, 100, loop, NO_CLICK, 0), 0.95, 1 + 3 * BAR * spt)
    const tops = notes.filter((n) => tickOf(tl, n) === BAR).map((n) => n.time)
    expect(tops.length).toBeGreaterThanOrEqual(3)
    tops.forEach((t, k) => expect(t).toBeCloseTo(1 + k * BAR * spt, 12))
    // The wrap itself: the last beat of the pass, then the top exactly one beat later.
    const last = notes.filter((n) => tickOf(tl, n) === 2 * BAR - 48)[0]!
    expect(tops[1]! - last.time).toBeCloseTo(48 * spt, 12)
    expect(notes.every((n) => tickOf(tl, n) >= BAR && tickOf(tl, n) < 2 * BAR)).toBe(true)
  })

  it('wraps a one-beat loop several times in one long (hidden) window', () => {
    const tl = quarters(2)
    const spt = secondsPerTick(240)
    const r = planWindow(tl, startPlan(tl, 0, 0, 240, { start: 0, end: 48 }, NO_CLICK, 0), 0, 1.5, OPTS)
    expect(r.notes.map((n) => n.time)).toEqual(Array.from({ length: 6 }, (_, k) => expect.closeTo(k * 48 * spt, 12)))
    expect(r.notes.every((n) => n.event === 0)).toBe(true)
  })

  it('takes a new loop in stride, or jumps into it at the next bar line', () => {
    const tl = quarters(8)
    const spt = secondsPerTick(120)
    const a = run(tl, startPlan(tl, 0, 0, 120, null, NO_CLICK, 0), 0, 0.6) // into bar 1
    const inside = reloop(tl, a.plan, { start: 0, end: 2 * BAR })
    expect(inside.jump).toEqual({ at: 2 * BAR, to: 0 })
    const outside = reloop(tl, a.plan, { start: 4 * BAR, end: 6 * BAR })
    expect(outside.jump).toEqual({ at: BAR, to: 4 * BAR })
    const b = run(tl, outside, 0.6, 2.5)
    const first = b.notes[0]!
    // The rest of bar 1 plays, then bar 5 starts on bar 2's downbeat time.
    const jumpAt = BAR * spt
    expect(b.notes.filter((n) => n.time < jumpAt - 1e-9).every((n) => tickOf(tl, n) < BAR)).toBe(true)
    const landing = b.notes.find((n) => tickOf(tl, n) === 4 * BAR)!
    expect(landing.time).toBeCloseTo(jumpAt, 12)
    expect(first.time).toBeGreaterThan(0.6)
    const off = reloop(tl, b.plan, null)
    expect(off.jump).toBeNull()
    const c = run(tl, off, 2.5, 10)
    expect(c.ended).toBe(true)
    expect(Math.max(...c.notes.map((n) => tickOf(tl, n)))).toBe(8 * BAR - 48)
  })

  it('counts in on the grid before the start, with accents, and no notes until then', () => {
    const tl = quarters(4)
    const spt = secondsPerTick(120)
    const plan = startPlan(tl, 0.05, 0, 120, null, NO_CLICK, 2)
    const { notes, clicks, plan: p } = run(tl, plan, 0, 5)
    expect(clicks.map((c) => c.time)).toEqual(Array.from({ length: 8 }, (_, k) => expect.closeTo(0.05 + k * 48 * spt, 12)))
    expect(clicks.map((c) => c.kind)).toEqual(['accent', 'beat', 'beat', 'beat', 'accent', 'beat', 'beat', 'beat'])
    const entered = 0.05 + 2 * BAR * spt
    expect(p.entered).toBeCloseTo(entered, 12)
    expect(notes[0]!.time).toBeCloseTo(entered, 12)
    expect(notes.every((n) => n.time >= entered - 1e-12)).toBe(true)
    // The playhead holds at the start and counts the beats down.
    const counts = [0.04, 0.06, 0.06 + 48 * spt * 5, 0.06 + 48 * spt * 7, entered + 0.01].map((t) => playheadAt(p, t))
    expect(counts.map((c) => c.countIn)).toEqual([8, 8, 3, 1, 0])
    expect(counts.slice(0, 4).every((c) => c.tick === 0)).toBe(true)
    expect(counts[4]!.tick).toBeCloseTo(0.01 / spt, 6)
  })

  it('plays the top of a loop after the first wrap when started inside it', () => {
    const tl = quarters(4)
    const spt = secondsPerTick(120)
    const loop = { start: BAR, end: 2 * BAR }
    const { notes } = run(tl, startPlan(tl, 0, BAR + 96, 120, loop, NO_CLICK, 0), 0, 2.5)
    const ticks = notes.map((n) => tickOf(tl, n))
    expect(ticks.slice(0, 6)).toEqual([BAR + 96, BAR + 144, BAR, BAR + 48, BAR + 96, BAR + 144])
    expect(notes[2]!.time).toBeCloseTo(96 * spt, 12)
  })

  it('clicks on the tab’s grid only when asked, with off-beats and accents as set', () => {
    const tl = quarters(2)
    const off = run(tl, startPlan(tl, 0, 0, 120, null, NO_CLICK, 1), 0, 5)
    expect(off.clicks).toHaveLength(4) // the count-in only
    const on = run(tl, startPlan(tl, 0, 0, 120, null, CLICK, 0), 0, 5)
    expect(on.clicks.map((c) => c.kind)).toEqual(['accent', 'beat', 'beat', 'beat', 'accent', 'beat', 'beat', 'beat'])
    const subs = run(tl, startPlan(tl, 0, 0, 120, null, { on: true, subdivision: 2, accent: false }, 0), 0, 5)
    expect(subs.clicks).toHaveLength(16)
    expect(subs.clicks.slice(0, 4).map((c) => c.kind)).toEqual(['beat', 'sub', 'beat', 'sub'])
  })

  it('skips what a stalled timer missed instead of bursting, and stays on the grid', () => {
    const tl = quarters(40)
    const spt = secondsPerTick(120)
    const a = run(tl, startPlan(tl, 0, 0, 120, null, NO_CLICK, 0), 0, 1)
    const b = run(tl, a.plan, 11, 11.2)
    expect(b.notes.every((n) => n.time >= 11)).toBe(true)
    expect(b.notes[0]!.time).toBeCloseTo(Math.ceil(11 / (48 * spt)) * 48 * spt, 12)
    expect(b.notes[0]!.time - tickOf(tl, b.notes[0]!) * spt).toBeCloseTo(0, 12)
  })

  it('ends at the end without a loop', () => {
    const tl = quarters(1)
    const r = run(tl, startPlan(tl, 0, 0, 120, null, CLICK, 0), 0, 3)
    expect(r.ended).toBe(true)
    expect(r.notes).toHaveLength(4)
    expect(r.plan.frontier).toBe(BAR)
    expect(planWindow(tl, r.plan, 3, 3.15, OPTS).notes).toEqual([])
  })

  it('staggers a brush by string order, capped to its share of the note at speed', () => {
    const tl = buildTimeline(SAMPLE_TAB)
    const brush = tl.events.findIndex((e) => e.brush)
    const r = planWindow(tl, startPlan(tl, 0, 0, 90, null, NO_CLICK, 0), 0, 6, OPTS)
    const times = r.notes.filter((n) => n.event === brush).map((n) => [tl.events[brush]!.notes[n.note]!.string, n.time - tl.events[brush]!.tick * secondsPerTick(90)])
    expect(times.sort((a, b) => a[1]! - b[1]!)).toEqual([
      [3, expect.closeTo(0, 12)],
      [2, expect.closeTo(0.015, 12)],
      [1, expect.closeTo(0.03, 12)],
    ])
    const fast: Tab = {
      ...SAMPLE_TAB,
      measures: [{ number: 1, length: BAR, events: [{ tick: 0, duration: 12, brush: true, notes: [1, 2, 3, 4].map((s) => ({ string: s as 1, fret: 0 })) }] }],
    }
    const ftl = buildTimeline(fast)
    const f = planWindow(ftl, startPlan(ftl, 0, 0, 300, null, NO_CLICK, 0), 0, 1, OPTS)
    const gap = (0.5 * 12 * secondsPerTick(300)) / 3
    expect(gap).toBeLessThan(0.015)
    expect(f.notes.map((n) => n.time)).toEqual([0, gap, 2 * gap, 3 * gap].map((t) => expect.closeTo(t, 12)))
  })

  it('maps heard time back through a wrap to the pass before it', () => {
    const tl = quarters(4)
    const spt = secondsPerTick(120)
    const loop = { start: 0, end: BAR }
    const { plan } = run(tl, startPlan(tl, 0, 0, 120, loop, NO_CLICK, 0), 0, BAR * spt + 0.1)
    const wrap = BAR * spt
    expect(tickAt(plan, wrap + 0.03 - 0.04)).toBeCloseTo(BAR - 0.01 / spt, 6)
    expect(tickAt(plan, wrap + 0.01)).toBeCloseTo(0.01 / spt, 6)
  })
})
