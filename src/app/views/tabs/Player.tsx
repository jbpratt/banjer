import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { RefObject } from 'react'
import { createPortal } from 'react-dom'
import type { TabPlayer, TabPlayerState } from '../../../audio/index.ts'
import type { TabEvent } from '../../../domain/types.ts'
import {
  DEFAULT_TAB_BPM,
  applyEdits,
  buildTimeline,
  inferKey,
  locate,
  playOrderText,
  simplifyNote,
  soundingMidi,
  soundingAt,
  transposeInfo,
} from '../../../theory/index.ts'
import type { TabEdits, TabTimeline, TickRange } from '../../../theory/index.ts'
import { Fretboard } from '../../../ui/instrument/index.ts'
import type { TabCursor } from '../../../ui/instrument/types.ts'
import { TabStaff } from '../../../ui/instrument/TabStaff.tsx'
import { getEngine, holdWakeLock, setTabClock } from '../../audio.ts'
import { updateSettings, useSettings } from '../../settingsStore.ts'
import { Details } from './Details.tsx'
import { MoreSheet } from './MoreSheet.tsx'
import { Original } from './Original.tsx'
import {
  applyQuery,
  boardFrets,
  boardMarkers,
  brushOf,
  checkWarning,
  clampSpeed,
  clickRevoked,
  cursorAfterStop,
  cursorAt,
  editForms,
  exploreHref,
  keyText,
  loopMeasures,
  loopWords,
  measureIndex,
  openWarnings,
  loopLabel,
  loopRange as resolveLoop,
  playedOfTick,
  positionText,
  positionWords,
  seekTick,
  setupLine,
  speedBpm,
  staffFlags,
  startCursor,
  stepSpeed,
} from './player.ts'
import type { BoardNote, Labels, PanelWarning } from './player.ts'
import styles from './Player.module.css'
import type { PlayerProps, TabPrefs, TabQuery } from './tabTypes.ts'
import { Transport } from './Transport.tsx'
import { Warnings } from './Warnings.tsx'
import type { DetailsField } from './Warnings.tsx'

/** Prefs are saved this long after the last change (a slider drag is many changes). */
const SAVE_MS = 300

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e))

/** Wide enough for the board and staff beside a side panel of controls (60rem at the root font size). */
const WIDE_REM = 60

/** Whether `el` is at least WIDE_REM wide, tracked as it resizes. */
function useWide(ref: RefObject<HTMLElement | null>): boolean {
  const [wide, setWide] = useState(false)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const check = () => {
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16
      setWide(el.getBoundingClientRect().width >= WIDE_REM * rem)
    }
    check()
    const ro = new ResizeObserver(check)
    ro.observe(el)
    return () => ro.disconnect()
  }, [ref])
  return wide
}

/** One TabPlayer for the screen: created on mount, disposed on leaving. Null (with why) if it can't be made. */
function useTabPlayer(): { player: TabPlayer | null; error: string | null } {
  const [made, setMade] = useState<{ player: TabPlayer | null; error: string | null }>({ player: null, error: null })
  useEffect(() => {
    let p: TabPlayer | null = null
    try {
      p = getEngine().createTabPlayer()
      setMade({ player: p, error: null })
    } catch (e) {
      setMade({ player: null, error: errorText(e) })
    }
    return () => {
      p?.dispose()
    }
  }, [])
  return made
}

const noSubscribe = () => () => {}
const nullState = () => null

function usePlayerState(player: TabPlayer | null): TabPlayerState | null {
  return useSyncExternalStore(
    player ? (fn) => player.subscribe(fn) : noSubscribe,
    player ? () => player.state() : nullState,
    nullState,
  )
}

/** The cursor at the start of play: the loop's start when one is on, else the top. */
function startOf(tl: TabTimeline | null, loop: TickRange | null): TabCursor {
  const from = loop?.start ?? 0
  const i = tl ? playedOfTick(tl, from) : null
  return tl && i !== null ? cursorAt(tl, i, null) : { measure: 0, event: 0 }
}

/** Whether a key event's target is a field that uses keys itself. */
function inField(t: EventTarget | null): boolean {
  return t instanceof HTMLElement && (t.isContentEditable || t.closest('input, textarea, select') !== null)
}

/** Space plays only from the page itself or the staff; on a button it presses that button. */
function spaceTarget(t: EventTarget | null): boolean {
  if (!(t instanceof HTMLElement)) return true
  return t === document.body || t.tagName === 'MAIN' || t.closest('[aria-roledescription="tab staff"]') !== null
}

const notesOf = (e: TabEvent | undefined): BoardNote[] => e?.notes.map((n) => ({ string: n.string, fret: n.fret, ...(n.muted ? { muted: true } : {}) })) ?? []

/** The tab player: board, transport, warnings, details, and the staff. */
export function Player({ meta, record, query, onPrefs, onEdits, loadPdf }: PlayerProps) {
  const settings = useSettings()
  const articleRef = useRef<HTMLElement>(null)
  const deckRef = useRef<HTMLDivElement>(null)
  /** What the sticky board covers at the top of the viewport (0 when it isn't sticky). */
  const coveredTop = useCallback(() => {
    const bar = expandedBarRef.current
    if (bar) return bar.getBoundingClientRect().bottom
    const d = deckRef.current
    if (!d || getComputedStyle(d).position !== 'sticky') return 0
    return d.getBoundingClientRect().bottom
  }, [])
  const wide = useWide(articleRef)
  const labels: Labels = settings.labels
  const parsed = record.parsed
  const edits = record.edits
  const tab = useMemo(() => applyEdits(parsed, edits), [parsed, edits])
  const built = useMemo((): { tl: TabTimeline | null; error: string | null } => {
    try {
      return { tl: buildTimeline(tab), error: null }
    } catch (e) {
      return { tl: null, error: errorText(e) }
    }
  }, [tab])
  const tl = built.tl
  const inferred = useMemo(() => inferKey(tab), [tab])
  const key = useMemo(() => ({ tonic: inferred.tonic, mode: inferred.mode }), [inferred])

  // ── Prefs: the saved ones, with a link's query applied once per navigation ──
  const [prefs, setPrefs] = useState<TabPrefs>(() => applyQuery(meta.prefs, query))
  const prefsRef = useRef(prefs)
  prefsRef.current = prefs
  const [cursor, setCursor] = useState<TabCursor>(() => startCursor(tab.measures, query?.at))
  const appliedQuery = useRef<TabQuery | null>(query)
  const saveTimer = useRef<number | undefined>(undefined)
  const pendingSave = useRef<TabPrefs | null>(null)
  const onPrefsRef = useRef(onPrefs)
  onPrefsRef.current = onPrefs
  const metaId = useRef(meta.id)
  metaId.current = meta.id

  const save = useCallback((next: TabPrefs) => {
    pendingSave.current = next
    window.clearTimeout(saveTimer.current)
    saveTimer.current = window.setTimeout(() => {
      pendingSave.current = null
      onPrefsRef.current(metaId.current, next)
    }, SAVE_MS)
  }, [])
  // Flush on leaving, so the last change isn't lost.
  useEffect(
    () => () => {
      window.clearTimeout(saveTimer.current)
      if (pendingSave.current) onPrefsRef.current(metaId.current, pendingSave.current)
    },
    [],
  )
  // Arriving by a link with a query: save what it set, at once, so the address keeps it.
  useEffect(() => {
    if (query) onPrefsRef.current(metaId.current, applyQuery(meta.prefs, query))
    // Once, on arrival; later queries are handled below.
  }, [])
  // A new link to this same tab while it's open.
  useEffect(() => {
    if (!query || query === appliedQuery.current) return
    appliedQuery.current = query
    setPrefs((p) => {
      const next = applyQuery(p, query)
      save(next)
      return next
    })
    if (query.at !== undefined) setCursor(startCursor(tab.measures, query.at))
  }, [query, save, tab.measures])

  const updatePrefs = useCallback(
    (patch: Partial<TabPrefs>) =>
      setPrefs((p) => {
        const next = { ...p, ...patch }
        if (patch.speed !== undefined) next.speed = clampSpeed(patch.speed)
        save(next)
        return next
      }),
    [save],
  )

  // ── The player ──
  const made = useTabPlayer()
  const player = tl ? made.player : null
  const st = usePlayerState(made.player)
  const playing = st !== null && st.phase !== 'stopped'

  // Tell the dock while this tab holds the click (count-in, or the click on), so it shows our tempo.
  const holdsClick = st !== null && (st.phase === 'count-in' || (st.phase === 'playing' && st.click.on))
  const clockBpm = holdsClick ? st.tempo : null
  useEffect(() => setTabClock(clockBpm), [clockBpm])
  useEffect(() => () => setTabClock(null), [])
  const unavailable = built.error
    ? 'this tab couldn’t be laid out for playback.'
    : made.error
      ? 'the sound engine couldn’t start a tab player.'
      : null

  const fullBpm = tl?.tempo ?? tab.tempo ?? DEFAULT_TAB_BPM
  const bpm = speedBpm(fullBpm, prefs.speed)
  const transpose = useMemo(() => transposeInfo(tab.setup, prefs.semi, key), [tab.setup, prefs.semi, key])
  const soundKey = useMemo(() => ({ tonic: transpose.key, mode: key.mode }), [transpose.key, key.mode])

  const loopIdx = useMemo(() => {
    const l = prefs.loop
    if (!l || !('from' in l)) return null
    const from = measureIndex(tab.measures, l.from)
    const to = measureIndex(tab.measures, l.to)
    return from === null || to === null ? null : { from, to }
  }, [prefs.loop, tab.measures])

  const loopRange = useMemo((): TickRange | null => (tl && prefs.loopOn ? resolveLoop(tl, prefs.loop) : null), [tl, prefs.loopOn, prefs.loop])

  const loopRangeRef = useRef(loopRange)
  loopRangeRef.current = loopRange

  const staffLoop = prefs.loopOn ? (loopIdx ?? (tl ? loopMeasures(tl, loopRange ?? tl.range) : null)) : null

  // Load first, then everything load resets (tempo, loop). Effects run in this order.
  useEffect(() => {
    if (player && tl) player.load(tl)
  }, [player, tl])
  useEffect(() => player?.setTempo(bpm), [player, tl, bpm])
  useEffect(() => player?.setLoop(loopRange), [player, tl, loopRange])
  useEffect(() => player?.setTranspose(prefs.semi), [player, prefs.semi])
  useEffect(() => player?.setCountIn(prefs.countIn), [player, prefs.countIn])
  const { subdivision, accent } = settings.metronome
  useEffect(() => player?.setClick({ on: prefs.click, subdivision, accent }), [player, prefs.click, subdivision, accent])
  // The dock took the click back mid-tune: the Click pref follows the player.
  const clickOn = st?.click.on
  const wasClickOn = useRef(clickOn)
  useEffect(() => {
    const was = wasClickOn.current
    wasClickOn.current = clickOn
    if (!clickRevoked(was, clickOn, prefsRef.current.click)) return
    updatePrefs({ click: false })
    say('Click off: the metronome has it')
  }, [clickOn, updatePrefs])
  const [banjo, setBanjo] = useState(true)
  useEffect(() => player?.setLevel(banjo ? 1 : 0), [player, banjo])

  // ── Following the playhead: poll per frame, re-render per event ──
  const [now, setNow] = useState<{ played: number; event: number | null } | null>(null)
  const [countIn, setCountIn] = useState(0)
  const nowRef = useRef(now)
  nowRef.current = now
  useEffect(() => {
    if (!player || !tl || !playing) return
    let raf = 0
    let last = ''
    let lastCount = -1
    const frame = () => {
      const pos = player.position()
      if (pos) {
        const loc = locate(tl, pos.tick)
        const id = `${loc.played}:${loc.event}`
        if (id !== last) {
          last = id
          setNow({ played: loc.played, event: loc.event })
        }
        if (pos.countIn !== lastCount) {
          lastCount = pos.countIn
          setCountIn(pos.countIn)
        }
      }
      raf = requestAnimationFrame(frame)
    }
    raf = requestAnimationFrame(frame)
    return () => cancelAnimationFrame(raf)
  }, [player, tl, playing])

  /** Set by Stop (not Pause): when play ends, the cursor goes back to the start. */
  const stopToStart = useRef(false)

  // ── Announcements: one polite live region ──
  const [said, say] = useState('')
  const wasPlaying = useRef(false)
  useEffect(() => {
    if (playing === wasPlaying.current) return
    wasPlaying.current = playing
    if (playing || !tl) return
    // Paused: the cursor stays where it was heard. Stopped, or at the end: back to the start.
    const at = nowRef.current
    const ended = !!player?.state().ended
    const reset = stopToStart.current
    stopToStart.current = false
    const next = reset ? startOf(tl, loopRangeRef.current) : cursorAfterStop(tl, at, ended, loopRangeRef.current)
    if (next) setCursor(next)
    if (reset) say('Stopped')
    else if (ended) say('End of tune')
    else if (at) say(`Paused at ${positionWords(tl, at.played)}`)
    setNow(null)
    setCountIn(0)
  }, [playing, tl, player])
  useEffect(() => {
    if (st?.phase === 'count-in') say('Count-in')
  }, [st?.phase])
  // A loop that doesn’t resolve (a link to measures this tab lacks) never shows as on.
  useEffect(() => {
    if (!tl || !prefs.loopOn || loopRange) return
    updatePrefs({ loopOn: false })
    say(`Can’t loop ${loopLabel(prefs.loop)}: those measures aren’t in this tab. Loop off`)
  }, [tl, prefs.loopOn, prefs.loop, loopRange, updatePrefs])

  // Keep the screen on while a tab plays.
  useEffect(() => {
    holdWakeLock('tab', playing)
    return () => holdWakeLock('tab', false)
  }, [playing])

  // ── What the board and staff show ──
  const shown: TabCursor = tl && playing && now ? cursorAt(tl, now.played, now.event) : cursor
  const measure = tab.measures[shown.measure]
  const event = measure?.events[shown.event]
  const groups = useMemo(() => {
    const dim = measure?.events.flatMap((e) => notesOf(e)) ?? []
    if (tl && playing && now) {
      const p = tl.played[now.played]
      const ev = now.event === null ? undefined : tl.events[now.event]
      const tick = ev?.tick ?? p?.start ?? 0
      const next = now.event === null ? tl.events.find((e) => e.tick > tick) : tl.events[now.event + 1]
      return { active: soundingAt(tl, tick), next: next?.notes ?? [], dim }
    }
    // Stopped: the cursor's event as active, so ← → step through the shapes.
    const idx = measure?.events.indexOf(event!) ?? -1
    const nextEvent = measure?.events[idx + 1] ?? tab.measures[shown.measure + 1]?.events[0]
    const active = tl && event ? soundingAt(tl, seekTick(tl, shown, null, loopRange)) : notesOf(event)
    return { active, next: notesOf(nextEvent), dim }
  }, [tl, playing, now, measure, event, shown, tab.measures, loopRange])
  const markers = useMemo(() => boardMarkers(tab, groups, soundKey, prefs.semi, labels), [tab, groups, soundKey, prefs.semi, labels])
  const frets = useMemo(() => boardFrets(tab, transpose.setup), [tab, transpose.setup])
  const brush = brushOf(notesOf(event), !!event?.brush)

  useEffect(() => {
    if (tl) getEngine().prewarm(tl.pitches.map((m) => m + prefs.semi))
  }, [tl, prefs.semi])

  const staffPosition = useCallback(() => {
    if (!player || !tl) return null
    const pos = player.position()
    if (!pos) return null
    const p = tl.played[locate(tl, pos.tick).played]
    return p ? { measure: p.measure, tick: pos.tick - p.start } : null
  }, [player, tl])

  const parts = useMemo(() => {
    if (!tl) return undefined
    return tl.parts.flatMap((part) => {
      const i = playedOfTick(tl, part.range.start)
      const p = i === null ? undefined : tl.played[i]
      return p ? [{ start: p.measure, label: part.label }] : []
    })
  }, [tl])

  // ── Transport actions ──
  const play = useCallback(() => {
    if (!player || !tl) return
    if (playing) {
      player.stop()
      return
    }
    void getEngine().unlock().catch(() => {})
    const from = seekTick(tl, cursor, null, loopRange)
    player.play(from)
    const i = playedOfTick(tl, from)
    if (i !== null) say(`Playing from ${positionWords(tl, i)}`)
  }, [player, tl, playing, cursor, loopRange])

  const seek = useCallback(
    (at: TabCursor) => {
      setCursor(at)
      if (player && tl && playing) player.play(seekTick(tl, at, nowRef.current?.played ?? null, loopRange))
    },
    [player, tl, playing, loopRange],
  )

  const toStart = useCallback(() => {
    setCursor(startOf(tl, loopRange))
    if (player && playing) player.play(loopRange?.start ?? 0)
  }, [tl, loopRange, player, playing])

  /** Stop: end play and go back to the start (of the loop, when one is on). */
  const stop = useCallback(() => {
    if (player && playing) {
      stopToStart.current = true
      player.stop()
    } else setCursor(startOf(tl, loopRange))
  }, [tl, loopRange, player, playing])

  const goTo = (number: number) => {
    const i = measureIndex(tab.measures, number)
    if (i !== null) seek({ measure: i, event: 0 })
  }

  const changePrefs = useCallback(
    (patch: Partial<TabPrefs>) => {
      updatePrefs(patch)
      const next = { ...prefs, ...patch }
      if (patch.speed !== undefined) {
        const s = clampSpeed(patch.speed)
        say(`Speed ${Math.round(s * 100)}%, ${speedBpm(fullBpm, s)} bpm`)
      } else if (patch.semi !== undefined) say(`Transpose ${transposeInfo(tab.setup, patch.semi, key).text.replace(/ · /g, ', ')}`)
      else if (patch.loopOn !== undefined || patch.loop !== undefined)
        say(next.loopOn ? `Loop: ${loopWords(tl, tab.measures, next.loop)}` : 'Loop off')
      else if (patch.click !== undefined) say(next.click ? 'Click on' : 'Click off')
      else if (patch.countIn !== undefined) say(next.countIn ? `Count-in ${next.countIn} bar${next.countIn === 1 ? '' : 's'}` : 'No count-in')
    },
    [updatePrefs, prefs, fullBpm, tab.setup, tab.measures, key, tl],
  )

  // ── Details, warnings, More ──
  const [detailsOpen, setDetailsOpen] = useState(false)
  const detailsId = useId()
  const [focus, setFocus] = useState<{ field: DetailsField; measure?: number; n: number } | null>(null)
  const openDetails = (field: DetailsField, m?: number) => {
    setDetailsOpen(true)
    setFocus((f) => ({ field, ...(m !== undefined ? { measure: m } : {}), n: (f?.n ?? 0) + 1 }))
  }
  const [original, setOriginal] = useState(false)
  // The staff filling the browser window (not the screen): a CSS overlay, left with Exit or Escape.
  const [expanded, setExpanded] = useState(false)
  const expandedBarRef = useRef<HTMLDivElement>(null)
  const staffBoxRef = useRef<HTMLDivElement>(null)
  const expandButtonRef = useRef<HTMLButtonElement>(null)
  // Expanded, the staff is drawn to fit the window when it nearly does: the room from its top to
  // the window's bottom, measured on opening and on every resize.
  const [fitHeight, setFitHeight] = useState<number | undefined>(undefined)
  useLayoutEffect(() => {
    if (!expanded) {
      setFitHeight(undefined)
      return
    }
    const measure = () => {
      const box = staffBoxRef.current
      const svg = box?.querySelector('[aria-roledescription="tab staff"] > svg')
      const strip = svg?.parentElement
      if (!box || !svg || !strip) return
      const b = box.getBoundingClientRect()
      const top = svg.getBoundingClientRect().top - b.top + box.scrollTop
      const below = strip.getBoundingClientRect().bottom - svg.getBoundingClientRect().bottom
      const pad = parseFloat(getComputedStyle(box).paddingBottom) || 0
      setFitHeight(Math.max(160, box.clientHeight - top - below - pad))
    }
    measure()
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [expanded])
  useEffect(() => {
    if (!expanded) return
    const root = document.documentElement
    const was = root.style.overflow
    root.style.overflow = 'hidden'
    // Keys go to the staff (arrows move the cursor, Space plays).
    staffBoxRef.current?.querySelector<HTMLElement>('[aria-roledescription="tab staff"]')?.focus({ preventScroll: true })
    // Escape leaves the view first, before it can stop playback (capture runs ahead of the rest).
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('dialog[open]')) return
      e.preventDefault()
      e.stopPropagation()
      setExpanded(false)
    }
    window.addEventListener('keydown', onKey, true)
    return () => {
      root.style.overflow = was
      window.removeEventListener('keydown', onKey, true)
      expandButtonRef.current?.focus({ preventScroll: true })
    }
  }, [expanded])
  const [more, setMore] = useState(false)
  const warnings = useMemo(() => openWarnings(tab, tl?.warnings ?? [], edits.checked), [tab, tl, edits.checked])
  const flags = useMemo(() => staffFlags(tab.measures, warnings), [tab.measures, warnings])
  const editsRef = useRef(edits)
  editsRef.current = edits
  const commitEdits = useCallback((next: TabEdits) => onEdits(next), [onEdits])
  const fix = (w: PanelWarning) => {
    if (w.fix) commitEdits(editForms(parsed, editsRef.current, w.fix.form))
  }

  // ── Keyboard ──
  const keys = useRef({ play, toStart, changePrefs, prefs, more, player })
  keys.current = { play, toStart, changePrefs, prefs, more, player }
  const lastCountIn = useRef(prefs.countIn || 1)
  if (prefs.countIn) lastCountIn.current = prefs.countIn
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const k = keys.current
      if (e.key === 'Escape') {
        // A sheet closes first (natively); the global handler only fades auditions.
        if (e.defaultPrevented || inField(e.target) || k.more) return
        k.player?.stop()
        return
      }
      if (e.ctrlKey || e.metaKey || e.altKey || inField(e.target) || e.defaultPrevented) return
      const state = !e.repeat
      switch (e.key) {
        case ' ':
          if (!state || !spaceTarget(e.target)) return
          e.preventDefault()
          k.play()
          return
        case 'Home':
          e.preventDefault()
          k.toStart()
          return
        case 'l':
        case 'L':
          if (state) k.changePrefs({ loopOn: !k.prefs.loopOn })
          return
        case 'c':
        case 'C':
          if (state) k.changePrefs({ countIn: k.prefs.countIn ? 0 : lastCountIn.current })
          return
        case 'm':
        case 'M':
          if (state) k.changePrefs({ click: !k.prefs.click })
          return
        case '-':
        case '_':
          k.changePrefs({ speed: stepSpeed(k.prefs.speed, -1) })
          return
        case '=':
        case '+':
          k.changePrefs({ speed: stepSpeed(k.prefs.speed, 1) })
          return
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    document.title = `${tab.title} · Tabs · Banjer`
  }, [tab.title])

  // ── Render ──
  const readout = tl ? positionText(tl, (playing && now ? now.played : null) ?? playedOfTick(tl, seekTick(tl, cursor, null, loopRange)) ?? 0) : `m. ${measure?.number ?? 1}`
  const explore = { href: exploreHref(transpose.setup, soundKey), label: `${keyText(soundKey)} in Explore ↗` }
  const playOrder = tl ? playOrderText(tl.played.map((p) => p.number)) : null
  const boardLabel = `${tab.title}, measure ${measure?.number ?? 1}: ${markers.filter((m) => m.state === 'active').length} notes sounding`
  const options = {
    prefs,
    fullBpm,
    parts: tl && tl.parts.length > 1 ? tl.parts.map((p) => p.label) : [],
    onPrefs: changePrefs,
    transpose,
    banjo,
    onBanjo: setBanjo,
    labels,
    onLabels: (l: Labels) => updateSettings({ labels: l }),
  }

  const meter = `${tab.timeSignature.beats}/${tab.timeSignature.unit}`
  const transport = {
    ...options,
    hints: wide,
    unavailable,
    playing,
    countIn,
    readout,
    onPlay: play,
    onStop: stop,
    onMore: () => setMore(true),
  }
  const board = (
    <div ref={deckRef} className={styles.deck}>
      <Fretboard
        className={styles.board}
        setup={transpose.setup}
        markers={markers}
        frets={frets}
        leftHanded={settings.leftHanded}
        {...(brush ? { brush } : {})}
        onSelect={(pos) => {
          void getEngine().unlock().catch(() => {})
          getEngine().audition([soundingMidi(tab.setup, pos) + prefs.semi])
        }}
        label={boardLabel}
      />
      {transpose.retune !== 0 && (
        <p className={styles.hint}>
          Tuned {transpose.retune < 0 ? 'down' : 'up'} {Math.abs(transpose.retune)} semitone{Math.abs(transpose.retune) === 1 ? '' : 's'}: open-string
          names show standard pitch.
        </p>
      )}
      {!wide && <Transport {...transport} layout="bar" />}
    </div>
  )

  // Expanded, the staff renders into <body>: the page's containers (container queries) would
  // otherwise anchor its fixed position to the article instead of the browser window.
  const staffBox = (
    <div
      ref={staffBoxRef}
      className={styles.staffWrap}
      data-expanded={expanded || undefined}
      {...(expanded ? { role: 'region', 'aria-label': `${tab.title}, expanded` } : {})}
    >
      {expanded && (
        <div ref={expandedBarRef} className={styles.expandedBar}>
          <span className={styles.expandedTitle}>{tab.title}</span>
          <button type="button" className={`${styles.chip} ${styles.small}`} aria-keyshortcuts="Escape" onClick={() => setExpanded(false)}>
            <span aria-hidden="true">✕</span> Exit
          </button>
          <Transport {...transport} layout="bar" />
        </div>
      )}
      <div className={styles.staffHead}>
        {playOrder && (
          <p className={styles.playOrder}>
            <span className={styles.rowLabel}>Plays</span> {playOrder}
          </p>
        )}
        <p className={styles.groupHint}>Tap a note to start there · drag across bars to loop them</p>
        {!expanded && (
          <button
            ref={expandButtonRef}
            type="button"
            className={`${styles.chip} ${styles.small}`}
            title="Fill the browser window with the tab"
            onClick={() => setExpanded(true)}
          >
            <span aria-hidden="true">⤢</span> Expand
          </button>
        )}
      </div>
      <TabStaff
        className={styles.staff}
        measures={tab.measures}
        setup={tab.setup}
        // The sounding key, as the board and Explore link use: names are what you hear.
        tonality={{ tonic: simplifyNote(soundKey.tonic), mode: soundKey.mode }}
        transpose={prefs.semi}
        labels={labels}
        timeSignature={tab.timeSignature}
        {...(parts ? { parts } : {})}
        cursor={shown}
        playing={playing}
        position={staffPosition}
        follow
        coveredTop={coveredTop}
        {...(fitHeight !== undefined ? { fitHeight } : {})}
        loop={staffLoop}
        selection={null}
        flags={flags}
        onSeek={seek}
        onSelect={(r) => {
          const a = tab.measures[r.from]?.number
          const b = tab.measures[r.to]?.number
          if (a !== undefined && b !== undefined) changePrefs({ loop: { from: Math.min(a, b), to: Math.max(a, b) }, loopOn: true })
        }}
        label={`${tab.title}, ${tab.measures.length} measures`}
      />
    </div>
  )

  return (
    <article ref={articleRef} className={styles.player} data-wide={wide || undefined}>
      <header className={styles.header}>
        <a className={styles.back} href="#/tabs">
          ‹ Tabs
        </a>
        <div className={styles.titleRow}>
          <h1 className={styles.title}>{tab.title}</h1>
          {tab.author && <span className={styles.author}>{tab.author}</span>}
        </div>
        <p className={styles.setupLine}>
          {setupLine(tab.setup, key)} · {meter} · {fullBpm} bpm
        </p>
        <div className={styles.actions}>
          <button
            type="button"
            className={`${styles.chip} ${styles.small}`}
            aria-expanded={detailsOpen}
            aria-controls={detailsId}
            onClick={() => setDetailsOpen(!detailsOpen)}
          >
            Details
          </button>
          <button type="button" className={`${styles.chip} ${styles.small}`} aria-pressed={original} onClick={() => setOriginal(!original)}>
            Original
          </button>
          <a className={`${styles.chip} ${styles.small}`} href={explore.href}>
            {explore.label}
          </a>
        </div>
      </header>

      <Details
        parsed={parsed}
        tab={tab}
        edits={edits}
        onEdits={commitEdits}
        inferred={inferred}
        playOrder={playOrder}
        panelId={detailsId}
        open={detailsOpen}
        onOpenChange={setDetailsOpen}
        focus={focus}
      />

      <Warnings
        warnings={warnings}
        onGoTo={goTo}
        onFix={fix}
        onDetails={openDetails}
        onOriginal={(m) => {
          setOriginal(true)
          if (m !== undefined) goTo(m)
        }}
        onChecked={(id) => commitEdits(checkWarning(editsRef.current, id))}
      />

      <div className={styles.stage}>
        <div className={styles.music}>
          {board}

          {original && (
            <Original
              loadPdf={loadPdf}
              measures={tab.measures}
              pages={tab.pages}
              current={shown.measure}
              loop={staffLoop ? { start: staffLoop.from, end: staffLoop.to } : null}
              onSeekMeasure={(i) => seek({ measure: i, event: 0 })}
            />
          )}

          {expanded ? createPortal(staffBox, document.body) : staffBox}
        </div>

        {wide && (
          <aside className={styles.side} aria-label="Playback">
            <Transport {...transport} layout="side" />
          </aside>
        )}
      </div>

      <p className="visually-hidden" role="status" aria-live="polite">
        {said}
      </p>

      <MoreSheet
        {...options}
        open={more && (!wide || expanded)}
        onClose={() => setMore(false)}
        original={original}
        onOriginal={() => setOriginal(!original)}
        onDetails={() => openDetails('title')}
        explore={explore}
      />
    </article>
  )
}
