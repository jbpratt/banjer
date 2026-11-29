import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { encodeWav } from '../../../audio/index.ts'
import type { Looper, LooperState } from '../../../audio/index.ts'
import { getEngine } from '../../audio.ts'
import { useSettings } from '../../settingsStore.ts'
import { createRecorder } from './recorder.ts'
import type { CapturedTake, RecorderStatus } from './recorder.ts'
import { deleteTake, listSourceTakes, listTakes, loadPcm, saveTake, updateTakeMeta } from './takeStore.ts'
import {
  MAX_TAKE_S,
  NUDGE_MS,
  TAKES_PER_LOOP,
  balanceLevels,
  fromInt16,
  loopTakeProblem,
  measuredLatencyMs,
  nextTakeNumber,
  splitTakes,
  takeFileName,
  takeId,
  takeLabel,
  takeLoopKey,
  takeWindow,
  toInt16,
} from './takes.ts'
import type { LatencyKind, TakeMeta, TakePlay } from './takes.ts'
import { formatTime, signed } from './listen.ts'
import styles from './Listen.module.css'
import { TakeWaves } from './TakeWaves.tsx'

/** Where takes recorded with no recording loaded live. */
export const SCRATCH_KEY = 'scratch'

type Mode = 'loop' | 'free' | 'now'

const MODE_TEXT: Record<Mode, string> = { loop: 'Over the loop', free: 'After a count-in', now: 'Just record' }

interface Props {
  /** The loaded recording's looper and state; null with nothing loaded (scratch takes). */
  looper: Looper | null
  state: LooperState | null
  sourceKey: string
  sourceName: string
  /** Recording is on: the view locks the loop's settings, which the take must match. */
  onRecording: (on: boolean) => void
}

const LATENCY_TEXT: Record<LatencyKind, string> = {
  measured: 'measured',
  estimated: 'estimated from the output latency; measure it for a tighter fit',
  default: 'a guess; measure it for a tighter fit',
  none: 'nothing to line up with',
}

/** Loaded audio for the selected take. */
interface Loaded {
  id: string
  pcm: Float32Array
}

function useRecorder(onAuto: (t: CapturedTake | null) => void) {
  const auto = useRef(onAuto)
  auto.current = onAuto
  const [rec] = useState(() => createRecorder(getEngine(), (t) => auto.current(t)))
  useEffect(() => () => rec.cancel(), [rec])
  const status = useSyncExternalStore<RecorderStatus>(rec.subscribe, rec.status, rec.status)
  return [rec, status] as const
}

/**
 * Record yourself over the loop (or after a bar of count-in, or just from now), hear it back
 * against the source, line it up, export it. Takes are scratch, kept per loop in this browser;
 * with no recording loaded they're kept under SCRATCH_KEY.
 */
export function Takes({ looper, state: st, sourceKey, sourceName, onRecording }: Props) {
  const ids = { title: useId(), balance: useId(), nudge: useId() }
  const settings = useSettings()
  const modes: readonly Mode[] = looper && st ? ['loop', 'free', 'now'] : ['now', 'free']
  const [mode, setMode] = useState<Mode>(modes[0]!)
  const [takes, setTakes] = useState<TakeMeta[]>([])
  const [selected, setSelected] = useState<string | null>(null)
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [play, setPlay] = useState<TakePlay>('both')
  const [playing, setPlaying] = useState<TakePlay | null>(null)
  const [balance, setBalance] = useState(0.5)
  const [confirm, setConfirm] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  /** Takes that couldn't be saved: kept for this visit only. */
  const unsaved = useRef(new Map<string, Int16Array>())
  const [player, setPlayer] = useState<Looper | null>(null)

  const freeKey = takeLoopKey(sourceKey, null)
  const loopKey = st ? takeLoopKey(sourceKey, st.region) : freeKey

  // The take player: a second looper on the same context, released on the way out.
  useEffect(() => {
    const l = getEngine().createLooper()
    setPlayer(l)
    return () => {
      l.dispose()
      looper?.setLevel(1)
    }
  }, [looper])

  const refresh = useCallback(async () => {
    const stored = await listSourceTakes(sourceKey)
    const mem = [...unsaved.current.keys()]
    setTakes((prev) => {
      const extra = prev.filter((t) => mem.includes(t.id) && t.loop.startsWith(`${sourceKey}|`))
      return [...stored.filter((t) => !mem.includes(t.id)), ...extra]
    })
  }, [sourceKey])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const { here, elsewhere } = useMemo(() => splitTakes(takes, loopKey, freeKey), [takes, loopKey, freeKey])
  const selectedMeta = takes.find((t) => t.id === selected) ?? null

  const stopPlayback = useCallback(() => {
    player?.stop()
    looper?.stop()
    looper?.setLevel(1)
    setPlaying(null)
  }, [player, looper])

  // The take's audio as it plays: the stored capture, lined up.
  const win = useMemo(() => {
    if (!selectedMeta || !loaded || loaded.id !== selectedMeta.id) return null
    const t = selectedMeta
    return takeWindow(loaded.pcm, t.pre, t.length, t.nudgeMs, t.sampleRate)
  }, [selectedMeta, loaded])

  useEffect(() => {
    if (!player || !win || !selectedMeta) return
    player.loadSamples(win, selectedMeta.sampleRate)
    setPlaying((p) => (p === 'take' || p === 'both' ? null : p))
  }, [player, win, selectedMeta])

  // Load the selected take's audio; drop it when deselected (memory).
  useEffect(() => {
    if (!selected) {
      setLoaded(null)
      return
    }
    let live = true
    const mem = unsaved.current.get(selected)
    const got = mem ? Promise.resolve(mem) : loadPcm(selected)
    void got.then((pcm) => {
      if (!live) return
      if (pcm) setLoaded({ id: selected, pcm: fromInt16(pcm) })
      else setNote('That take’s audio is gone (the browser may have cleared it).')
    })
    return () => {
      live = false
    }
  }, [selected])

  // Someone stopped the loop (its own button, a new file): stop the take with it.
  useEffect(() => {
    if ((playing === 'source' || playing === 'both') && !st?.playing) {
      player?.stop()
      looper?.setLevel(1)
      setPlaying(null)
    }
  }, [playing, st?.playing, player, looper])

  const keep = useCallback(
    async (t: CapturedTake | null) => {
      onRecording(false)
      if (!t) {
        setNote('Nothing was recorded.')
        return
      }
      const loop = takeLoopKey(sourceKey, t.kind === 'loop' ? t.region : null)
      const existing = await listTakes([loop])
      const taken = [...existing, ...takes.filter((x) => x.loop === loop)].map((x) => x.n)
      const n = nextTakeNumber(taken)
      const meta: TakeMeta = {
        id: takeId(loop, n),
        loop,
        n,
        sampleRate: t.sampleRate,
        pre: t.pre,
        length: t.length,
        kind: t.kind,
        region: t.region,
        speed: t.speed,
        semitones: t.semitones,
        cents: t.cents,
        passes: t.passes,
        latencyMs: Math.round(t.latency.seconds * 1000),
        latencyKind: t.latency.kind,
        nudgeMs: 0,
      }
      const pcm = toInt16(t.pcm)
      const ok = await saveTake(meta, pcm)
      if (!ok) {
        unsaved.current.set(meta.id, pcm)
        setTakes((prev) => [...prev, meta])
        setNote('Couldn’t save the take in this browser. It lasts until you leave: export it to keep it.')
      } else {
        setNote(null)
        await refresh()
      }
      setSelected(meta.id)
      setPlay(t.kind === 'loop' ? 'both' : 'take')
    },
    [sourceKey, takes, refresh, onRecording],
  )

  const [rec, status] = useRecorder((t) => void keep(t))
  const busy = status.phase !== 'idle'

  useEffect(() => {
    if (status.phase === 'idle') return
    onRecording(true)
  }, [status.phase, onRecording])

  const tooLong = mode === 'loop' && st ? loopTakeProblem(st.region, st.speed) : null
  const full = takes.filter((t) => t.loop === (mode === 'loop' ? loopKey : freeKey)).length >= TAKES_PER_LOOP

  const record = () => {
    stopPlayback()
    setNote(null)
    setConfirm(null)
    const measured = measuredLatencyMs(settings)
    if (mode === 'loop') {
      if (looper) void rec.recordLoop(looper, measured)
    } else if (mode === 'now') void rec.recordNow()
    else {
      const m = settings.metronome
      void rec.recordFree({ bpm: m.bpm, beatsPerBar: m.beatsPerBar, subdivision: m.subdivision, accent: m.accent }, measured)
    }
  }

  const stopRecording = () => {
    void keep(rec.stop())
  }

  const startPlayback = async (how: TakePlay) => {
    const t = selectedMeta
    if (!t || !player || !win) return
    stopPlayback()
    void getEngine().unlock().catch(() => {})
    if (how !== 'take' && !looper) return
    if (how !== 'take' && looper && t.region) {
      looper.setRegion(t.region.start, t.region.end)
      looper.setSpeed(t.speed)
      looper.setSemitones(t.semitones)
      looper.setCents(t.cents)
      if (looper.state().rendering) {
        await new Promise<void>((resolve) => {
          const off = looper.subscribe(() => {
            if (!looper.state().rendering) {
              off()
              resolve()
            }
          })
        })
      }
    }
    const lv = how === 'both' ? balanceLevels(balance) : { source: 1, take: 1 }
    looper?.setLevel(lv.source)
    player.setLevel(lv.take)
    // Same task: both book their start on the same audio-clock instant.
    if (how !== 'source') player.play()
    if (how !== 'take') looper?.play()
    setPlaying(how)
  }

  useEffect(() => {
    if (playing !== 'both') return
    const lv = balanceLevels(balance)
    looper?.setLevel(lv.source)
    player?.setLevel(lv.take)
  }, [balance, playing, looper, player])

  const position = useCallback(() => {
    if (!selectedMeta) return null
    if (playing === 'take' || playing === 'both') return player?.position() ?? null
    if (playing === 'source' && selectedMeta.region && looper) {
      const p = looper.position()
      return p === null ? null : (p - selectedMeta.region.start) / selectedMeta.speed
    }
    return null
  }, [playing, player, looper, selectedMeta])

  const setNudge = (ms: number) => {
    if (!selectedMeta) return
    const next = { ...selectedMeta, nudgeMs: Math.max(NUDGE_MS.min, Math.min(NUDGE_MS.max, ms)) }
    setTakes((prev) => prev.map((t) => (t.id === next.id ? next : t)))
    if (!unsaved.current.has(next.id)) void updateTakeMeta(next)
  }

  const exportWav = () => {
    if (!selectedMeta || !win) return
    const blob = new Blob([encodeWav([win], selectedMeta.sampleRate)], { type: 'audio/wav' })
    const href = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = href
    a.download = takeFileName(sourceName, selectedMeta.n)
    document.body.append(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(href), 10_000)
  }

  const remove = async (t: TakeMeta) => {
    if (selected === t.id) {
      stopPlayback()
      setSelected(null)
    }
    setConfirm(null)
    unsaved.current.delete(t.id)
    await deleteTake(t.id)
    setTakes((prev) => prev.filter((x) => x.id !== t.id))
  }

  const statusText =
    status.phase === 'starting'
      ? 'Starting the mic…'
      : status.phase === 'count-in'
        ? `Count-in: ${status.beat ?? ''}`
        : status.phase === 'recording'
          ? `Recording ${formatTime(status.seconds)}`
          : ''

  const sourceSamples = looper?.samples() ?? null
  const waveSource =
    looper && selectedMeta?.region && sourceSamples
      ? { samples: sourceSamples, sampleRate: looper.sampleRate(), region: selectedMeta.region, passes: selectedMeta.passes }
      : null

  return (
    <section className={styles.takes} aria-labelledby={ids.title}>
      <h2 id={ids.title} className={styles.subtitle}>
        Record yourself
      </h2>
      <div className={styles.matchRow}>
        <div role="radiogroup" aria-label="Record" className={styles.segmented}>
          {modes.map((v) => (
            <button
              key={v}
              type="button"
              role="radio"
              aria-checked={mode === v}
              className={styles.chip}
              disabled={busy}
              onClick={() => setMode(v)}
            >
              {MODE_TEXT[v]}
            </button>
          ))}
        </div>
        {busy ? (
          <button type="button" className={styles.record} data-on onClick={stopRecording}>
            <span className={styles.recDot} aria-hidden="true" />
            Stop recording
          </button>
        ) : (
          <button type="button" className={styles.record} disabled={full || tooLong !== null} onClick={record}>
            <span className={styles.recDot} aria-hidden="true" />
            Record
          </button>
        )}
        <span className={styles.muted} role="status">
          {statusText}
        </span>
      </div>
      <p className={styles.muted}>
        {mode === 'loop'
          ? 'The loop restarts from A and you play along; the take keeps whole passes.'
          : mode === 'free'
            ? `One bar of clicks at ${settings.metronome.bpm} bpm, then play.`
            : `Recording starts as soon as the mic is on, up to ${MAX_TAKE_S} s.`}{' '}
        {full && `${TAKES_PER_LOOP} takes is the most per loop: delete one to record another.`}
        {tooLong}
      </p>
      {status.error && (
        <p className={styles.error} role="alert">
          <span aria-hidden="true">⚠ </span>
          {status.error}
        </p>
      )}
      {note && <p className={styles.muted}>{note}</p>}

      {here.length > 0 && (
        <ul className={styles.loopList} role="list" aria-label="Takes">
          {here.map((t) => (
            <li key={t.id} className={styles.loopItem}>
              <button
                type="button"
                className={styles.chip}
                aria-pressed={selected === t.id}
                onClick={() => {
                  if (selected !== t.id) stopPlayback()
                  setSelected(selected === t.id ? null : t.id)
                  setPlay(t.kind === 'loop' ? play : 'take')
                }}
              >
                {takeLabel(t)}
              </button>
              <button type="button" className={styles.remove} aria-label={`Delete take ${t.n}`} onClick={() => setConfirm(t.id)}>
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      {elsewhere.length > 0 && (
        <>
          <p className={styles.muted}>Takes on other loops of this recording: pick one to go to its loop.</p>
          <ul className={styles.loopList} role="list" aria-label="Takes on other loops">
            {elsewhere.map((t) => (
              <li key={t.id} className={styles.loopItem}>
                <button
                  type="button"
                  className={styles.chip}
                  disabled={busy || !t.region}
                  onClick={() => {
                    if (!t.region || !looper) return
                    stopPlayback()
                    looper.setRegion(t.region.start, t.region.end)
                    setSelected(t.id)
                  }}
                >
                  {t.region ? `${formatTime(t.region.start)}–${formatTime(t.region.end)} · ` : ''}
                  {takeLabel(t)}
                </button>
                <button type="button" className={styles.remove} aria-label={`Delete take ${t.n} on another loop`} onClick={() => setConfirm(t.id)}>
                  ×
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      {confirm && (
        <p className={styles.confirm} role="alert">
          Delete {takeLabel(takes.find((t) => t.id === confirm) ?? { n: 0, kind: 'free', passes: 1, speed: 1, length: 0, sampleRate: 1 })}? It
          can’t be undone.
          <button type="button" className={styles.button} onClick={() => void remove(takes.find((t) => t.id === confirm)!)}>
            Delete
          </button>
          <button type="button" className={styles.button} onClick={() => setConfirm(null)}>
            Keep
          </button>
        </p>
      )}

      {selectedMeta && win && (
        <div className={styles.takePanel}>
          <TakeWaves
            take={win}
            sampleRate={selectedMeta.sampleRate}
            source={waveSource}
            position={position}
            playing={playing !== null}
          />
          <div className={styles.matchRow}>
            {looper && (
            <div role="radiogroup" aria-label="Play back" className={styles.segmented}>
              {(['take', 'source', 'both'] as const).map((v) => (
                <button
                  key={v}
                  type="button"
                  role="radio"
                  aria-checked={play === v}
                  className={styles.chip}
                  disabled={v !== 'take' && selectedMeta.kind === 'free'}
                  onClick={() => {
                    setPlay(v)
                    if (playing) void startPlayback(v)
                  }}
                >
                  {v === 'take' ? 'Take' : v === 'source' ? 'Recording' : 'Both'}
                </button>
              ))}
            </div>
            )}
            <button
              type="button"
              className={styles.play}
              data-playing={playing !== null || undefined}
              onClick={() => (playing ? stopPlayback() : void startPlayback(play))}
            >
              <span className={styles.icon} aria-hidden="true" />
              {playing ? 'Stop' : 'Play back'}
            </button>
          </div>
          {play === 'both' && selectedMeta.kind === 'loop' && (
            <div className={styles.balance}>
              <label htmlFor={ids.balance}>Balance</label>
              <span className={styles.muted} aria-hidden="true">
                Recording
              </span>
              <input
                id={ids.balance}
                className={styles.slider}
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={balance}
                aria-valuetext={balance === 0.5 ? 'Even' : balance < 0.5 ? 'More recording' : 'More take'}
                onChange={(e) => setBalance(Number(e.target.value))}
              />
              <span className={styles.muted} aria-hidden="true">
                Take
              </span>
            </div>
          )}
          {selectedMeta.latencyKind !== 'none' && (
          <>
          <div className={styles.balance}>
            <label htmlFor={ids.nudge}>Line up</label>
            <input
              id={ids.nudge}
              className={styles.slider}
              type="range"
              min={NUDGE_MS.min}
              max={NUDGE_MS.max}
              step={NUDGE_MS.step}
              value={selectedMeta.nudgeMs}
              aria-valuetext={`${selectedMeta.nudgeMs} milliseconds`}
              onChange={(e) => setNudge(Number(e.target.value))}
            />
            <output htmlFor={ids.nudge} className={styles.value}>
              {signed(selectedMeta.nudgeMs)} ms
            </output>
          </div>
          <p className={styles.muted}>
            Lined up for {selectedMeta.latencyMs} ms of round-trip latency ({LATENCY_TEXT[selectedMeta.latencyKind]}). If the take
            sounds late, slide Line up right.
          </p>
          </>
          )}
          <div className={styles.linkRow}>
            <button type="button" className={styles.button} onClick={exportWav}>
              Export WAV
            </button>
          </div>
        </div>
      )}
      <p className={styles.muted}>
        {looper ? 'Takes stay in this browser with this loop' : 'Takes stay in this browser'}, and the browser may clear them (Safari does after a few weeks). Export a take
        to keep it.
      </p>
    </section>
  )
}
