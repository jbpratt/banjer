// Min/max reduction for drawing a waveform. Pure.

export interface Peaks {
  /** Lowest sample in each column. */
  min: Float32Array<ArrayBuffer>
  /** Highest sample in each column. */
  max: Float32Array<ArrayBuffer>
}

/**
 * Reduce samples [from, to) to `columns` min/max pairs, column i covering an equal share of
 * the range. When there are more columns than samples, each column takes its nearest sample,
 * so the shape still fills the width. Out-of-range bounds are clamped.
 */
export function peaks(samples: Float32Array, columns: number, from = 0, to = samples.length): Peaks {
  const n = Math.max(0, Math.floor(columns))
  const min = new Float32Array(n)
  const max = new Float32Array(n)
  const a = Math.min(samples.length, Math.max(0, Math.floor(from)))
  const b = Math.min(samples.length, Math.max(a, Math.floor(to)))
  const len = b - a
  if (len === 0 || n === 0) return { min, max }
  for (let c = 0; c < n; c++) {
    let lo = a + Math.floor((c * len) / n)
    let hi = a + Math.floor(((c + 1) * len) / n)
    if (hi <= lo) {
      lo = Math.min(b - 1, a + Math.floor(((c + 0.5) * len) / n))
      hi = lo + 1
    }
    let mn = Infinity
    let mx = -Infinity
    for (let i = lo; i < hi; i++) {
      const v = samples[i]!
      if (v < mn) mn = v
      if (v > mx) mx = v
    }
    min[c] = mn
    max[c] = mx
  }
  return { min, max }
}
