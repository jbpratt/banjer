import { useEffect, useMemo, useReducer, useState } from 'react'
import type { Setup, StringNum, TuningId } from '../../../domain/types.ts'
import { TUNINGS, prettyNote, retunePlan, tunerTargets } from '../../../theory/index.ts'
import { getEngine } from '../../audio.ts'
import { useMicPitch } from '../../mic.ts'
import { formatRoute } from '../../routes.ts'
import { updateSettings } from '../../settingsStore.ts'
import viewStyles from '../Views.module.css'
import { Needle } from './Needle.tsx'
import type { GatedPlayer } from './play.ts'
import { EMPTY_TUNER, TRACK_RANGE, TUNER_ORDER, autoRange, centsDisplay, nearestTarget, setupText, tunerReducer } from './tune.ts'
import styles from './Tune.module.css'

interface Props {
  setup: Setup
  listening: boolean
  player: GatedPlayer
}

/** 'D4' → 'D', 'Bb3' → 'B♭'. */
const letter = (name: string) => prettyNote(name.replace(/-?\d+$/, ''))
const pretty = prettyNote

export function TunerPanel({ setup, listening, player }: Props) {
  const targets = useMemo(() => tunerTargets(setup), [setup])
  const byString = (s: StringNum) => targets[s - 1]!
  const [choice, setChoice] = useState<StringNum | 'auto'>('auto')
  const [state, dispatch] = useReducer(tunerReducer, EMPTY_TUNER)
  const [from, setFrom] = useState<TuningId | null>(null)
  const plan = from ? retunePlan(from, setup.tuning) : null

  useEffect(() => {
    getEngine().prewarm(targets.map((t) => t.midi))
  }, [targets])

  // A held reading is against the old target once the target moves (capo, spike, tuning).
  const targetKey = targets.map((t) => t.midi).join(',')
  useEffect(() => {
    dispatch({ type: 'forget' })
  }, [targetKey])

  const chosen = choice === 'auto' ? null : byString(choice)
  const opts = chosen ? { target: chosen.midi, rangeSemitones: TRACK_RANGE } : autoRange(targets)

  useMicPitch(listening, opts, (p) => {
    if (!p || !player.gate.isOpen(performance.now())) {
      dispatch({ type: 'gap' })
      return
    }
    const t = chosen ?? nearestTarget(targets, p.midi)
    if (t) dispatch({ type: 'reading', string: t.string, target: t.midi, midi: p.midi })
  })

  const focusString: StringNum = choice !== 'auto' ? choice : (state.live?.string ?? state.string ?? 5)
  const focus = byString(focusString)
  const live = state.live && state.live.string === focusString ? state.live : null
  const held = state.held[focusString]
  const shown = live?.cents ?? held?.cents ?? null
  const stepFor = (s: StringNum) => plan?.steps.find((x) => x.string === s)

  const chooseTuning = (t: TuningId) => {
    if (t === setup.tuning) return
    setFrom(setup.tuning)
    updateSettings({ tuning: t })
  }

  return (
    <div className={styles.panel}>
      <div className={styles.tunerTop}>
        <label className={viewStyles.field}>
          Tuning
          <select value={setup.tuning} onChange={(e) => chooseTuning(e.target.value as TuningId)}>
            {Object.values(TUNINGS).map((t) => (
              <option key={t.id} value={t.id}>
                {t.name} ({t.short})
              </option>
            ))}
          </select>
        </label>
        <p className={styles.setupLine}>
          {setupText(setup, byString(5))}.{' '}
          <a href={formatRoute({ view: 'explore' })}>Change capo in Explore</a>
        </p>
      </div>
      {plan && (
        <p className={styles.plan} role="status">
          <span className={styles.muted}>From {TUNINGS[from!].name}:</span> {plan.text.replace(/^[^:]+: /, '')}
        </p>
      )}

      <fieldset className={styles.strings}>
        <legend>String to tune</legend>
        <button type="button" className={styles.stringButton} aria-pressed={choice === 'auto'} onClick={() => setChoice('auto')}>
          <span className={styles.stringNum}>Auto</span>
          <span className={styles.stringNote}>any</span>
          <span className={styles.stringHeld}>nearest string</span>
        </button>
        {TUNER_ORDER.map((s) => {
          const t = byString(s)
          const h = state.held[s]
          const d = h ? centsDisplay(h.cents) : null
          const step = stepFor(s)
          return (
            <button
              key={s}
              type="button"
              className={styles.stringButton}
              aria-pressed={choice === s}
              data-current={focusString === s || undefined}
              onClick={() => setChoice(s)}
            >
              <span className={styles.stringNum}>String {s}</span>
              <span className={styles.stringNote}>{pretty(t.name)}</span>
              <span className={styles.stringHeld} data-in-tune={d?.inTune || undefined}>
                {d ? (
                  <>
                    <span aria-hidden="true">{d.inTune ? '✓ ' : d.cents > 0 ? '▼ ' : '▲ '}</span>
                    {d.inTune ? 'in tune' : d.text}
                  </>
                ) : (
                  <span className={styles.muted}>no reading</span>
                )}
              </span>
              {step && (
                <span className={styles.stringStep}>
                  was {prettyNote(step.from)}, {step.direction} {step.semitones}
                </span>
              )}
            </button>
          )
        })}
      </fieldset>

      <section className={styles.readCard} aria-label={`String ${focusString}`}>
        <div className={styles.readHead}>
          <h2 className={styles.bigNote}>
            {pretty(focus.name)}
            <span className={styles.bigSub}>
              string {focusString} · {focus.hz.toFixed(1)} Hz
            </span>
          </h2>
          <button type="button" className={styles.button} onClick={() => player.play([focus.midi])}>
            Hear {letter(focus.name)}
          </button>
        </div>
        <Needle cents={shown} live={live !== null} />
        <p className={styles.muted}>
          {choice === 'auto'
            ? 'Auto picks the string nearest what it hears. Tap a string to lock onto it.'
            : `Listening for ${pretty(focus.name)} ± ${TRACK_RANGE} semitones.`}{' '}
          A4 = 440 Hz.
        </p>
        <p className="visually-hidden" role="status">
          {held ? `String ${focusString}: ${centsDisplay(held.cents).word}` : ''}
        </p>
      </section>
    </div>
  )
}
