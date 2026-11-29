// Page prep (merged text, rect hairlines as segments) and staff detection (algorithm.md §1–2).
import type { Curve, Fill, PagePrimitives, TextRun } from '../pdf/types.ts'
import { chain, mean } from './util.ts'

export interface Txt {
  text: string
  /** Trimmed. */
  t: string
  x: number
  y: number
  w: number
  size: number
  font: string
  /** `font@size`, the key the digit font is found by. */
  key: string
  cx: number
  /** Centre of the cap height (baseline − 0.36 em): where a digit "sits". */
  capC: number
}

export interface Seg {
  x1: number
  y1: number
  x2: number
  y2: number
  /** Extents. */
  xa: number
  xb: number
  ya: number
  yb: number
  len: number
  lw: number
  path: number
  closed: boolean
  /** A thin filled rect read as a line. */
  fromFill: boolean
  vertical: boolean
  horizontal: boolean
}

export interface Prepped {
  index: number
  width: number
  height: number
  texts: Txt[]
  segs: Seg[]
  fills: (Fill & { converted: boolean })[]
  curves: Curve[]
}

export interface Staff {
  /** 0-based page. */
  page: number
  /** 1-based among this page's staves (tab and otherwise, before classification). */
  lines: number[]
  top: number
  bottom: number
  x0: number
  x1: number
  s: number
}

const fontKey = (font: string, size: number) => `${font}@${size.toFixed(2)}`

export function toTxt(r: TextRun): Txt {
  const t = r.text.trim()
  // Trim leading whitespace out of the x position (advance ≈ 0.28 em per space).
  const lead = r.text.length - r.text.trimStart().length
  const trail = r.text.length - r.text.trimEnd().length
  const per = r.text.length ? r.width / r.text.length : 0
  const x = r.x + lead * per
  const w = Math.max(0, r.width - (lead + trail) * per)
  return { text: r.text, t, x, y: r.y, w, size: r.size, font: r.font, key: fontKey(r.font, r.size), cx: x + w / 2, capC: r.y - 0.36 * r.size }
}

/** Join runs a driver split glyph by glyph: same font and baseline, touching. */
export function mergeTexts(runs: readonly TextRun[]): Txt[] {
  const out: TextRun[] = []
  const sorted = [...runs].sort((a, b) => a.y - b.y || a.x - b.x)
  for (const r of sorted) {
    const prev = out[out.length - 1]
    if (
      prev &&
      prev.font === r.font &&
      Math.abs(prev.size - r.size) < 0.01 * r.size &&
      Math.abs(prev.y - r.y) < 0.05 * r.size &&
      r.x - (prev.x + prev.width) > -0.1 * r.size &&
      r.x - (prev.x + prev.width) < 0.15 * r.size &&
      /\S$/.test(prev.text) && /^\S/.test(r.text)
    ) {
      out[out.length - 1] = { ...prev, text: prev.text + r.text, width: r.x + r.width - prev.x }
    } else {
      out.push(r)
    }
  }
  return out.map(toTxt)
}

function seg(x1: number, y1: number, x2: number, y2: number, lw: number, path: number, closed: boolean, fromFill: boolean): Seg {
  const dx = Math.abs(x2 - x1)
  const dy = Math.abs(y2 - y1)
  const len = Math.hypot(dx, dy)
  return {
    x1, y1, x2, y2,
    xa: Math.min(x1, x2), xb: Math.max(x1, x2), ya: Math.min(y1, y2), yb: Math.max(y1, y2),
    len, lw, path, closed, fromFill,
    vertical: dx <= Math.max(0.05, 0.01 * len),
    horizontal: dy <= Math.max(0.05, 0.01 * len),
  }
}

export function prepPage(p: PagePrimitives, index: number): Prepped {
  const segs: Seg[] = []
  const seen = new Set<string>()
  for (const s of p.segments) {
    const k = [s.x1, s.y1, s.x2, s.y2, s.lineWidth].map((v) => v.toFixed(2)).join(',')
    if (seen.has(k)) continue // drawn twice
    seen.add(k)
    segs.push(seg(s.x1, s.y1, s.x2, s.y2, s.lineWidth, s.path, s.closed, false))
  }
  const fills = p.fills.map((f) => {
    // Hairlines drawn as filled rects (common on Windows drivers) become segments too.
    const short = Math.min(f.w, f.h)
    const long = Math.max(f.w, f.h)
    const converted = f.rect && short < 1.5 && long >= 5 * Math.max(short, 0.05)
    if (converted) {
      if (f.w >= f.h) segs.push(seg(f.x, f.y + f.h / 2, f.x + f.w, f.y + f.h / 2, f.h, f.path, false, true))
      else segs.push(seg(f.x + f.w / 2, f.y, f.x + f.w / 2, f.y + f.h, f.w, f.path, false, true))
    }
    return { ...f, converted }
  })
  return { index, width: p.width, height: p.height, texts: mergeTexts(p.texts), segs, fills, curves: p.curves }
}

export interface StaffScan {
  staves: Staff[]
  /** Equally spaced runs that aren't 5 lines (4-string or guitar staves). */
  odd: { page: number; lines: number }[]
}

/** Runs of 5 equally spaced long horizontal lines sharing an x-extent. */
export function findStaves(page: Prepped): StaffScan {
  const minLen = 0.15 * page.width
  // Staff lines broken around digits (no knockouts): join collinear pieces first.
  const horiz = page.segs.filter((s) => s.horizontal && s.len > 1)
  const rows = chain(horiz, (s) => (s.y1 + s.y2) / 2, 0.1)
  const long: { y: number; x0: number; x1: number }[] = []
  for (const row of rows) {
    const pieces = [...row].sort((a, b) => a.xa - b.xa)
    // Only pieces drawn alike join (a thick bar's outline touching the line must not stretch it).
    const runs: { x0: number; x1: number; ys: number[]; lw: number }[] = []
    for (const p of pieces) {
      const cur = runs.find((r) => p.xa - r.x1 < 16 && Math.abs(p.lw - r.lw) <= 0.25 * Math.max(p.lw, r.lw, 0.1))
      if (cur) {
        cur.x1 = Math.max(cur.x1, p.xb)
        cur.ys.push((p.y1 + p.y2) / 2)
      } else {
        runs.push({ x0: p.xa, x1: p.xb, ys: [(p.y1 + p.y2) / 2], lw: p.lw })
      }
    }
    for (const r of runs) if (r.x1 - r.x0 > minLen) long.push({ y: mean(r.ys), x0: r.x0, x1: r.x1 })
  }
  // Bucket by x-extent.
  const buckets: { x0: number; x1: number; ys: number[] }[] = []
  for (const l of long) {
    const b = buckets.find((b) => Math.abs(b.x0 - l.x0) < 1 && Math.abs(b.x1 - l.x1) < 1)
    if (b) b.ys.push(l.y)
    else buckets.push({ x0: l.x0, x1: l.x1, ys: [l.y] })
  }
  const staves: Staff[] = []
  const odd: StaffScan['odd'] = []
  for (const b of buckets) {
    const ys = [...b.ys].sort((p, q) => p - q).filter((y, i, a) => i === 0 || y - (a[i - 1] ?? 0) > 0.3)
    let run: number[] = []
    const close = () => {
      if (run.length === 5) {
        const gaps = run.slice(1).map((y, i) => y - (run[i] ?? 0))
        staves.push({ page: page.index, lines: run, top: run[0] ?? 0, bottom: run[4] ?? 0, x0: b.x0, x1: b.x1, s: mean(gaps) })
      } else if (run.length === 4 || run.length === 6) {
        odd.push({ page: page.index, lines: run.length })
      }
    }
    for (let i = 0; i < ys.length; i++) {
      const y = ys[i] ?? 0
      if (run.length === 0) {
        run = [y]
        continue
      }
      const g = y - (run[run.length - 1] ?? 0)
      const runGap = run.length >= 2 ? (run[1] ?? 0) - (run[0] ?? 0) : g
      if (g >= 3 && g <= 20 && Math.abs(g - runGap) <= 0.1 * runGap) {
        run.push(y)
      } else {
        close()
        const prev = run[run.length - 1] ?? y
        run = g >= 3 && g <= 20 ? [prev, y] : [y]
      }
    }
    close()
  }
  staves.sort((a, b) => a.top - b.top || a.x0 - b.x0)
  return { staves, odd }
}
