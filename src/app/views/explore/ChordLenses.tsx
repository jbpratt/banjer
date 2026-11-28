import { useId, useMemo, useState } from 'react'
import type { Setup, TuningId } from '../../../domain/types.ts'
import { TUNINGS, prettyNote } from '../../../theory/index.ts'
import type { HeldFrets, SpelledNote } from '../../../theory/index.ts'
import { Segmented } from '../../../ui/controls/Segmented.tsx'
import { ChordDiagram } from '../../../ui/instrument/index.ts'
import { playSteps } from '../../audio.ts'
import type { StrumStyle } from '../../settings.ts'
import viewStyles from '../Views.module.css'
import styles from './Explore.module.css'
import { compareTunings, defaultCompare, openDegreesText, retuneText, translateForm } from './brushLens.ts'
import type { BrushLens, BrushReach } from './brushLens.ts'
import { chordTitle, nextChordDelay, strumPlan, voicingStrum } from './lab.ts'
import type { Strum } from './lab.ts'

const REACH_OPTIONS = [
  { value: '2', label: 'Strings 1–2' },
  { value: '3', label: 'Strings 1–3' },
] as const

interface BrushProps {
  lens: BrushLens
  root: SpelledNote
  quality: string
  /** "selected shape, frets 2–4": what the lens is reading. */
  where: string
  reach: BrushReach
  onReach: (reach: BrushReach) => void
}

/** What a bum-ditty sounds over the selected shape: the brushed strings and the drone, named. */
export function BrushPanel({ lens, root, quality, where, reach, onReach }: BrushProps) {
  const title = chordTitle(root, quality)
  return (
    <section className={styles.lens} aria-labelledby="brush-title">
      <div className={styles.lensHead}>
        <h2 id="brush-title" className={viewStyles.sectionTitle}>
          What the brush hears
        </h2>
        <Segmented legend="Brush" options={REACH_OPTIONS} value={String(reach) as '2' | '3'} onChange={(v) => onReach(v === '3' ? 3 : 2)} />
      </div>
      <p className={styles.lensLine}>
        {lens.line}
        <span className={viewStyles.meta}>{where}</span>
      </p>
      {lens.whole ? (
        <p className={viewStyles.meta}>The brush alone says {title}.</p>
      ) : (
        lens.lostText && <p className={styles.lensLost}>{lens.lostText}</p>
      )}
      {lens.droneRubs && (
        <p className={viewStyles.meta}>
          The drone isn't in {title}: it rubs against the brush. Skip the thumb, or fret the 5th string.
        </p>
      )}
      <p className={viewStyles.meta}>
        The brush and drone carry the harmony; the quality notes on strings 3–4 only sound when you strike them. The
        band in the strike zone marks the brushed strings, the triangle the thumb.
      </p>
      <button type="button" className={styles.small} onClick={() => playSteps(strumPlan(lens.strum, 'brush'))}>
        Hear the brush
        <span className="visually-hidden">: strings {lens.strings.join(' and ')}, then the 5th string</span>
      </button>
    </section>
  )
}

/** One library shape's brush, under its diagram. */
export function brushNote(lens: BrushLens): string {
  return lens.whole ? `${lens.line}.` : `${lens.line}${lens.missing.length > 0 ? `; no ${lens.missing.map((m) => prettyNote(m.note)).join(', ')}` : ''}.`
}

interface CompareProps {
  setup: Setup
  frets: HeldFrets
  root: SpelledNote
  quality: string
  /** The lab's own drone choice for the original. */
  droneFits: boolean
  strum: StrumStyle
}

/** "Compare in…": the selected form carried to another tuning, by sound and by frets. */
export function TuningCompare({ setup, frets, root, quality, droneFits, strum }: CompareProps) {
  const from = setup.tuning
  const [picked, setPicked] = useState<TuningId>(() => defaultCompare(from))
  const to = picked === from ? defaultCompare(from) : picked
  const selectId = useId()
  const title = chordTitle(root, quality)
  const sound = useMemo(() => translateForm(setup, frets, root, quality, to, 'same-sound'), [setup, frets, root, quality, to])
  const same = useMemo(() => translateForm(setup, frets, root, quality, to, 'same-frets'), [setup, frets, root, quality, to])
  const original: Strum = useMemo(() => {
    const f = frets.map((x) => x ?? 0) as [number, number, number, number]
    return voicingStrum(setup, f, droneFits)
  }, [setup, frets, droneFits])

  const hear = (other: Strum) => {
    playSteps(strumPlan(original, strum))
    playSteps(strumPlan(other, strum, nextChordDelay(original, strum)))
  }

  return (
    <details className={styles.compare}>
      <summary>Compare in another tuning</summary>
      <div className={styles.compareBody}>
        <p className={styles.compareControl}>
          <label htmlFor={selectId}>Compare {title} in</label>{' '}
          <select id={selectId} value={to} onChange={(e) => setPicked(e.target.value as TuningId)}>
            {compareTunings(from).map((t) => (
              <option key={t} value={t}>
                {TUNINGS[t].name}
              </option>
            ))}
          </select>
        </p>
        <p className={viewStyles.meta}>
          Retune from {TUNINGS[from].name}: {retuneText(from, to)}.
        </p>
        <p className={viewStyles.meta}>
          Open strings 4 to 1 as degrees of {prettyNote(root)}: {openDegreesText(from, root)}; {openDegreesText(to, root)}.
        </p>
        <div className={styles.compareGrid}>
          {[
            { t: sound, heading: 'Same sound', hint: `Keep every pitch; move the frets.` },
            { t: same, heading: 'Same frets', hint: `Keep the hand; hear what it makes.` },
          ].map(({ t, heading, hint }) => (
            <div key={t.mode} className={styles.compareCard}>
              <h3 className={styles.compareTitle}>
                {heading} <span className={viewStyles.meta}>{hint}</span>
              </h3>
              {t.shape ? <ChordDiagram shape={t.shape} size="md" showFingers={false} /> : null}
              <p>{t.text}</p>
              {t.reachable && (
                <button type="button" className={styles.small} onClick={() => hear(t.strum)}>
                  Hear {TUNINGS[from].name} → {TUNINGS[to].name}
                  <span className="visually-hidden">, {heading.toLowerCase()}</span>
                </button>
              )}
            </div>
          ))}
        </div>
      </div>
    </details>
  )
}
