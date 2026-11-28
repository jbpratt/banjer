import { useEffect, useId, useRef, useState } from 'react'
import type { RecordingAnalysis } from '../../../audio/ear/analysis.ts'
import type { Looper, LooperState } from '../../../audio/index.ts'
import { exploreSetup } from '../../settings.ts'
import { updateSettings, useSettings } from '../../settingsStore.ts'
import { jamSettings, sameSetup } from '../explore/keys.ts'
import { signed } from './listen.ts'
import { summarize } from './match.ts'
import { createMatchRunner } from './matchRunner.ts'
import styles from './Listen.module.css'

type Scope = 'all' | 'loop'

interface Props {
  looper: Looper
  state: LooperState
  /** Saved-loop key of the source: results are kept per source and scope while on the page. */
  sourceKey: string
}

/**
 * "What key is this in, and how far off A440?" for the loaded recording: the whole file or
 * the A–B loop. A fact about the recording with ways to act on it, never a grade.
 */
export function Matcher({ looper, state: st, sourceKey }: Props) {
  const ids = { title: useId(), scope: useId() }
  const settings = useSettings()
  const [scope, setScope] = useState<Scope>('all')
  const [progress, setProgress] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [results, setResults] = useState<Map<string, RecordingAnalysis>>(() => new Map())
  const runner = useRef<ReturnType<typeof createMatchRunner> | null>(null)

  useEffect(() => {
    const r = createMatchRunner()
    runner.current = r
    return () => r.dispose()
  }, [])

  const regionTag = `${st.region.start.toFixed(2)}-${st.region.end.toFixed(2)}`
  const resultKey = `${sourceKey}|${scope === 'all' ? 'all' : regionTag}`
  const analysis = results.get(resultKey) ?? null

  // A new source or scope drops a run in flight.
  useEffect(() => {
    runner.current?.cancel()
    setProgress(null)
    setError(null)
  }, [resultKey])

  const run = async () => {
    const samples = looper.samples()
    const r = runner.current
    if (!samples || !r) return
    const rate = looper.sampleRate()
    const part = scope === 'all' ? samples : samples.subarray(Math.round(st.region.start * rate), Math.round(st.region.end * rate))
    setError(null)
    setProgress(0)
    const key = resultKey
    try {
      const a = await r.run(part, rate, setProgress)
      setResults((m) => new Map(m).set(key, a))
      setProgress(null)
    } catch (e) {
      if (e instanceof Error && e.message === 'cancelled') return
      setProgress(null)
      setError(`Couldn’t analyse it: ${String(e)}`)
    }
  }

  const s = analysis && analysis.peaks > 0 ? summarize(analysis) : null
  const fixed = s ? st.cents === s.correction : false
  const inUse = s?.setup ? sameSetup(exploreSetup(settings), s.setup.setup) : false

  return (
    <section className={styles.match} aria-labelledby={ids.title}>
      <h2 id={ids.title} className={styles.subtitle}>
        Key and tuning
      </h2>
      <div className={styles.matchRow}>
        <div role="radiogroup" aria-label="Analyse" className={styles.segmented}>
          {(['all', 'loop'] as const).map((v) => (
            <button key={v} type="button" role="radio" aria-checked={scope === v} className={styles.chip} onClick={() => setScope(v)}>
              {v === 'all' ? 'Whole recording' : 'A–B loop'}
            </button>
          ))}
        </div>
        <button type="button" className={styles.button} disabled={progress !== null} onClick={() => void run()}>
          {analysis ? 'Listen again' : 'Find key and tuning'}
        </button>
        <span className={styles.muted} role="status">
          {progress !== null ? `Listening… ${Math.round(progress * 100)}%` : ''}
        </span>
      </div>
      {error && (
        <p className={styles.error} role="alert">
          <span aria-hidden="true">⚠ </span>
          {error}
        </p>
      )}
      {analysis && !s && <p className={styles.muted}>Not enough clear notes in this part to tell.</p>}
      {s && s.best && (
        <div className={styles.matchResult}>
          <p className={styles.matchLine}>
            <strong>{s.tuning}</strong>
            <span aria-hidden="true"> · </span>
            <strong>{s.best.name}</strong> <span className={styles.muted}>({s.sureness})</span>
            {s.runnerUp && (
              <>
                <span aria-hidden="true"> · </span>
                <span>
                  or <a href={s.runnerUp.href}>{s.runnerUp.name}</a>
                </span>
              </>
            )}
          </p>
          <ul className={styles.matchActions} role="list">
            <li>
              <a className={styles.button} href={s.best.href}>
                Explore {s.best.name}
              </a>
            </li>
            {s.setup && s.setupText && (
              <li className={styles.matchSetup}>
                <span>{s.setupText}</span>
                {inUse ? (
                  <span className={styles.muted}>✓ In use</span>
                ) : (
                  <button type="button" className={styles.button} onClick={() => updateSettings(jamSettings(s.setup!))}>
                    Use this<span className="visually-hidden">: {s.setupText}</span>
                  </button>
                )}
              </li>
            )}
            {s.correction !== 0 && (
              <li>
                <button
                  type="button"
                  className={styles.chip}
                  aria-pressed={fixed}
                  onClick={() => looper.setCents(fixed ? 0 : s.correction)}
                >
                  {fixed ? `✓ Loop fine-pitched ${signed(s.correction)}¢` : `Fine-pitch the loop by ${signed(s.correction)}¢`}
                </button>
              </li>
            )}
          </ul>
          <p className={styles.muted}>
            A guess from the notes that ring most; modal tunes and the major key a fifth below share notes.
          </p>
        </div>
      )}
    </section>
  )
}
