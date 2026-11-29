// The tab player's lookahead planner, pure (like planTicks for the metronome). Time comes from
// segments, never accumulated: a segment says "tick `tick` sounds at context time `at`, and
// ticks advance `spt` seconds each from there". Tempo changes, loop wraps and seeks append a
// segment at the booking frontier, so a booked note never moves and nothing drifts.
import { countInClicks, locate, secondsPerTick, type GridClick, type TabTimeline, type TickRange } from '../../theory/timeline.ts'
import type { ClickKind, PlannedTick } from '../metronome.ts'
import type { TabClick } from '../types.ts'

/** Segments older than this are pruned; position() never looks further back than output latency. */
const HISTORY = 2
/** Window iterations before giving up (a loop can wrap several times per window, never this many). */
const MAX_STEPS = 10000

/** A stretch of the audio clock where ticks advance at one rate. time(tick) = at + (tick − tick0) · spt. */
export interface Segment {
  /** Context time of the segment's start. */
  at: number
  /** Play-order tick at `at`; below TabPlan.start during the count-in. */
  tick: number
  /** Seconds per tick. */
  spt: number
}

/** Where a run is. Owned by the caller; the functions here never mutate it. */
export interface TabPlan {
  /** Oldest first; the last is current. Pruned to ~2 s of history (enough for output latency). */
  segments: Segment[]
  /** Everything before this tick (on the current segment) is booked. */
  frontier: number
  /** First tick whose notes sound. Ticks before it are count-in. A loop wrap moves it to loop.start. */
  start: number
  /** Where the run entered the tab; the playhead holds here during the count-in. */
  entry: number
  /** Context time the tab itself starts (the count-in's end); null until that's booked. */
  entered: number | null
  /** This run's count-in clicks (countInClicks), ticks < start. Kept for position(). */
  preroll: GridClick[]
  /** Next jump: the loop's wrap {at: loop.end, to: loop.start}, or a pending bar-line jump into a new loop. */
  jump: { at: number; to: number } | null
  loop: TickRange | null
  click: TabClick
  /** Scan cursors into timeline.events / timeline.clicks / preroll (amortised O(1) per window). */
  nextEvent: number
  nextClick: number
  nextPre: number
}

/** A note to sound: timeline.events[event].notes[note] at `time` (brush stagger included). */
export interface PlannedNote {
  time: number
  event: number
  note: number
}

export interface PlanOptions {
  /** Seconds between brushed strings (TONE.tab.brushMs / 1000). */
  brushGap: number
  /** A brush spreads over at most this share of its event (TONE.tab.brushMaxShare). */
  brushShare: number
}

function timeAt(seg: Segment, tick: number): number {
  return seg.at + (tick - seg.tick) * seg.spt
}

/** First index whose tick is ≥ x. */
function lowerBound(items: readonly { tick: number }[], x: number): number {
  let a = 0
  let b = items.length
  while (a < b) {
    const mid = (a + b) >> 1
    if (items[mid]!.tick < x) a = mid + 1
    else b = mid
  }
  return a
}

function kindOf(click: TabClick, c: GridClick): ClickKind {
  if (c.sub > 0) return 'sub'
  return click.accent && c.beat === 0 ? 'accent' : 'beat'
}

/**
 * The jump a loop needs from here. Inside it: wrap at its end. During a count-in into a tick
 * outside it: go straight to its start when the count-in ends. Otherwise: to its start at the
 * next bar line.
 */
function jumpFor(tl: TabTimeline, loop: TickRange, frontier: number, start: number): { at: number; to: number } {
  const ref = Math.max(frontier, start)
  if (ref >= loop.start && ref < loop.end) return { at: loop.end, to: loop.start }
  if (frontier < start) return { at: start, to: loop.start }
  const p = tl.played[locate(tl, frontier).played]
  const at = !p || frontier <= p.start ? frontier : p.start + p.length
  return { at, to: loop.start }
}

/** A run that counts in `bars` and then plays from `from`, its first click (or note) at context time `at`. */
export function startPlan(
  tl: TabTimeline,
  at: number,
  from: number,
  bpm: number,
  loop: TickRange | null,
  click: TabClick,
  bars: number,
): TabPlan {
  const preroll = countInClicks(tl, from, bars)
  const tick = preroll[0]?.tick ?? from
  return {
    segments: [{ at, tick, spt: secondsPerTick(bpm) }],
    frontier: tick,
    start: from,
    entry: from,
    entered: preroll.length > 0 ? null : at,
    preroll,
    jump: loop ? jumpFor(tl, loop, tick, from) : null,
    loop,
    click,
    nextEvent: lowerBound(tl.events, from),
    nextClick: lowerBound(tl.clicks, from),
    nextPre: 0,
  }
}

/**
 * Book everything whose onset falls in [frontier, tick(until)), following jumps (several if a
 * loop is shorter than the window). Onsets earlier than `now` (a stalled timer) are skipped,
 * not burst; the grid carries on. `ended` once the frontier reaches the end with no loop.
 */
export function planWindow(
  tl: TabTimeline,
  plan: TabPlan,
  now: number,
  until: number,
  opts: PlanOptions,
): { notes: PlannedNote[]; clicks: PlannedTick[]; plan: TabPlan; ended: boolean } {
  const notes: PlannedNote[] = []
  const clicks: PlannedTick[] = []
  const p: TabPlan = { ...plan, segments: [...plan.segments] }
  const { events } = tl
  let ended = false
  for (let step = 0; step < MAX_STEPS; step++) {
    const seg = p.segments.at(-1)!
    const untilTick = seg.tick + (until - seg.at) / seg.spt
    const stop = Math.min(untilTick, p.jump?.at ?? Infinity, p.loop ? Infinity : tl.range.end)
    if (stop > p.frontier) {
      // The count-in: its clicks sound whether or not the click is on.
      const preEnd = Math.min(stop, p.start)
      while (p.nextPre < p.preroll.length && p.preroll[p.nextPre]!.tick < preEnd) {
        const c = p.preroll[p.nextPre++]!
        const time = timeAt(seg, c.tick)
        if (c.tick >= p.frontier && time >= now) clicks.push({ time, beat: c.beat, sub: c.sub, kind: kindOf(p.click, c) })
      }
      if (p.entered === null && stop >= p.start) p.entered = timeAt(seg, p.start)
      const lo = Math.max(p.frontier, p.start)
      for (; p.nextEvent < events.length && events[p.nextEvent]!.tick < stop; p.nextEvent++) {
        const e = events[p.nextEvent]!
        if (e.tick < lo) continue
        const t0 = timeAt(seg, e.tick)
        if (t0 < now) continue
        const n = e.brush ? e.notes.length : 0
        const gap = n > 1 ? Math.min(opts.brushGap, (opts.brushShare * e.duration * seg.spt) / (n - 1)) : 0
        e.notes.forEach((note, k) => notes.push({ time: t0 + (note.brushOrder ?? 0) * gap, event: p.nextEvent, note: k }))
      }
      for (; p.nextClick < tl.clicks.length && tl.clicks[p.nextClick]!.tick < stop; p.nextClick++) {
        const c = tl.clicks[p.nextClick]!
        if (!p.click.on || c.tick < lo || (c.sub > 0 && p.click.subdivision !== 2)) continue
        const time = timeAt(seg, c.tick)
        if (time >= now) clicks.push({ time, beat: c.beat, sub: c.sub, kind: kindOf(p.click, c) })
      }
      p.frontier = stop
    }
    if (p.jump && stop === p.jump.at) {
      const { at, to } = p.jump
      const time = timeAt(seg, at)
      p.segments.push({ at: time, tick: to, spt: seg.spt })
      if (p.entered === null) p.entered = time
      p.frontier = to
      p.start = to
      p.nextPre = p.preroll.length
      p.jump = p.loop ? { at: p.loop.end, to: p.loop.start } : null
      p.nextEvent = lowerBound(events, to)
      p.nextClick = lowerBound(tl.clicks, to)
      continue
    }
    if (!p.loop && stop >= tl.range.end) ended = true
    break
  }
  while (p.segments.length > 1 && p.segments[1]!.at <= now - HISTORY) p.segments.shift()
  notes.sort((a, b) => a.time - b.time)
  clicks.sort((a, b) => a.time - b.time)
  return { notes, clicks, plan: p, ended }
}

/** A new tempo from the frontier: appends {at: time(frontier), tick: frontier, spt}. */
export function retempo(plan: TabPlan, bpm: number): TabPlan {
  const seg = plan.segments.at(-1)!
  const next: Segment = { at: timeAt(seg, plan.frontier), tick: plan.frontier, spt: secondsPerTick(bpm) }
  // Nothing booked on the current segment yet: replace it rather than stack a zero-length one.
  const keep = next.at === seg.at && next.tick === seg.tick ? plan.segments.slice(0, -1) : plan.segments
  return { ...plan, segments: [...keep, next] }
}

/** A new loop: keeps going if the frontier is inside it, else jumps to its start at the next bar line. */
export function reloop(tl: TabTimeline, plan: TabPlan, loop: TickRange | null): TabPlan {
  return { ...plan, loop, jump: loop ? jumpFor(tl, loop, plan.frontier, plan.start) : null }
}

/** Context time of the frontier: where tempo, transpose and loop changes land. */
export function frontierTime(plan: TabPlan): number {
  return timeAt(plan.segments.at(-1)!, plan.frontier)
}

/** The play-order tick at context time `t`, through the segments (for position()). */
export function tickAt(plan: TabPlan, t: number): number {
  const { segments } = plan
  let seg = segments[0]!
  for (let i = segments.length - 1; i >= 0; i--) {
    if (segments[i]!.at <= t) {
      seg = segments[i]!
      break
    }
  }
  return seg.tick + (t - seg.at) / seg.spt
}

/**
 * The playhead at context time `t` (already latency-adjusted). During the count-in it holds at
 * `entry` and counts the beats still to sound, the one sounding included (4, 3, 2, 1).
 */
export function playheadAt(plan: TabPlan, t: number): { tick: number; countIn: number } {
  if (plan.entered !== null && t >= plan.entered) return { tick: tickAt(plan, t), countIn: 0 }
  const n = plan.preroll.length
  if (n === 0) return { tick: plan.entry, countIn: 0 }
  const h = tickAt(plan, t)
  let heard = 0
  while (heard < n && plan.preroll[heard]!.tick <= h + 1e-9) heard++
  return { tick: plan.entry, countIn: n - heard + (heard > 0 ? 1 : 0) }
}
