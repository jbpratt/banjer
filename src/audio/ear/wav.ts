// 16-bit PCM WAV: encode (to save a take) and a minimal decode (for tests). Pure.

export interface PcmAudio {
  sampleRate: number
  /** One array per channel, all the same length, samples in [-1, 1]. */
  channels: Float32Array<ArrayBuffer>[]
}

/** Encode one or two channels as a 16-bit PCM WAV file. Samples outside [-1, 1] clip. */
export function encodeWav(channels: readonly Float32Array[], sampleRate: number): ArrayBuffer {
  const count = channels.length
  if (count < 1 || count > 2) throw new RangeError('encodeWav: mono or stereo only')
  const frames = channels[0]!.length
  if (channels.some((c) => c.length !== frames)) throw new RangeError('encodeWav: channel lengths differ')
  const rate = Math.round(sampleRate)
  const dataBytes = frames * count * 2
  const buf = new ArrayBuffer(44 + dataBytes)
  const v = new DataView(buf)
  const ascii = (at: number, s: string) => {
    for (let i = 0; i < s.length; i++) v.setUint8(at + i, s.charCodeAt(i))
  }
  ascii(0, 'RIFF')
  v.setUint32(4, 36 + dataBytes, true)
  ascii(8, 'WAVE')
  ascii(12, 'fmt ')
  v.setUint32(16, 16, true)
  v.setUint16(20, 1, true) // PCM
  v.setUint16(22, count, true)
  v.setUint32(24, rate, true)
  v.setUint32(28, rate * count * 2, true)
  v.setUint16(32, count * 2, true)
  v.setUint16(34, 16, true)
  ascii(36, 'data')
  v.setUint32(40, dataBytes, true)
  let at = 44
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < count; c++) {
      const s = Math.max(-1, Math.min(1, channels[c]![i]!))
      v.setInt16(at, Math.round(s < 0 ? s * 32768 : s * 32767), true)
      at += 2
    }
  }
  return buf
}

/** Decode a 16-bit PCM WAV (any channel count). Throws on anything else. */
export function decodeWav(buf: ArrayBuffer): PcmAudio {
  const v = new DataView(buf)
  const tag = (at: number) =>
    String.fromCharCode(v.getUint8(at), v.getUint8(at + 1), v.getUint8(at + 2), v.getUint8(at + 3))
  if (buf.byteLength < 12 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('decodeWav: not a WAV file')
  let count = 0
  let sampleRate = 0
  let at = 12
  while (at + 8 <= buf.byteLength) {
    const id = tag(at)
    const size = v.getUint32(at + 4, true)
    const body = at + 8
    if (id === 'fmt ') {
      if (v.getUint16(body, true) !== 1 || v.getUint16(body + 14, true) !== 16) {
        throw new Error('decodeWav: 16-bit PCM only')
      }
      count = v.getUint16(body + 2, true)
      sampleRate = v.getUint32(body + 4, true)
    } else if (id === 'data') {
      if (!count) throw new Error('decodeWav: data before fmt')
      const frames = Math.floor(Math.min(size, buf.byteLength - body) / (2 * count))
      const channels = Array.from({ length: count }, () => new Float32Array(frames))
      for (let i = 0; i < frames; i++) {
        for (let c = 0; c < count; c++) channels[c]![i] = v.getInt16(body + (i * count + c) * 2, true) / 32768
      }
      return { sampleRate, channels }
    }
    at = body + size + (size & 1)
  }
  throw new Error('decodeWav: no data chunk')
}
