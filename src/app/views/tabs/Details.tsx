import { useEffect, useId, useState } from 'react'
import type { ReactNode } from 'react'
import type { ModeId, Tab, TabField, TuningId } from '../../../domain/types.ts'
import { DEFAULT_TAB_BPM, MODE_IDS, MODES, TUNINGS, formMarks, simplifyNote } from '../../../theory/index.ts'
import type { InferredKey, TabEdits } from '../../../theory/index.ts'
import { RootPicker } from '../../../ui/controls/RootPicker.tsx'
import { CAPO_MAX } from '../../settings.ts'
import { editField, editForm, editSetup, fifthWithCapo, keyText } from './player.ts'
import styles from './Player.module.css'
import type { DetailsField } from './Warnings.tsx'

interface Props {
  /** What the reader produced. */
  parsed: Tab
  /** With the learner's fixes applied. */
  tab: Tab
  edits: TabEdits
  onEdits: (edits: TabEdits) => void
  inferred: InferredKey
  /** "1–8, 1–7, 9–17, 9–16, 18"; null when the play order can't be worked out. */
  playOrder: string | null
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Open at this field (a warning's fix link); `n` changes to ask again. */
  focus: { field: DetailsField; measure?: number; n: number } | null
}

const TUNING_IDS = Object.keys(TUNINGS) as TuningId[]
const BEATS = [2, 3, 4] as const
const BPM = { min: 20, max: 300 }

/** "(not printed)" beside a field the reader filled in without seeing it. */
function Guessed({ tab, field, text = 'not printed' }: { tab: Tab; field: TabField; text?: string }) {
  return tab.guessed?.includes(field) ? <span className={styles.guessed}> ({text})</span> : null
}

function Reset({ show, onClick, what }: { show: boolean; onClick: () => void; what: string }) {
  return show ? (
    <button type="button" className={styles.linkButton} aria-label={`Reset ${what} to what was read`} onClick={onClick}>
      Reset to what was read
    </button>
  ) : null
}

function Field({ id, label, children, extra }: { id: string; label: ReactNode; children: ReactNode; extra?: ReactNode }) {
  return (
    <div className={styles.field}>
      <label htmlFor={id} className={styles.fieldLabel}>
        {label}
      </label>
      {children}
      {extra}
    </div>
  )
}

/**
 * The header facts and the form, as read, with fixes. A disclosure under the player header (not
 * a modal). Fixes live in TabEdits; the reader's output is never changed, and each field offers
 * "Reset to what was read".
 */
export function Details({ parsed, tab, edits, onEdits, inferred, playOrder, open, onOpenChange, focus }: Props) {
  const base = useId()
  const id = (f: string) => `${base}-${f}`
  const [measure, setMeasure] = useState(0)
  const [title, setTitle] = useState(tab.title)
  const [tempo, setTempo] = useState(String(tab.tempo ?? DEFAULT_TAB_BPM))
  useEffect(() => setTitle(tab.title), [tab.title])
  useEffect(() => setTempo(String(tab.tempo ?? DEFAULT_TAB_BPM)), [tab.tempo])

  // A warning's fix link: open, pick its measure, and focus its field.
  useEffect(() => {
    if (!focus) return
    if (focus.measure !== undefined) {
      const i = tab.measures.findIndex((m) => m.number === focus.measure)
      if (i >= 0) setMeasure(i)
    }
    requestAnimationFrame(() => {
      const el = document.getElementById(`${base}-${focus.field}`)
      el?.scrollIntoView({ block: 'center', behavior: 'smooth' })
      el?.focus({ preventScroll: true })
    })
  }, [focus, base, tab.measures])

  const set = <K extends 'title' | 'setup' | 'timeSignature' | 'tempo' | 'key'>(field: K, value: TabEdits[K] | undefined) =>
    onEdits(editField(parsed, edits, field, value))
  const setup = tab.setup
  const marks = tab.measures[measure] ? formMarks(tab.measures[measure]) : {}
  const setMarks = (patch: Partial<typeof marks>) => {
    const next = { ...marks, ...patch }
    if (next.endings && next.endings.length === 0) delete next.endings
    onEdits(editForm(parsed, edits, measure, next))
  }
  const formEdited = edits.form?.[measure] !== undefined
  const commitTempo = () => {
    const n = Math.round(Number(tempo))
    if (Number.isFinite(n) && n >= BPM.min && n <= BPM.max) set('tempo', n)
    else setTempo(String(tab.tempo ?? DEFAULT_TAB_BPM))
  }
  const ending = marks.endings?.length ? marks.endings.join(',') : 'none'
  const summary = [
    TUNINGS[setup.tuning].short,
    setup.capo ? `capo ${setup.capo}` : 'no capo',
    `${tab.timeSignature.beats}/${tab.timeSignature.unit}`,
    `${tab.tempo ?? DEFAULT_TAB_BPM} bpm`,
    keyText(inferred),
  ].join(' · ')

  return (
    <section className={styles.details} aria-label="Details">
      <button type="button" className={styles.summary} aria-expanded={open} aria-controls={id('panel')} onClick={() => onOpenChange(!open)}>
        <span className={styles.summaryLabel}>Details</span>
        <span className={styles.summaryText}>{summary}</span>
        <span className={styles.summaryAction}>{open ? 'Hide' : 'Fix'}</span>
      </button>
      <div id={id('panel')} className={styles.detailsPanel} hidden={!open}>
        <Field
          id={id('title')}
          label="Title"
          extra={<Reset show={edits.title !== undefined} what="the title" onClick={() => set('title', undefined)} />}
        >
          <input
            id={id('title')}
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onBlur={() => set('title', title.trim() || parsed.title)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') set('title', title.trim() || parsed.title)
            }}
          />
        </Field>

        <Field
          id={id('tuning')}
          label={
            <>
              Tuning
              <Guessed tab={parsed} field="tuning" text="guessed" />
            </>
          }
          extra={<Reset show={setup.tuning !== parsed.setup.tuning} what="the tuning" onClick={() => set('setup', editSetup(setup, { tuning: parsed.setup.tuning }))} />}
        >
          <select id={id('tuning')} value={setup.tuning} onChange={(e) => set('setup', editSetup(setup, { tuning: e.target.value as TuningId }))}>
            {TUNING_IDS.map((t) => (
              <option key={t} value={t}>
                {TUNINGS[t].name} ({TUNINGS[t].short})
              </option>
            ))}
          </select>
        </Field>

        <Field
          id={id('capo')}
          label={
            <>
              Capo
              <Guessed tab={parsed} field="capo" text="guessed" />
            </>
          }
          extra={<Reset show={setup.capo !== parsed.setup.capo} what="the capo" onClick={() => set('setup', editSetup(setup, { capo: parsed.setup.capo }))} />}
        >
          <select id={id('capo')} value={setup.capo} onChange={(e) => set('setup', editSetup(setup, { capo: Number(e.target.value) }))}>
            {Array.from({ length: CAPO_MAX + 1 }, (_, c) => (
              <option key={c} value={c}>
                {c === 0 ? 'No capo' : `Fret ${c}`}
              </option>
            ))}
          </select>
        </Field>

        <fieldset className={styles.fieldset}>
          <legend className={styles.fieldLabel}>5th string</legend>
          {(['capo', 'open'] as const).map((f) => (
            <label key={f} className={styles.choice}>
              <input
                type="radio"
                name={id('fifth')}
                checked={fifthWithCapo(setup) === (f === 'capo')}
                onChange={() => set('setup', editSetup(setup, { fifth: f }))}
              />
              {f === 'capo' ? 'Spiked with the capo' : 'Open'}
            </label>
          ))}
          <Reset
            show={fifthWithCapo(setup) !== fifthWithCapo(parsed.setup)}
            what="the 5th string"
            onClick={() => set('setup', editSetup(setup, { fifth: fifthWithCapo(parsed.setup) ? 'capo' : 'open' }))}
          />
        </fieldset>

        <fieldset className={styles.fieldset}>
          <legend className={styles.fieldLabel}>
            Beats per bar
            <Guessed tab={parsed} field="timeSignature" />
          </legend>
          <div className={styles.chips}>
            {BEATS.map((b) => (
              <button
                key={b}
                id={b === tab.timeSignature.beats ? id('timeSignature') : undefined}
                type="button"
                className={styles.chip}
                aria-pressed={tab.timeSignature.beats === b}
                onClick={() => set('timeSignature', { beats: b, unit: tab.timeSignature.unit })}
              >
                {b}
              </button>
            ))}
          </div>
          <p className={styles.hint}>Sets the click, the count-in and the beat numbers.</p>
          <Reset show={edits.timeSignature !== undefined} what="the beats per bar" onClick={() => set('timeSignature', undefined)} />
        </fieldset>

        <Field
          id={id('tempo')}
          label={
            <>
              Full speed, bpm
              {parsed.tempo === undefined ? <span className={styles.guessed}> (not printed)</span> : <Guessed tab={parsed} field="tempo" />}
            </>
          }
          extra={<Reset show={edits.tempo !== undefined} what="full speed" onClick={() => set('tempo', undefined)} />}
        >
          <input
            id={id('tempo')}
            type="number"
            inputMode="numeric"
            min={BPM.min}
            max={BPM.max}
            value={tempo}
            onChange={(e) => setTempo(e.target.value)}
            onBlur={commitTempo}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitTempo()
            }}
          />
        </Field>

        <fieldset className={styles.fieldset}>
          <legend className={styles.fieldLabel}>
            Key
            {inferred.guessed.length > 0 && (
              <span className={styles.guessed}> (guessed{inferred.reason ? `: ${inferred.reason}` : ''})</span>
            )}
          </legend>
          <div id={id('key')} tabIndex={-1}>
            <RootPicker
              legend="Tonic"
              value={inferred.tonic}
              suffix={` ${inferred.mode}`}
              onChange={(t) => set('key', { tonic: simplifyNote(t), mode: inferred.mode })}
            />
          </div>
          <label className={styles.fieldLabel} htmlFor={id('mode')}>
            Mode
          </label>
          <select id={id('mode')} value={inferred.mode} onChange={(e) => set('key', { tonic: simplifyNote(inferred.tonic), mode: e.target.value as ModeId })}>
            {MODE_IDS.map((m) => (
              <option key={m} value={m}>
                {m === 'aeolian' ? 'Aeolian (minor)' : MODES[m].name}
              </option>
            ))}
          </select>
          <Reset show={edits.key !== undefined} what="the key" onClick={() => set('key', undefined)} />
        </fieldset>

        <fieldset className={`${styles.fieldset} ${styles.form}`}>
          <legend className={styles.fieldLabel}>Form</legend>
          <p className={styles.playOrder}>
            Plays: <strong>{playOrder ?? 'can’t work out the play order here'}</strong>
          </p>
          <div className={styles.field}>
            <label htmlFor={id('form')} className={styles.fieldLabel}>
              Measure
            </label>
            <select id={id('form')} value={measure} onChange={(e) => setMeasure(Number(e.target.value))}>
              {tab.measures.map((m, i) => (
                <option key={i} value={i}>
                  {m.number}
                </option>
              ))}
            </select>
          </div>
          <div className={styles.chips}>
            <button type="button" className={styles.chip} aria-pressed={!!marks.repeatStart} onClick={() => setMarks({ repeatStart: !marks.repeatStart })}>
              Repeat starts here
            </button>
            <button type="button" className={styles.chip} aria-pressed={!!marks.repeatEnd} onClick={() => setMarks({ repeatEnd: !marks.repeatEnd })}>
              Repeat ends here
            </button>
          </div>
          <div className={styles.chips} role="group" aria-label="Ending">
            <span className={styles.rowLabel}>Ending</span>
            {(['none', '1', '2'] as const).map((e) => (
              <button
                key={e}
                type="button"
                className={styles.chip}
                aria-pressed={ending === e}
                onClick={() => setMarks({ endings: e === 'none' ? [] : [Number(e)] })}
              >
                {e === 'none' ? 'None' : `${e}.`}
              </button>
            ))}
          </div>
          <Reset
            show={formEdited}
            what={`measure ${tab.measures[measure]?.number ?? ''}'s form`}
            onClick={() => onEdits(editForm(parsed, edits, measure, formMarks(parsed.measures[measure]!)))}
          />
        </fieldset>
        <p className={styles.hint}>Fixes stay with this tab in this browser. The tab as read is kept, so you can always reset.</p>
      </div>
    </section>
  )
}
