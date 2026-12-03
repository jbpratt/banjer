import { Fragment, useEffect, useId, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import type { Position, Setup } from '../../../domain/types.ts'
import { droneRow, majorForms, MODE_IDS, MODES, modeKey, prettyNote, relativeMinor, SCALES, soundingMidi } from '../../../theory/index.ts'
import type { ModeChord, ModeId, SpelledNote } from '../../../theory/index.ts'
import { ChipGroup, ChipSet, ToggleChip } from '../../../ui/controls/Chips.tsx'
import { RootPicker } from '../../../ui/controls/RootPicker.tsx'
import { Segmented } from '../../../ui/controls/Segmented.tsx'
import { ExploreLayout } from './ExploreLayout.tsx'
import { Toolbar } from '../../../ui/controls/Toolbar.tsx'
import { RoleLegend } from '../../../ui/instrument/RoleLegend.tsx'
import { Fretboard, PitchRing } from '../../../ui/instrument/index.ts'
import { getEngine, playSteps } from '../../audio.ts'
import type { Content } from '../../content.ts'
import { formatRoute } from '../../routes.ts'
import type { StrumStyle } from '../../settings.ts'
import viewStyles from '../Views.module.css'
import styles from './Explore.module.css'
import { JamPanel } from './JamPanel.tsx'
import {
  barreChords,
  cadence,
  dominantChord,
  DRONE_ROLE,
  halfStepsAfter,
  keyModeTitle,
  modeChangeText,
  parentMajor,
  signatureChord,
  withDrone,
} from './keys.ts'
import k from './Keys.module.css'
import { capoText, chordStrum, chordTitle, keyChordText, keyMarkers, keyRing, keyTapText, nextChordDelay, strumPlan } from './lab.ts'
import type { LabLabels } from './lab.ts'

interface Props {
  content: Content
  /** Explore's instrument setup. The key is what sounds; frets are relative to the capo. */
  setup: Setup
  strum: StrumStyle
  keyName: SpelledNote
  keyMode: ModeId
  labels: LabLabels
  leftHanded: boolean
  /** Explore's shared board setup (tuning, capo, labels, strum), the toolbar's setup row. */
  controls: ReactNode
  /** The setup row's summary and open state. */
  onKey: (key: SpelledNote, mode: ModeId) => void
}

const BOARD_FRETS: [number, number] = [0, 12]

const MODE_OPTIONS = MODE_IDS.map((m) => ({ value: m, label: m === 'aeolian' ? 'Aeolian' : MODES[m].name }))

interface Focus {
  key: SpelledNote
  mode: ModeId
  chord: ModeChord
  seventh: boolean
}

export function KeyView({ content, setup, strum: strumStyle, keyName, keyMode, labels, leftHanded, controls, onKey }: Props) {
  const info = useMemo(() => modeKey(keyName, keyMode), [keyName, keyMode])
  const [picked, setFocus] = useState<Focus | null>(null)
  // A focus belongs to its key; a new key or mode (from the picker or the URL) starts clear.
  const focus = picked?.key === keyName && picked.mode === keyMode ? picked : null
  const focusSymbol = focus ? focus.chord.root + (focus.seventh ? focus.chord.seventh : focus.chord.triad) : null
  const markers = useMemo(
    () => keyMarkers(setup, keyName, BOARD_FRETS, focusSymbol, labels, keyMode),
    [setup, keyName, focusSymbol, labels, keyMode],
  )
  const drones = useMemo(() => droneRow(setup, keyName, keyMode), [setup, keyName, keyMode])

  useEffect(() => {
    getEngine().prewarm(markers.map((m) => soundingMidi(setup, m.pos)))
  }, [markers, setup])

  // Where a straight barre (all four strings at one fret) plays the major chords, in tunings that have one.
  const barreAt = (root: SpelledNote) => majorForms(setup, root).find((f) => f.frets.every((x) => x === f.frets[0]))?.position
  const barres = barreChords(info)
  const hasBarre = barres.length >= 2 && barreAt(barres[0]!.root) !== undefined
  const isMajor = keyMode === 'major'
  const keyTitle = prettyNote(keyName)
  const title = keyModeTitle(keyName, keyMode)
  const scaleDegrees = SCALES[MODES[keyMode].scale].degrees
  const changed = new Set(info.fromMajor.map((c) => c.degree))
  const vi = info.chords[5]!
  const parent = parentMajor(keyName, keyMode)
  const ring = useMemo(() => keyRing(info, focus, keyMode), [info, focus, keyMode])
  const home = cadence(info)
  const signature = signatureChord(info)
  const dominant = dominantChord(info)
  const halves = halfStepsAfter(info)
  const chordsId = useId()
  const droneId = useId()
  const [heard, setHeard] = useState('')
  const capoName = capoText(keyName, '', setup.capo)
  const engine = getEngine()

  function tap(pos: Position) {
    engine.audition([soundingMidi(setup, pos)])
    setHeard(keyTapText(setup, pos, keyName, keyMode))
  }

  /**
   * Strum a chord of the key with the open 5th string, as clawhammer plays it over every chord,
   * so the drone map's color and clash are heard. Returns when the strum ends, for chaining
   * (or null if unplayable).
   */
  function strumChord(root: SpelledNote, quality: string, delayMs = 0): number | null {
    const found = chordStrum(setup, content.SHAPES, root, quality)
    if (!found) return null
    const s = withDrone(setup, found)
    playSteps(strumPlan(s, strumStyle, delayMs))
    return delayMs + nextChordDelay(s, strumStyle)
  }

  function hearCadence() {
    const next = strumChord(home.from.root, home.fromQuality)
    strumChord(home.to.root, home.to.triad, next ?? 0)
  }

  const chip = (c: ModeChord, seventh: boolean) => {
    const symbol = c.root + (seventh ? c.seventh : c.triad)
    const numeral = seventh ? c.numeral7 : c.numeral
    const on = focusSymbol === symbol
    return (
      <ToggleChip
        key={symbol}
        variant="tile"
        pressed={on}
        onClick={() => {
          if (!on) strumChord(c.root, seventh ? c.seventh : c.triad)
          setFocus(on ? null : { key: keyName, mode: keyMode, chord: c, seventh })
        }}
      >
        <span className={styles.numeral}>{numeral}</span>
        <span className={styles.degreeChord}>{prettyNote(symbol)}</span>
      </ToggleChip>
    )
  }

  const keyHref = (key: SpelledNote, mode: ModeId = 'major') =>
    formatRoute({ view: 'explore', mode: 'keys', subject: key, ...(mode !== 'major' ? { keyMode: mode } : {}) })

  return (
    <ExploreLayout
      legend={markers && <RoleLegend roles={markers.map((m) => m.role)} />}
      boardSetup={controls}
      controls={
        <>
          <Toolbar
            subject={<RootPicker legend="Key" value={keyName} onChange={(n) => onKey(n, keyMode)} suffix={` ${keyMode}`} />}
            detail={<Segmented legend="Mode" options={MODE_OPTIONS} value={keyMode} onChange={(m) => onKey(keyName, m)} />}
          />
        </>
      }
      intro={
        <>
          <h2 className={viewStyles.sectionTitle}>{title} scale</h2>
          {capoName && (
            <p className={viewStyles.meta}>
              {keyTitle} · {capoName}. Frets count from the capo, as in tab.
            </p>
          )}
        </>
      }
      board={
        <>
          <div className={styles.board}>
            <Fretboard
              setup={setup}
              markers={markers}
            legend={false}
              frets={BOARD_FRETS}
              leftHanded={leftHanded}
              onSelect={tap}
              label={`${title} scale numbered by degree${focus && focusSymbol ? `, ${focus.seventh ? focus.chord.numeral7 : focus.chord.numeral} (${prettyNote(focusSymbol)}) highlighted` : ''}`}
            />
          </div>
          <p className={styles.keyChord} aria-live="polite">
            {focus && keyChordText(info, focus.chord, focus.seventh, keyMode)}
          </p>
          <p className={viewStyles.meta} role="status" aria-live="polite">
            {heard || 'Click a note to hear it.'}
          </p>
        </>
      }
    >
      {focusSymbol && (
        <p className={viewStyles.meta}>
          <a href={formatRoute({ view: 'explore', mode: 'chords', subject: focusSymbol })}>Open {prettyNote(focusSymbol)} in the chord lab →</a>
        </p>
      )}

      <div className={styles.keyLayout}>
        <div className={styles.keyMain}>
          <ol className={styles.steps} role="list" aria-label="Notes with the whole and half steps between them">
            {[...info.notes, info.notes[0]!].map((n, i) => {
              const degree = i === 7 ? '1' : scaleDegrees[i]!
              const edit = i < 7 && changed.has(i + 1)
              return (
                <Fragment key={i}>
                  <li className={edit ? `${styles.stepNote} ${k.changedNote}` : styles.stepNote}>
                    <span className={styles.stepName}>{prettyNote(n)}</span>
                    <span className={styles.stepDegree}>
                      {edit && (
                        <span className={k.changeGlyph} aria-hidden="true">
                          ↓
                        </span>
                      )}
                      {prettyNote(degree)}
                      {edit && <span className="visually-hidden"> (lowered from major)</span>}
                    </span>
                  </li>
                  {i < 7 && (
                    <li className={styles.stepGap} data-half={info.steps[i] === 'H' || undefined} aria-label={info.steps[i] === 'H' ? 'half step' : 'whole step'}>
                      {info.steps[i]}
                    </li>
                  )}
                </Fragment>
              )
            })}
          </ol>
          {info.fromMajor.length > 0 && (
            <div className={k.changes}>
              <p className={viewStyles.meta}>
                From <a href={keyHref(keyName)}>{keyTitle} major</a>, {info.fromMajor.length === 1 ? 'one edit' : `${info.fromMajor.length} edits`}:
              </p>
              <ul role="list">
                {info.fromMajor.map((c) => (
                  <li key={c.degree}>
                    <span className={k.changeGlyph} aria-hidden="true">
                      ↓
                    </span>{' '}
                    {modeChangeText(c)}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <p className={viewStyles.meta}>
            {isMajor ? (
              <>
                Relative minor: <a href={formatRoute({ view: 'explore', mode: 'chords', subject: vi.root + vi.triad })}>{chordTitle(vi.root, vi.triad)}</a> (vi) uses
                the same notes, starting on {prettyNote(relativeMinor(keyName))}.
              </>
            ) : (
              <>
                Same notes as <a href={keyHref(parent)}>{prettyNote(parent)} major</a>, starting on {keyTitle}.
              </>
            )}
          </p>

          <h2 id={chordsId} className={viewStyles.sectionTitle}>
            Chords in the key
          </h2>
          <p className={viewStyles.meta}>
            Stack every other note of the scale. Uppercase numerals are major, lowercase are minor, ° is diminished, ø is
            half-diminished (m7♭5){isMajor ? '' : '; a ♭ counts from the major scale'}. Pick one to see its notes inside the scale.
          </p>
          <div className={styles.keyChips}>
            <ChipSet labelledBy={chordsId}>
              <ChipGroup label="Triads" layout="fill">
                {info.chords.map((c) => chip(c, false))}
              </ChipGroup>
              <ChipGroup label="7ths" layout="fill">
                {info.chords.map((c) => chip(c, true))}
              </ChipGroup>
            </ChipSet>
          </div>

          <h3 id={droneId} className={k.droneTitle}>
            The 5th string over each chord
          </h3>
          <p className={viewStyles.meta}>
            One fixed pitch, {prettyNote(drones[0]!.drone.note)}, rings under every chord; what it means changes with the chord.
            The chips strum it in.
          </p>
          <ol className={k.droneMap} role="list" aria-labelledby={droneId}>
            {drones.map(({ chord, drone }) => {
              const role = DRONE_ROLE[drone.role]
              return (
                <li key={chord.degree} className={k.droneCell} data-role={drone.role}>
                  <span className={k.droneChord}>
                    <span className={styles.numeral}>{chord.numeral}</span>
                    <span className="visually-hidden"> ({prettyNote(chord.root + chord.triad)}): 5th string is</span>
                  </span>
                  <span className={k.droneDegree}>{prettyNote(drone.degree)}</span>
                  <span className={k.droneRole}>
                    <span aria-hidden="true">{role.glyph}</span> {role.word}
                  </span>
                </li>
              )
            })}
          </ol>

          <p className={viewStyles.meta}>
            Sevenths add one more stacked note.{' '}
            {isMajor
              ? 'Only V gets a plain 7 (dominant): that ♭7 is what pulls V back home to I.'
              : dominant
                ? `The plain 7 (dominant) falls on ${dominant.numeral7} (${prettyNote(dominant.root + '7')}) here, not V.`
                : ''}
          </p>
          {signature && (
            <p className={viewStyles.meta}>
              The lowered 7th makes {signature.numeral} ({prettyNote(signature.root)}) a major chord of the key: the mode’s
              signature chord. Old-time tunes in {keyMode} come home {home.text} where a major tune goes V7 → I.
            </p>
          )}
          <p>
            <button type="button" className={styles.small} onClick={hearCadence}>
              Hear {home.text}
              <span className="visually-hidden">
                : {prettyNote(home.from.root + home.fromQuality)} to {prettyNote(home.to.root + home.to.triad)}
              </span>
            </button>
          </p>
        </div>
        <figure className={styles.ringFigure}>
          <PitchRing {...ring} />
          <figcaption className={viewStyles.meta}>
            One octave, one fret per step, {keyTitle} at the top. Every {keyMode} key makes this same shape: the half steps
            (H) always fall after {halves.join(' and ')}.{focus ? ' The chord takes every other note.' : ''}
          </figcaption>
        </figure>
      </div>


      <JamPanel info={info} mode={keyMode} setup={setup} />

      {hasBarre && (
        <>
          <h2 className={viewStyles.sectionTitle}>{barres.map((c) => c.numeral).join(', ')} with one finger</h2>
          <p className={viewStyles.meta}>
            In this tuning a straight barre is a major chord, so the key’s main major chords are {barres.length === 3 ? 'three' : 'two'} frets:
          </p>
          <ul className={styles.barres} role="list">
            {barres.map((c) => {
              const at = barreAt(c.root)
              return (
                <li key={c.degree}>
                  <span className={styles.numeral}>{c.numeral}</span>{' '}
                  <a href={formatRoute({ view: 'explore', mode: 'chords', subject: c.root + c.triad })}>{prettyNote(c.root)}</a>:{' '}
                  {at === 0 ? 'open strings' : `barre at fret ${at}`}
                </li>
              )
            })}
          </ul>
        </>
      )}
    </ExploreLayout>
  )
}
