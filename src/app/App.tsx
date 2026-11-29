import { Suspense, lazy, useEffect, useMemo, useSyncExternalStore } from 'react'
import { getEngine, installEscapeStop, installUnlock, useMetronomeRunning } from './audio.ts'
import { exploreHash } from './exploreMemory.ts'
import { useContent } from './content.ts'
import { formatRoute, parseRoute } from './routes.ts'
import type { Route } from './routes.ts'
import { useSettings, useTheme } from './settingsStore.ts'
import styles from './App.module.css'
import { Explore } from './views/explore/Explore.tsx'
import { Listen } from './views/listen/Listen.tsx'
import { Metronome } from './views/Metronome.tsx'
import { Settings } from './views/Settings.tsx'
import { Tune } from './views/tune/Tune.tsx'

// Tabs carries the staff, player and (lazily again) pdf.js: load it on first visit.
const Tabs = lazy(() => import('./views/tabs/Tabs.tsx').then((m) => ({ default: m.Tabs })))
const Gallery = lazy(() => import('../ui/instrument/Gallery.tsx').then((m) => ({ default: m.Gallery })))

/**
 * The hash as of the last navigation, and a count of navigations. Views may rewrite the
 * address quietly (history.replaceState, no hashchange): that isn't a navigation, so it
 * doesn't change the route, and following the same link again still counts as a new one.
 */
interface Nav {
  hash: string
  n: number
}

let nav: Nav = { hash: typeof window === 'undefined' ? '' : window.location.hash, n: 0 }

function subscribeNav(fn: () => void): () => void {
  const on = () => {
    nav = { hash: window.location.hash, n: nav.n + 1 }
    fn()
  }
  window.addEventListener('hashchange', on)
  return () => window.removeEventListener('hashchange', on)
}

const getNav = () => nav
const NO_NAV: Nav = { hash: '', n: 0 }

function useRoute(): [Route, number] {
  const { hash, n } = useSyncExternalStore(subscribeNav, getNav, () => NO_NAV)
  return [useMemo(() => parseRoute(hash), [hash]), n]
}

const NAV: { view: 'explore' | 'tune' | 'listen' | 'tabs' | 'settings'; label: string }[] = [
  { view: 'explore', label: 'Explore' },
  { view: 'tune', label: 'Tune' },
  { view: 'listen', label: 'Listen' },
  { view: 'tabs', label: 'Tabs' },
  { view: 'settings', label: 'Settings' },
]

/** Settings' icon: on phones it stands in for the word, which stays as the link's name. */
function GearIcon() {
  return (
    <svg className={styles.navIcon} viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false">
      <path
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinejoin="round"
        d="M10.3 2.8h3.4l.5 2.6 1.9.8 2.2-1.5 2.4 2.4-1.5 2.2.8 1.9 2.6.5v3.4l-2.6.5-.8 1.9 1.5 2.2-2.4 2.4-2.2-1.5-1.9.8-.5 2.6h-3.4l-.5-2.6-1.9-.8-2.2 1.5-2.4-2.4 1.5-2.2-.8-1.9-2.6-.5v-3.4l2.6-.5.8-1.9-1.5-2.2 2.4-2.4 2.2 1.5 1.9-.8z"
      />
      <circle cx="12" cy="12" r="3.2" fill="none" stroke="currentColor" strokeWidth="1.8" />
    </svg>
  )
}

export function App() {
  const [route, navCount] = useRoute()
  const settings = useSettings()
  const content = useContent()
  useTheme(settings.theme)
  const metronomeRunning = useMetronomeRunning()
  // Explore links return to where you were in it. Read per render: a hash change re-renders.
  const exploreHref = route.view === 'explore' ? formatRoute(route) : (exploreHash() ?? formatRoute({ view: 'explore' }))

  useEffect(() => installUnlock(), [])
  useEffect(() => installEscapeStop(), [])
  useEffect(() => {
    getEngine().setVolume(settings.volume)
  }, [settings.volume])
  // Explore and Tabs title themselves (per chord or key, per tab); the other views are fixed.
  useEffect(() => {
    if (route.view === 'settings') document.title = 'Settings · Banjer'
    else if (route.view === 'listen') document.title = 'Listen · Banjer'
    else if (route.view === 'tune') document.title = 'Tune · Banjer'
    else if (route.view === 'gallery') document.title = 'Gallery · Banjer'
  }, [route.view])

  if (route.view === 'gallery') {
    return (
      <Suspense fallback={<p className={styles.loading}>Loading gallery…</p>}>
        <Gallery />
      </Suspense>
    )
  }

  return (
    <div className={styles.shell}>
      {/* Routes live in the hash, so move focus instead of navigating to #content. */}
      <a
        className={styles.skip}
        href="#content"
        onClick={(e) => {
          e.preventDefault()
          document.getElementById('content')?.focus()
        }}
      >
        Skip to content
      </a>
      <header className={styles.header}>
        <a className={styles.brand} href={exploreHref}>
          Banjer
        </a>
        <nav aria-label="Main">
          <ul className={styles.nav} role="list">
            {NAV.map((n) => (
              <li key={n.view}>
                <a
                  className={styles.navLink}
                  href={n.view === 'explore' ? exploreHref : formatRoute({ view: n.view })}
                  aria-current={route.view === n.view ? 'page' : undefined}
                  data-icon={n.view === 'settings' ? '' : undefined}
                >
                  {n.view === 'settings' && <GearIcon />}
                  <span className={styles.navText}>{n.label}</span>
                </a>
              </li>
            ))}
          </ul>
        </nav>
      </header>
      <main className={styles.main} id="content" tabIndex={-1}>
        {route.view === 'explore' && (
          <Explore content={content} settings={settings} route={route} onRoute={(r) => window.location.replace(formatRoute(r))} />
        )}
        {route.view === 'tune' && <Tune route={route} settings={settings} />}
        {route.view === 'listen' && <Listen route={route} nav={navCount} />}
        {route.view === 'tabs' && (
          <Suspense fallback={<p className={styles.loading}>Loading tabs…</p>}>
            <Tabs route={route} nav={navCount} />
          </Suspense>
        )}
        {route.view === 'settings' && <Settings settings={settings} />}
      </main>
      {/* In the shell, not in a view, so the click keeps going across routes. */}
      <Metronome settings={settings.metronome} running={metronomeRunning} />
    </div>
  )
}
