// Time-stretch without changing pitch: WSOLA (waveform-similarity overlap-add, Verhelst &
// Roelands 1993). Pure; no Web Audio.
//
// The output is a train of Hann-windowed grains at a fixed hop (half the window, so the
// windows sum to exactly 1). Grain k is read from the input near k × hop × speed, nudged
// within ±search to wherever the input best matches the natural continuation of the grain
// before it, so the waveforms line up in phase where the grains overlap.
//
// Limits, by ear and by design:
// - Attacks are smeared or doubled by up to one window (~46 ms). Below ~0.5× a banjo pluck
//   starts to sound "flammed"; at 0.4× it is noticeably soft but still clearly pitched.
// - Polyphony and noise (strums, brushes, room) phase badly: a faint warble or chorus,
//   worse the further from 1×.
// - Very low notes (periods near the ±10 ms search) can't always be aligned; below ~80 Hz
//   expect some roughness.
// - Speeds above 1 drop grains, so a fast passage can lose a short note entirely.

export const STRETCH = {
  /** Grain length, ms. Long enough to hold a few periods of a low note; short enough for attacks. */
  windowMs: 46,
  /** How far a grain may move to find the best match, ms (each side). */
  searchMs: 10,
  /** Rate the coarse search samples at, Hz. It's refined at full rate around the best match. */
  coarseHz: 6000,
  /** Accepted speeds. Quality is best between 0.5 and 1.5. */
  minSpeed: 0.1,
  maxSpeed: 4,
} as const

/**
 * Stretch `input` to play at `speed` (0.5 = half speed, twice as long) at the same pitch.
 * Output length is round(input.length / speed). Speed 1 returns a copy.
 */
export function stretch(input: Float32Array, sampleRate: number, speed: number): Float32Array<ArrayBuffer> {
  if (!Number.isFinite(speed) || speed < STRETCH.minSpeed || speed > STRETCH.maxSpeed) {
    throw new RangeError(`stretch: speed ${speed} outside ${STRETCH.minSpeed}–${STRETCH.maxSpeed}`)
  }
  const n = input.length
  const outLen = Math.round(n / speed)
  const out = new Float32Array(outLen)
  if (speed === 1 || n === 0) {
    out.set(input.subarray(0, outLen))
    return out
  }

  const hop = Math.max(2, Math.round((STRETCH.windowMs / 2000) * sampleRate))
  const size = 2 * hop
  const search = Math.max(1, Math.round((STRETCH.searchMs / 1000) * sampleRate))
  const coarse = Math.max(1, Math.min(search, Math.round(sampleRate / STRETCH.coarseHz)))
  const analysisHop = hop * speed

  // Periodic Hann: at a hop of half its length, overlapping windows sum to exactly 1.
  const win = new Float32Array(size)
  for (let i = 0; i < size; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size)

  /**
   * Normalized correlation of the grain centred at `cand` with the one centred at `nat`,
   * reading every `step`th sample. Samples outside the input count as silence.
   */
  function score(nat: number, cand: number, step: number): number {
    // Keep both indices inside [0, n).
    const lo = Math.max(-hop, -nat, -cand)
    const hi = Math.min(hop, n - nat, n - cand)
    let xy = 0
    let yy = 0
    // Align to the step grid so neighbouring candidates sample the same input positions.
    const r = (((cand + lo) % step) + step) % step
    for (let i = r === 0 ? lo : lo + step - r; i < hi; i += step) {
      const y = input[cand + i]!
      xy += input[nat + i]! * y
      yy += y * y
    }
    return yy > 1e-12 ? xy / Math.sqrt(yy) : 0
  }

  let prev = 0
  const frames = Math.ceil(outLen / hop) + 1
  for (let k = 0; k < frames; k++) {
    const target = Math.round(k * analysisHop)
    let centre = target
    if (k > 0) {
      const nat = prev + hop
      // Coarse pass over the whole range, then a full-rate pass around the winner. Ties keep
      // the target (silence, or an exact match at 1×).
      let best = 0
      let bestScore = score(nat, target, coarse)
      const steps = Math.floor(search / coarse)
      for (let m = -steps; m <= steps; m++) {
        if (m === 0) continue
        const s = score(nat, target + m * coarse, coarse)
        if (s > bestScore) {
          bestScore = s
          best = m * coarse
        }
      }
      if (coarse > 1) {
        const around = best
        bestScore = score(nat, target + around, 1)
        for (let d = Math.max(-search, around - coarse + 1); d <= Math.min(search, around + coarse - 1); d++) {
          if (d === around) continue
          const s = score(nat, target + d, 1)
          if (s > bestScore) {
            bestScore = s
            best = d
          }
        }
      }
      centre = target + best
    }
    prev = centre

    // Overlap-add the grain: output [k·hop − hop, k·hop + hop) ← input [centre − hop, centre + hop).
    const o0 = k * hop - hop
    const i0 = centre - hop
    const lo = Math.max(0, -o0, -i0)
    const hi = Math.min(size, outLen - o0, n - i0)
    for (let i = lo; i < hi; i++) out[o0 + i]! += win[i]! * input[i0 + i]!
  }
  return out
}
