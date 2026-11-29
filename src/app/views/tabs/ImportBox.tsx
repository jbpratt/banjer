import { useEffect, useId, useRef, useState } from 'react'
import type { DragEvent, FormEvent } from 'react'
import styles from './Tabs.module.css'

interface Props {
  onFiles: (files: File[]) => void
  onLink: (url: string) => void
  /** A link the route asked for, shown in the link field. */
  linkValue?: string | undefined
}

/** Open or drop tab PDFs (several at once), or try a link. */
export function ImportBox({ onFiles, onLink, linkValue }: Props) {
  const [over, setOver] = useState(false)
  const [url, setUrl] = useState(linkValue ?? '')
  const fileRef = useRef<HTMLInputElement>(null)
  const ids = { file: useId(), url: useId(), hint: useId() }

  useEffect(() => {
    if (linkValue) setUrl(linkValue)
  }, [linkValue])

  const onDrop = (e: DragEvent) => {
    e.preventDefault()
    setOver(false)
    const files = [...e.dataTransfer.files]
    if (files.length) return onFiles(files)
    const text = e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text/plain')
    const link = text
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l && !l.startsWith('#'))
    if (link) {
      setUrl(link)
      onLink(link)
    }
  }

  const onSubmit = (e: FormEvent) => {
    e.preventDefault()
    if (url.trim()) onLink(url.trim())
  }

  return (
    <div
      className={styles.source}
      data-over={over || undefined}
      onDragOver={(e) => {
        e.preventDefault()
        setOver(true)
      }}
      onDragLeave={() => setOver(false)}
      onDrop={onDrop}
    >
      <div className={styles.sourceRow}>
        <input
          ref={fileRef}
          id={ids.file}
          className="visually-hidden"
          type="file"
          multiple
          accept="application/pdf,.pdf"
          onChange={(e) => {
            const files = [...(e.target.files ?? [])]
            e.target.value = ''
            onFiles(files)
          }}
        />
        <button type="button" className={styles.button} onClick={() => fileRef.current?.click()}>
          Open PDFs…
        </button>
        <span className={styles.muted}>or drop them here</span>
      </div>
      <details className={styles.link} open={linkValue ? true : undefined}>
        <summary>From a link</summary>
        <form className={styles.urlForm} onSubmit={onSubmit}>
          <p id={ids.hint} className={styles.muted}>
            Most sites don’t let other pages read their files, so this often fails. Links to raw files on GitHub work.
          </p>
          <label htmlFor={ids.url}>PDF link</label>
          <div className={styles.urlRow}>
            <input
              id={ids.url}
              className={styles.input}
              type="url"
              inputMode="url"
              placeholder="https://…/tune.pdf"
              aria-describedby={ids.hint}
              value={url}
              onChange={(e) => setUrl(e.target.value)}
            />
            <button type="submit" className={styles.button}>
              Open
            </button>
          </div>
        </form>
      </details>
    </div>
  )
}
