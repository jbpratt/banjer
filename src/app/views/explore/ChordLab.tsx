import { useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import type { Position, Setup } from '../../../domain/types.ts'
import {
  FIFTH_STRING_START,
  FRET_COUNT,
  LAB_QUALITIES,
  QUALITY_RULES,
  TUNINGS,
  droneDegree,
  fifthNut,
  fifthRaise,
  fifthTune,
  keysContaining,
  openMidi,
  pitchClass,
  prettyNote,
  sameNotesAs,
  shapeMidis,
  soundingMidi,
  spell,
} from '../../../theory/index.ts'
import type { SpelledNote, TriadForm } from '../../../theory/index.ts'
import { ChoiceChips } from '../../../ui/controls/Chips.tsx'
import { RootPicker } from '../../../ui/controls/RootPicker.tsx'
import { ExploreLayout } from './ExploreLayout.tsx'
import { Toolbar } from '../../../ui/controls/Toolbar.tsx'
import { RoleLegend } from '../../../ui/instrument/RoleLegend.tsx'
import { ChordDiagram, Fretboard, chordWindow } from '../../../ui/instrument/index.ts'
import { getEngine, playSteps } from '../../audio.ts'
import type { Content } from '../../content.ts'
import { formatRoute } from '../../routes.ts'
import type { StrumStyle } from '../../settings.ts'
import viewStyles from '../Views.module.css'
import styles from './Explore.module.css'
import {
  QUALITY_NAMES,
  STRETCH_SPAN,
  cardFocus,
  cardName,
  cardPosition,
  cardsTopFret,
  capoText,
  chordTitle,
  degreeText,
  formulaText,
  fretSpan,
  isShapeOf,
  keepCard,
  labCards,
  labMarkers,
  labRoot,
  labTapText,
  lowestFretted,
  moveText,
  nextChordDelay,
  qualityGroups,
  shapeStrum,
  spellingText,
  strumMidis,
  strumPlan,
  voicingShape,
  voicingStrum,
} from './lab.ts'
import type { LabLabels } from './lab.ts'
import { brushLens, shapeHeld } from './brushLens.ts'
import type { BrushReach } from './brushLens.ts'
import { BrushPanel, TuningCompare, brushNote } from './ChordLenses.tsx'
import { MicChordCheck } from './MicChordCheck.tsx'

interface Props {
  content: Content
  /** Explore's instrument setup. The chord is what sounds; frets are relative to the capo. */
  setup: Setup
  strum: StrumStyle
  root: SpelledNote
  quality: string
  labels: LabLabels
  leftHanded: boolean
  /** Explore's shared board setup (tuning, capo, labels, strum), the toolbar's setup row. */
  controls: ReactNode
  /** The setup row's summary and open state. */
  onChord: (root: SpelledNote, quality: string) => void
}

/** The board shows at least the nut to fret 15, more when a shape reaches past it. */
const BOARD_TOP = 15
const QUALITY_CHIPS = qualityGroups(LAB_QUALITIES).map((g) => ({
  label: g.label,
  options: g.qualities.map((q) => ({ value: q, label: QUALITY_NAMES[q] ?? q })),
}))

interface Picked {
  /** The chord and setup the pick was made for. */
  key: string
  index: number
  /** The picked card's major form, so the next chord can keep the hand there. */
  form: TriadForm | null
}

export function ChordLab({ content, setup, strum: strumStyle, root, quality, labels, leftHanded, controls, onChord }: Props) {
  const tuning = setup.tuning
  const cards = useMemo(() => labCards(setup, root, quality), [setup, root, quality])
  // A new chord or setup keeps the hand where it was (`keepCard`). Moved during render, so
  // the old selection never paints against the new cards.
  const chordKey = `${tuning}|${setup.capo}|${fifthRaise(setup)}|${fifthTune(setup)}|${root}|${quality}`
  const pick = (index: number): Picked => ({ key: chordKey, index, form: cards[index]?.form ?? null })
  const [picked, setPicked] = useState<Picked>(() => pick(keepCard(null, cards)))
  let selected = picked.index
  if (picked.key !== chordKey) {
    selected = keepCard(picked.form, cards)
    setPicked(pick(selected))
  }
  const select = (index: number) => setPicked(pick(index))
  const [heard, setHeard] = useState('')
  const [reach, setReach] = useState<BrushReach>(2)

  const sel = cards[selected]
  const top = Math.min(FRET_COUNT, Math.max(BOARD_TOP, cardsTopFret(setup, cards)))
  const boardFrets = useMemo((): [number, number] => [0, top], [top])
  const focus = useMemo(() => cardFocus(setup, sel), [setup, sel])
  // Picking from the lab avoids double accidentals an enharmonic root doesn't need
  // (D♭ + dim7 → C♯dim7); a typed URL keeps its spelling.
  const choose = (r: SpelledNote, q: string) => onChord(labRoot(r, q), q)
  const markers = useMemo(
    () => labMarkers(setup, root, quality, cards, selected, labels),
    [setup, root, quality, cards, selected, labels],
  )
  const symbol = root + quality
  const title = chordTitle(root, quality)
  const drone = droneDegree(setup, root, quality)
  const droneFits = drone !== null
  const engine = getEngine()
  const same = useMemo(() => sameNotesAs(root, quality), [root, quality])

  // Shapes named for this chord (under the capo), or any that spell it (ignoring the drone).
  const library = useMemo(() => content.SHAPES.filter((s) => isShapeOf(setup, s, root, quality)), [content, setup, root, quality])
  const relations = useMemo(() => keysContaining(root, quality), [root, quality])
  const capoName = capoText(root, quality, setup.capo)

  // The brush lens reads the selected form; the board marks the strings it hits.
  const lens = useMemo(
    () => (sel?.voicing ? brushLens(setup, sel.voicing.frets, root, quality, reach) : null),
    [setup, sel, root, quality, reach],
  )
  const brushMark = useMemo(() => (lens ? { strings: lens.strings } : undefined), [lens])
  const libraryLenses = useMemo(
    () => library.map((s) => brushLens(setup, shapeHeld(s), root, quality, reach)),
    [library, setup, root, quality, reach],
  )

  const shapes = useMemo(
    () => cards.map((c) => (c.voicing ? voicingShape(setup, symbol, c.voicing.frets, droneFits) : null)),
    [cards, setup, symbol, droneFits],
  )
  // One box height for every card, so diagrams and their degree rows line up.
  const rows = Math.max(4, ...shapes.map((s) => (s ? chordWindow(s)[1] : 0)))

  // Render what can be strummed from this screen before anyone taps it.
  useEffect(() => {
    const midis: number[] = []
    for (const c of cards) {
      if (!c.voicing) continue
      midis.push(...strumMidis(setup, c.voicing.frets, droneFits), ...strumMidis(setup, c.form.frets, droneDegree(setup, root, '') !== null))
    }
    for (const s of library) midis.push(...shapeMidis(setup, s))
    engine.prewarm(midis)
  }, [cards, library, setup, root, droneFits, engine])

  function strum(i: number) {
    const v = cards[i]?.voicing
    if (v) playSteps(strumPlan(voicingStrum(setup, v.frets, droneFits), strumStyle))
  }

  function compare(i: number) {
    const c = cards[i]
    if (!c?.voicing) return
    const major = voicingStrum(setup, c.form.frets, droneDegree(setup, root, '') !== null)
    playSteps(strumPlan(major, strumStyle))
    playSteps(strumPlan(voicingStrum(setup, c.voicing.frets, droneFits), strumStyle, nextChordDelay(major, strumStyle)))
  }

  function tap(pos: Position) {
    engine.audition([soundingMidi(setup, pos)])
    setHeard(labTapText(setup, pos, root, quality))
  }

  // Named as the open string, not as a chord tone: D♭dim7's drone is G, not A𝄫.
  const droneNote = prettyNote(spell(pitchClass(openMidi(setup, 5))))
  const nut = fifthNut(setup)
  const droneWhere =
    nut <= FIFTH_STRING_START ? (setup.capo > 0 || fifthTune(setup) ? ', open' : '')
    : nut === setup.capo ? ', under the capo'
    : `, spiked at fret ${nut}`

  return (
    <ExploreLayout
      legend={markers && <RoleLegend roles={markers.map((m) => m.role)} />}
      boardSetup={controls}
      controls={
        <>
          <Toolbar
            subject={
              <RootPicker
                legend="Root"
                value={root}
                onChange={(r) => choose(r, quality)}
                canRespell={(twin) => labRoot(twin, quality) === twin}
              />
            }
            detail={
              <ChoiceChips
                legend="Quality"
                groups={QUALITY_CHIPS}
                value={quality}
                onChange={(q) => choose(root, q)}
              />
            }
          />
        </>
      }
      intro={
        <>
          <div className={styles.ruleHead}>
            <h2 className={styles.ruleTitle}>
              {title} <span className={styles.formula}>{formulaText(quality)}</span>
            </h2>
            <p className={styles.spelling}>{spellingText(root, quality)}</p>
            <p className={styles.ruleText}>{QUALITY_RULES[quality]}</p>
          </div>

        </>
      }
      board={
        <>
          <div className={styles.board}>
            <Fretboard
              setup={setup}
              markers={markers}
            legend={false}
              frets={boardFrets}
              leftHanded={leftHanded}
              {...(focus ? { focus } : {})}
              {...(brushMark ? { brush: brushMark } : {})}
              onSelect={tap}
              label={`${title} shapes up the neck${sel?.voicing ? `; selected shape at ${cardPosition(sel)}` : ''}${lens ? `; the brush hits strings ${lens.strings.join(' and ')}` : ''}`}
            />
          </div>
          <p className={viewStyles.meta} role="status" aria-live="polite">
            {heard || 'Click a note to hear it.'}
          </p>
        </>
      }
    >
      <div className={styles.ruleNotes}>
        {capoName && (
          <p className={viewStyles.meta}>
            {title} · {capoName}. Frets count from the capo, as in tab.
          </p>
        )}
        {same.length > 0 && (
          <p className={viewStyles.meta}>
            Same notes as:{' '}
            {same.map((c, i) => (
              <span key={c.symbol}>
                {i > 0 && ', '}
                <a href={formatRoute({ view: 'explore', mode: 'chords', subject: c.symbol })}>{chordTitle(c.root, c.quality)}</a>
              </span>
            ))}
          </p>
        )}
        {relations.length > 0 && (
          <p className={viewStyles.meta}>
            {title} is{' '}
            {relations.map((k, i) => (
              <span key={k.key}>
                {i > 0 && (i === relations.length - 1 ? ' and ' : ', ')}
                {k.numeral} in <a href={formatRoute({ view: 'explore', mode: 'keys', subject: k.key })}>{prettyNote(k.key)}</a>
              </span>
            ))}
            .
          </p>
        )}
        <p className={viewStyles.meta}>
          5th string ({droneNote}
          {droneWhere}):{' '}
          {droneFits ? `fits as the ${degreeText(drone!)}; let it ring.` : 'not in this chord; skip it or fret it.'}
        </p>
      </div>
      <p className={viewStyles.meta}>
        Bold: the selected shape. Faint: the same chord elsewhere on the neck. Dashed: where a moved note sat in the major
        shape.
      </p>

      <h2 className={viewStyles.sectionTitle}>Up the neck, from the major shapes</h2>
      <p className={viewStyles.meta}>Ringed: the note that moved, where it lands. Under each name: the major shape it started from.</p>
      <ol className={styles.cards} role="list">
        {cards.map((c, i) => {
          const v = c.voicing
          const shape = shapes[i]
          const name = cardName(c)
          const where = cardPosition(c)
          const span = v ? fretSpan(v.frets) : 0
          return (
            <li key={c.form.frets.join('-')} className={styles.card} data-selected={i === selected || undefined}>
              {v && shape ? (
                <button
                  type="button"
                  className={styles.cardButton}
                  aria-pressed={i === selected}
                  aria-label={`${title}, ${name}, ${where}. Select and strum.`}
                  onClick={() => {
                    select(i)
                    strum(i)
                  }}
                >
                  <ChordDiagram
                    shape={shape}
                    size="lg"
                    rows={rows}
                    showFingers={false}
                    intervalLabels={v.degrees.map(degreeText)}
                    highlight={v.moves.map((m) => m.string)}
                  />
                </button>
              ) : (
                <div className={styles.unreachable}>
                  <span className={styles.unreachableName}>{title}</span>
                  <p>{c.unreachable?.text ?? 'Not reachable from this shape.'}</p>
                </div>
              )}
              <div className={styles.cardText}>
                <p className={styles.cardName}>
                  {name} <span className={viewStyles.meta}>{where}</span>
                </p>
                <p className={styles.stack}>
                  <span className="visually-hidden">Major shape, string 4 to string 1: </span>
                  {c.form.stack.split(' ').map(degreeText).join(' ')}
                </p>
                {v && v.moves.length > 0 && (
                  <ul className={styles.moves} role="list">
                    {v.moves.map((m) => (
                      <li key={m.string}>{moveText(m)}</li>
                    ))}
                  </ul>
                )}
                {span >= STRETCH_SPAN && (
                  <p className={styles.stretch}>
                    Stretch: a {span}-fret reach, frets {lowestFretted(v!.frets)}–{Math.max(...v!.frets)}.
                  </p>
                )}
                {v && v.moves.length > 0 && (
                  <button type="button" className={styles.small} onClick={() => compare(i)}>
                    Hear major → {title}
                    <span className="visually-hidden">, {name}, {where}</span>
                  </button>
                )}
              </div>
            </li>
          )
        })}
      </ol>

      {sel?.voicing && (
        <MicChordCheck
          key={`${chordKey}|${sel.voicing.frets.join('-')}`}
          setup={setup}
          frets={sel.voicing.frets}
          root={root}
          quality={quality}
          title={title}
          shape={`${cardName(sel)}, ${cardPosition(sel)}`}
        />
      )}

      {lens && sel?.voicing && (
        <>
          <BrushPanel
            lens={lens}
            root={root}
            quality={quality}
            where={`${cardName(sel)}, ${cardPosition(sel)}`}
            reach={reach}
            onReach={setReach}
          />
          <TuningCompare
            setup={setup}
            frets={sel.voicing.frets}
            root={root}
            quality={quality}
            droneFits={droneFits}
            strum={strumStyle}
          />
        </>
      )}

      <h2 className={viewStyles.sectionTitle}>From the shape library</h2>
      {library.length === 0 ? (
        <p className={viewStyles.meta}>No library shapes for {title} in {TUNINGS[tuning].name} yet.</p>
      ) : (
        <ul className={viewStyles.shapeGrid} role="list">
          {library.map((s, i) => (
            <li key={s.id}>
              <button
                type="button"
                className={viewStyles.shapeButton}
                aria-label={`Strum ${prettyNote(s.symbol)}${setup.capo > 0 ? ` shape (sounds ${title})` : ''}, strings 1 to 5: ${s.frets.map((f) => f ?? 'x').join(' ')}`}
                onClick={() => playSteps(strumPlan(shapeStrum(setup, s), strumStyle))}
              >
                <ChordDiagram shape={s} size="lg" />
              </button>
              {s.note && <p className={styles.libraryNote}>{s.note}</p>}
              {libraryLenses[i] && <p className={styles.libraryNote}>{brushNote(libraryLenses[i])}</p>}
            </li>
          ))}
        </ul>
      )}
    </ExploreLayout>
  )
}
