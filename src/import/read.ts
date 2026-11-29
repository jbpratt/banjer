// The reader proper: bytes → primitives (pdf.js) → Tab (recognizer). Runs inside the reader
// worker in the browser, or inline (Node, and browsers without module workers).
import type { Tab } from '../domain/types.ts'
import { TabReadError } from './errors.ts'
import { extractPdf, type PdfJsModule } from './pdf/extract.ts'
import { recognizeTab, type RecognizeOptions } from './recognize/index.ts'

/** "%PDF-" within the first KiB (some files carry junk before the header). */
export function looksLikePdf(bytes: Uint8Array): boolean {
  const head = bytes.subarray(0, 1024)
  for (let i = 0; i + 4 < head.length; i++) {
    if (head[i] === 0x25 && head[i + 1] === 0x50 && head[i + 2] === 0x44 && head[i + 3] === 0x46 && head[i + 4] === 0x2d) return true
  }
  return false
}

function toReadError(e: unknown): TabReadError {
  if (e instanceof TabReadError) return e
  const name = (e as { name?: unknown } | null)?.name
  if (name === 'PasswordException') return new TabReadError('encrypted', 'This PDF is password-protected. Open it, save an unprotected copy, and try that.')
  if (name === 'InvalidPDFException' || name === 'FormatError') return new TabReadError('not-pdf', 'This file isn’t a PDF Banjer can open (it may be damaged).')
  const detail = e instanceof Error && e.message ? ` (${e.message})` : ''
  return new TabReadError('failed', `Something went wrong reading this PDF${detail}.`)
}

export async function readWith(pdfjs: PdfJsModule, data: ArrayBuffer, opts: RecognizeOptions = {}): Promise<Tab> {
  const bytes = new Uint8Array(data)
  if (!looksLikePdf(bytes)) throw new TabReadError('not-pdf', 'This file isn’t a PDF.')
  try {
    const doc = await extractPdf(pdfjs, bytes)
    return recognizeTab(doc, opts)
  } catch (e) {
    throw toReadError(e)
  }
}

const isNode = typeof process !== 'undefined' && process.versions?.node != null && typeof window === 'undefined'

/**
 * pdf.js for running in this thread. In Node, the legacy build (its fake worker loads itself);
 * in a browser, the modern build with its worker module handed over as the "fake worker", so
 * pdf.js parses in this same thread instead of spawning another worker.
 */
export async function loadPdfJs(): Promise<PdfJsModule> {
  if (isNode) {
    const spec = 'pdfjs-dist/legacy/build/pdf.mjs'
    return (await import(/* @vite-ignore */ spec)) as PdfJsModule
  }
  const [pdfjs, worker] = await Promise.all([import('pdfjs-dist'), import('pdfjs-dist/build/pdf.worker.mjs')])
  ;(globalThis as { pdfjsWorker?: unknown }).pdfjsWorker = worker
  return pdfjs
}

export async function readInline(data: ArrayBuffer, opts: RecognizeOptions = {}): Promise<Tab> {
  let pdfjs: PdfJsModule
  try {
    pdfjs = await loadPdfJs()
  } catch (e) {
    throw new TabReadError('failed', `Couldn’t load the PDF reader${e instanceof Error ? ` (${e.message})` : ''}.`)
  }
  return readWith(pdfjs, data, opts)
}
