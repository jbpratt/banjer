import { useId } from 'react'
import { Stepper } from '../../../ui/controls/Stepper.tsx'
import type { TransposeInfo } from '../../../theory/index.ts'
import { COUNT_IN_CHOICES, SEMI, SPEED, SPEED_PRESETS, loopLabel, speedText } from './player.ts'
import type { Labels } from './player.ts'
import styles from './Player.module.css'
import type { TabPrefs } from './tabTypes.ts'

export interface TransportOptionsProps {
  prefs: TabPrefs
  /** Quarter-note bpm at 100 %. */
  fullBpm: number
  /** Part letters from the timeline ("A", "B"); empty when playback isn't available. */
  parts: readonly string[]
  onPrefs: (patch: Partial<TabPrefs>) => void
  transpose: TransposeInfo
  banjo: boolean
  onBanjo: (on: boolean) => void
  labels: Labels
  onLabels: (labels: Labels) => void
  /** Shows the <kbd> hints (keyboard layouts). */
  hints?: boolean
}

const LABEL_CHOICES: readonly { value: Labels; label: string }[] = [
  { value: 'degree', label: 'Degrees' },
  { value: 'note', label: 'Notes' },
]

const pct = (s: number) => `${Math.round(s * 100)}%`

const sameLoop = (a: TabPrefs['loop'], b: TabPrefs['loop']) => JSON.stringify(a) === JSON.stringify(b)

/** "B", "Whole tune", "9–12": what the loop chips and the compact button say. */
const loopShortText = (l: TabPrefs['loop']) => (l && 'part' in l && l.part !== 'all' ? l.part : loopLabel(l))

function Kbd({ show, children }: { show: boolean | undefined; children: string }) {
  return show ? (
    <kbd className={styles.kbd} aria-hidden="true">
      {children}
    </kbd>
  ) : null
}

/** Loop, speed, transpose and practice options as cards: the side panel on wide screens, the More sheet otherwise. */
export function TransportOptions({ prefs, fullBpm, parts, onPrefs, transpose, banjo, onBanjo, labels, onLabels, hints }: TransportOptionsProps) {
  const ids = { speed: useId(), semi: useId(), loop: useId(), count: useId(), sound: useId(), labels: useId() }
  const range = prefs.loop && 'from' in prefs.loop ? prefs.loop : null
  const choices: TabPrefs['loop'][] = [...parts.map((p) => ({ part: p })), { part: 'all' }, ...(range ? [range] : [])]
  const chosen = prefs.loop ?? { part: 'all' }
  return (
    <div className={styles.options}>
      <section className={`${styles.optionGroup} ${styles.loopGroup}`} aria-labelledby={ids.loop}>
        <div className={styles.groupHead}>
          <h3 id={ids.loop} className={styles.groupTitle}>
            Loop
          </h3>
          <span className={styles.value}>{prefs.loopOn ? loopShortText(prefs.loop) : 'off'}</span>
          <button
            type="button"
            className={`${styles.chip} ${styles.small} ${styles.push}`}
            aria-pressed={prefs.loopOn}
            aria-keyshortcuts="L"
            onClick={() => onPrefs({ loopOn: !prefs.loopOn })}
          >
            <span aria-hidden="true">⟲</span> {prefs.loopOn ? 'On' : 'Off'} <Kbd show={hints}>L</Kbd>
          </button>
        </div>
        <div className={styles.chips}>
          {choices.map((c) => (
            <button
              key={loopLabel(c)}
              type="button"
              className={styles.chip}
              aria-pressed={prefs.loopOn && sameLoop(c, chosen)}
              onClick={() => onPrefs({ loop: c, loopOn: true })}
            >
              {loopShortText(c)}
            </button>
          ))}
        </div>
      </section>

      <fieldset className={`${styles.optionGroup} ${styles.speedGroup}`}>
        <legend className={styles.groupHead}>
          <span className={styles.groupTitle}>Speed</span> <output className={styles.value}>{speedText(fullBpm, prefs.speed)}</output>
        </legend>
        <div className={styles.presets}>
          {SPEED_PRESETS.map((s) => (
            <button key={s} type="button" className={styles.chip} aria-pressed={Math.abs(prefs.speed - s) < 0.005} onClick={() => onPrefs({ speed: s })}>
              {pct(s)}
            </button>
          ))}
        </div>
        <label htmlFor={ids.speed} className="visually-hidden">
          Fine speed
        </label>
        <input
          id={ids.speed}
          className={styles.slider}
          type="range"
          min={SPEED.min}
          max={SPEED.max}
          step={0.01}
          value={prefs.speed}
          aria-valuetext={speedText(fullBpm, prefs.speed)}
          aria-keyshortcuts="- ="
          onChange={(e) => onPrefs({ speed: Number(e.target.value) })}
        />
      </fieldset>

      <div className={styles.transposeGroup}>
        <Stepper
          id={ids.semi}
          label="Transpose"
          unit="semitones"
          short=""
          min={SEMI.min}
          max={SEMI.max}
          step={1}
          value={prefs.semi}
          onChange={(v) => onPrefs({ semi: v })}
          detail={transpose.detail}
        />
      </div>

      <section className={`${styles.optionGroup} ${styles.practice}`} aria-label="Practice">
        <span id={ids.count} className={styles.rowLabel} title={hints ? 'Shortcut: C' : undefined}>
          Count-in
        </span>
        <span className={styles.segment} role="group" aria-labelledby={ids.count} aria-keyshortcuts="C">
          {COUNT_IN_CHOICES.map((n) => (
            <button key={n} type="button" className={styles.chip} aria-pressed={prefs.countIn === n} onClick={() => onPrefs({ countIn: n })}>
              {n === 0 ? 'Off' : `${n} bar${n === 1 ? '' : 's'}`}
            </button>
          ))}
        </span>
        <span id={ids.sound} className={styles.rowLabel}>
          Sound
        </span>
        <span className={styles.segment} role="group" aria-labelledby={ids.sound}>
          <button type="button" className={styles.chip} aria-pressed={prefs.click} aria-keyshortcuts="M" onClick={() => onPrefs({ click: !prefs.click })}>
            Click <Kbd show={hints}>M</Kbd>
          </button>
          <button type="button" className={styles.chip} aria-pressed={banjo} onClick={() => onBanjo(!banjo)}>
            Banjo
          </button>
        </span>
        <span id={ids.labels} className={styles.rowLabel}>
          Labels
        </span>
        <span className={styles.segment} role="group" aria-labelledby={ids.labels}>
          {LABEL_CHOICES.map((o) => (
            <button key={o.value} type="button" className={styles.chip} aria-pressed={labels === o.value} onClick={() => onLabels(o.value)}>
              {o.label}
            </button>
          ))}
        </span>
      </section>
    </div>
  )
}

export interface TransportProps extends TransportOptionsProps {
  /**
   * `side`: the wide screen's side panel (Play, then every option as cards).
   * `bar`: one row under the board (Play, loop, speed, More); the options live in the More sheet.
   */
  layout: 'side' | 'bar'
  /** Null when playback works; otherwise why it doesn't. */
  unavailable: string | null
  playing: boolean
  /** Count-in beats still to sound; 0 when not counting in. */
  countIn: number
  /** "m. 10 · B, 1st time". */
  readout: string
  /** Pause is Play's toggle; Stop also goes back to the start. */
  onPlay: () => void
  onStop: () => void
  onMore: () => void
}

/** Play and the readout, then the options (side panel) or a compact row with More (bar). */
export function Transport(props: TransportProps) {
  const { layout, unavailable, playing, countIn, readout, onPlay, onStop, onMore, prefs, onPrefs } = props
  // The compact row has no room for "Whole tune".
  const loopShort = !prefs.loopOn ? 'Off' : !prefs.loop || ('part' in prefs.loop && prefs.loop.part === 'all') ? 'All' : loopShortText(prefs.loop)
  return (
    <div className={styles.transport} data-layout={layout} role="group" aria-label="Transport">
      <div className={styles.mainRow}>
        <button
          type="button"
          className={styles.play}
          onClick={onPlay}
          disabled={unavailable !== null}
          aria-keyshortcuts="Space"
          aria-label={playing ? 'Pause' : 'Play'}
          data-playing={playing ? '' : undefined}
        >
          <span className={styles.playIcon} aria-hidden="true" />
          <span className={styles.playText}>{playing ? 'Pause' : 'Play'}</span>
          <Kbd show={props.hints}>Space</Kbd>
        </button>
        <button type="button" className={styles.stop} onClick={onStop} disabled={unavailable !== null} aria-keyshortcuts="Home" title={props.hints ? 'Stop and go back to the start (Home)' : undefined}>
          <span className={styles.stopIcon} aria-hidden="true" />
          <span className={layout === 'bar' ? 'visually-hidden' : undefined}>Stop</span>
        </button>
        {countIn > 0 ? (
          <span className={styles.countIn}>Count-in {countIn}</span>
        ) : (
          <span className={styles.readout} aria-hidden={playing ? true : undefined}>
            {readout}
          </span>
        )}
        {layout === 'bar' && (
          <div className={styles.compact}>
            <button
              type="button"
              className={styles.chip}
              aria-pressed={prefs.loopOn}
              aria-label={`Loop: ${prefs.loopOn ? loopLabel(prefs.loop) : 'off'}`}
              onClick={() => onPrefs({ loopOn: !prefs.loopOn })}
            >
              <span aria-hidden="true">⟲ {loopShort}</span>
            </button>
            <button type="button" className={styles.chip} aria-label={`Speed ${pct(prefs.speed)}: more options`} onClick={onMore}>
              {pct(prefs.speed)}
            </button>
            <button type="button" className={styles.chip} onClick={onMore} aria-haspopup="dialog" aria-label="More options">
              <span aria-hidden="true">⋯</span>
              <span className={styles.moreText} aria-hidden="true">
                More
              </span>
            </button>
          </div>
        )}
      </div>
      {unavailable !== null && (
        <p className={styles.unavailable} role="note">
          Playback isn’t available: {unavailable} You can still read the tab, fix its details, and follow it on the board.
        </p>
      )}
      {layout === 'side' && <TransportOptions {...props} />}
    </div>
  )
}
