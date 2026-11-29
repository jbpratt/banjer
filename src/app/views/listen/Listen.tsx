import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import type { DragEvent, FormEvent } from 'react'
import type { Looper, LooperState, LoopRegion } from '../../../audio/index.ts'
import { getEngine } from '../../audio.ts'
import type { Route } from '../../routes.ts'
import { readStorage, writeStorage } from '../../storage.ts'
import {
  CENTS,
  REGION,
  SEMITONES,
  SPEED,
  SPEED_PRESETS,
  audioUrl,
  formatListenQuery,
  linkUpdate,
  parseLoopStore,
  signed,
  sourceKey,
  suggestLoopName,
  urlName,
  withLoop,
  withoutLoop,
} from './listen.ts'
import type { ListenLink, LoopStore, SeenLink, Source } from './listen.ts'
import styles from './Listen.module.css'
import { Matcher } from './Matcher.tsx'
import { SCRATCH_KEY, Takes } from './Takes.tsx'
import { Waveform } from './Waveform.tsx'

const LOOPS_KEY = 'banjer:loops'

const EMPTY: LooperState = {
  status: 'empty',
  error: null,
  rendering: false,
  playing: false,
  duration: 0,
  region: { start: 0, end: 0 },
  speed: 1,
  semitones: 0,
  cents: 0,
}

const noSubscribe = () => () => {}

/** One looper per visit to the view, released on the way out. */
function useLooper(): [Looper | null, LooperState] {
  const [looper, setLooper] = useState<Looper | null>(null)
  useEffect(() => {
    const l = getEngine().createLooper()
    setLooper(l)
    return () => l.dispose()
  }, [])
  const state = useSyncExternalStore(
    looper ? looper.subscribe : noSubscribe,
    looper ? looper.state : () => EMPTY,
    () => EMPTY,
  )
  return [looper, state]
}

const percent = (s: number) => `${Math.round(s * 100)}%`

/** Why a fetch failed, in words a learner can act on. */
function fetchError(e: unknown, status?: number): string {
  if (status !== undefined) return `That URL answered ${status}. Check the link, or download the file and open it here.`
  if (e instanceof TypeError)
    return "Couldn't fetch that URL. The site may not let other pages load its audio (CORS). Download the file and open it here instead."
  return String(e)
}

const DECODE_ERROR = "Couldn't decode that audio. Try an MP3, WAV, OGG or M4A file."

interface Props {
  route: Extract<Route, { view: 'listen' }>
  /** The app's navigation count: a link is applied once per navigation. */
  nav: number
}

export function Listen({ route, nav }: Props) {
  const [looper, st] = useLooper()
  const [source, setSource] = useState<Source | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [url, setUrl] = useState('')
  const [dragOver, setDragOver] = useState(false)
  const [store, setStore] = useState<LoopStore>(() => parseLoopStore(readStorage(LOOPS_KEY)))
  const [loopName, setLoopName] = useState('')
  const [copied, setCopied] = useState<string | null>(null)
  /** A take is recording: the loop's settings are locked so the take matches what plays. */
  const [recording, setRecording] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  /** Bumped per load, so a slow fetch can't land over a newer source. */
  const loadGen = useRef(0)
  /** The route query this view last applied, per looper: not applied again. */
  const seen = useRef<SeenLink<Looper>>({ looper: null, nav: null })

  const ids = { url: useId(), file: useId(), speed: useId(), semi: useId(), cents: useId(), name: useId(), link: useId() }

  const ready = st.status === 'ready'
  const key = source ? sourceKey(source) : null
  const loops = key ? (store[key] ?? []) : []

  const loadBuffer = useCallback(
    async (l: Looper, data: ArrayBuffer, src: Source, gen: number, then?: ListenLink) => {
      try {
        await l.load(data)
      } catch {
        if (gen === loadGen.current) {
          setSource(null)
          setError(DECODE_ERROR)
        }
        return
      }
      if (gen !== loadGen.current) return
      setSource(src)
      if (then?.a !== undefined || then?.b !== undefined) l.setRegion(then.a ?? 0, then.b ?? Infinity)
    },
    [],
  )

  const loadUrl = useCallback(
    async (l: Looper, href: string, then?: ListenLink) => {
      const gen = ++loadGen.current
      setError(null)
      setBusy('Fetching…')
      let data: ArrayBuffer
      try {
        const res = await fetch(href)
        if (!res.ok) throw Object.assign(new Error(), { status: res.status })
        data = await res.arrayBuffer()
      } catch (e) {
        if (gen === loadGen.current) {
          setBusy(null)
          const status = (e as { status?: number }).status
          setError(fetchError(e, status))
        }
        return
      }
      if (gen !== loadGen.current) return
      setBusy(null)
      await loadBuffer(l, data, { kind: 'url', url: href, name: urlName(href) }, gen, then)
    },
    [loadBuffer],
  )

  const loadFile = async (file: File) => {
    if (!looper) return
    const gen = ++loadGen.current
    setError(null)
    const data = await file.arrayBuffer()
    if (gen !== loadGen.current) return
    await loadBuffer(looper, data, { kind: 'file', name: file.name, size: file.size }, gen)
  }

  // A link: apply its settings once per navigation, loading its source if it isn't the one
  // playing. The address sync below rewrites the hash quietly (no navigation), so it can't
  // re-arm an old link, and following the same link again still applies it.
  const sourceRef = useRef(source)
  sourceRef.current = source
  useEffect(() => {
    if (!looper) return
    const next = linkUpdate(seen.current, looper, nav, route.query)
    if (!next) return
    seen.current = next.seen
    const link = next.link
    if (!link) return
    if (link.speed !== undefined) looper.setSpeed(link.speed)
    if (link.semi !== undefined) looper.setSemitones(link.semi)
    if (link.cents !== undefined) looper.setCents(link.cents)
    setUrl(link.src)
    const src = sourceRef.current
    if (src?.kind === 'url' && src.url === link.src && looper.state().status === 'ready') {
      if (link.a !== undefined || link.b !== undefined) looper.setRegion(link.a ?? 0, link.b ?? Infinity)
    } else void loadUrl(looper, link.src, link)
  }, [looper, nav, route.query, loadUrl])

  // Keep the address a link to what's playing (URL sources), quietly: no hashchange, no history.
  useEffect(() => {
    if (!looper || !ready || !source) return
    const t = window.setTimeout(() => {
      const query =
        source.kind === 'url'
          ? formatListenQuery({
              src: source.url,
              a: st.region.start,
              b: st.region.end,
              speed: st.speed,
              semi: st.semitones,
              cents: st.cents,
            })
          : null
      const hash = query ? `#/listen?${query}` : '#/listen'
      if (window.location.hash !== hash) window.history.replaceState(window.history.state, '', hash)
    }, 300)
    return () => clearTimeout(t)
  }, [looper, ready, source, st.region.start, st.region.end, st.speed, st.semitones, st.cents])

  const saveStore = (next: LoopStore) => {
    setStore(next)
    writeStorage(LOOPS_KEY, JSON.stringify(next))
  }

  const onUrl = (e: FormEvent) => {
    e.preventDefault()
    const href = audioUrl(url)
    if (!href) return setError('That isn’t an http(s) link to an audio file.')
    if (looper) void loadUrl(looper, href)
  }

  const onDrop = (e: DragEvent) => {
    e.preventDefault()
    setDragOver(false)
    const file = e.dataTransfer.files[0]
    if (file) void loadFile(file)
    else {
      const text = e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text/plain')
      const href = audioUrl(text.split('\n')[0] ?? '')
      if (href && looper) {
        setUrl(href)
        void loadUrl(looper, href)
      }
    }
  }

  const setRegion = (r: LoopRegion) => looper?.setRegion(r.start, r.end)
  const position = useCallback(() => looper?.position() ?? null, [looper])
  const samples = ready ? looper?.samples() : null

  const copyLink = async () => {
    const href = window.location.href
    try {
      await navigator.clipboard.writeText(href)
      setCopied('Link copied.')
    } catch {
      setCopied('Copy the link from the address bar.')
    }
  }

  const loading = busy ?? (st.status === 'loading' ? 'Decoding…' : null)
  const rendering = st.rendering ? (st.playing ? 'Rendering… the last setting plays meanwhile.' : 'Rendering…') : null

  return (
    <section className={styles.page} aria-labelledby="listen-title">
      <header className={styles.head}>
        <h1 id="listen-title">Listen</h1>
        <p className={styles.muted}>Slow a recording down and loop a part, to learn it by ear, or just record yourself.</p>
      </header>

      <div
        className={styles.source}
        // Loading a new recording mid-take would drop the take.
        inert={recording}
        data-over={dragOver || undefined}
        onDragOver={(e) => {
          e.preventDefault()
          setDragOver(true)
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={onDrop}
      >
        <div className={styles.sourceRow}>
          <input
            ref={fileRef}
            id={ids.file}
            className="visually-hidden"
            type="file"
            accept="audio/*,.mp3,.wav,.ogg,.m4a,.flac"
            onChange={(e) => {
              const f = e.target.files?.[0]
              if (f) void loadFile(f)
              e.target.value = ''
            }}
          />
          <button type="button" className={styles.button} onClick={() => fileRef.current?.click()}>
            Open a file…
          </button>
          <span className={styles.muted}>or drop one here, or</span>
        </div>
        <form className={styles.urlForm} onSubmit={onUrl}>
          <label htmlFor={ids.url}>Audio URL</label>
          <div className={styles.urlRow}>
            <input
              id={ids.url}
              className={styles.input}
              type="url"
              inputMode="url"
              placeholder="https://…/tune.mp3"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
            />
            <button type="submit" className={styles.button} disabled={!looper || busy !== null}>
              Load
            </button>
          </div>
        </form>
        <p className={styles.status} role="status">
          {loading}
        </p>
        {error && (
          <p className={styles.error} role="alert">
            <span aria-hidden="true">⚠ </span>
            {error}
          </p>
        )}
      </div>

      {ready && samples && source && (
        <>
          <h2 className={styles.title}>{source.name}</h2>
          {st.duration > REGION.max && (
            <p className={styles.muted}>Loops are up to {REGION.max} s long. Drag A and B to pick the part.</p>
          )}
          <div className={styles.lockable} inert={recording} data-locked={recording || undefined}>
          <Waveform
            samples={samples}
            sampleRate={looper!.sampleRate()}
            region={st.region}
            onRegion={setRegion}
            position={position}
            playing={st.playing}
          />

          <div className={styles.transport}>
            <button
              type="button"
              className={styles.play}
              data-playing={st.playing || undefined}
              onClick={() => {
                if (st.playing) looper!.stop()
                else {
                  void getEngine().unlock().catch(() => {})
                  looper!.play()
                }
              }}
            >
              <span className={styles.icon} aria-hidden="true" />
              {st.playing ? 'Stop loop' : 'Play loop'}
            </button>
            <span className={styles.muted} role="status">
              {rendering}
            </span>
          </div>

          <div className={styles.controls}>
            <fieldset className={styles.group}>
              <legend>
                Speed <output className={styles.value}>{percent(st.speed)}</output>
              </legend>
              <div className={styles.presets}>
                {SPEED_PRESETS.map((s) => (
                  <button
                    key={s}
                    type="button"
                    className={styles.chip}
                    aria-pressed={Math.abs(st.speed - s) < 0.005}
                    onClick={() => looper!.setSpeed(s)}
                  >
                    {percent(s)}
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
                value={st.speed}
                aria-valuetext={percent(st.speed)}
                onChange={(e) => looper!.setSpeed(Number(e.target.value))}
              />
            </fieldset>

            <Stepper
              id={ids.semi}
              label="Transpose"
              unit="semitones"
              short=""
              min={SEMITONES.min}
              max={SEMITONES.max}
              step={1}
              value={st.semitones}
              onChange={(v) => looper!.setSemitones(v)}
            />
            <Stepper
              id={ids.cents}
              label="Fine pitch"
              unit="cents"
              short="¢"
              min={CENTS.min}
              max={CENTS.max}
              step={1}
              value={st.cents}
              onChange={(v) => looper!.setCents(v)}
            />
          </div>
          </div>
          {recording && <p className={styles.muted}>The loop’s settings are locked while you record.</p>}

          <Matcher looper={looper!} state={st} sourceKey={key!} />

          <section className={styles.loops} aria-labelledby={`${ids.name}-h`}>
            <h2 id={`${ids.name}-h`} className={styles.subtitle}>
              Loops
            </h2>
            {loops.length > 0 && (
              <ul className={styles.loopList} role="list">
                {loops.map((l) => (
                  <li key={l.name} className={styles.loopItem}>
                    <button
                      type="button"
                      className={styles.chip}
                      aria-pressed={Math.abs(l.start - st.region.start) < 0.01 && Math.abs(l.end - st.region.end) < 0.01}
                      onClick={() => looper!.setRegion(l.start, l.end)}
                    >
                      {l.name}
                    </button>
                    <button
                      type="button"
                      className={styles.remove}
                      aria-label={`Forget ${l.name}`}
                      onClick={() => saveStore(withoutLoop(store, key!, l.name))}
                    >
                      ×
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <form
              className={styles.urlRow}
              onSubmit={(e) => {
                e.preventDefault()
                const name = loopName.trim() || suggestLoopName(loops)
                saveStore(withLoop(store, key!, { name, start: st.region.start, end: st.region.end }))
                setLoopName('')
              }}
            >
              <label htmlFor={ids.name} className="visually-hidden">
                Loop name
              </label>
              <input
                id={ids.name}
                className={styles.input}
                maxLength={40}
                placeholder={suggestLoopName(loops)}
                value={loopName}
                onChange={(e) => setLoopName(e.target.value)}
              />
              <button type="submit" className={styles.button}>
                Save A–B
              </button>
            </form>
            <p className={styles.muted}>Kept in this browser for this recording only.</p>
          </section>

          <Takes looper={looper!} state={st} sourceKey={key!} sourceName={source.name} onRecording={setRecording} />

          <div className={styles.linkRow}>
            {source.kind === 'url' ? (
              <>
                <button type="button" className={styles.button} onClick={() => void copyLink()}>
                  Copy link to this loop
                </button>
                <span role="status" className={styles.muted}>
                  {copied}
                </span>
              </>
            ) : (
              <p className={styles.muted}>Local files can’t be linked. Load from a URL to share a loop.</p>
            )}
          </div>
        </>
      )}
      {!(ready && samples && source) && (
        <Takes key={SCRATCH_KEY} looper={null} state={null} sourceKey={SCRATCH_KEY} sourceName="Banjer" onRecording={setRecording} />
      )}
    </section>
  )
}

interface StepperProps {
  id: string
  label: string
  /** Spoken unit: "semitones". */
  unit: string
  /** Shown unit: "¢", or "" for a bare number. */
  short: string
  min: number
  max: number
  step: number
  value: number
  onChange: (v: number) => void
}

/** − slider + with the value shown and a reset, like the metronome's tempo row. */
function Stepper({ id, label, unit, short, min, max, step, value, onChange }: StepperProps) {
  const text = `${signed(value)}${short}`
  const spoken = `${value} ${unit}`
  return (
    <div className={styles.group}>
      <div className={styles.groupHead}>
        <label htmlFor={id}>{label}</label> <output htmlFor={id} className={styles.value}>{text}</output>
        {value !== 0 && (
          <button type="button" className={styles.reset} aria-label={`Reset ${label.toLowerCase()}`} onClick={() => onChange(0)}>
            Reset
          </button>
        )}
      </div>
      <div className={styles.stepRow}>
        <button
          type="button"
          className={styles.step}
          aria-label={`${label} down`}
          disabled={value <= min}
          onClick={() => onChange(value - step)}
        >
          −
        </button>
        <input
          id={id}
          className={styles.slider}
          type="range"
          min={min}
          max={max}
          step={step}
          value={value}
          aria-valuetext={spoken}
          onChange={(e) => onChange(Number(e.target.value))}
        />
        <button
          type="button"
          className={styles.step}
          aria-label={`${label} up`}
          disabled={value >= max}
          onClick={() => onChange(value + step)}
        >
          +
        </button>
      </div>
    </div>
  )
}
