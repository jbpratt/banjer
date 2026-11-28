import { describe, expect, it } from 'vitest'
import { renderPluck } from '../dsp.ts'
import { createAnalyzer, type AnalysisResult } from './analyzer.ts'
import { addNoise, inBlocks, mixInto, strum } from './fixtures.ts'

const SR = 48000

describe('createAnalyzer', () => {
  it('runs every subscription on the same blocks and retires a chord check once it answers', () => {
    const x = strum([50, 55, 59, 62], SR, 600, 1200)
    mixInto(x, renderPluck(67, 'bright', SR), 0.1 * SR, 0.3)
    addNoise(x, 0.002)
    const a = createAnalyzer()
    a.add(1, { kind: 'onset' })
    a.add(2, { kind: 'pitch', opts: { target: 67 } })
    a.add(3, { kind: 'chord', expected: [62, 59, 55, 50], drone: 67 })
    const out: AnalysisResult[] = inBlocks(x, 512, (s, f) => a.push(s, f, SR))
    const onsets = out.flatMap((r) => (r.kind === 'onset' ? [r.onset.frame / SR] : []))
    expect(onsets.map((t) => Math.round(t * 100) / 100)).toEqual([0.1, 0.6])
    const chords = out.filter((r) => r.kind === 'chord')
    expect(chords).toHaveLength(1)
    expect(chords[0]!.id).toBe(3)
    const pitches = out.flatMap((r) => (r.kind === 'pitch' && r.reading ? [r.reading.midi] : []))
    expect(pitches.length).toBeGreaterThan(5)

    // Removed subscriptions go quiet; a new sample rate rebuilds the rest.
    a.remove(2)
    const y = new Float32Array(44100)
    mixInto(y, renderPluck(55, 'bright', 44100), 0.2 * 44100, 0.4)
    const later = inBlocks(y, 512, (s, f) => a.push(s, f, 44100), 10 * 44100)
    expect(later.every((r) => r.id === 1)).toBe(true)
    expect(later).toHaveLength(1)
  })
})
