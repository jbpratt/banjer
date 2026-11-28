// Loopback latency: how late the mic hears the clicks the metronome booked. Pure.

export interface LatencyEstimate {
  /** Median of (heard − booked), seconds: output + acoustic + input latency. */
  latency: number
  /** Clicks that were matched to a detected onset. */
  matched: number
  /** Median absolute deviation of the matched offsets, seconds: a quality signal (≲ 3 ms is clean). */
  spread: number
}

export interface LatencyOptions {
  /** Ignore offsets beyond this, seconds. Default 0.5. */
  maxLatency?: number
  /** After a first estimate, a detection must fall this close to it to count, seconds. Default 0.02. */
  tolerance?: number
  /** Fewer matches than this returns null. Default 4. */
  minMatches?: number
}

function median(xs: readonly number[]): number {
  const s = [...xs].sort((a, b) => a - b)
  const m = s.length >> 1
  return s.length & 1 ? s[m]! : (s[m - 1]! + s[m]!) / 2
}

/**
 * Match booked click times to detected onset times (both on the AudioContext clock, seconds)
 * and return the typical offset. First pass: each click's earliest onset after it; then
 * re-match around that median, so a stray onset (a cough, a string) doesn't skew it.
 */
export function estimateLatency(
  booked: readonly number[],
  detected: readonly number[],
  opts: LatencyOptions = {},
): LatencyEstimate | null {
  const maxLatency = opts.maxLatency ?? 0.5
  const tolerance = opts.tolerance ?? 0.02
  const minMatches = opts.minMatches ?? 4
  const heard = [...detected].sort((a, b) => a - b)

  const first: number[] = []
  for (const b of booked) {
    const d = heard.find((t) => t >= b - 0.002 && t <= b + maxLatency)
    if (d !== undefined) first.push(d - b)
  }
  if (first.length < minMatches) return null
  const guess = median(first)

  const offsets: number[] = []
  for (const b of booked) {
    let best: number | null = null
    for (const t of heard) {
      const off = t - b
      if (Math.abs(off - guess) <= tolerance && (best === null || Math.abs(off - guess) < Math.abs(best - guess))) best = off
    }
    if (best !== null) offsets.push(best)
  }
  if (offsets.length < minMatches) return null
  const latency = median(offsets)
  return { latency, matched: offsets.length, spread: median(offsets.map((o) => Math.abs(o - latency))) }
}
