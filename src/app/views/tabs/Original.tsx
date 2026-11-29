import type { OriginalProps } from './tabTypes.ts'

/** The printed line holding the current measure, rendered from the PDF. Placeholder until the library lane lands. */
export function Original({ current }: OriginalProps) {
  return current === null ? null : <p>Original</p>
}
