import { useId } from 'react'
import type { ReactNode } from 'react'
import { LEVEL_GATE_DB, levelFraction, micErrorHelp, rawInputWarning, useMicLevel } from './mic.ts'
import type { MicControl } from './mic.ts'
import styles from './MicBar.module.css'

interface Props {
  mic: MicControl
  /** What listening is for, shown before the mic starts: "Listen to tune your strings." */
  hint?: ReactNode
}

/**
 * Start/Stop listening, the level meter, and why the mic didn't start, in plain language.
 * Pair with `useMic()`; the view's hold on the mic ends when it unmounts.
 */
export function MicBar({ mic, hint }: Props) {
  const running = mic.status === 'running'
  const db = useMicLevel(running)
  const labelId = useId()
  const help = mic.status === 'error' && mic.error ? micErrorHelp(mic.error, mic.message, 'Start listening') : null
  const warning = running ? rawInputWarning(mic.settings) : null
  const loud = db >= LEVEL_GATE_DB
  return (
    <div className={styles.bar}>
      <div className={styles.row}>
        {running ? (
          <button type="button" className={styles.button} onClick={mic.stop}>
            <span className={styles.stopIcon} aria-hidden="true" />
            Stop listening
          </button>
        ) : (
          <button
            type="button"
            className={`${styles.button} ${styles.primary}`}
            disabled={mic.status === 'starting'}
            onClick={() => void mic.start()}
          >
            <span className={styles.micIcon} aria-hidden="true" />
            {mic.status === 'starting' ? 'Opening the mic…' : 'Start listening'}
          </button>
        )}
        {running ? (
          <div className={styles.level}>
            <span className={styles.levelLabel} id={labelId}>
              Level
            </span>
            <div
              className={styles.meter}
              role="meter"
              aria-labelledby={labelId}
              aria-valuemin={-70}
              aria-valuemax={0}
              aria-valuenow={Math.round(db)}
              aria-valuetext={loud ? 'loud enough to read' : 'too quiet to read'}
            >
              <span className={styles.fill} style={{ inlineSize: `${levelFraction(db) * 100}%` }} data-loud={loud || undefined} />
              <span className={styles.gate} style={{ insetInlineStart: `${levelFraction(LEVEL_GATE_DB) * 100}%` }} aria-hidden="true" />
            </div>
            <span className={styles.levelText} aria-hidden="true">
              {loud ? 'hearing you' : 'quiet'}
            </span>
          </div>
        ) : (
          hint && <p className={styles.hint}>{hint}</p>
        )}
      </div>
      <div role="status" className={styles.messages}>
        {help && (
          <p className={styles.error}>
            <strong>{help.title}.</strong> {help.fix}
          </p>
        )}
        {warning && <p className={styles.warning}>{warning}</p>}
      </div>
    </div>
  )
}
