// A real-input radix-2 FFT and the Hann window. Pure; tables are cached per size.

interface Tables {
  /** Bit-reversal permutation for the half-size complex FFT. */
  rev: Uint32Array
  /** Twiddles e^{-2πik/N} for k < N/2: the half-size FFT uses every other one. */
  cos: Float64Array
  sin: Float64Array
}

const tables = new Map<number, Tables>()
const windows = new Map<number, Float32Array>()

export function isPowerOfTwo(n: number): boolean {
  return Number.isInteger(n) && n >= 2 && (n & (n - 1)) === 0
}

/** The smallest power of two ≥ n (and ≥ 2). */
export function nextPowerOfTwo(n: number): number {
  let p = 2
  while (p < n) p *= 2
  return p
}

function tablesFor(n: number): Tables {
  let t = tables.get(n)
  if (t) return t
  const m = n / 2
  const bits = Math.log2(m)
  const rev = new Uint32Array(m)
  for (let i = 0; i < m; i++) {
    let r = 0
    for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b)
    rev[i] = r
  }
  const cos = new Float64Array(m)
  const sin = new Float64Array(m)
  for (let k = 0; k < m; k++) {
    cos[k] = Math.cos((2 * Math.PI * k) / n)
    sin[k] = Math.sin((2 * Math.PI * k) / n)
  }
  t = { rev, cos, sin }
  tables.set(n, t)
  return t
}

/** Symmetric Hann window of length n (cached; don't mutate). */
export function hann(n: number): Float32Array {
  let w = windows.get(n)
  if (w) return w
  w = new Float32Array(n)
  if (n === 1) w[0] = 1
  for (let i = 0; i < n && n > 1; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1))
  windows.set(n, w)
  return w
}

export interface Spectrum {
  /** Real and imaginary parts of bins 0..n/2 (n/2 + 1 bins). */
  re: Float64Array
  im: Float64Array
}

/**
 * The DFT of a real signal of length `n` (a power of two): `x` is zero-padded or truncated
 * to n, optionally multiplied by `window` (applied to the first window.length samples).
 * Computed as a half-size complex FFT of the even/odd samples, then split.
 */
export function realFft(x: ArrayLike<number>, n: number, window?: ArrayLike<number>): Spectrum {
  if (!isPowerOfTwo(n)) throw new Error(`realFft: size ${n} is not a power of two`)
  const m = n / 2
  const { rev, cos, sin } = tablesFor(n)
  const zr = new Float64Array(m)
  const zi = new Float64Array(m)
  const len = Math.min(x.length, n)
  for (let i = 0; i < len; i++) {
    const v = window ? (i < window.length ? x[i]! * window[i]! : 0) : x[i]!
    const k = rev[i >> 1]!
    if (i & 1) zi[k] = v
    else zr[k] = v
  }
  // Iterative radix-2 butterflies over m points; twiddle for stage size s is e^{-2πij/s} = table[j·n/s].
  for (let size = 2; size <= m; size *= 2) {
    const half = size / 2
    const step = n / size
    for (let start = 0; start < m; start += size) {
      for (let j = 0; j < half; j++) {
        const wr = cos[j * step]!
        const wi = -sin[j * step]!
        const a = start + j
        const b = a + half
        const br = zr[b]! * wr - zi[b]! * wi
        const bi = zr[b]! * wi + zi[b]! * wr
        zr[b] = zr[a]! - br
        zi[b] = zi[a]! - bi
        zr[a] = zr[a]! + br
        zi[a] = zi[a]! + bi
      }
    }
  }
  const re = new Float64Array(m + 1)
  const im = new Float64Array(m + 1)
  for (let k = 0; k <= m; k++) {
    const a = k % m
    const b = (m - k) % m
    const er = (zr[a]! + zr[b]!) / 2
    const ei = (zi[a]! - zi[b]!) / 2
    const or = (zi[a]! + zi[b]!) / 2
    const oi = -(zr[a]! - zr[b]!) / 2
    const c = k < m ? cos[k]! : -1
    const s = k < m ? sin[k]! : 0
    re[k] = er + c * or + s * oi
    im[k] = ei + c * oi - s * or
  }
  return { re, im }
}

/**
 * Magnitudes of bins 0..n/2 of a Hann-windowed frame (window length = frame length, zero-padded
 * to n), scaled so a full-scale sine reads about 1 in its peak bin.
 */
export function magnitudes(frame: ArrayLike<number>, n: number): Float64Array {
  const w = hann(Math.min(frame.length, n))
  const { re, im } = realFft(frame, n, w)
  let sum = 0
  for (let i = 0; i < w.length; i++) sum += w[i]!
  const k = sum > 0 ? 2 / sum : 0
  const out = new Float64Array(re.length)
  for (let i = 0; i < re.length; i++) out[i] = Math.hypot(re[i]!, im[i]!) * k
  return out
}
