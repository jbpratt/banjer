import { describe, expect, it } from 'vitest'
import { renderPluck } from '../dsp.ts'
import { peaks } from './peaks.ts'
import { process, renderLoop } from './process.ts'
import { resample } from './resample.ts'
import { stretch } from './stretch.ts'
import { autocorrHz, zeroCrossingHz } from './testing.ts'
import { decodeWav, encodeWav } from './wav.ts'

const SR = 48000

function sine(hz: number, seconds: number, sr = SR, amp = 0.5): Float32Array {
  const out = new Float32Array(Math.round(seconds * sr))
  for (let i = 0; i < out.length; i++) out[i] = amp * Math.sin((2 * Math.PI * hz * i) / sr)
  return out
}

const cents = (f: number, ref: number) => 1200 * Math.log2(f / ref)

/** Two tone bursts with silence around them; onset of each burst at `onsets` seconds. */
function bursts(onsets: number[], seconds: number): Float32Array {
  const x = new Float32Array(Math.round(seconds * SR))
  for (const t of onsets) {
    const s = Math.round(t * SR)
    for (let i = 0; i < 0.15 * SR; i++) x[s + i] = 0.6 * Math.sin((2 * Math.PI * 330 * i) / SR) * Math.exp(-i / (0.05 * SR))
  }
  return x
}

/** Times (s) where the level first rises past half the peak after a gap. */
function onsets(x: Float32Array, sr: number): number[] {
  let peak = 0
  for (const v of x) peak = Math.max(peak, Math.abs(v))
  const found: number[] = []
  let quietUntil = 0
  for (let i = 0; i < x.length; i++) {
    if (Math.abs(x[i]!) > 0.5 * peak) {
      if (i >= quietUntil) found.push(i / sr)
      quietUntil = i + Math.round(0.2 * sr)
    }
  }
  return found
}

describe('stretch', () => {
  it.each([0.4, 0.5, 0.75, 1.25, 1.5])('keeps a sine at pitch at %sx', (speed) => {
    const out = stretch(sine(220, 1), SR, speed)
    expect(out.length).toBe(Math.round(SR / speed))
    expect(Math.abs(cents(zeroCrossingHz(out, SR), 220))).toBeLessThan(2)
  })

  it.each([0.4, 0.6])('keeps a banjo pluck at pitch at %sx', (speed) => {
    const pluck = renderPluck(57, 'bright', SR)
    const ref = autocorrHz(pluck, SR)
    const out = stretch(pluck, SR, speed)
    expect(Math.abs(cents(autocorrHz(out, SR), ref))).toBeLessThan(5)
  })

  it.each([0.4, 0.5, 0.8, 1.5])('stretches the timeline to 1/speed at %sx', (speed) => {
    const x = bursts([0.2, 0.7], 1.2)
    const [a, b] = onsets(stretch(x, SR, speed), SR)
    expect(b! - a!).toBeGreaterThan((0.5 / speed) * 0.97)
    expect(b! - a!).toBeLessThan((0.5 / speed) * 1.03)
  })

  it('returns a copy at 1x', () => {
    const x = sine(220, 0.1)
    const out = stretch(x, SR, 1)
    expect(out).not.toBe(x)
    expect(Array.from(out)).toEqual(Array.from(x))
  })

  it('handles silence and tiny inputs', () => {
    expect(stretch(new Float32Array(1000), SR, 0.5).every((v) => v === 0)).toBe(true)
    expect(stretch(new Float32Array(3), SR, 0.5).length).toBe(6)
    expect(() => stretch(new Float32Array(10), SR, 0)).toThrow()
  })
})

describe('resample', () => {
  it('converts 44.1 kHz to 48 kHz keeping a sine at frequency', () => {
    const out = resample(sine(1000, 0.5, 44100), 48000 / 44100)
    expect(out.length).toBe(24000)
    expect(Math.abs(cents(zeroCrossingHz(out, 48000), 1000))).toBeLessThan(0.5)
  })

  it('downsamples without aliasing a tone above the new Nyquist', () => {
    // 20 kHz at 48 kHz, down to 24 kHz: nothing of it should survive.
    const out = resample(sine(20000, 0.2), 0.5)
    let rms = 0
    for (let i = 200; i < out.length - 200; i++) rms += out[i]! ** 2
    rms = Math.sqrt(rms / (out.length - 400))
    expect(rms).toBeLessThan(0.005)
  })

  it('passes a low tone at unity gain', () => {
    const out = resample(sine(440, 0.2), 0.8)
    let peak = 0
    for (let i = 200; i < out.length - 200; i++) peak = Math.max(peak, Math.abs(out[i]!))
    expect(peak).toBeGreaterThan(0.49)
    expect(peak).toBeLessThan(0.51)
  })
})

describe('process', () => {
  it.each([
    [2, 0],
    [-2, 0],
    [0, 30],
    [0, -30],
    [2, 30],
    [-12, 0],
  ])('shifts %s semitones %s cents', (semitones, c) => {
    const out = process(sine(220, 1), SR, { speed: 1, semitones, cents: c })
    expect(Math.abs(out.length - SR)).toBeLessThanOrEqual(1)
    const want = 220 * 2 ** ((semitones * 100 + c) / 1200)
    expect(Math.abs(cents(zeroCrossingHz(out, SR), want))).toBeLessThan(5)
  })

  it('combines speed and pitch', () => {
    const out = process(sine(220, 1), SR, { speed: 0.5, semitones: -2, cents: 0 })
    expect(Math.abs(out.length - 2 * SR)).toBeLessThanOrEqual(1)
    expect(Math.abs(cents(zeroCrossingHz(out, SR), 220 * 2 ** (-2 / 12)))).toBeLessThan(5)
  })

  it('clamps nonsense params to no change', () => {
    const x = sine(220, 0.1)
    expect(process(x, SR, { speed: NaN, semitones: NaN, cents: Infinity }).length).toBe(x.length)
  })
})

describe('renderLoop', () => {
  /** The largest sample-to-sample jump, and the one across the seam. */
  function jumps(loop: Float32Array) {
    let inner = 0
    for (let i = 1; i < loop.length; i++) inner = Math.max(inner, Math.abs(loop[i]! - loop[i - 1]!))
    return { inner, seam: Math.abs(loop[0]! - loop[loop.length - 1]!) }
  }

  it('loops a region that cuts a wave mid-cycle without a click', () => {
    // 0.3 s of a 220 Hz sine is 66 cycles: an exact cut. 0.3013 s is not.
    const x = sine(220, 1)
    const pre = Math.round(0.1 * SR)
    const region = Math.round(0.3013 * SR)
    const post = Math.round(0.1 * SR)
    for (const speed of [1, 0.5]) {
      const loop = renderLoop({ samples: x.subarray(0, pre + region + post), sampleRate: SR, pre, post }, { speed, semitones: 0, cents: 0 })
      expect(loop.length).toBe(Math.round(region / speed))
      const { inner, seam } = jumps(loop)
      expect(seam).toBeLessThanOrEqual(inner * 1.05)
    }
  })

  it('crossfades into the audio before the region at the end of a file', () => {
    const x = sine(220, 0.5)
    const pre = Math.round(0.1 * SR)
    const loop = renderLoop({ samples: x, sampleRate: SR, pre, post: 0 }, { speed: 0.7, semitones: 1, cents: 0 })
    const { inner, seam } = jumps(loop)
    expect(seam).toBeLessThanOrEqual(inner * 1.05)
  })

  it('fades the ends when there is no context', () => {
    const loop = renderLoop({ samples: sine(220, 0.5), sampleRate: SR, pre: 0, post: 0 }, { speed: 1, semitones: 0, cents: 0 })
    expect(loop[0]).toBe(0)
    expect(Math.abs(loop[loop.length - 1]!)).toBeLessThan(0.01)
  })
})

describe('peaks', () => {
  it('reduces to min/max per column', () => {
    const x = new Float32Array([0, 1, -1, 0.5, 0.2, -0.3, 0, 0])
    const { min, max } = peaks(x, 4)
    expect(Array.from(max)).toEqual([1, 0.5, 0.20000000298023224, 0])
    expect(Array.from(min)).toEqual([0, -1, -0.30000001192092896, 0])
  })

  it('covers a sub-range and fills more columns than samples', () => {
    const x = new Float32Array([5, 1, 2, 3, 5])
    expect(Array.from(peaks(x, 2, 1, 4).max)).toEqual([1, 3])
    const wide = peaks(x, 10, 1, 4)
    expect(wide.max.length).toBe(10)
    expect(Array.from(wide.max)).toEqual([1, 1, 1, 1, 2, 2, 2, 3, 3, 3])
    expect(peaks(x, 3, 4, 2).max.every((v) => v === 0)).toBe(true)
  })

  it('reduces a long sine to its envelope', () => {
    const { min, max } = peaks(sine(100, 1), 50)
    expect(max.every((v) => v > 0.49)).toBe(true)
    expect(min.every((v) => v < -0.49)).toBe(true)
  })
})

describe('wav', () => {
  it('round-trips mono and stereo within 16-bit precision', () => {
    const l = sine(440, 0.05)
    const r = sine(660, 0.05)
    l[0] = 1.5 // clips
    l[1] = -1
    for (const chans of [[l], [l, r]]) {
      const buf = encodeWav(chans, 44100)
      expect(buf.byteLength).toBe(44 + l.length * 2 * chans.length)
      const back = decodeWav(buf)
      expect(back.sampleRate).toBe(44100)
      expect(back.channels.length).toBe(chans.length)
      back.channels.forEach((c, ch) => {
        const src = chans[ch]!
        expect(c.length).toBe(src.length)
        for (let i = 0; i < c.length; i++) expect(Math.abs(c[i]! - Math.max(-1, Math.min(1, src[i]!)))).toBeLessThan(1 / 16000)
      })
    }
  })

  it('writes a standard header', () => {
    const v = new DataView(encodeWav([new Float32Array(3)], 48000))
    const text = (at: number) => String.fromCharCode(...new Uint8Array(v.buffer, at, 4))
    expect([text(0), text(8), text(12), text(36)]).toEqual(['RIFF', 'WAVE', 'fmt ', 'data'])
    expect(v.getUint32(24, true)).toBe(48000)
    expect(v.getUint32(28, true)).toBe(96000)
    expect(() => decodeWav(new ArrayBuffer(4))).toThrow()
  })
})
