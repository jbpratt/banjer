// Test-only: draws a Tab the way TablEdit lays out banjo tab (see the reader's algorithm notes),
// through a Sink, so the same drawing feeds the recognizer as synthetic primitives (sinks.ts) or
// as a real PDF (pdfWriter.ts). Coordinates are PDF points from the top-left, y down.
import type { Tab, TabEvent, TabMeasure, StringNum } from '../../domain/types.ts'
import { TUNINGS } from '../../theory/tunings.ts'

export type FontStyle = 'regular' | 'bold'
export type Pt = [number, number]

export interface Sink {
  page(width: number, height: number): void
  text(str: string, x: number, baseline: number, size: number, font: FontStyle): void
  /** A stroked polyline (closed: a box). */
  line(points: Pt[], width: number, closed?: boolean): void
  fillRect(x: number, y: number, w: number, h: number, white?: boolean): void
  fillPoly(points: Pt[]): void
  /** A stroked circle (four cubics). */
  circle(cx: number, cy: number, r: number, width: number): void
  /** A filled circle. */
  dot(cx: number, cy: number, r: number): void
  /** One stroked cubic from (x0, y) to (x1, y) bulging by `lift` (negative = up). */
  arc(x0: number, x1: number, y: number, lift: number, width: number): void
}

export interface DrawOptions {
  perSystem?: number
  systemsPerPage?: number
  /** Print the time signature at the start. */
  timeSignature?: boolean
  /** Draw a small mark where a gap (rest) is. */
  rests?: boolean
  /** A 5-line notation staff with note heads above each tab staff. */
  notation?: boolean
  /** How slides are drawn. */
  slides?: 'arc' | 'line'
  /** Leave out the stems, beams and circles (rhythm hidden). */
  noRhythm?: boolean
  /** Print measure numbers on every system start (default) with this offset added. */
  numberOffset?: number
  /** Header lines under the title (default: the tab's subtitle). */
  headerLines?: string[]
  /** Text drawn above system 1 (e.g. a tempo). */
  aboveFirst?: string
  /** Text drawn just after the last repeat end ("x3"). */
  repeatText?: string
}

// Helvetica advance widths (per 1000 em), close enough for layout.
const W: Record<string, number> = { ' ': 278, '.': 278, ',': 278, '-': 333, '(': 333, ')': 333, '/': 278, x: 500, i: 222, l: 222, I: 278, f: 278, t: 278, r: 333, j: 222, m: 833, w: 722, M: 833, W: 944 }
export function measure(str: string, size: number, font: FontStyle): number {
  let w = 0
  for (const ch of str) w += /[0-9]/.test(ch) ? 556 : (W[ch] ?? (/[A-Z]/.test(ch) ? 667 : 556)) + (font === 'bold' && !/[0-9]/.test(ch) ? 30 : 0)
  return (w * size) / 1000
}

const S = 8 // staff spacing
const X0 = 48
const X1 = 564

export function drawTab(tab: Tab, sink: Sink, opts: DrawOptions = {}): void {
  const perSystem = opts.perSystem ?? 4
  const systemsPerPage = opts.systemsPerPage ?? 6
  const digitSize = 1.167 * S
  const smallSize = 0.917 * S
  const systems: TabMeasure[][] = []
  for (let i = 0; i < tab.measures.length; i += perSystem) systems.push(tab.measures.slice(i, i + perSystem))

  const lastOn = new Map<StringNum, { x: number; fret: number }>()
  let pageTop = 0
  systems.forEach((sys, si) => {
    const onPage = si % systemsPerPage
    if (onPage === 0) {
      sink.page(612, 792)
      pageTop = si === 0 ? 120 : 60
      if (si === 0) header(tab, sink, opts)
    }
    const top = pageTop + onPage * (opts.notation ? 16 : 11.8) * S + (opts.notation ? 6 * S : 0)
    const lines = [0, 1, 2, 3, 4].map((k) => top + k * S)
    const bottom = top + 4 * S
    const lineY = (string: number) => lines[string - 1] ?? top
    const base = bottom + 1.66 * S
    const first = si === 0
    const x1 = sys.length === perSystem ? X1 : X0 + ((X1 - X0) * sys.length) / perSystem

    for (const y of lines) sink.line([[X0, y], [x1, y]], 0.44)
    if (opts.notation) {
      for (let k = 0; k < 5; k++) sink.line([[X0, top - 6 * S + k * S * 0.9], [x1, top - 6 * S + k * S * 0.9]], 0.44)
    }
    const bar = (x: number, w = 1.335) => sink.line([[x, top], [x, bottom]], w)
    bar(X0)
    if (!first) {
      const n = String((sys[0]?.number ?? 1) + (opts.numberOffset ?? 0))
      sink.text(n, X0 + 0.7 - measure(n, smallSize, 'regular') / 2, top - S / 3, smallSize, 'regular')
    }
    if (first) {
      const labels = [...TUNINGS[tab.setup.tuning].short.match(/[A-Ga-g][#b]?/g) ?? []].reverse().map((l) => l.toUpperCase())
      labels.forEach((l, k) => sink.text(l, X0 + 1.4 * S - measure(l, digitSize, 'bold') / 2, (lines[k] ?? 0) + S / 3, digitSize, 'bold'))
      if (opts.timeSignature) {
        const big = 2 * S
        sink.text(String(tab.timeSignature.beats), X0 + 3 * S, top + 1.0 * S + 0.36 * big, big, 'bold')
        sink.text(String(tab.timeSignature.unit), X0 + 3 * S, top + 3.0 * S + 0.36 * big, big, 'bold')
      }
      if (opts.aboveFirst) sink.text(opts.aboveFirst, X0, top - 5 * S, smallSize, 'regular')
    }
    const lead = first ? (opts.timeSignature ? 6 * S : 3.5 * S) : 1.5 * S
    const width = (x1 - X0) / sys.length
    const dots = (x: number) => {
      sink.dot(x, top + 1.5 * S, 0.1667 * S)
      sink.dot(x, top + 2.5 * S, 0.1667 * S)
    }

    sys.forEach((m, mi) => {
      const mx0 = X0 + mi * width
      const mx1 = mx0 + width
      const left = mx0 + (mi === 0 ? lead : 1.5 * S)
      const usable = mx1 - 1.2 * S - left
      const xOf = (tick: number) => left + (tick / m.length) * usable

      // Left bar marks for a repeat start.
      if (m.repeatStart) {
        if (mi === 0) {
          sink.fillRect(mx0 - 2, top, 2, 4 * S)
          bar(mx0 + 1.33, 0.667)
          dots(mx0 + 4.66)
        } else if (!sys[mi - 1]?.repeatEnd) {
          sink.fillRect(mx0 + 0.67, top, 2, 4 * S)
          bar(mx0 + 4, 0.667)
          dots(mx0 + 6.7)
        } else {
          bar(mx0 + 2.6, 0.667)
          dots(mx0 + 5.3)
        }
      }
      // Right bar.
      const lastOverall = m === tab.measures[tab.measures.length - 1]
      if (m.repeatEnd || lastOverall) {
        if (m.repeatEnd) dots(mx1 - 5.5)
        bar(mx1 - 3.34, 0.667)
        sink.fillRect(mx1 - 1.33, top, 2, 4 * S)
      }
      bar(mx1)
      if (m.repeatEnd && opts.repeatText) sink.text(opts.repeatText, mx1 - 2 * S, top - 1.2 * S, smallSize, 'regular')

      // Voltas.
      if (m.endings?.length) {
        const closed = !!m.repeatEnd
        const end = closed ? mx1 - 0.33 * S : mx1
        const hook = mx0 + 0.67
        sink.line(closed ? [[hook, top - 2 * S], [hook, top - 3 * S], [end, top - 3 * S], [end, top - 2 * S]] : [[hook, top - 2 * S], [hook, top - 3 * S], [end, top - 3 * S]], 0.44)
        sink.text(m.endings.map((n) => `${n}.`).join(', '), hook + 0.33 * S, top - 2.08 * S, digitSize, 'bold')
      }
      // Section label, boxed.
      if (m.label) {
        const size = 1.2 * S
        const w = measure(m.label, size, 'bold')
        const bx = mx0 + 1 * S
        const by = top - 4.2 * S
        sink.text(m.label, bx, by, size, 'bold')
        const pad = 0.25 * S
        sink.line([[bx - pad, by - 0.75 * size], [bx + w + pad, by - 0.75 * size], [bx + w + pad, by + pad], [bx - pad, by + pad]], 0.44, true)
      }

      // Notes.
      const evs = m.events
      const stemX: number[] = []
      evs.forEach((e) => stemX.push(xOf(e.tick)))
      const written = evs.map((e) => parseDuration(e.duration))
      // Beam groups: consecutive beamed notes within one beat.
      const groups: number[][] = []
      evs.forEach((e, i) => {
        const w = written[i]
        if (!w || w.beams === 0) return
        const g = groups[groups.length - 1]
        const prev = g?.[g.length - 1]
        if (g && prev === i - 1 && Math.floor((evs[prev]?.tick ?? 0) / 48) === Math.floor(e.tick / 48)) g.push(i)
        else groups.push([i])
      })
      evs.forEach((e, i) => {
        const cx = stemX[i] ?? 0
        const w = written[i]
        const circled = !!w && w.value >= 96
        for (const n of e.notes) {
          const str = n.muted ? 'x' : String(n.fret)
          const tw = measure(str, digitSize, 'bold')
          if (!circled) sink.fillRect(cx - tw / 2 - 0.1, lineY(n.string) - S / 2 - 0.6, tw + 0.2, S + 1.2, true) // knockout
          sink.text(str, cx - tw / 2, lineY(n.string) + S / 3, digitSize, 'bold')
          if (circled && !opts.noRhythm) sink.circle(cx, lineY(n.string), 0.583 * S, 0.334)
          if (opts.notation) sink.dot(cx, top - 6 * S + 2 * S * 0.9, 0.6 * S)
        }
        // Techniques: an arc from the previous note on this string.
        for (const n of e.notes) {
          const prev = lastOn.get(n.string)
          // Across a system break, the arc starts at the system's left edge.
          const from = prev && prev.x > cx ? { x: X0 - 0.2 * S, fret: prev.fret } : prev
          if (from && (n.technique || n.tie)) {
            const y = lineY(n.string) - 0.583 * S
            if (n.technique === 'slide' && opts.slides === 'line') {
              const fw = measure(String(from.fret), digitSize, 'bold')
              const tw = measure(String(n.fret), digitSize, 'bold')
              sink.line([[from.x + fw / 2 + 0.6, lineY(n.string) + 0.2 * S], [cx - tw / 2 - 0.6, lineY(n.string) - 0.5 * S]], 0.44)
            } else {
              sink.arc(from.x, cx, y, -0.5 * S, 0.667)
              const label = n.technique === 'hammer' ? 'H' : n.technique === 'pull' ? 'P' : n.technique === 'slide' ? 'SL' : ''
              if (label) {
                const lw = measure(label, smallSize, 'regular')
                sink.text(label, (from.x + cx) / 2 - lw / 2, y - 0.375 * S - 0.458 * S, smallSize, 'regular')
              }
            }
          }
        }
        for (const n of e.notes) lastOn.set(n.string, { x: cx, fret: n.fret })
        // Brush arrow.
        if (e.brush) {
          const ys = e.notes.map((n) => lineY(n.string))
          const ax = cx - measure('0', digitSize, 'bold') / 2 - 0.9 * S
          const ya = Math.min(...ys) - 0.4 * S
          sink.line([[ax, ya], [ax, Math.max(...ys) + 0.4 * S]], 0.44)
          sink.fillPoly([[ax, ya - 0.5 * S], [ax - 0.3 * S, ya], [ax + 0.3 * S, ya]])
        }
        if (!w || opts.noRhythm) return
        const lowest = Math.max(...e.notes.map((n) => lineY(n.string)))
        if (w.value === 192) {
          // whole: circle only
        } else if (w.value === 96) {
          sink.line([[cx, base], [cx, base - 1 * S]], 0.44)
        } else {
          sink.line([[cx, base], [cx, lowest + S / 3 + 0.25 * S]], 0.44)
        }
        if (w.dotted) {
          if (w.value === 192) sink.dot(cx + 0.95 * S, lineY(e.notes[0]?.string ?? 3), 0.15 * S)
          else sink.dot(cx + 0.5 * S, base - 0.5 * S, 0.15 * S)
        }
        const inGroup = groups.find((g) => g.includes(i))
        if (w.beams > 0 && (!inGroup || inGroup.length === 1)) {
          for (let f = 0; f < w.beams; f++) sink.line([[cx, base - f * 0.45 * S], [cx + 0.7 * S, base - f * 0.45 * S - 0.7 * S]], 0.44)
        }
      })
      for (const g of groups) {
        if (g.length < 2) continue
        const xs = g.map((i) => stemX[i] ?? 0)
        const xa = xs[0] ?? 0
        const xb = xs[xs.length - 1] ?? 0
        sink.fillRect(xa, base, xb - xa, 0.667)
        // Deeper levels over runs that need them; a lone one gets a stub.
        for (let level = 2; level <= 4; level++) {
          const y = base - (level - 1) * 0.45 * S
          let run: number[] = []
          const flush = () => {
            if (run.length >= 2) sink.fillRect(stemX[run[0] ?? 0] ?? 0, y, (stemX[run[run.length - 1] ?? 0] ?? 0) - (stemX[run[0] ?? 0] ?? 0), 0.667)
            else if (run.length === 1) {
              const k = run[0] ?? 0
              const x = stemX[k] ?? 0
              const isLast = k === g[g.length - 1]
              sink.fillRect(isLast ? x - 0.8 * S : x, y, 0.8 * S, 0.667)
            }
            run = []
          }
          for (const i of g) {
            if ((written[i]?.beams ?? 0) >= level) run.push(i)
            else flush()
          }
          flush()
        }
        const tup = g.every((i) => written[i]?.triplet)
        if (tup) sink.text('3', (xa + xb) / 2 - measure('3', smallSize, 'regular') / 2, base + 1.5 * S, smallSize, 'regular')
      }
      // Rest marks in gaps.
      if (opts.rests) {
        let t = 0
        evs.forEach((e) => {
          if (e.tick > t) sink.fillRect(xOf(t) + 0.2 * S, bottom + 0.6 * S, 0.5 * S, 0.9 * S)
          t = e.tick + e.duration
        })
        if (t < m.length && evs.length) sink.fillRect(xOf(t) + 0.2 * S, bottom + 0.6 * S, 0.5 * S, 0.9 * S)
      }
    })
    bar(x1)
  })
}

function header(tab: Tab, sink: Sink, opts: DrawOptions) {
  const centre = (X0 + X1) / 2
  const titleSize = 1.58 * S
  sink.text(tab.title, centre - measure(tab.title, titleSize, 'bold') / 2, 50, titleSize, 'bold')
  const subs = opts.headerLines ?? (tab.subtitle ? [tab.subtitle] : [])
  subs.forEach((l, i) => sink.text(l, centre - measure(l, 1.33 * S, 'regular') / 2, 64 + i * 12, 1.33 * S, 'regular'))
  if (tab.author) {
    const a = `Tab by ${tab.author}`
    sink.text(a, X1 - measure(a, 0.917 * S, 'regular'), 74 + Math.max(0, subs.length - 1) * 12, 0.917 * S, 'regular')
  }
}

export interface Written {
  value: number
  beams: number
  dotted: boolean
  triplet: boolean
}

/** Ticks → the written note: value, beam count, dot, triplet. */
export function parseDuration(d: number): Written | null {
  for (const value of [192, 96, 48, 24, 12, 6]) {
    const beams = value >= 48 ? 0 : Math.round(Math.log2(48 / value))
    if (d === value) return { value, beams, dotted: false, triplet: false }
    if (d === value * 1.5) return { value, beams, dotted: true, triplet: false }
    if (d === (value * 2) / 3) return { value, beams, dotted: false, triplet: true }
  }
  return null
}

export type { TabEvent }
