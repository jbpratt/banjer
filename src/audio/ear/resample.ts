// Band-limited resampling by any ratio: a Kaiser-windowed sinc, read from a table with linear
// interpolation. Pure; no Web Audio.

/** Zero crossings of the sinc on each side of the centre. More is sharper and slower. */
const HALF_WIDTH = 16
/** Table entries per zero crossing. */
const TABLE_RES = 512
/** Kaiser window shape: about 80 dB of stopband. */
const KAISER_BETA = 8

/** Modified Bessel function of the first kind, order 0 (series). */
function bessel0(x: number): number {
  let sum = 1
  let term = 1
  const q = (x * x) / 4
  for (let k = 1; k < 50; k++) {
    term *= q / (k * k)
    sum += term
    if (term < 1e-12 * sum) break
  }
  return sum
}

let kernel: Float64Array | null = null

/** kernel[i] = windowed sinc at i / TABLE_RES zero crossings from the centre. One spare entry. */
function table(): Float64Array {
  if (kernel) return kernel
  const n = HALF_WIDTH * TABLE_RES
  const k = new Float64Array(n + 2)
  const norm = bessel0(KAISER_BETA)
  for (let i = 0; i <= n; i++) {
    const u = i / TABLE_RES
    const sinc = i === 0 ? 1 : Math.sin(Math.PI * u) / (Math.PI * u)
    const r = u / HALF_WIDTH
    k[i] = (sinc * bessel0(KAISER_BETA * Math.sqrt(Math.max(0, 1 - r * r)))) / norm
  }
  kernel = k
  return k
}

/**
 * Resample `input` by `ratio` (output samples per input sample): 48000 / 44100 converts
 * 44.1 kHz to 48 kHz. Played back at the same rate, a ratio below 1 raises pitch and
 * shortens; above 1 lowers and lengthens. When shrinking, the cutoff drops with the ratio,
 * so nothing aliases. Output length is round(input.length × ratio). Past the ends the
 * input is taken as silence.
 */
export function resample(input: Float32Array, ratio: number): Float32Array<ArrayBuffer> {
  if (!(ratio > 0) || !Number.isFinite(ratio)) throw new RangeError(`resample: bad ratio ${ratio}`)
  const n = input.length
  const outLen = Math.round(n * ratio)
  const out = new Float32Array(outLen)
  if (ratio === 1) {
    out.set(input.subarray(0, outLen))
    return out
  }
  const k = table()
  const step = 1 / ratio
  /** Cutoff as a fraction of the input's Nyquist. */
  const fc = Math.min(1, ratio)
  /** Input samples on each side that the kernel reaches. */
  const reach = HALF_WIDTH / fc
  const scale = fc * TABLE_RES
  const limit = HALF_WIDTH * TABLE_RES
  for (let j = 0; j < outLen; j++) {
    const t = j * step
    const lo = Math.max(0, Math.ceil(t - reach))
    const hi = Math.min(n - 1, Math.floor(t + reach))
    let sum = 0
    for (let i = lo; i <= hi; i++) {
      const pos = Math.abs(t - i) * scale
      if (pos >= limit) continue
      const p = Math.floor(pos)
      const f = pos - p
      const w = k[p]! + (k[p + 1]! - k[p]!) * f
      sum += input[i]! * w
    }
    out[j] = sum * fc
  }
  return out
}
