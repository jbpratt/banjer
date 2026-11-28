// Pitch measurement for the ear tests. Not used by the app.

/** Frequency from interpolated upward zero crossings over the middle of the signal. */
export function zeroCrossingHz(x: Float32Array, sr: number): number {
  const from = Math.floor(x.length * 0.2)
  const to = Math.floor(x.length * 0.8)
  let first = -1
  let last = -1
  let count = 0
  for (let i = from; i < to; i++) {
    const a = x[i]!
    const b = x[i + 1]!
    if (a < 0 && b >= 0) {
      const t = i + -a / (b - a)
      if (first < 0) first = t
      last = t
      count++
    }
  }
  return ((count - 1) * sr) / (last - first)
}

/** Fundamental by autocorrelation (parabolic peak) on a window from the middle. */
export function autocorrHz(x: Float32Array, sr: number, lo = 60, hi = 1000): number {
  const n = Math.min(4096, Math.floor(x.length / 3))
  const start = Math.floor((x.length - n) / 2)
  const minLag = Math.floor(sr / hi)
  const maxLag = Math.ceil(sr / lo)
  const r = (lag: number) => {
    let s = 0
    for (let i = 0; i < n - maxLag; i++) s += x[start + i]! * x[start + i + lag]!
    return s
  }
  const rs = new Float64Array(maxLag + 2)
  for (let lag = minLag - 1; lag <= maxLag + 1; lag++) rs[lag] = r(lag)
  // The first lag that comes close to the global peak, so an octave-down lag doesn't win.
  let peak = 0
  for (let lag = minLag; lag <= maxLag; lag++) peak = Math.max(peak, rs[lag]!)
  let best = minLag
  for (let lag = minLag; lag <= maxLag; lag++) {
    if (rs[lag]! >= 0.9 * peak && rs[lag]! >= rs[lag - 1]! && rs[lag]! >= rs[lag + 1]!) {
      best = lag
      break
    }
  }
  const a = rs[best - 1]!
  const b = rs[best]!
  const c = rs[best + 1]!
  const shift = (0.5 * (a - c)) / (a - 2 * b + c)
  return sr / (best + shift)
}
