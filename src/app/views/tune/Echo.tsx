import { useEffect, useMemo, useState } from 'react'
import type { Setup } from '../../../domain/types.ts'
import { prettyNote } from '../../../theory/index.ts'
import { Segmented } from '../../../ui/controls/Segmented.tsx'
import { Fretboard } from '../../../ui/instrument/index.ts'
import { getEngine } from '../../audio.ts'
import { formatRoute } from '../../routes.ts'
import type { LabelMode } from '../../settings.ts'
import type { GatedPlayer } from './play.ts'
import { checkEcho, echoRange, heardMarkers, makePrompt } from './tune.ts'
import type { EchoAnswer, EchoKind, EchoPrompt, ExploreContext } from './tune.ts'
import { BOARD_FRETS, useHeardNote } from './useHeardNote.ts'
import styles from './Tune.module.css'

interface Props {
  setup: Setup
  listening: boolean
  player: GatedPlayer
  ctx: ExploreContext
  labels: LabelMode
  leftHanded: boolean
}

const KINDS: { value: EchoKind; label: string }[] = [
  { value: 'same', label: 'Same note' },
  { value: 'degree', label: 'Key degree' },
  { value: 'chord', label: 'Chord tone' },
]

/**
 * Call and response: the app plays or names a note, the learner answers on the banjo, and the
 * board shows where they played and whether it is that note. Results last for the visit only.
 */
export function Echo({ setup, listening, player, ctx, labels, leftHanded }: Props) {
  const [kind, setKind] = useState<EchoKind>('same')
  const [prompt, setPrompt] = useState<EchoPrompt | null>(null)
  const [answer, setAnswer] = useState<EchoAnswer | null>(null)
  const [heard, clearHeard] = useHeardNote(listening, setup, player.gate, (note) => {
    if (prompt) setAnswer(checkEcho(prompt, ctx, note.midi))
  })

  useEffect(() => {
    const [lo, hi] = echoRange(setup)
    getEngine().prewarm(Array.from({ length: hi - lo + 1 }, (_, i) => lo + i))
  }, [setup])

  const next = (k: EchoKind = kind) => {
    const p = makePrompt(k, setup, ctx, Math.random, prompt ?? undefined)
    setPrompt(p)
    setAnswer(null)
    clearHeard()
    if (p.playMidi !== undefined) player.play([p.playMidi])
  }

  const markers = useMemo(
    () => (answer && heard ? heardMarkers(heard.midi, heard.ranked, ctx.key, labels) : []),
    [answer, heard, ctx.key, labels],
  )

  const status = !prompt
    ? null
    : player.gated
      ? 'The mic is paused while the note plays.'
      : listening
        ? answer
          ? 'Play another note to check it too, or ask for a new one.'
          : 'Listening for your answer…'
        : 'Start listening above to answer on the banjo.'

  return (
    <div className={styles.panel}>
      <div className={styles.controls}>
        <Segmented
          legend="Ask for"
          options={KINDS}
          value={kind}
          onChange={(k) => {
            setKind(k)
            setPrompt(null)
            setAnswer(null)
          }}
        />
        <p className={styles.muted}>
          Key <strong>{prettyNote(ctx.key)} major</strong> · chord <strong>{prettyNote(ctx.chord.root + ctx.chord.quality)}</strong>, from
          Explore (<a href={formatRoute({ view: 'explore', mode: 'keys', subject: ctx.key })}>keys</a>,{' '}
          <a href={formatRoute({ view: 'explore', mode: 'chords', subject: ctx.chord.root + ctx.chord.quality })}>chord lab</a>).
        </p>
      </div>
      <p className={styles.muted}>Headphones help: the mic is off while the app plays, but speakers can still ring into it.</p>

      <section className={styles.readCard} aria-label="Prompt">
        <div className={styles.readHead}>
          <p className={styles.prompt}>{prompt ? prompt.text : 'Ask for a note, then answer it on the banjo.'}</p>
          <div className={styles.buttons}>
            {prompt?.playMidi !== undefined && (
              <button type="button" className={styles.button} onClick={() => player.play([prompt.playMidi!])}>
                Play it again
              </button>
            )}
            <button type="button" className={`${styles.button} ${styles.primaryButton}`} onClick={() => next()}>
              {prompt ? 'New note' : 'Ask me'}
            </button>
          </div>
        </div>
        <p className={styles.muted}>{status}</p>
        <div role="status">
          {answer && (
            <p className={styles.answer} data-match={answer.match || undefined}>
              <span className={styles.answerIcon} aria-hidden="true">
                {answer.match ? '✓' : '≠'}
              </span>
              <span>
                <strong>{answer.match ? 'Same note.' : 'A different note.'}</strong> {answer.text}
              </span>
            </p>
          )}
        </div>
      </section>

      <Fretboard
        setup={setup}
        markers={markers}
        frets={BOARD_FRETS}
        leftHanded={leftHanded}
        label={answer ? `Where ${prettyNote(answer.played)} is on the board, nearest your last note filled` : 'Empty board: no answer yet'}
      />
    </div>
  )
}
