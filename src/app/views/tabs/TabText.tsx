// "Notes as text" (ux.md §4, Accessibility): the tab as one sentence per measure, in a
// disclosure under the staff. Screen-reader users get list navigation; anyone can read it.
import type { ModeId, NoteName, Setup, TabMeasure } from '../../../domain/types.ts'
import { measureWords } from '../../../ui/instrument/tabLayout.ts'

export interface TabTextProps {
  measures: readonly TabMeasure[]
  setup: Setup
  tonality?: { tonic: NoteName; mode: ModeId }
  /** Say degrees first (default) or note names first. */
  labels?: 'degree' | 'note'
  /** Section letters at section starts (from tabParts). */
  parts?: readonly { start: number; label: string }[]
  className?: string
}

export function TabText({ measures, setup, tonality, labels = 'degree', parts, className }: TabTextProps) {
  const ctx = { setup, tonality, labels }
  return (
    <details className={className}>
      <summary>Notes as text</summary>
      <ol>
        {measures.map((m, i) => (
          <li key={i} value={m.number}>
            {measureWords(measures, i, ctx, parts)}
          </li>
        ))}
      </ol>
    </details>
  )
}
