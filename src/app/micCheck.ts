// Mic sharing and latency helpers for the chord check, the timing meter and Settings. These
// can be mounted together (the meter lives in the dock), so they share the mic by count rather
// than through mic.ts's useMic, which stops it when any one view unmounts.
import type { MicError, MicStartResult } from '../audio/index.ts'
import { getEngine } from './audio.ts'
import { micErrorHelp } from './mic.ts'
import type { Settings } from './settings.ts'

/** One line for a failed start, from the shared help text. */
export function micErrorText(error: MicError, message = ''): string {
  const h = micErrorHelp(error, message)
  return `${h.title}. ${h.fix}`
}

// Users share one mic: it stops when the last of them lets go.
let holders = 0
let watching = false

/** Start (or join) the mic from a gesture. Pair a successful call with releaseMic(). */
export async function acquireMic(): Promise<MicStartResult> {
  const mic = getEngine().mic
  if (!watching) {
    watching = true
    // The device going away stops the mic for everyone.
    mic.onStateChange((running) => {
      if (!running) holders = 0
    })
  }
  const result = await mic.start()
  if (result.ok) holders++
  return result
}

export function releaseMic(): void {
  if (holders === 0) return
  holders--
  if (holders === 0) getEngine().mic.stop()
}

/**
 * The headphone fallback: output + base latency plus ~10 ms for input, in ms. The engine
 * doesn't expose its context, so this reads a short-lived one on the same default device
 * (call it from a gesture). 40 ms when the browser reports nothing.
 */
export async function estimateLatencyMs(): Promise<number> {
  const Ctx = typeof window === 'undefined' ? undefined : window.AudioContext
  if (!Ctx) return 40
  let ctx: AudioContext | null = null
  try {
    ctx = new Ctx()
    await ctx.resume().catch(() => {})
    // outputLatency is only filled in once the context runs.
    await new Promise((r) => setTimeout(r, 50))
    const out = (ctx.outputLatency || 0) + (ctx.baseLatency || 0)
    return out > 0 ? Math.round(out * 1000 + 10) : 40
  } catch {
    return 40
  } finally {
    void ctx?.close().catch(() => {})
  }
}

/** The latency to correct onsets by, seconds, and whether it was measured. */
export function micLatency(s: Pick<Settings, 'micLatencyMs' | 'micLatencySource'>): { seconds: number; ms: number; measured: boolean } {
  const ms = s.micLatencyMs ?? 40
  return { seconds: ms / 1000, ms: Math.round(ms), measured: s.micLatencyMs !== null && s.micLatencySource === 'measured' }
}
