import { describe, expect, it } from 'vitest'
import { hann, magnitudes, nextPowerOfTwo, realFft } from './fft.ts'

function naiveDft(x: number[], n: number) {
  const re: number[] = []
  const im: number[] = []
  for (let k = 0; k <= n / 2; k++) {
    let r = 0
    let i = 0
    for (let t = 0; t < n; t++) {
      const v = x[t] ?? 0
      r += v * Math.cos((2 * Math.PI * k * t) / n)
      i -= v * Math.sin((2 * Math.PI * k * t) / n)
    }
    re.push(r)
    im.push(i)
  }
  return { re, im }
}

describe('realFft', () => {
  for (const n of [2, 4, 8, 64, 256]) {
    it(`matches a naive DFT at n = ${n}`, () => {
      const x = Array.from({ length: n }, (_, i) => Math.sin(i * 1.3) + 0.5 * Math.cos(i * 0.21) + (i % 3) * 0.1)
      const got = realFft(x, n)
      const want = naiveDft(x, n)
      for (let k = 0; k <= n / 2; k++) {
        expect(got.re[k]).toBeCloseTo(want.re[k]!, 8)
        expect(got.im[k]).toBeCloseTo(want.im[k]!, 8)
      }
    })
  }

  it('zero-pads short input', () => {
    const x = [1, 2, 3]
    const got = realFft(x, 16)
    const want = naiveDft(x, 16)
    for (let k = 0; k <= 8; k++) expect(got.re[k]).toBeCloseTo(want.re[k]!, 9)
  })

  it('rejects sizes that are not powers of two', () => {
    expect(() => realFft([1, 2, 3], 12)).toThrow()
    expect(nextPowerOfTwo(4097)).toBe(8192)
  })
})

describe('magnitudes', () => {
  it('reads a full-scale sine as about 1 in its bin', () => {
    const n = 4096
    const sr = 48000
    const bin = 100
    const hz = (bin * sr) / n
    const x = Float32Array.from({ length: n }, (_, i) => Math.sin((2 * Math.PI * hz * i) / sr))
    const m = magnitudes(x, n)
    expect(m[bin]).toBeCloseTo(1, 2)
    expect(m[bin + 10]!).toBeLessThan(1e-3)
    expect(hann(5)).toEqual(Float32Array.from([0, 0.5, 1, 0.5, 0]))
  })
})
