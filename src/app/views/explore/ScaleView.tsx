import { useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import type { Position, Setup } from '../../../domain/types.ts'
import type { FretMarker } from '../../../ui/instrument/types.ts'
import { CHORD_QUALITIES, FRET_COUNT, SCALES, pcOf, pitchClass, prettyNote, soundingMidi, spellInChord, spellInScale, spelledName } from '../../../theory/index.ts'
import type { SpelledNote } from '../../../theory/index.ts'
import { ChoiceChips } from '../../../ui/controls/Chips.tsx'
import { RootPicker } from '../../../ui/controls/RootPicker.tsx'
import { Segmented } from '../../../ui/controls/Segmented.tsx'
import { ExploreLayout } from './ExploreLayout.tsx'
import { Toolbar } from '../../../ui/controls/Toolbar.tsx'
import type { SetupDisclosure } from '../../../ui/controls/Toolbar.tsx'
import { Fretboard, PitchRing } from '../../../ui/instrument/index.ts'
import { getEngine } from '../../audio.ts'
import { rememberScales, scalesState } from '../../exploreMemory.ts'
import { chordToneMarkers, scaleMarkers } from '../../markers.ts'
import styles from '../Views.module.css'
import exploreStyles from './Explore.module.css'
import { QUALITY_NAMES, chordRing, chordTitle, qualityGroups, scaleRing } from './lab.ts'
import { centsText, chimeMarkers, chimeName, chimeRows, chimeTapText, chimesIn, fifthChimes, harmonicWord } from './chimes.ts'
import type { Chime } from './chimes.ts'
import type { LabLabels } from './lab.ts'

interface Props {
  /** Explore's instrument setup (tuning, capo, 5th string), from settings. */
  setup: Setup
  labels: LabLabels
  leftHanded: boolean
  /** Explore's shared board setup (tuning, capo, labels), first in the toolbar's setup row. */
  controls: ReactNode
  /** The setup row's summary and open state. */
  disclosure?: SetupDisclosure
}

const SHOW_OPTIONS = [
  { value: 'scale', label: 'Scale' },
  { value: 'chord', label: 'Chord tones' },
] as const

// Grouped by sound; inside a group its own word is dropped from what shows ("Major
// pentatonic" reads "Pentatonic" under Major) but kept in the accessible name.
const SCALE_CHIPS = (['Major', 'Minor'] as const).map((group) => ({
  label: group,
  options: Object.values(SCALES)
    .filter((s) => s.minor === (group === 'Minor'))
    .map((s) => {
      const rest = s.name.startsWith(`${group} `) ? s.name.slice(group.length + 1) : null
      return {
        value: s.id,
        label: rest ? (
          <>
            <span className="visually-hidden">{group} </span>
            {rest[0]!.toUpperCase() + rest.slice(1)}
          </>
        ) : (
          s.name
        ),
      }
    }),
}))

const HARMONIC_OPTIONS = [
  { value: 'off', label: 'Off' },
  { value: 'on', label: 'On' },
] as const

/** Between the strings of a chord chime: slow enough to hear each one ring. */
const CHIME_STRUM_MS = 120

const QUALITY_CHIPS = qualityGroups(Object.keys(CHORD_QUALITIES)).map((g) => ({
  label: g.label,
  options: g.qualities.map((q) => ({ value: q, label: QUALITY_NAMES[q] ?? q })),
}))

/** Any scale or chord's tones across a fret range, with capo. */
export function ScaleView({ setup, labels, leftHanded, controls, disclosure }: Props) {
  // Kept across leaving Scales and reloads (Scales has no route of its own).
  const [state, setState] = useState(scalesState)
  const { what, root, scale, quality } = state
  const [lo, hi] = state.frets
  const set = (patch: Partial<typeof state>) => setState((s) => ({ ...s, ...patch }))
  const [heard, setHeard] = useState('')
  const [showChimes, setShowChimes] = useState<'off' | 'on'>('off')
  useEffect(() => rememberScales(state), [state])

  const chord = root + quality
  const frets: [number, number] = [Math.min(lo, hi), Math.max(lo, hi)]
  const kind = labels === 'note' ? 'note' : 'interval'
  const tones = useMemo(
    () => (what === 'scale' ? scaleMarkers(setup, root, scale, frets, kind) : chordToneMarkers(setup, chord, frets, kind)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [setup, what, root, scale, chord, frets[0], frets[1], kind],
  )
  const chimes = useMemo(
    () =>
      showChimes === 'on'
        ? chimesIn(setup, frets, pcOf(root), (pc) => (what === 'scale' ? spellInScale(root, scale, pc) : spellInChord(root, quality, pc)))
        : [],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [showChimes, setup, frets[0], frets[1], root, what, scale, quality],
  )
  // With chimes on, the fretted tones fade so the chimes over the wires read first.
  const markers = useMemo((): FretMarker[] | null => {
    if (!tones) return null
    if (chimes.length === 0) return tones
    return [...tones.map((m): FretMarker => ({ ...m, state: 'dim', stateText: 'fretted' })), ...chimeMarkers(chimes, kind)]
  }, [tones, chimes, kind])
  const engine = getEngine()
  const ring = what === 'scale' ? scaleRing(root, scale) : chordRing(root, quality)

  useEffect(() => {
    if (markers) engine.prewarm(markers.map((m) => m.midi ?? soundingMidi(setup, m.pos)))
  }, [markers, setup, engine])

  const subject =
    what === 'scale' ? `${prettyNote(root)} ${SCALES[scale].name.toLowerCase()} scale` : `${chordTitle(root, quality)} chord tones`

  function audition(pos: Position) {
    const midi = soundingMidi(setup, pos)
    engine.audition([midi])
    const pc = pitchClass(midi)
    const note = what === 'scale' ? spellInScale(root, scale, pc) : spellInChord(root, quality, pc)
    setHeard(`String ${pos.string}, fret ${pos.fret}, ${note ? prettyNote(spelledName(midi, note)) : midi}`)
  }

  // The synth plucks at the harmonic's exact (fractional) pitch, 5th-harmonic flatness included.
  function chime(c: Chime) {
    engine.audition([c.midi])
    setHeard(chimeTapText(c))
  }

  function chimeChord(cs: readonly Chime[]) {
    engine.audition(
      cs.map((c) => c.midi),
      { strumMs: CHIME_STRUM_MS },
    )
    const first = cs[0]
    if (first) setHeard(`Chime across strings 4 to 1 at fret ${first.fret}: ${cs.map(chimeName).join(' ')}.`)
  }

  const byChime = useMemo(() => new Map(chimes.map((c) => [`${c.pos.string}-${c.pos.fret}`, c])), [chimes])
  const rows = chimeRows(chimes)
  const fifth = fifthChimes(chimes)

  return (
    <ExploreLayout
      controls={
        <>
          <Toolbar
            disclosure={disclosure}
            subject={<RootPicker legend="Root" value={root} onChange={(r: SpelledNote) => set({ root: r })} />}
            detail={
              <>
                <div className={exploreStyles.pairRow}>
                  <Segmented legend="Show" options={SHOW_OPTIONS} value={what} onChange={(w) => set({ what: w })} />
                  <Segmented legend="Harmonics" options={HARMONIC_OPTIONS} value={showChimes} onChange={setShowChimes} />
                </div>
                {what === 'scale' ? (
                  <ChoiceChips legend="Scale" layout="wide" groups={SCALE_CHIPS} value={scale} onChange={(v) => set({ scale: v })} />
                ) : (
                  <ChoiceChips legend="Quality" groups={QUALITY_CHIPS} value={quality} onChange={(q) => set({ quality: q })} />
                )}
              </>
            }
            setup={
              <>
                {controls}
                <fieldset className={exploreStyles.range}>
                  <legend>Frets</legend>
                  <input
                    type="number"
                    aria-label="From fret"
                    min={0}
                    max={FRET_COUNT}
                    value={lo}
                    onChange={(e) => set({ frets: [clampInt(e.target.value, 0, FRET_COUNT), hi] })}
                  />
                  <span aria-hidden="true">–</span>
                  <input
                    type="number"
                    aria-label="To fret"
                    min={0}
                    max={FRET_COUNT}
                    value={hi}
                    onChange={(e) => set({ frets: [lo, clampInt(e.target.value, 0, FRET_COUNT)] })}
                  />
                </fieldset>
              </>
            }
          />
        </>
      }
      intro={
        <>
          <h2 className={styles.sectionTitle}>{subject[0]!.toUpperCase() + subject.slice(1)}</h2>
        </>
      }
      board={
        <>
          {markers && (
            <div className={styles.board}>
              <Fretboard
                setup={setup}
                markers={markers}
                frets={frets}
                leftHanded={leftHanded}
                onSelect={audition}
                {...(chimes.length > 0
                  ? {
                      onSelectChime: (m: FretMarker) => {
                        const c = byChime.get(`${m.pos.string}-${m.pos.fret}`)
                        if (c) chime(c)
                      },
                    }
                  : {})}
                label={`${subject}, frets ${frets[0]} to ${frets[1]}; roots marked${chimes.length > 0 ? '; natural harmonics over the fret wires, between the notes as you arrow along a string' : ''}`}
              />
            </div>
          )}
          <p className={styles.meta} role="status" aria-live="polite">
            {heard || (chimes.length > 0 ? 'Click a note or a chime to hear it.' : 'Click a note to hear it.')}
          </p>
        </>
      }
    >
      <figure className={exploreStyles.ringRow}>
        <PitchRing {...ring} />
        <figcaption className={styles.meta}>
          One octave, one fret per step, {ring.title} at the top.{' '}
          {what === 'scale'
            ? 'Gaps are the steps between notes: two positions is a whole step, H a half step, 1½ a minor 3rd. The same scale makes the same shape from any root.'
            : 'Its tones joined in stacking order, so you can see the 3rds it is built from.'}
        </figcaption>
      </figure>
      {showChimes === 'on' && (
        <section className={exploreStyles.lens} aria-labelledby="chimes-title">
          <h2 id="chimes-title" className={styles.sectionTitle}>
            Harmonics
          </h2>
          <p>
            Touch a string lightly right over the wire, don't press, and pick: it chimes. Frets 12 and 5 chime the open
            chord; fret 7 chimes the open chord a 5th up.
          </p>
          <p className={styles.meta}>
            Hexagons sit on the wire where you touch. Frets 4, 9 and 16 ring the 5th harmonic, about 14¢ flat of the
            fretted note. The 5th string counts its nodes from its own nut or spike.
          </p>
          {chimes.length === 0 ? (
            <p className={styles.meta}>No harmonic nodes between frets {frets[0]} and {frets[1]}.</p>
          ) : (
            <ul className={exploreStyles.chimeRows} role="list">
              {rows.map((r) => (
                <li key={r.fret} className={exploreStyles.chimeRow}>
                  <button type="button" className={exploreStyles.small} onClick={() => chimeChord(r.chimes)}>
                    Fret {r.fret}
                    <span className="visually-hidden">, chime strings 4 to 1</span>
                  </button>
                  <span className={styles.meta}>
                    {harmonicWord(r.harmonic)} up{Math.round(r.cents) !== 0 && <>, {centsText(r.cents)}</>}
                  </span>
                  <span className={exploreStyles.chimeNotes}>
                    {r.chimes.map((c) => (
                      <button
                        key={c.pos.string}
                        type="button"
                        className={exploreStyles.chimeNote}
                        aria-label={`String ${c.pos.string}, chime at fret ${c.pos.fret}: ${prettyNote(c.note)}`}
                        onClick={() => chime(c)}
                      >
                        {prettyNote(c.note)}
                        <span className={exploreStyles.chimeDegree}>{c.degree}</span>
                      </button>
                    ))}
                  </span>
                </li>
              ))}
              {fifth.length > 0 && (
                <li className={exploreStyles.chimeRow}>
                  <span className={exploreStyles.chimeLabel}>5th string</span>
                  <span className={exploreStyles.chimeNotes}>
                    {fifth.map((c) => (
                      <button
                        key={c.neckFret}
                        type="button"
                        className={exploreStyles.chimeNote}
                        aria-label={`5th string, chime at neck fret ${c.neckFret}: ${prettyNote(c.note)}${Math.round(c.cents) !== 0 ? `, ${centsText(c.cents)}` : ''}`}
                        onClick={() => chime(c)}
                      >
                        <span className={exploreStyles.chimeFret}>{c.neckFret}</span>
                        {prettyNote(c.note)}
                        <span className={exploreStyles.chimeDegree}>{c.degree}</span>
                      </button>
                    ))}
                  </span>
                </li>
              )}
            </ul>
          )}
        </section>
      )}
    </ExploreLayout>
  )
}

function clampInt(v: string, lo: number, hi: number): number {
  const n = Math.round(Number(v))
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : lo
}
