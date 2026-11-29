// An offline stand-in for a listen: real plucks (renderPluck) through the player into the fake
// graph, mixed down from what was booked (start, playbackRate ramps, gain releases, stops),
// then checked with the app's own onset and pitch detectors. Set BANJER_TAB_WAV=<dir> to also
// write the mixdowns as WAV files for an actual listen.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Midi, Tab } from '../../domain/types.ts'
import { SAMPLE_TAB } from '../../theory/sampleTab.ts'
import { buildTimeline, secondsPerTick, type TabTimeline } from '../../theory/timeline.ts'
import { renderPluck } from '../dsp.ts'
import { encodeWav } from '../ear/wav.ts'
import { advance, FakeContext, FakeNode, type FakeBuffer, type FakeParam, type FakeSource } from '../fakeAudio.ts'
import { createOnsetDetector } from '../listen/onset.ts'
import { detectPitch } from '../listen/pitch.ts'
import type { Variant } from '../tone.ts'
import type { TabPlayer } from '../types.ts'
import { createTabPlayer, LEAD, type PluckCache } from './player.ts'

const RATE = 48000
const WAV_DIR = process.env.BANJER_TAB_WAV

/** Every pitch rendered for real, on first use. `skip` pitches are never cached (to force stand-ins). */
function realCache(skip: ReadonlySet<string> = new Set()): PluckCache {
  const made = new Map<string, FakeBuffer>()
  const get = (midi: Midi, variant: Variant): FakeBuffer | null => {
    const key = `${variant}:${midi}`
    if (skip.has(key)) return null
    let b = made.get(key)
    if (!b) {
      const data = renderPluck(midi, variant, RATE)
      b = { length: data.length, duration: data.length / RATE, sampleRate: RATE, key, data, copyToChannel() {} }
      made.set(key, b)
    }
    return b
  }
  return {
    get: (m, v) => get(m, v) as unknown as AudioBuffer | null,
    nearest(m, v) {
      for (let d = 1; d <= 6; d++) for (const x of [m - d, m + d]) for (const w of [v, 'bright' as const]) {
        const b = get(x, w)
        if (b) return { buffer: b as unknown as AudioBuffer, midi: x }
      }
      return null
    },
    warm() {},
    ready: () => Promise.resolve(),
  }
}

/** A param's value at time t, from its initial value and the recorded automation. */
function valueAt(p: FakeParam, t: number): number {
  let v = p.value
  let from = { time: -Infinity, value: p.value }
  for (const e of p.events) {
    if (e.time > t) {
      if (e.type === 'exp' && from.time < t) return from.value * (e.value / from.value) ** ((t - from.time) / (e.time - from.time))
      break
    }
    if (e.type === 'target') {
      v = e.value + (v - e.value) * Math.exp(-(t - e.time) / (e.tau ?? 1e-3))
      return v // a release: nothing follows it
    }
    v = e.value
    from = { time: e.time, value: v }
  }
  return v
}

/** Sum every booked source into one buffer, as the context would have played it. */
function mixdown(sources: readonly FakeSource[], seconds: number): Float32Array {
  const out = new Float32Array(Math.ceil(seconds * RATE))
  for (const s of sources) {
    const data = s.buffer?.data
    if (!data) continue
    const amp = s.amp.gain
    let pos = 0
    const first = Math.max(0, Math.ceil(s.startAt * RATE))
    const last = Math.min(out.length, Math.floor(s.stopAt * RATE))
    for (let i = first; i < last && pos < data.length - 1; i++) {
      const t = i / RATE
      const k = Math.floor(pos)
      const x = data[k]! + (data[k + 1]! - data[k]!) * (pos - k)
      out[i] = out[i]! + x * valueAt(amp, t)
      pos += valueAt(s.playbackRate, t)
    }
  }
  // The mix's headroom, so a WAV doesn't clip (the app has a compressor here).
  for (let i = 0; i < out.length; i++) out[i] = out[i]! * 0.5
  return out
}

function onsets(x: Float32Array): number[] {
  const det = createOnsetDetector(RATE, { mergeMs: 25 })
  const found: number[] = []
  const block = 512
  for (let i = 0; i < x.length; i += block) for (const o of det.push(x.subarray(i, i + block), i)) found.push(o.frame / RATE)
  return found
}

let ctx: FakeContext

beforeEach(() => {
  vi.useFakeTimers()
  ctx = new FakeContext()
})

afterEach(() => {
  vi.useRealTimers()
})

async function render(tl: TabTimeline, setup: (p: TabPlayer) => void, cache = realCache()) {
  const player = createTabPlayer({
    graph: () => ({ ctx: ctx as unknown as AudioContext, destination: new FakeNode() as unknown as AudioNode }),
    cache,
    lease: () => ({ held: true, book() {}, release() {} }),
    hidden: () => false,
  })
  player.load(tl)
  player.setCountIn(0)
  setup(player)
  player.play()
  const spt = secondsPerTick(player.state().tempo)
  const seconds = LEAD + tl.range.end * spt + 1
  await advance(ctx, seconds * 1000)
  return { audio: mixdown(ctx.started, seconds), spt, player }
}

function save(name: string, audio: Float32Array) {
  if (!WAV_DIR) return
  mkdirSync(WAV_DIR, { recursive: true })
  writeFileSync(join(WAV_DIR, `${name}.wav`), Buffer.from(encodeWav([audio], RATE)))
}

describe('offline mixdown', () => {
  it('SAMPLE_TAB: every pick attack is heard on its booked time, and nothing else is', async () => {
    const tl = buildTimeline(SAMPLE_TAB)
    const { audio, spt } = await render(tl, () => {})
    save('sample-tab-90bpm', audio)
    const attacks = tl.events
      .filter((e) => e.notes.some((n) => !n.technique))
      .map((e) => LEAD + e.tick * spt)
    const heard = onsets(audio)
    const near = (t: number, xs: number[], tol: number) => xs.some((x) => Math.abs(x - t) <= tol)
    // Each pick attack shows up within 12 ms (brushes as one onset at their first string).
    const missed = attacks.filter((t) => !near(t, heard, 0.012))
    expect(missed).toEqual([])
    expect(attacks.length).toBeGreaterThan(30)
    expect(heard.length).toBeGreaterThanOrEqual(attacks.length)
    // No clicks or pops: every onset heard is an attack the player booked (picked or left-hand).
    const all = tl.events.filter((e) => e.notes.some((n) => n.technique !== 'slide')).map((e) => LEAD + e.tick * spt)
    expect(heard.filter((t) => !near(t, all, 0.012))).toEqual([])
    const peak = audio.reduce((m, v) => Math.max(m, Math.abs(v)), 0)
    expect(peak).toBeLessThan(1)
    expect(peak).toBeGreaterThan(0.1)
  })

  it('sounds the right pitches: transposed, slid, and through a stand-in', async () => {
    const tab: Tab = {
      title: 'pitches',
      setup: { tuning: 'open-g', capo: 0 },
      timeSignature: { beats: 4, unit: 4 },
      tempo: 60,
      measures: [
        {
          number: 1,
          length: 192,
          events: [
            { tick: 0, duration: 96, notes: [{ string: 1, fret: 2 }] }, // E4
            { tick: 96, duration: 96, notes: [{ string: 1, fret: 4, technique: 'slide' }] }, // → F#4
          ],
        },
        { number: 2, length: 192, events: [{ tick: 0, duration: 192, notes: [{ string: 2, fret: 0 }] }] }, // B3
      ],
      warnings: [],
    }
    const tl = buildTimeline(tab)
    // +2: E4→F#4 becomes F#4→G#4; B3 becomes C#4, whose buffer is missing (C4 stands in).
    const { audio, spt } = await render(tl, (p) => p.setTranspose(2), realCache(new Set(['bright:61', 'legato:61', 'round:61'])))
    save('pitches-plus-2', audio)
    const pitchAt = (t: number, around: Midi) => {
      const i = Math.round(t * RATE)
      const est = detectPitch(audio.subarray(i, i + 4096), RATE, { minMidi: around - 5, maxMidi: around + 5 })
      return est?.midi ?? NaN
    }
    const t = (tick: number) => LEAD + tick * spt
    expect(pitchAt(t(0) + 0.15, 66)).toBeCloseTo(66, 0) // F#4
    expect(pitchAt(t(96) + 0.15, 68)).toBeCloseTo(68, 0) // slid to G#4 on the same voice
    expect(pitchAt(t(192) + 0.15, 61)).toBeCloseTo(61, 0) // C#4 via a stand-in
  })

  const GREASY = new URL('../../../fixtures/local/greasycoat.expected.json', import.meta.url)
  it.skipIf(!WAV_DIR || !existsSync(GREASY))('writes Greasy Coat (local fixture) for a listen', async () => {
    const raw = JSON.parse(readFileSync(GREASY, 'utf8')) as Tab
    const tl = buildTimeline({ ...raw, warnings: [] })
    const { audio } = await render(tl, (p) => p.setTempo(110))
    save('greasy-coat-110bpm', audio)
    expect(audio.length).toBeGreaterThan(0)
  })
})
