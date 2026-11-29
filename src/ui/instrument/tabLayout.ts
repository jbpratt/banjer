/**
 * Pure layout for the tab staff (TabStaff): measure widths from their rhythm, line breaks,
 * x per event, stems and beams, repeats and voltas, articulation arcs, hit boxes, plus the
 * words a screen reader hears for an event or a measure. No DOM; everything is user units
 * (CSS px at a 16 px root, scaled by `rem / 16`).
 *
 * Geometry follows design.md §7 with ux.md's changes: rhythm as stems and beams under the
 * staff (like the printed page), measure numbers on every measure, voltas above the line.
 */
import type { ModeId, NoteName, Setup, StringNum, TabEvent, TabMeasure, TabNote } from '../../domain/types.ts'
import {
  MODES,
  STRINGS,
  TICKS_PER_QUARTER,
  barTicks,
  intervalLabel,
  pcOf,
  pitchClass,
  prettyNote,
  scaleDegree,
  soundingMidi,
  spell,
  spellInScale,
} from '../../theory/index.ts'
import type { TabCursor } from './types.ts'

// ── Metrics ──────────────────────────────────────────────────────────────────

export interface StaffMetrics {
  compact: boolean
  /** Distance between tab lines. */
  lineGap: number
  /** Tab digit font size. */
  digitSize: number
  /** Measure numbers, h/p letters, volta labels. */
  smallSize: number
  /** Advance of one digit. */
  charW: number
  /** Width of a quarter note at natural spacing. */
  quarter: number
  /** Narrowest an event's column may get. */
  minStep: number
  /** How far rhythmic spacing may squeeze below natural (1 = not at all). */
  squeeze: number
  /** Space after a barline, and before the next. */
  padStart: number
  padEnd: number
  /** Extra room for a repeat sign's dots. */
  repeatPad: number
  /** Left gutter on every line: string names on the first. */
  inset: number
  /** Rows above the staff: volta brackets, then numbers and part marks, then arc headroom. */
  voltaH: number
  labelH: number
  headroom: number
  /** h/p arc height over the digit tops. */
  arcH: number
  /** Below the staff: gap to the stems, their length, the beams. */
  stemGap: number
  stemLen: number
  beamW: number
  beamGap: number
  /** Room under the stems for dots and tuplet numbers. */
  footH: number
  /** Space between systems. */
  lineSpace: number
}

const DESKTOP: StaffMetrics = {
  compact: false,
  lineGap: 28,
  digitSize: 21,
  smallSize: 13,
  charW: 12.4,
  quarter: 64,
  minStep: 28,
  squeeze: 0.75,
  padStart: 18,
  padEnd: 12,
  repeatPad: 12,
  inset: 22,
  voltaH: 24,
  labelH: 20,
  headroom: 30,
  arcH: 9,
  stemGap: 14,
  stemLen: 26,
  beamW: 4,
  beamGap: 6,
  footH: 14,
  lineSpace: 14,
}

const COMPACT: StaffMetrics = {
  compact: true,
  lineGap: 22,
  digitSize: 17,
  smallSize: 12,
  charW: 10,
  quarter: 52,
  minStep: 22,
  squeeze: 0.8,
  padStart: 13,
  padEnd: 9,
  repeatPad: 10,
  inset: 16,
  voltaH: 20,
  labelH: 18,
  headroom: 25,
  arcH: 7,
  stemGap: 11,
  stemLen: 20,
  beamW: 3.5,
  beamGap: 5,
  footH: 12,
  lineSpace: 10,
}

/** Width below which the staff uses compact metrics (ux.md: phones). */
export const COMPACT_BELOW = 600

/** Metrics for a container `width` CSS px wide, scaled with the root font size. */
export function staffMetrics(width: number, rem = 16): StaffMetrics {
  const base = width > 0 && width < COMPACT_BELOW ? COMPACT : DESKTOP
  const k = rem / 16
  if (k === 1) return base
  const out = { ...base }
  for (const key of Object.keys(out) as (keyof StaffMetrics)[]) {
    const v = out[key]
    if (typeof v === 'number' && key !== 'squeeze') (out as Record<string, unknown>)[key] = v * k
  }
  return out
}

// ── Note values ──────────────────────────────────────────────────────────────

export interface NoteValue {
  /** The plain value it's written as, in ticks (48 = quarter). */
  base: number
  dots: number
  /** Written as a triplet (2/3 of `base`). */
  tuplet: boolean
  /** 0 for quarter and longer, 1 eighth, 2 sixteenth, … */
  beams: number
  /** Whole: none; half: a short stem; else full. */
  stem: 'none' | 'short' | 'full'
  /** Half and whole notes: the digit is circled (TablEdit). */
  circled: boolean
}

const BASES = [192, 96, 48, 24, 12, 6, 3] as const

/** How a duration in ticks is written: a plain, dotted, or triplet value. */
export function noteValue(duration: number): NoteValue {
  const make = (base: number, dots: number, tuplet: boolean): NoteValue => ({
    base,
    dots,
    tuplet,
    beams: base >= 48 ? 0 : Math.round(Math.log2(48 / base)),
    stem: base >= 192 ? 'none' : base >= 96 ? 'short' : 'full',
    circled: base >= 96,
  })
  for (const b of BASES) {
    if (duration === b) return make(b, 0, false)
    if (duration === b * 1.5) return make(b, 1, false)
    if (duration === b * 1.75) return make(b, 2, false)
    if (duration * 3 === b * 2) return make(b, 0, true)
  }
  // Anything else: the longest plain value that fits.
  return make(BASES.find((b) => b <= duration) ?? 3, 0, false)
}

// ── Layout types ─────────────────────────────────────────────────────────────

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

export interface NoteBox {
  string: StringNum
  /** What's printed: "3", "(2)" for a tie, "x" for a dead note. */
  text: string
  x: number
  y: number
  /** Knockout behind the digit. */
  knock: Rect
  circled: boolean
}

export interface StemBox {
  x: number
  y1: number
  y2: number
}

export interface EventBox {
  measure: number
  event: number
  tick: number
  x: number
  line: number
  notes: NoteBox[]
  stem: StemBox | null
  /** Eighth or shorter with no beam partner: a flag on the stem. */
  flag: number
  dots: { x: number; y: number }[]
  /** Brush bracket: x and the span it covers. */
  brush: { x: number; y1: number; y2: number } | null
  /** The column, for the current-event band and the keyboard cursor. */
  column: Rect
  /** Pointer target. */
  hit: Rect
  value: NoteValue
}

export interface MeasureBox {
  index: number
  number: number
  line: number
  /** Left barline x. */
  x: number
  width: number
  /** Piecewise-linear tick → x: onsets (and the measure end) to their x. */
  ticks: number[]
  xs: number[]
  /** First and last event indices into `events` of the layout. */
  events: EventBox[]
}

export type BarKind = 'single' | 'final' | 'repeatStart' | 'repeatEnd' | 'repeatBoth'

export interface BarBox {
  line: number
  x: number
  kind: BarKind
}

export interface VoltaBox {
  line: number
  x1: number
  x2: number
  y: number
  /** "1.", "2.", "1.–2."; absent on a continuation after a line break. */
  label?: string
  hookLeft: boolean
  hookRight: boolean
}

export interface ArcBox {
  line: number
  kind: 'hammer' | 'pull' | 'slide' | 'tie'
  string: StringNum
  x1: number
  x2: number
  /** Digit-top (arcs) or string (slides) y at the ends. */
  y: number
  /** Slide: the pitch rises. */
  rising: boolean
  /** "h" or "p", on the half that holds the destination. */
  label?: string
  /** The arc runs off the line's end (it continues on the next) or in from its start. */
  openEnd: boolean
  openStart: boolean
}

export interface BeamBox {
  line: number
  x1: number
  x2: number
  y: number
  /** 1 = primary. */
  level: number
}

export interface TupletBox {
  line: number
  x: number
  y: number
}

export interface LabelBox {
  measure: number
  line: number
  x: number
  y: number
  text: string
  /** Width estimate, for boxes and collisions. */
  w: number
}

export interface LineBox {
  index: number
  top: number
  height: number
  /** y of strings 1–5 (index 0 = string 1). */
  stringY: [number, number, number, number, number]
  /** Rows: volta bracket top (if any), label baseline. */
  voltaY: number | null
  labelTop: number
  labelBaseline: number
  stemTop: number
  stemBottom: number
  /** Staff left and right ends. */
  x0: number
  x1: number
  /** Printed-order measure indices on this line. */
  measures: number[]
}

export interface StaffLayout {
  metrics: StaffMetrics
  width: number
  height: number
  lines: LineBox[]
  measures: MeasureBox[]
  bars: BarBox[]
  voltas: VoltaBox[]
  arcs: ArcBox[]
  beams: BeamBox[]
  tuplets: TupletBox[]
  numbers: LabelBox[]
  parts: LabelBox[]
  flags: LabelBox[]
}

export interface LayoutOptions {
  /** Section letters at section starts; overrides `TabMeasure.label` where given. */
  parts?: readonly { start: number; label: string }[]
  flags?: ReadonlyMap<number, string>
  /** Ticks per beam group (a beat). Default a quarter. */
  beat?: number
}

// ── Helpers ──────────────────────────────────────────────────────────────────

/** Printed text for a note. */
export function noteText(n: TabNote): string {
  if (n.muted) return 'x'
  return n.tie ? `(${n.fret})` : String(n.fret)
}

const textWidth = (m: StaffMetrics, s: string) => s.length * m.charW
const smallWidth = (m: StaffMetrics, s: string) => s.length * m.smallSize * 0.6

function sortedEvents(m: TabMeasure): { e: TabEvent; i: number }[] {
  return m.events.map((e, i) => ({ e, i })).sort((a, b) => a.e.tick - b.e.tick || a.i - b.i)
}

function measureEnd(m: TabMeasure): number {
  const last = m.events.reduce((t, e) => Math.max(t, e.tick + Math.max(1, e.duration)), 0)
  return Math.max(m.length, last)
}

/** The narrowest an event's column may be: its widest digit (or circle) plus air. */
function eventMinStep(m: StaffMetrics, e: TabEvent): number {
  const v = noteValue(e.duration)
  const widest = Math.max(0, ...e.notes.map((n) => textWidth(m, noteText(n))))
  const glyph = v.circled ? Math.max(widest, m.digitSize * 1.15) : widest
  return Math.max(m.minStep, glyph + m.charW * 0.9 + (e.brush ? m.charW : 0))
}

interface Segment {
  tick0: number
  tick1: number
  /** Index into the measure's `events`, or -1 for a leading rest. */
  event: number
  nat: number
  min: number
}

interface MeasurePlan {
  index: number
  segs: Segment[]
  fixed: number
  padStart: number
  end: number
}

function planMeasure(m: StaffMetrics, measure: TabMeasure, index: number): MeasurePlan {
  const evs = sortedEvents(measure)
  const end = measureEnd(measure)
  const prop = (ticks: number) => (ticks / TICKS_PER_QUARTER) * m.quarter
  const segs: Segment[] = []
  const first = evs[0]?.e.tick ?? end
  if (first > 0) segs.push({ tick0: 0, tick1: first, event: -1, nat: prop(first), min: prop(first) * m.squeeze })
  evs.forEach(({ e, i }, k) => {
    const next = evs[k + 1]?.e.tick ?? end
    // Several events on one tick (a malformed read) still get their own column.
    const ticks = Math.max(0, next - e.tick)
    const step = eventMinStep(m, e)
    segs.push({ tick0: e.tick, tick1: Math.max(e.tick, next), event: i, nat: Math.max(step, prop(ticks)), min: Math.max(step, prop(ticks) * m.squeeze) })
  })
  const padStart = m.padStart + (measure.repeatStart ? m.repeatPad : 0)
  const padEnd = m.padEnd + (measure.repeatEnd ? m.repeatPad : 0)
  return { index, segs, fixed: padStart + padEnd, padStart, end }
}

const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0)

/** How far past its natural width a line may be squeezed to take one more measure. */
const MAX_SQUEEZE = 1.15

/**
 * Greedy line breaks: as many whole measures as fit, each line at most a little squeezed
 * below its natural spacing (and never below its minimum).
 */
export function breakLines(plans: readonly { fixed: number; segs: readonly { min: number; nat: number }[] }[], available: number): number[][] {
  const lines: number[][] = []
  let cur: number[] = []
  let min = 0
  let nat = 0
  plans.forEach((p, i) => {
    const pm = p.fixed + sum(p.segs.map((s) => s.min))
    const pn = p.fixed + sum(p.segs.map((s) => s.nat))
    if (cur.length > 0 && (min + pm > available || nat + pn > available * MAX_SQUEEZE)) {
      lines.push(cur)
      cur = []
      min = 0
      nat = 0
    }
    cur.push(i)
    min += pm
    nat += pn
  })
  if (cur.length > 0) lines.push(cur)
  return lines
}

/** The previous note on `string` before event `e` of measure `m`, in printed order. */
export function previousOnString(
  measures: readonly TabMeasure[],
  m: number,
  e: number,
  string: StringNum,
): { measure: number; event: number; note: TabNote } | null {
  for (let mi = m; mi >= 0; mi--) {
    const evs = sortedEvents(measures[mi]!)
    const start = mi === m ? evs.findIndex((x) => x.i === e) - 1 : evs.length - 1
    for (let k = start; k >= 0; k--) {
      const { e: ev, i } = evs[k]!
      const note = ev.notes.find((n) => n.string === string)
      if (note) return { measure: mi, event: i, note }
    }
  }
  return null
}

// ── Layout ───────────────────────────────────────────────────────────────────

/**
 * Lay out `measures` to fit `width`. Lines fill greedily with whole measures, then are
 * justified (the last only when it's nearly full); x within a measure is proportional to
 * ticks, with a minimum per event so digits never collide.
 */
export function layoutStaff(measures: readonly TabMeasure[], width: number, metrics: StaffMetrics, opts: LayoutOptions = {}): StaffLayout {
  const M = metrics
  const beat = opts.beat ?? TICKS_PER_QUARTER
  const plans = measures.map((m, i) => planMeasure(M, m, i))
  const right = width - 2
  const available = Math.max(1, right - M.inset)
  const lineIdx = breakLines(plans, available)

  const out: StaffLayout = {
    metrics: M,
    width,
    height: 0,
    lines: [],
    measures: [],
    bars: [],
    voltas: [],
    arcs: [],
    beams: [],
    tuplets: [],
    numbers: [],
    parts: [],
    flags: [],
  }
  const partAt = new Map<number, string>()
  measures.forEach((m, i) => {
    if (m.label) partAt.set(i, m.label)
  })
  if (opts.parts) {
    for (const p of opts.parts) partAt.set(p.start, p.label)
  }

  let y = 0
  const digitHalf = M.digitSize * 0.38
  lineIdx.forEach((idxs, li) => {
    const hasVolta = idxs.some((i) => (measures[i]!.endings?.length ?? 0) > 0)
    const top = y
    const voltaY = hasVolta ? top + 4 : null
    const labelTop = top + (hasVolta ? M.voltaH : 0)
    const labelBaseline = labelTop + M.labelH - 5
    const y1 = labelTop + M.labelH + M.headroom
    const stringY = STRINGS.map((s) => y1 + (s - 1) * M.lineGap) as LineBox['stringY']
    const y5 = stringY[4]
    const stemTop = y5 + M.stemGap
    const stemBottom = stemTop + M.stemLen
    const height = stemBottom - top + M.footH
    const line: LineBox = { index: li, top, height, stringY, voltaY, labelTop, labelBaseline, stemTop, stemBottom, x0: M.inset, x1: right, measures: idxs }
    out.lines.push(line)

    // Widths: justify the segments; pads stay fixed.
    const ps = idxs.map((i) => plans[i]!)
    const fixed = sum(ps.map((p) => p.fixed))
    const segs = ps.flatMap((p) => p.segs)
    const nat = sum(segs.map((s) => s.nat))
    const min = sum(segs.map((s) => s.min))
    const room = available - fixed
    const last = li === lineIdx.length - 1
    const widthOf: (s: Segment) => number =
      nat <= room
        ? last && fixed + nat < 0.8 * available
          ? (s) => s.nat
          : (s) => s.nat + ((room - nat) * s.nat) / (nat || 1)
        : min <= room
          ? (s) => s.min + ((room - min) / (nat - min || 1)) * (s.nat - s.min)
          : (s) => s.min * Math.max(0.2, room / (min || 1))

    let x = M.inset
    for (const p of ps) {
      const measure = measures[p.index]!
      const box: MeasureBox = { index: p.index, number: measure.number, line: li, x, width: 0, ticks: [], xs: [], events: [] }
      let cx = x + p.padStart
      for (const s of p.segs) {
        box.ticks.push(s.tick0)
        box.xs.push(cx)
        if (s.event >= 0) box.events.push(placeEvent(M, measure, p.index, s.event, cx, line))
        cx += widthOf(s)
      }
      box.ticks.push(p.end)
      box.xs.push(cx)
      box.width = cx + (p.fixed - p.padStart) - x
      // Event pointer targets: midway to each neighbour, at most a hit target wide.
      const evs = box.events
      evs.forEach((ev, k) => {
        const prev = evs[k - 1]
        const next = evs[k + 1]
        const half = 22 * (M.lineGap / 28)
        const l = Math.max(prev ? (prev.x + ev.x) / 2 : box.x, ev.x - half)
        const r = Math.min(next ? (next.x + ev.x) / 2 : box.x + box.width, ev.x + half)
        ev.hit = { x: l, y: line.stringY[0] - digitHalf - 8, w: r - l, h: line.stemBottom + 4 - (line.stringY[0] - digitHalf - 8) }
      })
      out.measures[p.index] = box
      x += box.width
    }
    y = top + height + M.lineSpace
  })
  out.height = Math.max(0, y - M.lineSpace)

  // Bars, numbers, part marks, flags, beams.
  out.lines.forEach((line) => {
    line.measures.forEach((mi, k) => {
      const m = measures[mi]!
      const box = out.measures[mi]!
      const prev = k > 0 ? measures[line.measures[k - 1]!] : undefined
      // Left barline of this measure.
      if (k === 0) out.bars.push({ line: line.index, x: box.x, kind: m.repeatStart ? 'repeatStart' : 'single' })
      else
        out.bars.push({
          line: line.index,
          x: box.x,
          kind: prev?.repeatEnd && m.repeatStart ? 'repeatBoth' : prev?.repeatEnd ? 'repeatEnd' : m.repeatStart ? 'repeatStart' : 'single',
        })
      // The line's closing barline.
      if (k === line.measures.length - 1) {
        const isLast = mi === measures.length - 1
        out.bars.push({ line: line.index, x: box.x + box.width, kind: m.repeatEnd ? 'repeatEnd' : isLast ? 'final' : 'single' })
      }

      const num = String(m.number)
      const nx = box.x + 3
      const nw = smallWidth(M, num)
      out.numbers.push({ measure: mi, line: line.index, x: nx, y: line.labelBaseline, text: num, w: nw })
      let after = nx + nw + 5
      const flag = opts.flags?.get(mi)
      if (flag !== undefined) {
        const fw = M.smallSize * 1.1
        out.flags.push({ measure: mi, line: line.index, x: after, y: line.labelBaseline, text: flag, w: fw })
        after += fw + 4
      }
      const part = partAt.get(mi)
      if (part) out.parts.push({ measure: mi, line: line.index, x: after, y: line.labelBaseline, text: part, w: smallWidth(M, part) + 8 })

      beamMeasure(M, m, box, line, beat, out)
    })
  })

  out.voltas = voltas(measures, out)
  out.arcs = arcs(measures, out)
  return out
}

function placeEvent(M: StaffMetrics, measure: TabMeasure, mi: number, ei: number, x: number, line: LineBox): EventBox {
  const e = measure.events[ei]!
  const value = noteValue(e.duration)
  const h = M.digitSize * 0.82
  const notes = [...e.notes]
    .sort((a, b) => a.string - b.string)
    .map((n): NoteBox => {
      const text = noteText(n)
      const w = textWidth(M, text) + 6
      const y = line.stringY[n.string - 1]!
      return { string: n.string, text, x, y, knock: { x: x - w / 2, y: y - h / 2, w, h }, circled: value.circled }
    })
  const stem =
    value.stem === 'none' ? null : { x, y1: line.stemTop, y2: value.stem === 'short' ? line.stemTop + M.stemLen * 0.5 : line.stemBottom }
  const dots = Array.from({ length: value.dots }, (_, k) => {
    const baseY = stem ? stem.y2 - 3 : (notes[notes.length - 1]?.y ?? line.stringY[2])
    const dx = stem ? 5 + 5 * k : M.digitSize * 0.7 + 5 * k
    return { x: x + dx, y: baseY }
  })
  const strings = e.notes.map((n) => n.string)
  const brush =
    e.brush && strings.length > 0
      ? {
          x: x - Math.max(...notes.map((n) => n.knock.w)) / 2 - 6,
          y1: line.stringY[Math.min(...strings) - 1]! - 6,
          y2: line.stringY[Math.max(...strings) - 1]! + 6,
        }
      : null
  const cw = Math.max(M.minStep - 4, ...notes.map((n) => n.knock.w + 8), value.circled ? M.digitSize * 1.3 : 0)
  const colTop = line.stringY[0] - M.digitSize * 0.38 - 6
  return {
    measure: mi,
    event: ei,
    tick: e.tick,
    x,
    line: line.index,
    notes,
    stem,
    flag: 0,
    dots,
    brush,
    column: { x: x - cw / 2, y: colTop, w: cw, h: line.stemBottom + 2 - colTop },
    hit: { x, y: 0, w: 0, h: 0 },
    value,
  }
}

/** Beam groups: consecutive eighths or shorter within one beat, without a rest between. */
function beamMeasure(M: StaffMetrics, m: TabMeasure, box: MeasureBox, line: LineBox, beat: number, out: StaffLayout) {
  const evs = [...box.events].sort((a, b) => a.tick - b.tick)
  const groups: EventBox[][] = []
  let cur: EventBox[] = []
  const flush = () => {
    if (cur.length) groups.push(cur)
    cur = []
  }
  for (const ev of evs) {
    const src = m.events[ev.event]!
    if (ev.value.beams === 0 || !ev.stem) {
      flush()
      continue
    }
    const prev = cur[cur.length - 1]
    const prevSrc = prev ? m.events[prev.event]! : undefined
    const sameBeat = prev ? Math.floor(prev.tick / beat) === Math.floor(ev.tick / beat) : true
    const contiguous = prevSrc ? prevSrc.tick + prevSrc.duration >= src.tick : true
    if (prev && (!sameBeat || !contiguous)) flush()
    cur.push(ev)
  }
  flush()

  const stub = M.minStep * 0.45
  for (const g of groups) {
    if (g.length === 1) {
      g[0]!.flag = g[0]!.value.beams
      continue
    }
    const first = g[0]!
    const last = g[g.length - 1]!
    out.beams.push({ line: line.index, x1: first.x, x2: last.x, y: line.stemBottom, level: 1 })
    const deepest = Math.max(...g.map((e) => e.value.beams))
    for (let level = 2; level <= deepest; level++) {
      const y = line.stemBottom - (level - 1) * M.beamGap
      let k = 0
      while (k < g.length) {
        if (g[k]!.value.beams < level) {
          k++
          continue
        }
        let j = k
        while (j + 1 < g.length && g[j + 1]!.value.beams >= level) j++
        if (j > k) out.beams.push({ line: line.index, x1: g[k]!.x, x2: g[j]!.x, y, level })
        else {
          // A lone short note in a group: a beamlet toward its neighbour.
          const toRight = k === 0
          const x = g[k]!.x
          out.beams.push({ line: line.index, x1: toRight ? x : x - stub, x2: toRight ? x + stub : x, y, level })
        }
        k = j + 1
      }
    }
    if (g.every((e) => e.value.tuplet)) out.tuplets.push({ line: line.index, x: (first.x + last.x) / 2, y: line.stemBottom + M.footH - 2 })
  }
}

function sameEndings(a?: number[], b?: number[]): boolean {
  return !!a && !!b && a.length > 0 && a.join(',') === b.join(',')
}

function voltaLabel(endings: number[]): string {
  const sorted = [...endings].sort((a, b) => a - b)
  const contiguous = sorted.every((n, i) => i === 0 || n === sorted[i - 1]! + 1)
  return sorted.length > 2 && contiguous ? `${sorted[0]}.–${sorted[sorted.length - 1]}.` : sorted.map((n) => `${n}.`).join(', ')
}

function voltas(measures: readonly TabMeasure[], L: StaffLayout): VoltaBox[] {
  const out: VoltaBox[] = []
  let i = 0
  while (i < measures.length) {
    const endings = measures[i]!.endings
    if (!endings || endings.length === 0) {
      i++
      continue
    }
    let j = i
    // A run of measures under one bracket; a repeat end or a new repeat closes it.
    while (j + 1 < measures.length && sameEndings(measures[j + 1]!.endings, endings) && !measures[j]!.repeatEnd && !measures[j + 1]!.repeatStart) j++
    const closes = !!measures[j]!.repeatEnd
    // One segment per line the run touches.
    let k = i
    let firstSeg = true
    while (k <= j) {
      const line = L.measures[k]!.line
      let e = k
      while (e + 1 <= j && L.measures[e + 1]!.line === line) e++
      const a = L.measures[k]!
      const b = L.measures[e]!
      const lb = L.lines[line]!
      out.push({
        line,
        x1: a.x + 2,
        x2: b.x + b.width - (e === j ? 4 : 0),
        y: lb.voltaY ?? lb.labelTop,
        ...(firstSeg ? { label: voltaLabel(endings) } : {}),
        hookLeft: firstSeg,
        hookRight: e === j && closes,
      })
      firstSeg = false
      k = e + 1
    }
    i = j + 1
  }
  return out
}

function arcs(measures: readonly TabMeasure[], L: StaffLayout): ArcBox[] {
  const out: ArcBox[] = []
  const M = L.metrics
  const digitTop = M.digitSize * 0.38 + 1
  measures.forEach((m, mi) => {
    const box = L.measures[mi]!
    for (const ev of box.events) {
      const src = m.events[ev.event]!
      for (const n of src.notes) {
        const kind = n.tie ? 'tie' : n.technique
        if (!kind) continue
        const prev = previousOnString(measures, mi, ev.event, n.string)
        if (!prev) continue
        const pbox = L.measures[prev.measure]!.events.find((e) => e.event === prev.event)
        if (!pbox) continue
        const line = L.lines[ev.line]!
        const sy = line.stringY[n.string - 1]!
        const isSlide = kind === 'slide'
        const label = kind === 'hammer' ? 'h' : kind === 'pull' ? 'p' : undefined
        const rising = n.fret > prev.note.fret
        const pw = (pbox.notes.find((p) => p.string === n.string)?.knock.w ?? 0) / 2
        const cw = (ev.notes.find((p) => p.string === n.string)?.knock.w ?? 0) / 2
        const y = isSlide ? sy : sy - digitTop
        const from = isSlide ? pbox.x + pw - 1 : pbox.x + 1
        const to = isSlide ? ev.x - cw + 1 : ev.x - 1
        if (pbox.line === ev.line) {
          out.push({ line: ev.line, kind, string: n.string, x1: from, x2: to, y, rising, ...(label ? { label } : {}), openEnd: false, openStart: false })
        } else {
          const pl = L.lines[pbox.line]!
          const py = isSlide ? pl.stringY[n.string - 1]! : pl.stringY[n.string - 1]! - digitTop
          out.push({ line: pbox.line, kind, string: n.string, x1: from, x2: pl.x1, y: py, rising, openEnd: true, openStart: false })
          out.push({ line: ev.line, kind, string: n.string, x1: line.x0, x2: to, y, rising, ...(label ? { label } : {}), openEnd: false, openStart: true })
        }
      }
    }
  })
  return out
}

// ── Queries ──────────────────────────────────────────────────────────────────

/** x for a tick in a measure, interpolated between onsets. */
export function xAt(L: StaffLayout, measure: number, tick: number): number | null {
  const box = L.measures[measure]
  if (!box) return null
  const { ticks, xs } = box
  if (tick <= ticks[0]!) return xs[0]!
  for (let k = 1; k < ticks.length; k++) {
    const t0 = ticks[k - 1]!
    const t1 = ticks[k]!
    if (tick <= t1) return t1 === t0 ? xs[k]! : xs[k - 1]! + ((tick - t0) / (t1 - t0)) * (xs[k]! - xs[k - 1]!)
  }
  return xs[xs.length - 1]!
}

/** The event sounding at `tick` (the last onset at or before it), by its index in `events`. */
export function eventAt(measure: TabMeasure, tick: number): number | null {
  let best: { i: number; t: number } | null = null
  measure.events.forEach((e, i) => {
    if (e.tick <= tick && (!best || e.tick >= best.t)) best = { i, t: e.tick }
  })
  return (best as { i: number; t: number } | null)?.i ?? null
}

export function eventBox(L: StaffLayout, at: TabCursor): EventBox | null {
  return L.measures[at.measure]?.events.find((e) => e.event === at.event) ?? null
}

/**
 * What a pointer at (x, y) points at: a note's event when it's over the notes, else the
 * measure (its number, part mark or empty space), with `event: null` meaning its start.
 */
export function hitTest(L: StaffLayout, x: number, y: number): { measure: number; event: number | null } | null {
  const line = L.lines.find((l) => y >= l.top - L.metrics.lineSpace / 2 && y < l.top + l.height + L.metrics.lineSpace / 2)
  if (!line || line.measures.length === 0) return null
  const boxes = line.measures.map((i) => L.measures[i]!)
  const box = boxes.find((b) => x < b.x + b.width) ?? boxes[boxes.length - 1]!
  const ev = box.events.find((e) => x >= e.hit.x && x < e.hit.x + e.hit.w && y >= e.hit.y && y < e.hit.y + e.hit.h)
  return { measure: box.index, event: ev ? ev.event : null }
}

/** Events in printed order, as cursors (skipping empty measures). */
export function cursorOrder(measures: readonly TabMeasure[]): TabCursor[] {
  return measures.flatMap((m, mi) => sortedEvents(m).map(({ i }) => ({ measure: mi, event: i })))
}

/** Step the cursor: by event (±1), or to the first event of the previous/next measure. */
export function stepCursor(
  measures: readonly TabMeasure[],
  at: TabCursor | null,
  move: 'prev' | 'next' | 'first' | 'last' | 'prevMeasure' | 'nextMeasure',
): TabCursor | null {
  const order = cursorOrder(measures)
  if (order.length === 0) return null
  const i = at ? order.findIndex((c) => c.measure === at.measure && c.event === at.event) : -1
  switch (move) {
    case 'first':
      return order[0]!
    case 'last':
      return order[order.length - 1]!
    case 'prev':
      return i < 0 ? order[0]! : order[Math.max(0, i - 1)]!
    case 'next':
      return i < 0 ? order[0]! : order[Math.min(order.length - 1, i + 1)]!
    case 'prevMeasure':
    case 'nextMeasure': {
      const cur = at?.measure ?? 0
      const dir = move === 'prevMeasure' ? -1 : 1
      // PageUp inside a measure goes to its start first.
      if (dir < 0 && at && i >= 0 && order[i - 1]?.measure === cur) return order.find((c) => c.measure === cur) ?? null
      for (let m = cur + dir; m >= 0 && m < measures.length; m += dir) {
        const c = order.find((o) => o.measure === m)
        if (c) return c
      }
      return at ?? order[0]!
    }
  }
}

// ── Words ────────────────────────────────────────────────────────────────────

export interface SpeechContext {
  setup: Setup
  tonality?: { tonic: NoteName; mode: ModeId }
  labels?: 'degree' | 'note'
  /** Beats are counted in the bar's beat (an eighth in 6/8), as describeEvent does. Default 4/4. */
  timeSignature?: { beats: number; unit: number }
  /** Semitones the tab is transposed: names are of the sounding pitch (in `tonality`, the sounding key). */
  transpose?: number
}

/** Ticks per spoken beat: the bar split into its printed beats. */
function beatOf(ctx: SpeechContext): number {
  const ts = ctx.timeSignature
  return ts && ts.beats > 0 ? barTicks(ts) / ts.beats : TICKS_PER_QUARTER
}

/** 'C#' → 'C sharp', 'Bb' → 'B flat', 'F##' → 'F double sharp'. */
export function spokenNote(name: string): string {
  const m = /^([A-G])(##|bb|#|b)?$/.exec(name)
  if (!m) return name
  const acc = { '': '', '#': ' sharp', b: ' flat', '##': ' double sharp', bb: ' double flat' }[m[2] ?? ''] ?? ''
  return m[1]! + acc
}

/** 'b3' → 'flat 3', '#4' → 'sharp 4', '5' → '5'. */
export function spokenDegree(d: string): string {
  return d.replace(/^bb/, 'double flat ').replace(/^b/, 'flat ').replace(/^##/, 'double sharp ').replace(/^#/, 'sharp ')
}

/** The note's name and degree, spelled for the key: { name: 'C', degree: 'b3' }. */
export function noteNames(n: TabNote, ctx: SpeechContext): { name: string; degree: string | null } {
  const pc = pitchClass(soundingMidi(ctx.setup, { string: n.string, fret: n.fret }) + (ctx.transpose ?? 0))
  const t = ctx.tonality
  if (!t) return { name: spell(pc), degree: null }
  const scale = MODES[t.mode].scale
  return { name: spellInScale(t.tonic, scale, pc), degree: scaleDegree(t.tonic, scale, pc) ?? intervalLabel(pcOf(t.tonic), pc) }
}

/** Printed label for a note: its degree (♭3) or name (C), as `labels` asks. */
export function noteLabel(n: TabNote, ctx: SpeechContext): string {
  const { name, degree } = noteNames(n, ctx)
  return prettyNote(ctx.labels === 'note' || !degree ? name : degree)
}

const fretWords = (fret: number) => (fret === 0 ? 'open' : `fret ${fret}`)

/** "string 3, fret 3, C, flat 3, pull-off from fret 5". */
export function noteWords(measures: readonly TabMeasure[], at: TabCursor, n: TabNote, ctx: SpeechContext): string {
  const parts = [`string ${n.string}, ${fretWords(n.fret)}`]
  if (n.muted) parts.push('muted')
  else {
    const { name, degree } = noteNames(n, ctx)
    const said = [spokenNote(name), ...(degree ? [spokenDegree(degree)] : [])]
    parts.push(...(ctx.labels === 'note' ? said : said.reverse()))
  }
  if (n.tie) parts.push('tied, held over')
  else if (n.technique) {
    const prev = previousOnString(measures, at.measure, at.event, n.string)
    const from = prev ? ` from ${fretWords(prev.note.fret)}` : ''
    parts.push(n.technique === 'hammer' ? `hammer-on${from}` : n.technique === 'pull' ? `pull-off${from}` : `slide${from}`)
  }
  return parts.join(', ')
}

/** Quarters of a beat, as counted aloud: "1 e and a". */
const SUBBEAT: Record<number, string> = { 0: '', 0.25: 'e', 0.5: 'and', 0.75: 'a' }

/** "beat 2", "beat 2 and", "beat 3 e", in beats of `beat` ticks (a quarter by default). */
export function beatWords(tick: number, beat = TICKS_PER_QUARTER): string {
  const n = Math.floor(tick / beat) + 1
  const within = tick - (n - 1) * beat
  const sub = SUBBEAT[within / beat]
  return sub === undefined ? `beat ${n}, tick ${within}` : sub ? `beat ${n} ${sub}` : `beat ${n}`
}

function valueWords(e: TabEvent): string {
  const v = noteValue(e.duration)
  const base = v.base === 192 ? 'whole note' : v.base === 96 ? 'half note' : v.dots && v.base === 48 ? 'quarter note' : v.dots && v.base === 24 ? 'eighth note' : ''
  if (!base) return ''
  return (v.dots === 1 ? 'dotted ' : v.dots === 2 ? 'double-dotted ' : '') + base
}

/** The notes of one event: "brush: string 1 open, …; string 2 open, …". */
export function eventNotesWords(measures: readonly TabMeasure[], at: TabCursor, ctx: SpeechContext): string {
  const e = measures[at.measure]?.events[at.event]
  if (!e) return ''
  const notes = [...e.notes].sort((a, b) => a.string - b.string).map((n) => noteWords(measures, at, n, ctx))
  const value = valueWords(e)
  return (e.brush ? 'brush: ' : '') + (notes.length ? notes.join('; ') : 'rest') + (value ? `, ${value}` : '')
}

/** The cursor's announcement: "Measure 1, beat 1: string 3, fret 3, flat 3, C". */
export function eventWords(measures: readonly TabMeasure[], at: TabCursor, ctx: SpeechContext): string {
  const m = measures[at.measure]
  const e = m?.events[at.event]
  if (!m || !e) return ''
  return `Measure ${m.number}, ${beatWords(e.tick, beatOf(ctx))}: ${eventNotesWords(measures, at, ctx)}`
}

/**
 * One sentence per measure for "Notes as text": "Measure 9, B part, 2nd ending, repeat starts.
 * Beat 1: string 2, fret 2, …; and: …. Beat 2: …"
 */
export function measureWords(
  measures: readonly TabMeasure[],
  index: number,
  ctx: SpeechContext,
  parts?: readonly { start: number; label: string }[],
): string {
  const m = measures[index]
  if (!m) return ''
  const head = [`Measure ${m.number}`]
  const part = parts?.find((p) => p.start === index)?.label ?? m.label
  if (part) head.push(/^[A-Z]$/.test(part) ? `${part} part` : part)
  if (m.endings?.length) head.push(`${m.endings.map(ordinal).join(' and ')} ending`)
  if (m.repeatStart) head.push('repeat starts')
  const beats: string[] = []
  const beat = beatOf(ctx)
  const after = (tick: number) => beatWords(tick, beat).split(' ').slice(2).join(' ')
  let curBeat = -1
  for (const { e, i } of sortedEvents(m)) {
    const b = Math.floor(e.tick / beat)
    const words = eventNotesWords(measures, { measure: index, event: i }, ctx)
    if (b !== curBeat) {
      const lead = e.tick % beat === 0 ? `Beat ${b + 1}` : `Beat ${b + 1} ${after(e.tick)}`
      beats.push(`${lead}: ${words}`)
      curBeat = b
    } else beats[beats.length - 1] += `; ${after(e.tick) || 'then'}: ${words}`
  }
  const tail = m.repeatEnd ? [m.repeatTimes && m.repeatTimes > 2 ? `Repeat ends, play ${m.repeatTimes} times.` : 'Repeat ends.'] : []
  const body = beats.length ? beats.map((b) => `${b}.`) : ['Rest.']
  return [`${head.join(', ')}.`, ...body, ...tail].join(' ')
}

function ordinal(n: number): string {
  const s = n % 100 >= 11 && n % 100 <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th')
  return `${n}${s}`
}
