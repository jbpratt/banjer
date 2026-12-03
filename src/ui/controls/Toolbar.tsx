import type { ReactNode } from 'react'
import styles from './Toolbar.module.css'

interface Props {
  /** What the page is about: the root or key picker. */
  subject: ReactNode
  /** What to build on it: quality or scale chips. Beside the subject when there is room. */
  detail?: ReactNode
}

/**
 * The one control layout every Explore view uses. Narrow: subject then detail, stacked in
 * reading (and Tab) order. Wide: side by side. The board's setup lives on the board itself
 * (ExploreLayout's setup bar), not here.
 */
export function Toolbar({ subject, detail }: Props) {
  return (
    <div className={styles.toolbar}>
      <div className={styles.grid}>
        <div className={styles.subject}>{subject}</div>
        {detail && <div className={styles.detail}>{detail}</div>}
      </div>
    </div>
  )
}
