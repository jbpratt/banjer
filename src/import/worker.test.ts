// The reader's lifetimes: the worker gives up after a timeout, and pdf.js is freed on a reject.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { READ_TIMEOUT_MS, TIMEOUT_TEXT, TabReadError, readInWorker } from './index.ts'
import type { ReaderWorker } from './index.ts'
import { extractPdf } from './pdf/extract.ts'
import type { PdfJsModule } from './pdf/extract.ts'

/** A worker that takes the request and never answers. */
function silentWorker() {
  const w = { terminated: 0, posted: 0 }
  const worker: ReaderWorker = {
    postMessage: () => void w.posted++,
    addEventListener: () => {},
    terminate: () => void w.terminated++,
  }
  return { w, worker }
}

describe('readInWorker', () => {
  afterEach(() => void vi.useRealTimers())

  it('gives up after the timeout with a plain-words failure, and terminates the worker', async () => {
    vi.useFakeTimers()
    const { w, worker } = silentWorker()
    const read = readInWorker(new ArrayBuffer(8), {}, { makeWorker: () => worker })
    const caught = read.catch((e: unknown) => e)
    await vi.advanceTimersByTimeAsync(READ_TIMEOUT_MS - 1)
    expect(w.terminated).toBe(0)
    await vi.advanceTimersByTimeAsync(1)
    const e = await caught
    expect(e).toBeInstanceOf(TabReadError)
    expect(e).toMatchObject({ code: 'failed', message: TIMEOUT_TEXT })
    expect([w.posted, w.terminated]).toEqual([1, 1])
  })
})

describe('extractPdf', () => {
  it('destroys the loading task when the document fails to open', async () => {
    const destroy = vi.fn(() => Promise.resolve())
    const boom = new Error('Invalid PDF structure.')
    const pdfjs = { getDocument: () => ({ promise: Promise.reject(boom), destroy }), OPS: {} } as unknown as PdfJsModule
    await expect(extractPdf(pdfjs, new Uint8Array(4))).rejects.toBe(boom)
    expect(destroy).toHaveBeenCalledOnce()
  })
})
