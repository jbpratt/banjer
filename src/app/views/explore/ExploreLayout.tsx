import type { ReactNode } from 'react'
import styles from './Explore.module.css'

interface Props {
  /** The view's pickers (its Toolbar): what the page is about. */
  controls: ReactNode
  /** How the board is set up (tuning, capo, labels…): a slim bar on top of the board, always in reach. */
  boardSetup?: ReactNode
  /** The board's role key (root, chord…), at the end of the setup bar. */
  legend?: ReactNode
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
 * it stays pinned, with its setup bar, while the content under it (shape cards, chords in the key) scrolls.
 */
export function ExploreLayout({ controls, boardSetup, legend, intro, board, children }: Props) {
  return (
    <div className={styles.layout}>
      <div className={styles.controls}>{controls}</div>
      <div className={styles.main}>
        {intro}
        <div className={styles.stage}>
          {boardSetup && (
            <div className={styles.boardBar} role="group" aria-label="Board setup">
              {boardSetup}
              {legend && <div className={styles.boardLegend}>{legend}</div>}
            </div>
          )}
          {board}
        </div>
        {children}
      </div>
    </div>
  )
}
