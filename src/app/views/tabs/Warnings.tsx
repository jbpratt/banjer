import { useId, useState } from 'react'
import type { TabField } from '../../../domain/types.ts'
import type { PanelWarning } from './player.ts'
import styles from './Player.module.css'

/** A Details field a warning can open. */
export type DetailsField = 'title' | 'tuning' | 'capo' | 'timeSignature' | 'tempo' | 'key' | 'form'

/** Where a warning's field is fixed, and the button that goes there. */
const FIX_IN_DETAILS: Partial<Record<TabField, { field: DetailsField; label: string }>> = {
  title: { field: 'title', label: 'Fix the title' },
  tuning: { field: 'tuning', label: 'Set the tuning' },
  capo: { field: 'capo', label: 'Set the capo' },
  timeSignature: { field: 'timeSignature', label: 'Set the meter' },
  tempo: { field: 'tempo', label: 'Set full speed' },
  key: { field: 'key', label: 'Set the key' },
  repeats: { field: 'form', label: 'Fix the repeats' },
}

interface Props {
  warnings: readonly PanelWarning[]
  /** Moves the cursor to a printed measure number. */
  onGoTo: (measure: number) => void
  /** Applies a warning's one-click form fix. */
  onFix: (w: PanelWarning) => void
  onDetails: (field: DetailsField, measure?: number) => void
  /** For rhythm and note warnings: show the original page at that measure. */
  onOriginal: (measure?: number) => void
  /** "Looks right": remembered in edits.checked. */
  onChecked: (id: string) => void
}

/** "⚠ 2 things to check": what the reader guessed or doubts, each with a way to check or fix it. */
export function Warnings({ warnings, onGoTo, onFix, onDetails, onOriginal, onChecked }: Props) {
  // Open on arrival when anything is unresolved; the learner can hide it.
  const [open, setOpen] = useState(true)
  const listId = useId()
  if (warnings.length === 0) return null
  const n = warnings.length
  return (
    <section className={styles.warnings} aria-label="Things to check">
      <div className={styles.warningsHead}>
        <h2 className={styles.warningsTitle}>
          <span aria-hidden="true">⚠ </span>
          {n === 1 ? '1 thing to check' : `${n} things to check`}
        </h2>
        <button type="button" className={styles.linkButton} aria-expanded={open} aria-controls={listId} onClick={() => setOpen(!open)}>
          {open ? 'Hide' : 'Show'}
        </button>
      </div>
      <ul id={listId} className={styles.warningList} hidden={!open}>
        {warnings.map((w) => {
          const details = FIX_IN_DETAILS[w.field]
          return (
            <li key={w.id} className={styles.warning}>
              <p className={styles.warningText}>{w.text}</p>
              <div className={styles.chips}>
                {w.measure !== undefined && (
                  <button type="button" className={`${styles.chip} ${styles.small}`} onClick={() => onGoTo(w.measure!)}>
                    Go to m. {w.measure}
                  </button>
                )}
                {w.fix ? (
                  <button type="button" className={`${styles.chip} ${styles.small}`} onClick={() => onFix(w)}>
                    {w.fix.label}
                  </button>
                ) : details ? (
                  <button type="button" className={`${styles.chip} ${styles.small}`} onClick={() => onDetails(details.field, w.measure)}>
                    {details.label}
                  </button>
                ) : (
                  <button type="button" className={`${styles.chip} ${styles.small}`} onClick={() => onOriginal(w.measure)}>
                    Compare with the original
                  </button>
                )}
                <button type="button" className={`${styles.chip} ${styles.small}`} onClick={() => onChecked(w.id)}>
                  Looks right
                </button>
              </div>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
