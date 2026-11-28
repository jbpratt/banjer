import { useEffect, useId, useRef, useState } from 'react'
import { getEngine } from '../audio.ts'
import { acquireMic, micErrorText, micLatency } from '../mic.ts'
import { useSettings } from '../settingsStore.ts'
import {
  TARGET,
  TARGET_SPLIT,
  closedBeats,
  fromFirstHeard,
  medianOffsets,
  msText,
  msWords,
  offsetMs,
  readBeats,
  splitOf,
  timingFlags,
} from '../timing.ts'
import type { BeatTiming } from '../timing.ts'
import styles from './TimingMeter.module.css'

/** Beats in the strip, and what the split and flags are read over. */
const SHOWN = 8
/** Keep this many booked beats; older ones and their onsets are dropped. */
const KEEP = 24

type State = { kind: 'off' } | { kind: 'starting' } | { kind: 'on' } | { kind: 'error'; text: string }

interface Heard {
  beats: { time: number; beat: number }[]
  onsets: number[]
  period: number
}

/**
 * The metronome panel's "Timing" toggle: listens while the click runs and shows where the
 * last beats' bum, brush and thumb fell against it, the long-short-short split, and two common
 * slips in words. Numbers, not grades; nothing is saved.
 */
export function TimingMeter() {
  const settings = useSettings()
  const latency = micLatency(settings)
  const [state, setState] = useState<State>({ kind: 'off' })
  const [heard, setHeard] = useState<Heard | null>(null)
  const id = useId()
  const bpm = useRef(settings.metronome.bpm)
  bpm.current = settings.metronome.bpm

  useEffect(() => {
    if (state.kind !== 'on') return
    const engine = getEngine()
    // The tempo only seeds the first beat's length; booked clicks take over.
    const h: Heard = { beats: [], onsets: [], period: 60 / bpm.current }
    const publish = () => setHeard({ ...h, beats: [...h.beats], onsets: [...h.onsets] })
    const offSchedule = engine.metronome.onSchedule((click) => {
      if (click === null) {
        h.beats = []
        h.onsets = []
        return publish()
      }
      if (click.sub !== 0) return
      const last = h.beats.at(-1)
      if (last && click.time > last.time) h.period = click.time - last.time
      h.beats.push({ time: click.time, beat: click.beat })
      if (h.beats.length > KEEP) {
        h.beats.splice(0, h.beats.length - KEEP)
        const from = h.beats[0]!.time - h.period
        h.onsets = h.onsets.filter((t) => t >= from)
      }
      publish()
    })
    const offOnset = engine.mic.onOnset(
      (o) => {
        h.onsets.push(o.time)
        publish()
      },
      { maxHz: 1200 },
    )
    const offState = engine.mic.onStateChange((running) => {
      if (!running) setState({ kind: 'off' })
    })
    return () => {
      offSchedule()
      offOnset()
      offState()
    }
  }, [state.kind])

  // Let go of the mic when the meter goes away (the metronome stopped).
  const lease = useRef<(() => void) | null>(null)
  useEffect(
    () => () => {
      lease.current?.()
      lease.current = null
    },
    [],
  )

  async function toggle(on: boolean) {
    if (!on) {
      lease.current?.()
      lease.current = null
      setHeard(null)
      return setState({ kind: 'off' })
    }
    setState({ kind: 'starting' })
    const r = await acquireMic()
    if (!r.ok) return setState({ kind: 'error', text: micErrorText(r.error, r.message) })
    lease.current = r.release
    setState({ kind: 'on' })
  }

  const on = state.kind === 'on'
  // The audio clock, read a few times a second: a beat closes as soon as its window has
  // passed, not when a later click happens to be booked.
  const [now, setNow] = useState(0)
  useEffect(() => {
    if (!on) return
    const tick = () => setNow(getEngine().timing().currentTime)
    tick()
    const t = window.setInterval(tick, 50)
    return () => clearInterval(t)
  }, [on])
  let shown: BeatTiming[] = []
  if (on && heard) {
    const all = readBeats(heard.beats, heard.onsets, latency.seconds, heard.period)
    shown = fromFirstHeard(closedBeats(all, now, latency.seconds)).slice(-SHOWN)
  }
  const split = splitOf(shown)
  const flags = timingFlags(shown)
  const med = medianOffsets(shown)
  const latencyText = latency.measured ? `${latency.ms} ms` : `≈${latency.ms} ms, approximate`

  return (
    <div className={styles.timing}>
      <label htmlFor={id} className={styles.check}>
        <input
          id={id}
          type="checkbox"
          checked={on || state.kind === 'starting'}
          disabled={state.kind === 'starting'}
          onChange={(e) => void toggle(e.target.checked)}
        />
        Timing
        <span className={styles.hint}>bum-ditty against the click, by mic</span>
      </label>
      {state.kind === 'error' && (
        <p className={styles.note} role="alert">
          {state.text}
        </p>
      )}
      {on && (
        <>
          {shown.length === 0 ? (
            <p className={styles.note} role="status">
              Listening. Play bum-ditty: the strike on the click, the brush on the &amp;, the thumb right after.
            </p>
          ) : (
            <>
              <ol className={styles.strip} role="list" aria-label={`Last ${shown.length} beats`}>
                {shown.map((b) => (
                  <BeatCell key={b.time} b={b} />
                ))}
              </ol>
              <p className={styles.legend} aria-hidden="true">
                <span>● bum</span> <span>■ brush</span> <span>▲ thumb</span> <span className={styles.muted}>ticks: beat, &amp;, a</span>
              </p>
              <p className={styles.numbers}>
                {(['bum', 'brush', 'thumb'] as const).map((s, i) => (
                  <span key={s}>
                    {i > 0 && ' · '}
                    {s[0]!.toUpperCase() + s.slice(1)} {med[s] === null ? '—' : msText(med[s])}
                  </span>
                ))}
              </p>
              <p className={styles.numbers}>
                Split {split ? `${split.long}:${split.short1}:${split.short2}` : '— (needs all three strokes and the next bum)'}{' '}
                <span className={styles.muted}>
                  · target {TARGET_SPLIT.long}:{TARGET_SPLIT.short1}:{TARGET_SPLIT.short2}
                </span>
              </p>
              {flags.rushingDitty && flags.brushAt !== null && (
                <p className={styles.flag}>
                  The brush is landing {Math.round(flags.brushAt * 100)}% of the way into the beat, nearer a triplet (33%)
                  than the &amp; (50%): the ditty is rushing.
                </p>
              )}
              {flags.thumbLandsWithBrush && (
                <p className={styles.flag}>
                  On {flags.thumbWithBrush} of {flags.brushBeats} beats no separate thumb followed the brush: the thumb may be
                  landing with it.
                </p>
              )}
            </>
          )}
          <p className={styles.muted}>
            Median of the last {SHOWN} beats; − is early, + late. Latency {latencyText}
            {latency.measured ? '' : ' (calibrate in Settings)'}. Nothing is saved.
          </p>
        </>
      )}
    </div>
  )
}

const X = (p: number) => p * 100

/** One beat: the window from just before its click to just before the next, with each stroke marked. */
function BeatCell({ b }: { b: BeatTiming }) {
  const bum = offsetMs(b, 'bum')
  const parts = (['bum', 'brush', 'thumb'] as const).map((s) => {
    const o = offsetMs(b, s)
    return `${s} ${o === null ? 'not heard' : msWords(o)}`
  })
  return (
    <li className={styles.beat}>
      <svg viewBox="-12.5 0 100 20" className={styles.window} aria-hidden="true" preserveAspectRatio="none">
        <line x1="-12.5" x2="87.5" y1="10" y2="10" className={styles.base} />
        {[TARGET.bum, TARGET.brush, TARGET.thumb].map((t) => (
          <line key={t} x1={X(t)} x2={X(t)} y1="2" y2="18" className={styles.tick} />
        ))}
      </svg>
      {/* Marks in HTML over the SVG, so they stay round when the cell stretches. */}
      <span className={styles.marks} aria-hidden="true">
        {b.bum !== null && <span className={styles.mark} data-stroke="bum" style={{ left: `${(b.bum + 0.125) * 100}%` }} />}
        {b.brush !== null && <span className={styles.mark} data-stroke="brush" style={{ left: `${(b.brush + 0.125) * 100}%` }} />}
        {b.thumb !== null && <span className={styles.mark} data-stroke="thumb" style={{ left: `${(b.thumb + 0.125) * 100}%` }} />}
      </span>
      <span className={styles.ms} aria-hidden="true">
        {bum === null ? '—' : msText(bum).replace(' ms', '')}
      </span>
      <span className="visually-hidden">
        Beat {b.beat + 1}: {parts.join(', ')}.
      </span>
    </li>
  )
}
