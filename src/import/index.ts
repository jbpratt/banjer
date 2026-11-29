// Reading tab PDFs into a Tab. Contract agreed 2026-11-28; implementation: reader lane.
// pdf.js (pdfjs-dist) is loaded lazily, and the work runs off the main thread in the browser
// (a long main-thread stall would starve the tab player's lookahead scheduler): a module worker
// (reader.worker.ts) when the browser has one, else inline; in Node (tests), inline.
import type { Tab } from '../domain/types.ts'
import { TabReadError } from './errors.ts'
import { READ_REQUEST, READ_RESULT, type ReadRequest, type ReadResult } from './protocol.ts'

export { TabReadError, type TabReadErrorCode } from './errors.ts'

export interface TabReadOptions {
  /** The file's name, used for the title when none is printed. */
  fileName?: string
}

/** Bump when the reader's output changes, so stored tabs can be re-read from their PDF. */
export const READER_VERSION = 1

/**
 * Read a tab PDF. Resolves with the tab (with `warnings` and `guessed` for anything doubtful),
 * or rejects with a TabReadError. `data` is not retained (it may be transferred to a worker).
 */
export async function readTabPdf(data: ArrayBuffer, opts: TabReadOptions = {}): Promise<Tab> {
  const options = opts.fileName ? { fileName: opts.fileName } : {}
  if (canUseWorker()) {
    const copy = data.slice(0) // kept for the inline retry if the worker can't start
    try {
      return await readInWorker(data, options)
    } catch (e) {
      if (!(e instanceof WorkerUnavailable)) throw e
      const { readInline } = await import('./read.ts')
      return readInline(copy, options)
    }
  }
  const { readInline } = await import('./read.ts')
  return readInline(data, options)
}

function canUseWorker(): boolean {
  return typeof Worker !== 'undefined' && typeof window !== 'undefined'
}

class WorkerUnavailable extends Error {}

let nextId = 1

function readInWorker(data: ArrayBuffer, opts: TabReadOptions): Promise<Tab> {
  return new Promise<Tab>((resolve, reject) => {
    let worker: Worker
    try {
      worker = new Worker(new URL('./reader.worker.ts', import.meta.url), { type: 'module' })
    } catch {
      reject(new WorkerUnavailable())
      return
    }
    const id = nextId++
    const done = () => worker.terminate()
    worker.addEventListener('message', (e: MessageEvent<unknown>) => {
      const msg = e.data as ReadResult | null
      if (!msg || msg.kind !== READ_RESULT || msg.id !== id) return // pdf.js's own chatter
      done()
      if (msg.tab) resolve(msg.tab)
      else reject(new TabReadError(msg.error.code, msg.error.message))
    })
    worker.addEventListener('error', (e) => {
      // A load or syntax error in the worker script itself: retry inline.
      e.preventDefault()
      done()
      reject(new WorkerUnavailable())
    })
    const req: ReadRequest = { kind: READ_REQUEST, id, data, opts }
    worker.postMessage(req, [data])
  })
}
