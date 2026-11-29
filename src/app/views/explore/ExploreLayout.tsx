import type { ReactNode } from 'react'
import styles from './Explore.module.css'

interface Props {
  /** The view's pickers and board setup (its Toolbar), plus anything that changes the setup. */
  controls: ReactNode
  /** What the board shows (a chord's name and rule, a scale's title), above the board. */
  intro?: ReactNode
  /** The fretboard and its live status line; pinned at the top when there's height for it. */
  board: ReactNode
  /** Everything else, in reading order, under the board. */
  children?: ReactNode
}

/**
 * Every Explore view's frame: controls, the intro, the board, then the rest. The board comes
 * straight after a short intro so it is on screen from the start, and on screens with the room
 * it stays pinned while the content under it (shape cards, chords in the key) scrolls.
 */
export function ExploreLayout({ controls, intro, board, children }: Props) {
  return (
    <div className={styles.layout}>
      <div className={styles.controls}>{controls}</div>
      <div className={styles.main}>
        {intro}
        <div className={styles.stage}>{board}</div>
        {children}
      </div>
    </div>
  )
}
