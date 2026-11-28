// Recording matcher: how far a recording sits from A440 equal temperament, and what key and
// mode it is in. Pure; runs in a worker or chunked on the main thread (see `analysisSteps`).
//
// 1. Spectral peaks: Hann frames, local maxima within 30 dB of the frame's loudest, their
//    frequency refined by a parabola through the log magnitudes. Peaks that are an odd or
//    non-octave harmonic (3, 5, 6, 7…) of a lower peak are dropped: they are the instrument's
//    tone, not notes, and 5 and 7 sit 14 and 31 cents off equal temperament.
// 2. Tuning (like librosa's pitch_tuning): a histogram of each peak's deviation from the
//    nearest equal-tempered pitch, −50 to +50 cents, circularly smoothed; the peak of it,
//    refined by a weighted circular mean nearby.
// 3. Chroma: each peak's weight on its pitch class after removing that offset.
// 4. Key: Krumhansl–Schmuckler, correlating the chroma with a profile for every tonic, in
//    four modes. Major and minor are the Krumhansl–Kessler profiles; mixolydian is major with
//    its 7th lowered, aeolian is minor with a ♭7 (no leading tone), dorian is aeolian with a
//    major 6th. So the 3rd picks major-ish or minor-ish, and the 7th (major side) or 6th
//    (minor side) picks the mode.
import { magnitudes, nextPowerOfTwo } from '../listen/fft.ts'

export type MatchMode = 'major' | 'mixolydian' | 'dorian' | 'aeolian'
export const MATCH_MODES: readonly MatchMode[] = ['major', 'mixolydian', 'dorian', 'aeolian']

const KK_MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88]
const KK_MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17]

/** Key profiles by mode, indexed by semitones above the tonic. */
export const MODE_PROFILES: Readonly<Record<MatchMode, readonly number[]>> = {
  major: KK_MAJOR,
  mixolydian: KK_MAJOR.map((v, i) => (i === 10 ? 3.66 : i === 11 ? 2.29 : v)),
  aeolian: KK_MINOR.map((v, i) => (i === 10 ? 3.66 : i === 11 ? 2.29 : v)),
  dorian: KK_MINOR.map((v, i) => (i === 10 ? 3.66 : i === 11 ? 2.29 : i === 9 ? 3.98 : i === 8 ? 2.6 : v)),
}

export interface KeyCandidate {
  /** Pitch class of the tonic, 0 = C. */
  tonic: number
  mode: MatchMode
  /** Pearson correlation of the chroma with the profile, −1 to 1. */
  score: number
}

export interface RecordingAnalysis {
  /** Offset from A440 equal temperament, cents in [−50, 50): +34 means 34 cents sharp. */
  tuningCents: number
  /** Share of peaks within ±10 cents of the offset, 0–1: how sure the offset is. */
  tuningSpread: number
  /** Tuning-corrected chroma, summing to 1 (all zero when nothing was heard). */
  chroma: number[]
  /** Every tonic × mode, best first. */
  candidates: KeyCandidate[]
  /** 0–1: how far the best candidate leads the next one with a different tonic or mode. */
  confidence: number
  /** Frames with sound, and the peaks used. 0 peaks: nothing to go on. */
  frames: number
  peaks: number
}

export interface AnalysisOptions {
  /** Frame length, seconds (rounded up to a power of two). Default 0.34. */
  frameSeconds?: number
  /** At most this many frames, spread over the input. Default 600. */
  maxFrames?: number
  /** Peaks kept per frame. Default 16. */
  peaksPerFrame?: number
  /** Frequencies considered, Hz. Default 70–4000. */
  minHz?: number
  maxHz?: number
}

interface Peak {
  hz: number
  /** Frame-normalised weight, 0–1. */
  w: number
}

const cents = (ratio: number) => 1200 * Math.log2(ratio)
const wrap50 = (c: number) => ((((c + 50) % 100) + 100) % 100) - 50

/** Peaks of one frame's magnitudes: refined frequency, weight relative to the frame's loudest. */
export function framePeaks(mag: ArrayLike<number>, n: number, sampleRate: number, opts: AnalysisOptions = {}): Peak[] {
  const minHz = opts.minHz ?? 70
  const maxHz = opts.maxHz ?? 4000
  const keep = opts.peaksPerFrame ?? 16
  const lo = Math.max(2, Math.floor((minHz * n) / sampleRate))
  const hi = Math.min(mag.length - 3, Math.ceil((maxHz * n) / sampleRate))
  let top = 0
  for (let k = lo; k <= hi; k++) top = Math.max(top, mag[k]!)
  if (top <= 0) return []
  const floor = top * 0.0316 // −30 dB
  const found: { hz: number; amp: number }[] = []
  for (let k = lo; k <= hi; k++) {
    const b = mag[k]!
    if (b < floor || b <= mag[k - 1]! || b < mag[k + 1]! || b < mag[k - 2]! || b < mag[k + 2]!) continue
    const a = Math.log(mag[k - 1]! + 1e-12)
    const lb = Math.log(b + 1e-12)
    const c = Math.log(mag[k + 1]! + 1e-12)
    const d = a - 2 * lb + c
    const p = d < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / d)) : 0
    const amp = Math.exp(lb - 0.25 * (a - c) * p)
    found.push({ hz: ((k + p) * sampleRate) / n, amp })
  }
  found.sort((x, y) => y.amp - x.amp)
  const strongest = found.slice(0, keep).sort((x, y) => x.hz - y.hz)
  const out: Peak[] = []
  for (let j = 0; j < strongest.length; j++) {
    const pj = strongest[j]!
    let harmonic = false
    for (let i = 0; i < j && !harmonic; i++) {
      const pi = strongest[i]!
      if (pi.amp < 0.1 * pj.amp) continue
      const r = pj.hz / pi.hz
      const h = Math.round(r)
      // Octaves (2, 4, 8) are the same pitch class at an exact ratio: keep them.
      if (h >= 3 && h !== 4 && h !== 8 && h <= 10 && Math.abs(cents(r / h)) < 35) harmonic = true
    }
    if (!harmonic) out.push({ hz: pj.hz, w: pj.amp / top })
  }
  return out
}

/** Tuning offset from peaks: histogram of deviations, smoothed, refined. */
export function tuningFromPeaks(peaks: readonly Peak[]): { cents: number; spread: number } {
  if (peaks.length === 0) return { cents: 0, spread: 0 }
  const hist = new Float64Array(100)
  const devs = peaks.map((p) => {
    const d = wrap50(cents(p.hz / 440))
    hist[(Math.floor(d + 50) + 100) % 100]! += Math.sqrt(p.w)
    return d
  })
  // Circular triangular smoothing over ±3 cents.
  let best = 0
  let bestV = -1
  for (let i = 0; i < 100; i++) {
    let v = 0
    for (let k = -3; k <= 3; k++) v += hist[(i + k + 100) % 100]! * (4 - Math.abs(k))
    if (v > bestV) {
      bestV = v
      best = i
    }
  }
  const centre = best - 50 + 0.5
  let sum = 0
  let total = 0
  let near = 0
  devs.forEach((d, i) => {
    const off = wrap50(d - centre)
    const w = Math.sqrt(peaks[i]!.w)
    total += w
    if (Math.abs(off) <= 10) {
      sum += off * w
      near += w
    }
  })
  return { cents: wrap50(centre + (near > 0 ? sum / near : 0)), spread: total > 0 ? near / total : 0 }
}

/** Pitch-class weights from peaks, with `tuningCents` taken out. Sums to 1 (or all zero). */
export function chromaFromPeaks(peaks: readonly Peak[], tuningCents: number): number[] {
  const chroma = new Array<number>(12).fill(0)
  for (const p of peaks) {
    const midi = 69 + (cents(p.hz / 440) - tuningCents) / 100
    const pc = ((Math.round(midi) % 12) + 12) % 12
    chroma[pc]! += Math.sqrt(p.w)
  }
  const sum = chroma.reduce((a, b) => a + b, 0)
  return sum > 0 ? chroma.map((v) => v / sum) : chroma
}

function pearson(x: readonly number[], y: readonly number[]): number {
  const n = x.length
  let mx = 0
  let my = 0
  for (let i = 0; i < n; i++) {
    mx += x[i]!
    my += y[i]!
  }
  mx /= n
  my /= n
  let sxy = 0
  let sxx = 0
  let syy = 0
  for (let i = 0; i < n; i++) {
    const a = x[i]! - mx
    const b = y[i]! - my
    sxy += a * b
    sxx += a * a
    syy += b * b
  }
  return sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : 0
}

/** Every tonic in every mode, scored against the chroma, best first. */
export function keyCandidates(chroma: readonly number[]): KeyCandidate[] {
  const out: KeyCandidate[] = []
  for (const mode of MATCH_MODES) {
    const prof = MODE_PROFILES[mode]
    for (let tonic = 0; tonic < 12; tonic++) {
      const rotated = chroma.map((_, pc) => prof[(pc - tonic + 12) % 12]!)
      out.push({ tonic, mode, score: pearson(chroma, rotated) })
    }
  }
  return out.sort((a, b) => b.score - a.score)
}

/** 0–1 from the lead of the best score over the second. */
export function confidenceOf(candidates: readonly KeyCandidate[]): number {
  const [a, b] = candidates
  if (!a || !b || a.score <= 0) return 0
  return Math.max(0, Math.min(1, (a.score - b.score) / 0.05))
}

/**
 * Analyse in steps: each `next()` runs a batch of frames and yields the fraction done; the
 * return value is the analysis. For chunking on the main thread; `analyzeRecording` runs it
 * to the end.
 */
export function* analysisSteps(
  samples: Float32Array,
  sampleRate: number,
  opts: AnalysisOptions = {},
  batch = 16,
): Generator<number, RecordingAnalysis> {
  const n = nextPowerOfTwo(Math.round((opts.frameSeconds ?? 0.34) * sampleRate))
  const maxFrames = opts.maxFrames ?? 600
  const total = Math.max(0, samples.length - n)
  const hop = Math.max(Math.floor(n / 2), Math.ceil(total / maxFrames))
  const starts: number[] = []
  for (let s = 0; s <= total; s += hop) starts.push(s)
  if (samples.length > 0 && samples.length < n) starts.push(0)

  // Loudness gate: skip frames 40 dB under the loudest (silence, room tone).
  const rms = starts.map((s) => {
    let e = 0
    const end = Math.min(samples.length, s + n)
    for (let i = s; i < end; i += 4) e += samples[i]! * samples[i]!
    return Math.sqrt(e / Math.max(1, (end - s) / 4))
  })
  const loudest = rms.reduce((a, b) => Math.max(a, b), 0)
  const all: Peak[] = []
  let frames = 0
  for (let f = 0; f < starts.length; f++) {
    if (loudest > 1e-5 && rms[f]! >= loudest * 0.01) {
      const s = starts[f]!
      const mag = magnitudes(samples.subarray(s, Math.min(samples.length, s + n)), n)
      all.push(...framePeaks(mag, n, sampleRate, opts))
      frames++
    }
    if ((f + 1) % batch === 0) yield (f + 1) / starts.length
  }
  const tuning = tuningFromPeaks(all)
  const chroma = chromaFromPeaks(all, tuning.cents)
  const candidates = all.length > 0 ? keyCandidates(chroma) : []
  return {
    tuningCents: tuning.cents,
    tuningSpread: tuning.spread,
    chroma,
    candidates,
    confidence: confidenceOf(candidates),
    frames,
    peaks: all.length,
  }
}

export function analyzeRecording(samples: Float32Array, sampleRate: number, opts: AnalysisOptions = {}): RecordingAnalysis {
  const it = analysisSteps(samples, sampleRate, opts)
  for (;;) {
    const r = it.next()
    if (r.done) return r.value
  }
}
