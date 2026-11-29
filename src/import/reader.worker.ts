// The tab reader's module worker: pdf.js parsing and recognition, off the main thread (a long
// main-thread stall would starve the tab player's lookahead scheduler).
//
// pdf.js runs here with its "fake worker" (in this thread): we hand it the worker module via
// globalThis.pdfjsWorker so it doesn't try to spawn a nested worker from a URL. Imports are
// static because Vite builds workers as one IIFE file; the whole worker is fetched lazily, on
// the first read.
import * as pdfjs from 'pdfjs-dist'
import * as pdfWorker from 'pdfjs-dist/build/pdf.worker.mjs'
import { TabReadError } from './errors.ts'
import { readWith } from './read.ts'
import { READ_REQUEST, READ_RESULT, type ReadRequest, type ReadResult } from './protocol.ts'

;(globalThis as { pdfjsWorker?: unknown }).pdfjsWorker = pdfWorker

// pdf.js's worker module also listens on this worker's port for its own protocol; it ignores
// our messages, and the main thread ignores its.
self.addEventListener('message', (e: MessageEvent<unknown>) => {
  const req = e.data as ReadRequest | null
  if (!req || req.kind !== READ_REQUEST) return
  readWith(pdfjs, req.data, req.opts).then(
    (tab) => post({ kind: READ_RESULT, id: req.id, tab }),
    (err: unknown) => {
      const e = err instanceof TabReadError ? err : new TabReadError('failed', err instanceof Error ? err.message : String(err))
      post({ kind: READ_RESULT, id: req.id, error: { code: e.code, message: e.message } })
    },
  )
})

function post(msg: ReadResult) {
  ;(self as unknown as { postMessage(m: unknown): void }).postMessage(msg)
}
