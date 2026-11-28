import { useEffect, useId, useRef, useState } from 'react'
import type { LatencyEstimate, MicSettings } from '../../audio/index.ts'
import { getEngine, startMetronome, stopMetronome } from '../audio.ts'
import { acquireMic, estimateLatencyMs, micErrorText, processingOn, releaseMic, useMicLevel } from '../micCheck.ts'
import type { Settings as S } from '../settings.ts'
import { updateSettings } from '../settingsStore.ts'
import mt from './MicTiming.module.css'
import styles from './Views.module.css'

export function Settings({ settings }: { settings: S }) {
  const volumeId = useId()
  const percent = `${Math.round(settings.volume * 100)}%`
  return (
    <section className={styles.page} aria-labelledby="settings-title">
      <header className={styles.pageHeader}>
        <h1 id="settings-title">Settings</h1>
      </header>
      <form className={styles.form} onSubmit={(e) => e.preventDefault()}>
        <fieldset className={styles.fieldset}>
          <legend>Theme</legend>
          {(['auto', 'light', 'dark'] as const).map((t) => (
            <label key={t} className={styles.choice}>
              <input type="radio" name="theme" checked={settings.theme === t} onChange={() => updateSettings({ theme: t })} />
              {t === 'auto' ? 'Match system' : t === 'light' ? 'Light' : 'Dark'}
            </label>
          ))}
        </fieldset>

        <label className={styles.choice}>
          <input type="checkbox" checked={settings.leftHanded} onChange={(e) => updateSettings({ leftHanded: e.target.checked })} />
          Left-handed (mirror the fretboard)
        </label>

        <label className={styles.field}>
          Fretboard labels
          <select value={settings.labels} onChange={(e) => updateSettings({ labels: e.target.value as S['labels'] })}>
            <option value="degree">Degrees</option>
            <option value="note">Note names</option>
          </select>
        </label>

        {/* A label wrapping the <output> would name the slider "Volume 80%" and repeat it. */}
        <div className={styles.field}>
          <span>
            <label htmlFor={volumeId}>Volume</label> <output htmlFor={volumeId}>{percent}</output>
          </span>
          <input
            id={volumeId}
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={settings.volume}
            aria-valuetext={percent}
            onChange={(e) => updateSettings({ volume: Number(e.target.value) })}
          />
        </div>

        <MicTiming settings={settings} />
      </form>
    </section>
  )
}

type MicState = { kind: 'off' } | { kind: 'starting' } | { kind: 'on'; input: MicSettings } | { kind: 'error'; text: string }
type Calibration =
  | { kind: 'idle' }
  | { kind: 'running' }
  | { kind: 'measured'; estimate: LatencyEstimate }
  | { kind: 'estimated'; ms: number }

/** Clicks the calibration listens to. */
const CAL_CLICKS = 8

/**
 * Mic & timing: start the mic, see what the browser gave you and how loud it is, and measure
 * the loopback latency the timing meter corrects by.
 */
function MicTiming({ settings }: { settings: S }) {
  const [mic, setMic] = useState<MicState>({ kind: 'off' })
  const [cal, setCal] = useState<Calibration>({ kind: 'idle' })
  const holding = useRef(false)
  const level = useMicLevel(mic.kind === 'on')

  useEffect(
    () => () => {
      if (holding.current) {
        holding.current = false
        releaseMic()
      }
    },
    [],
  )

  // The device going away (or another view stopping the mic) turns this off too.
  useEffect(
    () =>
      getEngine().mic.onStateChange((running) => {
        if (!running && holding.current) {
          holding.current = false
          setMic({ kind: 'off' })
        }
      }),
    [],
  )

  async function start() {
    setMic({ kind: 'starting' })
    const r = await acquireMic()
    if (!r.ok) return setMic({ kind: 'error', text: micErrorText(r.error, r.message) })
    holding.current = true
    setMic({ kind: 'on', input: r.settings })
  }

  function stop() {
    if (holding.current) {
      holding.current = false
      releaseMic()
    }
    setMic({ kind: 'off' })
  }

  async function calibrate() {
    setCal({ kind: 'running' })
    const metronome = getEngine().metronome
    const ours = !metronome.isRunning()
    if (ours) startMetronome({ bpm: 100, beatsPerBar: 4, subdivision: 1, accent: false })
    const estimate = await getEngine().mic.measureLatency({ clicks: CAL_CLICKS })
    if (ours) stopMetronome()
    // The mic stopped mid-way: nothing was learned, keep what's saved.
    if (!estimate && !getEngine().mic.isRunning()) return setCal({ kind: 'idle' })
    if (estimate) {
      updateSettings({ micLatencyMs: Math.round(estimate.latency * 10000) / 10, micLatencySource: 'measured' })
      setCal({ kind: 'measured', estimate })
    } else {
      const ms = await estimateLatencyMs()
      updateSettings({ micLatencyMs: ms, micLatencySource: 'estimated' })
      setCal({ kind: 'estimated', ms })
    }
  }

  const on = mic.kind === 'on'
  const input = on ? mic.input : null
  const processing = input ? processingOn(input) : []
  const stored = settings.micLatencyMs
  const storedText =
    stored === null
      ? 'Not calibrated yet; the timing meter assumes about 40 ms.'
      : settings.micLatencySource === 'measured'
        ? `${Math.round(stored)} ms, measured from heard clicks.`
        : `About ${Math.round(stored)} ms, estimated; timing readings are approximate.`
  const levelText = level === null ? '' : `${level < 0 ? '−' : ''}${Math.abs(level)} dB`

  return (
    <fieldset className={styles.fieldset}>
      <legend>Mic &amp; timing</legend>
      <p className={styles.meta}>
        For the chord lab’s mic check and the metronome’s timing meter. Audio stays in this browser; nothing is recorded or
        saved.
      </p>
      <div className={mt.row}>
        {on ? (
          <button type="button" className={mt.button} onClick={stop}>
            Stop mic
          </button>
        ) : (
          <button type="button" className={mt.button} disabled={mic.kind === 'starting'} onClick={() => void start()}>
            {mic.kind === 'starting' ? 'Starting…' : 'Start mic'}
          </button>
        )}
      </div>
      {mic.kind === 'error' && (
        <p role="alert" className={mt.warning}>
          {mic.text}
        </p>
      )}
      {input && (
        <>
          <dl className={mt.facts}>
            <dt>Input</dt>
            <dd>{input.label || 'Default microphone'}</dd>
            <dt>Sample rate</dt>
            <dd>{(input.sampleRate / 1000).toFixed(1)} kHz</dd>
            <dt>Processing</dt>
            <dd>{input.raw ? 'Off (raw input)' : `On: ${processing.join(', ') || 'reported by the browser'}`}</dd>
          </dl>
          {!input.raw && (
            <p className={mt.warning}>
              The browser kept some processing on. Echo cancellation can swallow the metronome and sustained notes, auto gain
              pumps the level, and noise suppression smears attacks, so checks may be less sure.
            </p>
          )}
          <div className={styles.field}>
            <span>
              Level <output>{levelText}</output>
            </span>
            <meter
              className={mt.meter}
              min={-90}
              max={0}
              low={-50}
              high={-6}
              optimum={-20}
              value={level ?? -90}
              aria-valuetext={levelText}
            />
          </div>
        </>
      )}

      <div className={styles.field}>
        <span>Latency</span>
        <p className={mt.plain} role="status" aria-live="polite">
          {cal.kind === 'running'
            ? `Listening to ${CAL_CLICKS} clicks…`
            : cal.kind === 'measured'
              ? `Measured ${Math.round(cal.estimate.latency * 1000)} ms over ${cal.estimate.matched} clicks (spread ${(cal.estimate.spread * 1000).toFixed(1)} ms).`
              : cal.kind === 'estimated'
                ? `Couldn’t hear the clicks, so this is an estimate from the audio output: about ${cal.ms} ms.`
                : storedText}
        </p>
        {cal.kind !== 'idle' && cal.kind !== 'running' && <p className={styles.meta}>Saved: {storedText}</p>}
      </div>
      <div className={mt.row}>
        <button type="button" className={mt.button} disabled={!on || cal.kind === 'running'} onClick={() => void calibrate()}>
          {stored === null ? 'Calibrate' : 'Calibrate again'}
        </button>
      </div>
      <p className={styles.meta}>
        Calibrate plays {CAL_CLICKS} metronome clicks through your speakers and times how late the mic hears them, so the
        timing meter can tell when you really played. Keep the room quiet and don’t play meanwhile. With headphones the mic
        can’t hear the clicks: you get an estimate instead, and timing readings are approximate.
      </p>
    </fieldset>
  )
}
