import { useCallback, useEffect, useMemo, useState } from 'react'
import type { TuningId } from '../../../domain/types.ts'
import { FIFTH_STRING_START, TUNINGS, keysContaining } from '../../../theory/index.ts'
import { Segmented } from '../../../ui/controls/Segmented.tsx'
import type { Content } from '../../content.ts'
import { exploreHash, rememberExplore } from '../../exploreMemory.ts'
import { formatRoute } from '../../routes.ts'
import type { ExploreMode, Route } from '../../routes.ts'
import { CAPO_MAX, exploreSetup } from '../../settings.ts'
import type { FifthMode, Settings, StrumStyle } from '../../settings.ts'
import { updateSettings } from '../../settingsStore.ts'
import { readStorage, writeStorage } from '../../storage.ts'
import viewStyles from '../Views.module.css'
import { ChordLab } from './ChordLab.tsx'
import styles from './Explore.module.css'
import { KeyView } from './KeyView.tsx'
import { exploreTitle, resolveChord, resolveKey } from './lab.ts'
import { setupSummary, tunedFifthLabel } from './keys.ts'
import { ScaleView } from './ScaleView.tsx'

const TABS: { mode: ExploreMode; label: string }[] = [
  { mode: 'chords', label: 'Chord lab' },
  { mode: 'keys', label: 'Keys' },
  { mode: 'scales', label: 'Scales & tones' },
]

const LABEL_OPTIONS = [
  { value: 'degree', label: 'Degrees' },
  { value: 'note', label: 'Notes' },
] as const

const STRUM_OPTIONS: { value: StrumStyle; label: string }[] = [
  { value: 'down', label: 'Down' },
  { value: 'up', label: 'Up' },
  { value: 'arpeggio', label: 'Arpeggio' },
  { value: 'brush', label: 'Brush and thumb' },
]

/** Whether the setup row is open: the learner's last choice, else open unless on a phone. */
const SETUP_OPEN_KEY = 'banjer:explore-setup-open'

function initialSetupOpen(): boolean {
  const saved = readStorage(SETUP_OPEN_KEY)
  if (saved === 'true' || saved === 'false') return saved === 'true'
  return typeof window === 'undefined' || typeof window.matchMedia !== 'function' || window.matchMedia('(min-width: 48rem)').matches
}

interface Props {
  content: Content
  settings: Settings
  route: Extract<Route, { view: 'explore' }>
  /** Replace the current route (no new history entry). */
  onRoute: (r: Route) => void
}

interface Notice {
  text: string
  mode: ExploreMode
  /** Shown while the route still points at the fallback it was replaced with. */
  subject: string
  /** The route has reached `subject`; leaving it afterwards dismisses the notice. */
  seen: boolean
}

export function Explore({ content, settings, route, onRoute }: Props) {
  const mode = route.mode ?? 'chords'
  const { tuning, capo, fifth, fifthSpike, fifthTune, labels, strum } = settings
  const setup = useMemo(
    () => exploreSetup({ tuning, capo, fifth, fifthSpike, fifthTune }),
    [tuning, capo, fifth, fifthSpike, fifthTune],
  )
  const [notice, setNotice] = useState<Notice | null>(null)
  const [setupOpen, setSetupOpen] = useState(initialSetupOpen)
  const toggleSetup = useCallback((open: boolean) => {
    setSetupOpen(open)
    writeStorage(SETUP_OPEN_KEY, String(open))
  }, [])

  // Chord and key live in the URL so Claude can link straight to "#/explore/chords/D7".
  const chord = resolveChord(mode === 'chords' ? route.subject : undefined)
  const key = resolveKey(mode === 'keys' ? route.subject : undefined)
  const keyMode = (mode === 'keys' && route.keyMode) || 'major'
  const { root, quality } = chord.value
  const symbol = root + quality
  const routeSetup = route.setup

  // Unknown or loosely written subjects ('G13', 'g7') are rewritten to what's shown, and a
  // link's ?t=…&capo=… is adopted as if chosen, then dropped from the URL.
  useEffect(() => {
    if (routeSetup) {
      updateSettings({
        ...(routeSetup.tuning ? { tuning: routeSetup.tuning } : {}),
        ...(routeSetup.capo !== undefined ? { capo: routeSetup.capo } : {}),
      })
    }
    const r = mode === 'chords' ? resolveChord(route.subject) : mode === 'keys' ? resolveKey(route.subject) : null
    if (r?.replace && r.unknown) {
      const what = mode === 'chords' ? 'chord' : 'key'
      setNotice({ text: `Unknown ${what} “${r.unknown}” — showing ${mode === 'chords' ? 'G' : 'G major'}.`, mode, subject: r.replace, seen: false })
    }
    if (r?.replace || routeSetup) {
      const subject = r?.replace ?? route.subject
      onRoute({ view: 'explore', ...(route.mode ? { mode: route.mode } : {}), ...(subject ? { subject } : {}), ...(route.keyMode ? { keyMode: route.keyMode } : {}) })
      return
    }
    // Settled on what's shown: the header and tab links come back here.
    rememberExplore(mode, route.subject, route.keyMode)
    // onRoute is a fresh closure each render; the route is what matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, route.mode, route.subject, route.keyMode, routeSetup])

  useEffect(() => {
    document.title = exploreTitle(mode, symbol, key.value, keyMode)
  }, [mode, symbol, key.value, keyMode])

  // Once the replace lands, the notice belongs to that visit: navigating away and back to
  // the same fallback (G13 → G → G7 → G) must not bring it back.
  const atNotice = notice !== null && notice.mode === mode && notice.subject === route.subject
  if (notice && atNotice && !notice.seen) setNotice({ ...notice, seen: true })
  else if (notice?.seen && !atNotice) setNotice(null)
  const showNotice = atNotice

  // Each tab returns to where you last were in it. From the chord lab, Keys opens the key
  // the chord belongs to most (D7 → G), not the chord's root.
  const tabHref = (m: ExploreMode): string => {
    const at = (subject?: string) => formatRoute({ view: 'explore', mode: m, ...(subject ? { subject } : {}) })
    if (m === mode && m === 'keys') return formatRoute({ view: 'explore', mode: m, subject: key.value, keyMode })
    if (m === mode) return at(m === 'chords' ? symbol : undefined)
    if (m === 'keys' && mode === 'chords') return at(keysContaining(root, quality)[0]?.key ?? root)
    const remembered = exploreHash(m)
    if (remembered) return remembered
    return at(m === 'chords' && mode === 'keys' ? key.value : undefined)
  }

  const showFifth = capo > 0 || fifth === 'tuned'
  const disclosure = (strums: boolean) => ({
    summary: setupSummary(setup, mode === 'keys' ? key.value : root, {
      fifth: showFifth,
      labels: LABEL_OPTIONS.find((o) => o.value === labels)?.label ?? labels,
      ...(strums ? { strum: STRUM_OPTIONS.find((o) => o.value === strum)?.label ?? strum } : {}),
    }),
    open: setupOpen,
    onToggle: toggleSetup,
  })

  const shared = (strums: boolean) => (
    <>
      <label className={viewStyles.field}>
        Tuning
        <select value={tuning} onChange={(e) => updateSettings({ tuning: e.target.value as TuningId })}>
          {Object.values(TUNINGS).map((t) => (
            <option key={t.id} value={t.id}>
              {t.name} ({t.short})
            </option>
          ))}
        </select>
      </label>
      <label className={viewStyles.field}>
        Capo
        <input
          type="number"
          min={0}
          max={CAPO_MAX}
          value={capo}
          onChange={(e) => updateSettings({ capo: clampInt(e.target.value, 0, CAPO_MAX) })}
        />
      </label>
      {showFifth && (
        <label className={viewStyles.field}>
          5th string
          <select value={fifth} onChange={(e) => updateSettings({ fifth: e.target.value as FifthMode })}>
            {capo > 0 && <option value="capo">Spiked at fret {FIFTH_STRING_START + capo}</option>}
            <option value="open">{capo > FIFTH_STRING_START ? 'Under the capo' : 'Open'}</option>
            {/* Set by Keys' "Use this" for a spike or retune the capo doesn't imply. */}
            {fifth === 'tuned' && <option value="tuned">{tunedFifthLabel(setup, key.value)}</option>}
          </select>
        </label>
      )}
      <Segmented legend="Labels" options={LABEL_OPTIONS} value={labels} onChange={(l) => updateSettings({ labels: l })} />
      {strums && (
        <label className={viewStyles.field}>
          Strum
          <select value={strum} onChange={(e) => updateSettings({ strum: e.target.value as StrumStyle })}>
            {STRUM_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
      )}
    </>
  )

  return (
    <section className={styles.page} aria-labelledby="explore-title">
      <header className={styles.head}>
        <h1 id="explore-title">Explore</h1>
        <nav aria-label="Explore views" className={styles.tabs}>
          {TABS.map((t) => (
            <a key={t.mode} className={styles.tab} href={tabHref(t.mode)} aria-current={mode === t.mode ? 'page' : undefined}>
              {t.label}
            </a>
          ))}
        </nav>
      </header>

      <div role="status">{showNotice && <p className={styles.notice}>{notice.text}</p>}</div>

      {mode === 'chords' && (
        <ChordLab
          content={content}
          setup={setup}
          strum={strum}
          root={root}
          quality={quality}
          labels={labels}
          leftHanded={settings.leftHanded}
          controls={shared(true)}
          disclosure={disclosure(true)}
          onChord={(r, q) => onRoute({ view: 'explore', mode: 'chords', subject: r + q })}
        />
      )}
      {mode === 'keys' && (
        <KeyView
          content={content}
          setup={setup}
          strum={strum}
          keyName={key.value}
          keyMode={keyMode}
          labels={labels}
          leftHanded={settings.leftHanded}
          controls={shared(true)}
          disclosure={disclosure(true)}
          onKey={(k, m) => onRoute({ view: 'explore', mode: 'keys', subject: k, ...(m !== 'major' ? { keyMode: m } : {}) })}
        />
      )}
      {mode === 'scales' && <ScaleView setup={setup} labels={labels} leftHanded={settings.leftHanded} controls={shared(false)} disclosure={disclosure(false)} />}
    </section>
  )
}

function clampInt(v: string, lo: number, hi: number): number {
  const n = Math.round(Number(v))
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : lo
}
