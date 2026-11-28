import { describe, expect, it } from 'vitest'
import type { MicSettings } from '../audio/index.ts'
import { LEVEL_FLOOR_DB, blockDb, createPlaybackGate, levelFraction, micErrorHelp, rawInputWarning } from './mic.ts'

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
