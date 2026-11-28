import { useMemo } from 'react'
import type { Setup } from '../../../domain/types.ts'
import { noteName, pcOf, pitchClass, prettyNote } from '../../../theory/index.ts'
import type { SpelledNote } from '../../../theory/index.ts'
import { RootPicker } from '../../../ui/controls/RootPicker.tsx'
import { Segmented } from '../../../ui/controls/Segmented.tsx'
import { Fretboard, PitchRing } from '../../../ui/instrument/index.ts'
import { intervalText } from '../../markers.ts'
import type { LabelMode } from '../../settings.ts'
import { updateSettings } from '../../settingsStore.ts'
import type { GatedPlayer } from './play.ts'
import { centsDisplay, heardMarkers, heardRing } from './tune.ts'
import { BOARD_FRETS, useHeardNote } from './useHeardNote.ts'
import styles from './Tune.module.css'

interface Props {
  setup: Setup
  listening: boolean
  player: GatedPlayer
  keyName: SpelledNote
  onKey: (k: SpelledNote) => void
  labels: LabelMode
  leftHanded: boolean
}

const LABEL_OPTIONS = [
  { value: 'degree', label: 'Degrees' },
  { value: 'note', label: 'Notes' },
] as const

export function NoteLens({ setup, listening, player, keyName, onKey, labels, leftHanded }: Props) {
  const [heard] = useHeardNote(listening, setup, player.gate)
  const markers = useMemo(() => (heard ? heardMarkers(heard.midi, heard.ranked, keyName, labels) : []), [heard, keyName, labels])
  const ring = useMemo(() => heardRing(keyName, heard ? pitchClass(heard.midi) : null), [keyName, heard])
  const d = heard ? centsDisplay(heard.cents) : null
  const degree = heard ? intervalText(pcOf(keyName), pitchClass(heard.midi)) : null
  const name = heard ? prettyNote(noteName(heard.midi, keyName)) : null

  return (
    <div className={styles.panel}>
      <div className={styles.controls}>
        <RootPicker legend="Key" value={keyName} onChange={onKey} suffix=" major" />
        <Segmented legend="Labels" options={LABEL_OPTIONS} value={labels} onChange={(l) => updateSettings({ labels: l })} />
      </div>

      <div className={styles.lensRow}>
        <section className={styles.readCard} aria-label="Heard note">
          <p className={styles.muted}>Play any note.</p>
          <p className="visually-hidden" role="status">
            {heard ? `${name}, ${degree === 'R' ? 'the root' : degree}` : ''}
          </p>
          <p className={styles.bigNote} aria-hidden={!heard || undefined}>
            {heard ? (
              <>
                {name}
                <span className={styles.bigSub}>
                  {degree === 'R' ? 'the root' : `the ${degree}`} of {prettyNote(keyName)} · {d!.text}
                </span>
              </>
            ) : (
              <span className={styles.muted}>—</span>
            )}
          </p>
          <p className={styles.muted}>
            {heard
              ? `${heard.ranked.length} place${heard.ranked.length === 1 ? '' : 's'} on the board play it. The filled one is nearest your last note; any of them could be where you played.`
              : 'The board shows every place that note lives, frets 0–17.'}
          </p>
        </section>
        <figure className={styles.ringFigure}>
          <PitchRing {...ring} />
        </figure>
      </div>

      <Fretboard
        setup={setup}
        markers={markers}
        frets={BOARD_FRETS}
        leftHanded={leftHanded}
        label={heard ? `Every position of ${name}, nearest the last note filled` : 'Empty board: no note heard yet'}
      />
    </div>
  )
}
