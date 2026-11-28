// Mic start/stop and latency helpers for the chord check, the timing meter and Settings.
// Kept apart from the Tune view's helper for now; the two get unified later.
import { useEffect, useState } from 'react'
import type { MicError, MicSettings, MicStartResult } from '../audio/index.ts'
import { getEngine } from './audio.ts'
import type { Settings } from './settings.ts'

/** What to tell the learner when the mic won't start. */
export function micErrorText(error: MicError, message = ''): string {
  switch (error) {
    case 'unsupported':
      return 'This browser has no mic input for web pages (getUserMedia or AudioWorklet is missing).'
    case 'insecure':
      return 'The mic only works over https or on localhost.'
    case 'denied':
      return 'Mic access is blocked. Allow it from the address bar’s site settings, then try again.'
    case 'no-device':
      return 'No microphone found. Plug one in or pick one in your system settings.'
    case 'busy':
      return 'The microphone is in use by another app or blocked by the system.'
    case 'aborted':
      return 'The mic was stopped before it started.'
    case 'failed':
      return message ? `The mic didn’t start: ${message}` : 'The mic didn’t start.'
  }
}

/** The input processing the browser left on, for a warning ("echo cancellation, AGC"). */
export function processingOn(s: MicSettings): string[] {
  const on: string[] = []
  if (s.echoCancellation) on.push('echo cancellation')
  if (s.noiseSuppression) on.push('noise suppression')
  if (s.autoGainControl) on.push('auto gain')
  return on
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

/** Input level, dBFS (RMS of the last block, updated per frame), while `active`; null otherwise. */
export function useMicLevel(active: boolean): number | null {
  const [db, setDb] = useState<number | null>(null)
  useEffect(() => {
    if (!active) {
      setDb(null)
      return
    }
    let latest = -Infinity
    let frame = 0
    const off = getEngine().mic.subscribe((b) => {
      let sum = 0
      for (let i = 0; i < b.samples.length; i++) sum += b.samples[i]! * b.samples[i]!
      latest = 10 * Math.log10(sum / Math.max(1, b.samples.length) + 1e-12)
    })
    const loop = () => {
      setDb(Math.round(Math.max(-90, latest)))
      frame = requestAnimationFrame(loop)
    }
    frame = requestAnimationFrame(loop)
    return () => {
      off()
      cancelAnimationFrame(frame)
    }
  }, [active])
  return db
}
