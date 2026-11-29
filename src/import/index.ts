// Reading tab PDFs into a Tab. Contract agreed 2026-11-28; implementation: reader lane.
// pdf.js (pdfjs-dist) is loaded lazily, and the work runs off the main thread in the browser
// (a long main-thread stall would starve the tab player's lookahead scheduler).
import type { Tab } from '../domain/types.ts'

/** Why a file couldn't be read at all (partial reads come back as a Tab with warnings). */
export type TabReadErrorCode =
  /** Not a PDF (or a damaged one). */
  | 'not-pdf'
  /** Password-protected. */
  | 'encrypted'
  /** No text in it: a scan or a photo. Reading those needs OCR, which Banjer doesn't do. */
  | 'no-text'
  /** Text, but no tab staff Banjer recognises. */
  | 'no-tab'
  | 'failed'

export class TabReadError extends Error {
  readonly code: TabReadErrorCode
  constructor(code: TabReadErrorCode, message: string) {
    super(message)
    this.name = 'TabReadError'
    this.code = code
  }
}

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
  void [data, opts]
  throw new TabReadError('failed', 'The tab reader isn’t built yet.')
}
