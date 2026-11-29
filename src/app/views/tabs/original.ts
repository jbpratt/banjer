// Pure geometry for the Original strip: which printed line holds a measure, and the crop.
import type { TabMeasure } from '../../../domain/types.ts'

/** A region of a page in PDF points from its top-left. */
export interface Crop {
  x: number
  y: number
  width: number
  height: number
}

/**
 * Room around the staff band: above it for H/P letters (`marks`), more on a line with a volta
 * bracket (`top`), below it for stems. Only as much as those need, so the page header and the
 * line above don't bleed into the strip.
 */
export const PAD = { top: 30, marks: 10, bottom: 26, side: 8 } as const

/**
 * The printed line (page and staff) holding measure `index`, with the printed-order indexes of
 * every measure on it; null if that measure wasn't placed on a page.
 */
export function lineOf(measures: readonly TabMeasure[], index: number): { page: number; staff: number; indexes: number[] } | null {
  const src = measures[index]?.source
  if (!src) return null
  const indexes: number[] = []
  measures.forEach((m, i) => {
    if (m.source && m.source.page === src.page && m.source.staff === src.staff) indexes.push(i)
  })
  return { page: src.page, staff: src.staff, indexes }
}

/** The union of a line's measure boxes, padded (volta room only where there's an ending), inside the page. */
export function lineCrop(line: readonly TabMeasure[], page: { width: number; height: number }): Crop {
  let x0 = Infinity
  let y0 = Infinity
  let x1 = -Infinity
  let y1 = -Infinity
  let volta = false
  for (const m of line) {
    const s = m.source
    if (!s) continue
    if (m.endings?.length) volta = true
    x0 = Math.min(x0, s.x)
    y0 = Math.min(y0, s.y)
    x1 = Math.max(x1, s.x + s.width)
    y1 = Math.max(y1, s.y + s.height)
  }
  if (!Number.isFinite(x0)) return { x: 0, y: 0, width: page.width, height: page.height }
  const x = Math.max(0, x0 - PAD.side)
  const y = Math.max(0, y0 - (volta ? PAD.top : PAD.marks))
  return { x, y, width: Math.min(page.width, x1 + PAD.side) - x, height: Math.min(page.height, y1 + PAD.bottom) - y }
}
