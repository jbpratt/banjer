import { useEffect, useRef, useState } from 'react'
import type { ChordEvent, NoteVerdict } from '../../../audio/index.ts'
import type { Setup } from '../../../domain/types.ts'
import type { Frets4, SpelledNote } from '../../../theory/index.ts'
import { getEngine } from '../../audio.ts'
import { acquireMic, micErrorText, releaseMic } from '../../micCheck.ts'
import { checkTargets, chordCheckReport, verdictWord, whereText } from './chordCheck.ts'
import styles from './MicChordCheck.module.css'

interface Props {
  setup: Setup
  /** The selected shape, strings 1–4, capo-relative. */
  frets: Frets4
  root: SpelledNote
  quality: string
  /** The chord, "G7". */
  title: string
  /** Which card: "Open, fret 3". */
  shape: string
}

type State =
  | { kind: 'idle' }
  | { kind: 'starting' }
  | { kind: 'listening' }
  | { kind: 'heard'; event: ChordEvent }
  | { kind: 'timeout' }
  | { kind: 'error'; text: string }

const TIMEOUT_MS = 10000

/** Shape + word for a verdict, never color alone: ● heard, ◐ faint, ○ missing. */
function Verdict({ v }: { v: NoteVerdict }) {
  return (
    <span className={styles.verdict} data-verdict={v}>
      <span className={styles.glyph} aria-hidden="true">
        {v === 'present' ? '●' : v === 'faint' ? '◐' : '○'}
      </span>
      {verdictWord(v)}
    </span>
  )
}

/**
 * "Check with mic": listens for the next strum of the selected shape and says which chord tones
 * sounded. Facts against the shape on screen; nothing is kept.
 */
export function MicChordCheck({ setup, frets, root, quality, title, shape }: Props) {
  const [state, setState] = useState<State>({ kind: 'idle' })
  const holding = useRef(false)
  const run = useRef(0)

  // Let go of the mic when the card changes or the lab closes; a pending check resolves null.
  useEffect(
    () => () => {
      run.current++
      if (holding.current) {
        holding.current = false
        releaseMic()
      }
    },
    [],
  )

  async function listen() {
    const id = ++run.current
    if (!holding.current) {
      setState({ kind: 'starting' })
      const r = await acquireMic()
      if (id !== run.current) {
        if (r.ok) releaseMic()
        return
      }
      if (!r.ok) {
        setState({ kind: 'error', text: micErrorText(r.error, r.message) })
        return
      }
      holding.current = true
    }
    setState({ kind: 'listening' })
    const { expected, drone } = checkTargets(setup, frets)
    const event = await getEngine().mic.checkChord(expected, drone, { timeoutMs: TIMEOUT_MS })
    if (id !== run.current) return
    setState(event ? { kind: 'heard', event } : { kind: 'timeout' })
  }

  function stop() {
    run.current++
    if (holding.current) {
      holding.current = false
      releaseMic()
    }
    setState({ kind: 'idle' })
  }

  const report = state.kind === 'heard' ? chordCheckReport(frets, root, quality, state.event) : null
  const busy = state.kind === 'starting' || state.kind === 'listening'

  return (
    <section className={styles.check} aria-labelledby="mic-check-title">
      <div className={styles.head}>
        <h2 id="mic-check-title">Check with mic</h2>
        <div className={styles.actions}>
          <button type="button" className={styles.button} disabled={busy} onClick={() => void listen()}>
            {state.kind === 'idle' || state.kind === 'starting' || state.kind === 'error' ? 'Check with mic' : 'Again'}
          </button>
          {state.kind !== 'idle' && state.kind !== 'error' && (
            <button type="button" className={styles.quiet} onClick={stop}>
              Stop mic
            </button>
          )}
        </div>
      </div>

      <p className={styles.status} role="status" aria-live="polite">
        {state.kind === 'idle' && `Hold the ${title} shape (${shape}) and strum once; the mic says which chord tones it heard.`}
        {state.kind === 'starting' && 'Starting the mic…'}
        {state.kind === 'listening' && `Listening: strum ${title} once.`}
        {state.kind === 'timeout' && `No strum heard in ${TIMEOUT_MS / 1000} seconds. Press Again and strum a little louder.`}
        {state.kind === 'error' && state.text}
        {report?.quiet && 'Too quiet to tell: strum closer to the mic, or louder, and press Again.'}
        {report && !report.quiet && (report.callouts.length > 0 ? report.callouts.join(' ') : `Every chord tone of ${title} was heard.`)}
      </p>

      {report && !report.quiet && (
        <>
          <ul className={styles.tones} role="list" aria-label="Chord tones">
            {report.tones.map((t) => (
              <li key={t.pc} className={styles.tone} data-defining={t.defining || undefined}>
                <span className={styles.note}>
                  {t.name} <span className={styles.degree}>{t.degree}</span>
                </span>
                <Verdict v={t.verdict} />
                <span className={styles.where}>{t.where.map(whereText).join(', ')}</span>
              </li>
            ))}
          </ul>
          {report.unexpected.length > 0 && (
            <p className={styles.line}>
              Also heard, not in {title}: <strong>{report.unexpected.join(', ')}</strong>. A string may be out of tune or
              fretted a fret off.
            </p>
          )}
          {report.strings.length > 0 && (
            <details className={styles.strings}>
              <summary>By string</summary>
              <p className={styles.fine}>Only strings whose note no other string or the drone shares; a doubled note is judged together above.</p>
              <ul role="list">
                {report.strings.map((s) => (
                  <li key={s.string}>
                    {whereText(s)}: {s.name} ({s.degree}) <Verdict v={s.verdict} />
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}

      <p className={styles.fine}>
        The 5th-string drone is ignored{report && report.notInShape.length > 0 ? `, so ${report.notInShape.join(', ')} isn’t checked` : ''}. Tested on a
        synthesized banjo; a real one, a noisy room or a laptop mic can make it less sure. Nothing is saved.
      </p>
    </section>
  )
}
