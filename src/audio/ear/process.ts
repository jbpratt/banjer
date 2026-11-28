// Speed and pitch for the learn-by-ear looper: WSOLA stretch, then a sinc resample. Pure; no
// Web Audio, so the worker and the tests run the same code.
import { resample } from './resample.ts'
import { STRETCH, stretch } from './stretch.ts'

export interface ProcessParams {
  /** Playback speed at the same pitch: 0.5 = half speed. Clamped to EAR_LIMITS.speed. */
  speed: number
  /** Transpose, semitones. Clamped to EAR_LIMITS.semitones. */
  semitones: number
  /** Fine tune, cents. Clamped to EAR_LIMITS.cents. */
  cents: number
}

export const EAR_LIMITS = {
  speed: { min: 0.25, max: 1.5 },
  semitones: { min: -12, max: 12 },
  cents: { min: -100, max: 100 },
  /**
   * Shortest and longest loop region, seconds of source. The cap bounds memory: 90 s at
   * 48 kHz and 0.25× renders 6 minutes, ~70 MB of float, plus the same again in flight.
   */
  region: { min: 0.05, max: 90 },
} as const

const clamp = (v: number, lo: number, hi: number, fallback: number) =>
  Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback

/** Clamp params to EAR_LIMITS; non-numbers fall back to no change. */
export function normalizeParams(p: ProcessParams): ProcessParams {
  const { speed, semitones, cents } = EAR_LIMITS
  return {
    speed: clamp(p.speed, speed.min, speed.max, 1),
    semitones: clamp(p.semitones, semitones.min, semitones.max, 0),
    cents: clamp(p.cents, cents.min, cents.max, 0),
  }
}

/** Frequency ratio of a transpose. */
export function pitchRatio(semitones: number, cents: number): number {
  return 2 ** ((semitones * 100 + cents) / 1200)
}

/**
 * Change speed and pitch independently. Pitch shift by ratio p is a stretch to p× the
 * length followed by a resample by 1/p, so both happen in one stretch: by speed / p, then
 * resample by 1/p. Output length ≈ input.length / speed (±1 sample), and output sample i
 * lines up with input sample i × speed.
 */
export function process(samples: Float32Array, sampleRate: number, params: ProcessParams): Float32Array<ArrayBuffer> {
  const { speed, semitones, cents } = normalizeParams(params)
  const p = pitchRatio(semitones, cents)
  if (p === 1) return stretch(samples, sampleRate, speed)
  const s = Math.min(STRETCH.maxSpeed, Math.max(STRETCH.minSpeed, speed / p))
  return resample(stretch(samples, sampleRate, s), 1 / p)
}

/** Loop seam crossfade, seconds of output. */
export const SEAM_S = 0.02
/** Context to process on each side of a loop region, seconds of source, when there is some. */
export const CONTEXT_S = 0.1

/** A loop region with its context, as cut from the source. */
export interface LoopSource {
  /** Source samples: `pre` of context, the region, then `post` of context. */
  samples: Float32Array
  sampleRate: number
  pre: number
  post: number
}

/**
 * Render one seamless loop of a region. The context lets WSOLA start and end cleanly, and
 * gives the seam something to crossfade with: the start of the loop fades in from the audio
 * just past the region's end (so the wrap sounds like the tune carrying on), or, at the end
 * of the file, the end fades into the audio just before the region's start. With neither,
 * the ends get a few ms of fade. Length is round(region / speed).
 */
export function renderLoop(src: LoopSource, params: ProcessParams): Float32Array<ArrayBuffer> {
  const { speed } = normalizeParams(params)
  const region = src.samples.length - src.pre - src.post
  if (region <= 0) return new Float32Array(0)
  const y = process(src.samples, src.sampleRate, params)
  const len = Math.max(1, Math.round(region / speed))
  const pre = Math.round(src.pre / speed)
  const post = Math.round(src.post / speed)
  const at = (i: number) => (i >= 0 && i < y.length ? y[i]! : 0)
  const loop = new Float32Array(len)
  for (let i = 0; i < len; i++) loop[i] = at(pre + i)

  const seam = Math.min(Math.round(SEAM_S * src.sampleRate), Math.floor(len / 2))
  if (seam < 2) return loop
  // Equal power: the two sides are different audio, not the same wave in phase.
  const fadeIn = (j: number) => Math.sin((Math.PI / 2) * (j / seam))
  const fadeOut = (j: number) => Math.cos((Math.PI / 2) * (j / seam))
  if (post >= seam) {
    for (let j = 0; j < seam; j++) loop[j] = at(pre + j) * fadeIn(j) + at(pre + len + j) * fadeOut(j)
  } else if (pre >= seam) {
    for (let j = 0; j < seam; j++) {
      const i = len - seam + j
      loop[i] = at(pre + i) * fadeOut(j) + at(pre - seam + j) * fadeIn(j)
    }
  } else {
    const edge = Math.min(seam, Math.round(0.005 * src.sampleRate))
    for (let j = 0; j < edge; j++) {
      const g = j / edge
      loop[j]! *= g
      loop[len - 1 - j]! *= g
    }
  }
  return loop
}
