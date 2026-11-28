// Streaming spectral-flux onset detection. Pure: feed it sample blocks stamped with their
// absolute frame index and it returns the onsets it has confirmed, also as frame indices.
import { magnitudes, nextPowerOfTwo } from './fft.ts'

export interface OnsetOptions {
  /**
   * Only bins below this frequency count. With the metronome audible, use ~1200 Hz: its clicks
   * sit at 1.6 and 2.4 kHz, a banjo's fundamentals and low partials below. Default: full band.
   */
  maxHz?: number
  /** Onsets closer than this to the previous one (chained) are one event, e.g. one brush. Default 30. */
  mergeMs?: number
  /** Flux must exceed the recent median by this factor... Default 2. */
  ratio?: number
  /** ...plus this margin (mean log-magnitude rise over the steepest bins). Default 0.2. */
  delta?: number
}

export interface Onset {
  /** Absolute sample frame of the attack (same clock as the input's start frames). */
  frame: number
  /** The flux peak: larger is a harder attack. Comparable only within one detector's settings. */
  strength: number
}

export interface OnsetDetector {
  /** Feed the next block. `startFrame` is the frame of `samples[0]`; a gap resets the history. */
  push(samples: ArrayLike<number>, startFrame: number): Onset[]
  reset(): void
  /** Detection delay: an onset is reported once this many frames past it have been pushed. */
  readonly delayFrames: number
}

/**
 * Log compression, relative to the recent level: a bin at 1% of the loudest recent bin reads
 * log(2). Quiet bins sit near 0; loud ones grow slowly.
 */
const GAMMA = 100
/**
 * The level reference: the loudest bin lately, decaying with this time constant (seconds),
 * floored at 0.01 (a partial at about −40 dBFS) so silence isn't amplified into attacks.
 */
const LEVEL_S = 3
const LEVEL_FLOOR = 0.01
const RATIO = 2
const DELTA = 0.2
/** Flux averages this many of the steepest-rising bins. */
const TOP_BINS = 16
/** With maxHz, bins from the band edge up to this frequency can mask (see SKIRT). */
const SKIRT_TOP_HZ = 4000
/**
 * A short click's spectrum falls off about as 1/distance from its peak. With maxHz, each
 * in-band bin `d` bins below a louder bin above the band is floored at that bin × SKIRT / d
 * (the metronome click measures ~2; 4 leaves margin).
 */
const SKIRT = 4
/** After an attack the threshold starts at this share of its flux and fades with this time constant. */
const HOLD = 0.3
const HOLD_MS = 40
/** Analyses before any onset can fire, so the threshold has some history. */
const WARMUP = 8
/** Flux compares each frame with the one this many hops back. */
const LAG = 3
/** Recent-flux window for the adaptive threshold, seconds. */
const HISTORY_S = 0.25
/** Frame ≈ 21 ms, hop ≈ 2.7 ms at any rate. */
const FRAME_S = 0.021
const HOP_S = 0.0027

function median(xs: readonly number[]): number {
  if (xs.length === 0) return 0
  const s = [...xs].sort((a, b) => a - b)
  const m = s.length >> 1
  return s.length & 1 ? s[m]! : (s[m - 1]! + s[m]!) / 2
}

export function createOnsetDetector(sampleRate: number, opts: OnsetOptions = {}): OnsetDetector {
  const size = nextPowerOfTwo(Math.round(FRAME_S * sampleRate))
  const hop = Math.max(1, Math.round(HOP_S * sampleRate))
  const bins = Math.max(2, Math.min(size / 2, Math.floor(((opts.maxHz ?? sampleRate / 2) * size) / sampleRate)))
  const merge = Math.round(((opts.mergeMs ?? 30) / 1000) * sampleRate)
  const ratio = opts.ratio ?? RATIO
  const delta = opts.delta ?? DELTA
  const top = Math.min(bins, TOP_BINS)
  const rises = new Float64Array(bins)
  const mask = new Float64Array(bins)
  const binHz = sampleRate / size
  const skirtFrom = opts.maxHz === undefined ? 0 : bins + 1
  const skirtTo = opts.maxHz === undefined ? 0 : Math.min(size / 2, Math.ceil(SKIRT_TOP_HZ / binHz))
  const historyLen = Math.max(8, Math.round(HISTORY_S / HOP_S))
  /**
   * Where in a frame the attack sits when flux peaks: the Hann window rises fastest at 3/4 of
   * the frame, so a sharp attack's flux peaks as it crosses there. Measured on plucks.
   */
  const bias = Math.round(0.75 * size)
  /** The lagged flux peaks about (LAG/2 + 1/2) hops later than a one-hop flux would. */
  const lagShift = Math.round((LAG / 2 + 0.5) * hop)

  /** Ring buffer of the last `size` samples; `pos` is where the next one goes. */
  const ring = new Float32Array(size)
  const frameBuf = new Float32Array(size)
  let pos = 0
  let filled = 0
  /** The next expected input frame, to detect gaps. */
  let next: number | null = null
  let sinceHop = 0
  /** The last LAG magnitude spectra (bins 1..bins), oldest first. */
  const past: Float64Array[] = []
  const history: number[] = []
  /** Decaying full-band peak magnitude. */
  let level = 0
  const levelDecay = Math.exp(-hop / (LEVEL_S * sampleRate))
  /** The last two flux values and their frames, for peak picking. */
  let f1 = 0
  let f1Frame = 0
  let f2 = 0
  let lastEvent = -Infinity
  let peak = 0
  let peakFrame = 0
  const tau = (HOLD_MS / 1000) * sampleRate

  function reset(): void {
    filled = 0
    pos = 0
    next = null
    sinceHop = 0
    past.length = 0
    history.length = 0
    f1 = 0
    f2 = 0
    lastEvent = -Infinity
    peak = 0
    level = 0
  }

  function analyse(endFrame: number, out: Onset[]): void {
    frameBuf.set(ring.subarray(pos), 0)
    frameBuf.set(ring.subarray(0, pos), size - pos)
    const mag = magnitudes(frameBuf, size)
    // Level-independent: magnitudes are taken relative to the recent full-band peak, so the
    // same playing reads the same at any mic gain (down to the floor).
    let top1 = 0
    for (let k = 1; k < mag.length; k++) top1 = Math.max(top1, mag[k]!)
    level = Math.max(top1, level * levelDecay)
    const g = GAMMA / Math.max(level, LEVEL_FLOOR)
    const raw = mag.subarray(1, bins + 1)
    // Click mask (low-passed only): a short click above maxHz leaks a skirt into the band that
    // falls off about as 1/distance from its peak. Floor every in-band bin, now and in the
    // reference alike, at that skirt's worst case, so a click can't raise it but a note can.
    if (skirtFrom < skirtTo) {
      for (let k = 0; k < bins; k++) {
        let m = 0
        for (let j = skirtFrom; j < skirtTo; j++) m = Math.max(m, mag[j]! / (j - (k + 1)))
        mask[k] = SKIRT * m
      }
    }
    // SuperFlux-style: rise over the spectrum LAG hops back, max-filtered across 3 bins so a
    // ringing partial's small wobbles in frequency and level don't read as attacks. Then
    // average the steepest rises: a note rises sharply in a few partial bins.
    let flux = 0
    const ref = past.length === LAG ? past[0]! : null
    if (ref) {
      for (let k = 0; k < bins; k++) {
        const r = Math.max(ref[k]!, k > 0 ? ref[k - 1]! : 0, k + 1 < bins ? ref[k + 1]! : 0)
        rises[k] = Math.max(0, Math.log1p(g * Math.max(raw[k]!, mask[k]!)) - Math.log1p(g * Math.max(r, mask[k]!)))
      }
      rises.sort()
      for (let k = bins - top; k < bins; k++) flux += rises[k]!
      flux /= top
    }
    past.push(raw)
    if (past.length > LAG) past.shift()
    const frame = endFrame - size + bias - lagShift
    // f1 is a peak if it beats both neighbours and the adaptive threshold.
    // The floor: the recent median (ripple from ringing strings, noise) or a fading share of
    // the last attack, whichever is higher, so an attack's own aftershocks don't retrigger.
    const fading = peak * HOLD * Math.exp(-(f1Frame - peakFrame) / tau)
    const threshold = Math.max(ratio * median(history) + delta, fading)
    if (history.length >= WARMUP && f1 > f2 && f1 >= flux && f1 > threshold) {
      // Chained merge: an attack within `merge` of the last one (reported or not) is the same brush.
      if (f1Frame - lastEvent > merge) out.push({ frame: f1Frame, strength: f1 })
      lastEvent = f1Frame
      peak = f1
      peakFrame = f1Frame
    }
    history.push(f1)
    if (history.length > historyLen) history.shift()
    f2 = f1
    f1 = flux
    f1Frame = frame
  }

  return {
    delayFrames: size - bias + lagShift + hop,
    reset,
    push(samples, startFrame) {
      const out: Onset[] = []
      if (next !== null && startFrame !== next) reset()
      next = startFrame + samples.length
      for (let i = 0; i < samples.length; i++) {
        ring[pos] = samples[i]!
        pos = (pos + 1) % size
        if (filled < size) {
          if (++filled === size) analyse(startFrame + i + 1, out)
          continue
        }
        if (++sinceHop === hop) {
          sinceHop = 0
          analyse(startFrame + i + 1, out)
        }
      }
      return out
    },
  }
}
