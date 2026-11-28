import { describe, expect, it } from 'vitest'
import type { MicError, MicSettings, MicStartResult } from '../audio/index.ts'
import { LEVEL_FLOOR_DB, blockDb, createMicShare, createPlaybackGate, levelFraction, micErrorHelp, micErrorText, rawInputWarning } from './mic.ts'

const RAW: MicSettings = { sampleRate: 48000, label: '', raw: true }

describe('mic helpers', () => {
  it('explains every failure with a fix', () => {
    for (const e of ['unsupported', 'insecure', 'denied', 'no-device', 'busy', 'aborted', 'failed'] as const) {
      const h = micErrorHelp(e)
      expect(h.title.length).toBeGreaterThan(0)
      expect(h.fix.length).toBeGreaterThan(0)
    }
    expect(micErrorHelp('failed', 'boom').fix).toContain('boom')
  })

  it('warns only when input is processed, naming what is on', () => {
    expect(rawInputWarning(RAW)).toBeNull()
    expect(rawInputWarning(null)).toBeNull()
    expect(rawInputWarning({ ...RAW, raw: false, echoCancellation: true })).toContain('echo cancellation')
  })

  it('measures and scales levels', () => {
    expect(blockDb(new Float32Array(128))).toBe(LEVEL_FLOOR_DB)
    expect(blockDb(new Float32Array(128).fill(0.5))).toBeCloseTo(-6.02, 1)
    expect(levelFraction(0)).toBe(1)
    expect(levelFraction(-100)).toBe(0)
    expect(levelFraction(-35)).toBeCloseTo(0.5)
  })

  it('gates the mic while the app sounds; holds only extend', () => {
    const g = createPlaybackGate()
    expect(g.isOpen(0)).toBe(true)
    g.hold(1000, 100)
    g.hold(200, 150)
    expect(g.isOpen(1099)).toBe(false)
    expect(g.isOpen(1100)).toBe(true)
    expect(g.until()).toBe(1100)
  })
})

/** A mic that opens on start() (unless told to fail) and reports its state like the engine's. */
function fakeMic(fail: MicError | null = null) {
  let running = false
  const listeners = new Set<(r: boolean) => void>()
  const set = (r: boolean) => {
    if (r === running) return
    running = r
    for (const fn of listeners) fn(r)
  }
  let resolveNext: (() => void) | null = null
  return {
    stops: 0,
    gated: false,
    isRunning: () => running,
    onStateChange(fn: (r: boolean) => void) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    async start(): Promise<MicStartResult> {
      if (this.gated) await new Promise<void>((r) => (resolveNext = r))
      if (fail) return { ok: false, error: fail, message: '' }
      set(true)
      return { ok: true, settings: RAW }
    },
    stop() {
      this.stops++
      set(false)
    },
    open: () => resolveNext?.(),
    unplug: () => set(false),
  }
}

describe('mic share', () => {
  it('stops only when the last holder lets go; release is idempotent', async () => {
    const mic = fakeMic()
    const share = createMicShare(mic)
    const a = await share.acquire()
    const b = await share.acquire()
    if (!a.ok || !b.ok) throw new Error('expected leases')
    a.release()
    a.release()
    expect(mic.isRunning()).toBe(true)
    expect(share.holders()).toBe(1)
    b.release()
    expect(mic.isRunning()).toBe(false)
    expect(mic.stops).toBe(1)
  })

  it('does not stop under a start still opening', async () => {
    const mic = fakeMic()
    const share = createMicShare(mic)
    const a = await share.acquire()
    if (!a.ok) throw new Error('expected a lease')
    mic.gated = true
    const pending = share.acquire()
    a.release()
    expect(mic.stops).toBe(0)
    mic.open()
    const b = await pending
    expect(b.ok).toBe(true)
    expect(mic.isRunning()).toBe(true)
  })

  it('a failed start holds nothing', async () => {
    const mic = fakeMic('denied')
    const share = createMicShare(mic)
    const r = await share.acquire()
    expect(r.ok).toBe(false)
    expect(share.holders()).toBe(0)
  })

  it('the mic stopping elsewhere lapses every lease', async () => {
    const mic = fakeMic()
    const share = createMicShare(mic)
    const a = await share.acquire()
    if (!a.ok) throw new Error('expected a lease')
    mic.unplug()
    expect(share.holders()).toBe(0)
    const b = await share.acquire()
    a.release()
    expect(mic.isRunning()).toBe(true)
    if (b.ok) b.release()
    expect(mic.isRunning()).toBe(false)
  })
})

describe('mic error wording', () => {
  it('names the retry control only when given one', () => {
    for (const e of ['denied', 'no-device', 'busy', 'aborted'] as const) {
      expect(micErrorHelp(e).fix).not.toMatch(/Start listening/)
      expect(micErrorText(e, '', 'Record')).toMatch(/Record/)
    }
  })
})
