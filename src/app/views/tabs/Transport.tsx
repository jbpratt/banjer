import { useId } from 'react'
import { Segmented } from '../../../ui/controls/Segmented.tsx'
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
  /** Shows the <kbd> hints (desktop). */
  hints?: boolean
}

const pct = (s: number) => `${Math.round(s * 100)}%`

const sameLoop = (a: TabPrefs['loop'], b: TabPrefs['loop']) => JSON.stringify(a) === JSON.stringify(b)

function Kbd({ show, children }: { show: boolean | undefined; children: string }) {
  return show ? (
    <kbd className={styles.kbd} aria-hidden="true">
      {children}
    </kbd>
  ) : null
}

/** Loop, speed, transpose, count-in, click, banjo and labels: inline on desktop, in More on phones. */
export function TransportOptions({ prefs, fullBpm, parts, onPrefs, transpose, banjo, onBanjo, labels, onLabels, hints }: TransportOptionsProps) {
  const ids = { speed: useId(), semi: useId(), loop: useId(), count: useId() }
  const range = prefs.loop && 'from' in prefs.loop ? prefs.loop : null
  const choices: TabPrefs['loop'][] = [...parts.map((p) => ({ part: p })), { part: 'all' }, ...(range ? [range] : [])]
  const chosen = prefs.loop ?? { part: 'all' }
  return (
    <div className={styles.options}>
      <div className={styles.optionRow} role="group" aria-labelledby={ids.loop}>
        <span id={ids.loop} className={styles.rowLabel}>
          Loop
        </span>
        <div className={styles.chips}>
          {choices.map((c) => (
            <button
              key={loopLabel(c)}
              type="button"
              className={styles.chip}
              aria-pressed={prefs.loopOn && sameLoop(c, chosen)}
              onClick={() => onPrefs({ loop: c, loopOn: true })}
            >
              {c && 'part' in c && c.part !== 'all' ? c.part : loopLabel(c)}
            </button>
          ))}
          <button type="button" className={styles.chip} aria-pressed={prefs.loopOn} aria-keyshortcuts="L" onClick={() => onPrefs({ loopOn: !prefs.loopOn })}>
            <span aria-hidden="true">⟲</span> Loop <Kbd show={hints}>L</Kbd>
          </button>
        </div>
      </div>

      <fieldset className={styles.optionGroup}>
        <legend>
          Speed <output className={styles.value}>{speedText(fullBpm, prefs.speed)}</output>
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

      <div className={styles.optionRow}>
        <div className={styles.chips} role="group" aria-labelledby={ids.count}>
          <span id={ids.count} className={styles.rowLabel}>
            Count-in <Kbd show={hints}>C</Kbd>
          </span>
          {COUNT_IN_CHOICES.map((n) => (
            <button key={n} type="button" className={styles.chip} aria-pressed={prefs.countIn === n} onClick={() => onPrefs({ countIn: n })}>
              {n === 0 ? 'Off' : `${n} bar${n === 1 ? '' : 's'}`}
            </button>
          ))}
        </div>
        <div className={styles.chips}>
          <button type="button" className={styles.chip} aria-pressed={prefs.click} aria-keyshortcuts="M" onClick={() => onPrefs({ click: !prefs.click })}>
            Click <Kbd show={hints}>M</Kbd>
          </button>
          <button type="button" className={styles.chip} aria-pressed={banjo} onClick={() => onBanjo(!banjo)}>
            Banjo
          </button>
        </div>
        <Segmented
          legend="Labels"
          options={[
            { value: 'degree', label: 'Degrees' },
            { value: 'note', label: 'Notes' },
          ]}
          value={labels}
          onChange={onLabels}
        />
      </div>
    </div>
  )
}

export interface TransportProps extends TransportOptionsProps {
  /** Null when playback works; otherwise why it doesn't. */
  unavailable: string | null
  playing: boolean
  /** Count-in beats still to sound; 0 when not counting in. */
  countIn: number
  /** "m. 10 · B, 1st time". */
  readout: string
  onPlay: () => void
  onMore: () => void
}

/** The transport under the board: Play and the readout, then the options (phones: a compact row and More). */
export function Transport(props: TransportProps) {
  const { unavailable, playing, countIn, readout, onPlay, onMore, prefs, onPrefs } = props
  const loopShort = prefs.loopOn ? (prefs.loop && 'part' in prefs.loop && prefs.loop.part !== 'all' ? prefs.loop.part : loopLabel(prefs.loop)) : 'Off'
  return (
    <div className={styles.transport} role="group" aria-label="Transport">
      <div className={styles.mainRow}>
        <button
          type="button"
          className={styles.play}
          onClick={onPlay}
          disabled={unavailable !== null}
          aria-keyshortcuts="Space"
          data-playing={playing ? '' : undefined}
        >
          <span className={styles.playIcon} aria-hidden="true" />
          {playing ? 'Stop' : 'Play'}
          <Kbd show={props.hints}>␣</Kbd>
        </button>
        {countIn > 0 ? (
          <span className={styles.countIn}>Count-in {countIn}</span>
        ) : (
          <span className={styles.readout} aria-hidden={playing ? true : undefined}>
            {readout}
          </span>
        )}
        <div className={styles.compact}>
          <button type="button" className={styles.chip} aria-pressed={prefs.loopOn} aria-label={`Loop: ${prefs.loopOn ? loopLabel(prefs.loop) : 'off'}`} onClick={() => onPrefs({ loopOn: !prefs.loopOn })}>
            <span aria-hidden="true">⟲ {loopShort}</span>
          </button>
          <button type="button" className={styles.chip} aria-label={`Speed ${pct(prefs.speed)}: more options`} onClick={onMore}>
            {pct(prefs.speed)}
          </button>
          <button type="button" className={styles.chip} onClick={onMore} aria-haspopup="dialog">
            <span aria-hidden="true">⋯</span> More
          </button>
        </div>
      </div>
      {unavailable !== null && (
        <p className={styles.unavailable} role="note">
          Playback isn’t available: {unavailable} You can still read the tab, fix its details, and follow it on the board.
        </p>
      )}
      <div className={styles.inlineOptions}>
        <TransportOptions {...props} />
      </div>
    </div>
  )
}
