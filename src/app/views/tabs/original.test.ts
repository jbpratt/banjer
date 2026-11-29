import { describe, expect, it } from 'vitest'
import type { TabMeasure } from '../../../domain/types.ts'
import { PAD, lineCrop, lineOf } from './original.ts'

const m = (number: number, staff: number, x: number, page = 1): TabMeasure => ({
  number,
  length: 192,
  events: [],
  source: { page, staff, x, y: 88 + (staff - 1) * 95, width: 120, height: 32 },
})

describe('original strip geometry', () => {
  const measures = [m(1, 1, 48), m(2, 1, 168), m(3, 1, 288), m(4, 2, 48), m(5, 2, 168), m(6, 1, 48, 2)]

  it('finds the printed line holding a measure', () => {
    expect(lineOf(measures, 1)).toEqual({ page: 1, staff: 1, indexes: [0, 1, 2] })
    expect(lineOf(measures, 4)).toEqual({ page: 1, staff: 2, indexes: [3, 4] })
    expect(lineOf(measures, 5)).toEqual({ page: 2, staff: 1, indexes: [5] })
    expect(lineOf([{ number: 1, length: 192, events: [] }], 0)).toBeNull()
    expect(lineOf(measures, 99)).toBeNull()
  })

  it('crops to the union of the line’s boxes, padded, inside the page', () => {
    const line = [0, 1, 2].map((i) => measures[i]!)
    expect(lineCrop(line, { width: 612, height: 792 })).toEqual({
      x: 48 - PAD.side,
      y: 88 - PAD.top,
      width: 360 + 2 * PAD.side,
      height: 32 + PAD.top + PAD.bottom,
    })
    expect(lineCrop(line, { width: 410, height: 100 })).toEqual({ x: 40, y: 58, width: 370, height: 42 })
  })
})
