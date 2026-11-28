import { useId } from 'react'
import type { ReactNode } from 'react'
import styles from './Toolbar.module.css'

/** Setup behind a one-line summary that opens to the controls. */
export interface SetupDisclosure {
  /** "Open G · capo 2 · Degrees". */
  summary: string
  open: boolean
  onToggle: (open: boolean) => void
}

interface Props {
  /** What the page is about: the root or key picker. */
  subject: ReactNode
  /** What to build on it: quality or scale chips. Beside the subject when there is room. */
  detail?: ReactNode
  /** How the board is set up (tuning, labels, capo, frets): a quieter row after the rest. */
  setup: ReactNode
  /** Collapse the setup behind a summary row (the board then starts higher on phones). */
  disclosure?: SetupDisclosure
}

/**
 * The one control layout every Explore view uses. Narrow: subject, detail, setup stacked
 * in reading (and Tab) order. Wide: subject and detail side by side, setup in a row below;
 * with no detail, setup sits beside the subject instead. With a disclosure, the setup row is
 * a summary button that opens to the controls.
 */
export function Toolbar({ subject, detail, setup, disclosure }: Props) {
  const panelId = useId()
  const hidden = disclosure !== undefined && !disclosure.open
  return (
    <div className={styles.toolbar}>
      <div className={styles.grid}>
        <div className={styles.subject}>{subject}</div>
        {detail && <div className={styles.detail}>{detail}</div>}
        <div className={styles.setupArea} data-disclosure={disclosure ? '' : undefined}>
          {disclosure && (
            <button
              type="button"
              className={styles.summary}
              aria-expanded={disclosure.open}
              aria-controls={panelId}
              onClick={() => disclosure.onToggle(!disclosure.open)}
            >
              <span className={styles.summaryLabel}>Board</span>
              <span className={styles.summaryText}>{disclosure.summary}</span>
              <span className={styles.summaryAction}>
                {disclosure.open ? 'Hide' : 'Change'}
                <span className={styles.chevron} aria-hidden="true" />
              </span>
            </button>
          )}
          <div id={panelId} className={styles.setup} role="group" aria-label="Board setup" hidden={hidden}>
            {setup}
          </div>
        </div>
      </div>
    </div>
  )
}
