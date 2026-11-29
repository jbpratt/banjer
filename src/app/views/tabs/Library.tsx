import { useState } from 'react'
import { formatRoute } from '../../routes.ts'
import { ImportBox } from './ImportBox.tsx'
import { importSummary, prefsLine, sortMetas } from './tabs.ts'
import type { TabMeta } from './tabTypes.ts'
import styles from './Tabs.module.css'

/** One file in the import queue, with its own status. */
export interface ImportItem {
  key: number
  /** Files opened together share a batch; the status line sums up the latest one. */
  batch: number
  name: string
  status: 'waiting' | 'reading' | 'done' | 'dup' | 'failed'
  /** The tab it became (done) or already is (dup). */
  id?: string
  title?: string
  error?: string
  unsaved?: boolean
}

interface Props {
  /** null while the library loads. */
  metas: readonly TabMeta[] | null
  items: readonly ImportItem[]
  unsaved: (id: string) => boolean
  onFiles: (files: File[]) => void
  onLink: (url: string) => void
  onSample: () => void
  onDismiss: (key: number) => void
  onDelete: (id: string) => void
  linkValue?: string | undefined
}

export function Library({ metas, items, unsaved, onFiles, onLink, onSample, onDismiss, onDelete, linkValue }: Props) {
  const [confirm, setConfirm] = useState<string | null>(null)
  const sorted = metas ? sortMetas(metas) : null
  const confirming = confirm ? sorted?.find((m) => m.id === confirm) : undefined

  const latest = items.reduce((b, i) => Math.max(b, i.batch), 0)
  const batch = items.filter((i) => i.batch === latest)
  const done = batch.filter((i) => i.status === 'done' || i.status === 'dup').length
  const failed = batch.filter((i) => i.status === 'failed').length
  // Finished imports show as library rows; the queue lists the rest.
  const queue = items.filter((i) => i.status !== 'done')

  return (
    <section className={styles.page} aria-labelledby="tabs-title">
      <header className={styles.head}>
        <h1 id="tabs-title">Tabs</h1>
        <p className={styles.muted}>Open tab PDFs to hear them slowly, loop a part, and follow along on the fretboard.</p>
      </header>

      <ImportBox onFiles={onFiles} onLink={onLink} linkValue={linkValue} />

      <p className={styles.status} role="status">
        {importSummary(done, failed, batch.length)}
      </p>

      {queue.length > 0 && (
        <ul className={styles.rows} role="list" aria-label="Importing">
          {queue.map((i) => (
            <li key={i.key} className={styles.row} data-failed={i.status === 'failed' || undefined}>
              <span className={styles.fileName}>{i.name}</span>
              <span className={styles.rowBody}>
                {i.status === 'waiting' && <span className={styles.muted}>Waiting…</span>}
                {i.status === 'reading' && <span className={styles.muted}>Reading…</span>}
                {i.status === 'failed' && (
                  <span className={styles.rowError}>
                    <span aria-hidden="true">⚠ </span>
                    {i.error}
                  </span>
                )}
                {i.status === 'dup' && i.id && (
                  <span>
                    Already here: <a href={formatRoute({ view: 'tabs', id: i.id })}>{i.title}</a>
                  </span>
                )}
              </span>
              {(i.status === 'failed' || i.status === 'dup') && (
                <button type="button" className={styles.button} onClick={() => onDismiss(i.key)}>
                  Dismiss
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      {sorted === null ? (
        <p className={styles.muted}>Loading your tabs…</p>
      ) : sorted.length === 0 ? (
        <p className={styles.empty}>
          No tabs here yet. Open a tab PDF above, or{' '}
          <button type="button" className={styles.button} onClick={onSample}>
            Try the sample tune
          </button>
        </p>
      ) : (
        <ul className={styles.rows} role="list" aria-label="Your tabs">
          {sorted.map((m) => {
            const settings = prefsLine(m.prefs)
            return (
              <li key={m.id} className={styles.row}>
                <a className={styles.tabTitle} href={formatRoute({ view: 'tabs', id: m.id })}>
                  {m.title}
                </a>
                <span className={styles.rowBody}>
                  <span className={styles.muted}>{m.setupLine}</span>
                  {(m.openWarnings > 0 || settings || unsaved(m.id)) && (
                    <span className={styles.rowNotes}>
                      {m.openWarnings > 0 && (
                        <span className={styles.warn}>
                          <span aria-hidden="true">⚠ </span>
                          {m.openWarnings} to check
                        </span>
                      )}
                      {settings && <span>{settings}</span>}
                      {unsaved(m.id) && <span>Not saved: lasts until you leave</span>}
                    </span>
                  )}
                </span>
                <button type="button" className={styles.remove} aria-label={`Delete ${m.title}`} onClick={() => setConfirm(m.id)}>
                  ×
                </button>
              </li>
            )
          })}
        </ul>
      )}

      {confirming && (
        <p className={styles.confirm} role="alert">
          Delete {confirming.title}? {confirming.fileName ? 'Its PDF and your fixes go too.' : 'Your fixes go too.'} It can’t be undone.
          <button
            type="button"
            className={styles.button}
            onClick={() => {
              setConfirm(null)
              onDelete(confirming.id)
            }}
          >
            Delete
          </button>
          <button type="button" className={styles.button} onClick={() => setConfirm(null)}>
            Keep
          </button>
        </p>
      )}

      <p className={styles.muted}>
        Tabs stay in this browser with their PDFs, and the browser may clear them (Safari does after a few weeks away). Keep your PDFs so you
        can open them again.
      </p>
    </section>
  )
}
