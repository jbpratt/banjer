// TabReadError lives here so the reader's modules can throw it without importing index.ts
// (an import cycle); index.ts re-exports it as the public contract.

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

export const TAB_READ_ERROR_CODES: readonly TabReadErrorCode[] = ['not-pdf', 'encrypted', 'no-text', 'no-tab', 'failed']
