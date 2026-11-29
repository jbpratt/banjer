import { useEffect, useId, useRef } from 'react'
import { TransportOptions } from './Transport.tsx'
import type { TransportOptionsProps } from './Transport.tsx'
import styles from './Player.module.css'

export interface MoreSheetProps extends TransportOptionsProps {
  open: boolean
  onClose: () => void
  original: boolean
  onOriginal: () => void
  onDetails: () => void
  /** "A dorian in Explore ↗" link. */
  explore: { href: string; label: string }
}

/**
 * The phone's More sheet: a modal <dialog> at the bottom (focus stays inside; Escape closes it
 * natively) with every transport option, Original, Details and the Explore link.
 */
export function MoreSheet({ open, onClose, original, onOriginal, onDetails, explore, ...options }: MoreSheetProps) {
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId()

  useEffect(() => {
    const d = ref.current
    if (!d) return
    if (open && !d.open) d.showModal()
    if (!open && d.open) d.close()
  }, [open])

  return (
    <dialog ref={ref} className={styles.sheet} aria-labelledby={titleId} onClose={onClose}>
      {open && (
        <div className={styles.sheetBody}>
          <div className={styles.sheetHead}>
            <h2 id={titleId} className={styles.sheetTitle}>
              More
            </h2>
            <button type="button" className={styles.chip} aria-label="Close" onClick={onClose}>
              ✕
            </button>
          </div>
          <TransportOptions {...options} />
          <div className={styles.chips}>
            <button type="button" className={styles.chip} aria-pressed={original} onClick={onOriginal}>
              Original
            </button>
            <button
              type="button"
              className={styles.chip}
              onClick={() => {
                onClose()
                onDetails()
              }}
            >
              Details
            </button>
            <a className={styles.chip} href={explore.href}>
              {explore.label}
            </a>
          </div>
        </div>
      )}
    </dialog>
  )
}
