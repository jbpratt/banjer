import { useMemo, useState } from 'react'
import type { SpelledNote } from '../../../theory/index.ts'
import { exploreHash } from '../../exploreMemory.ts'
import { MicBar } from '../../MicBar.tsx'
import { useMic } from '../../mic.ts'
import { formatRoute } from '../../routes.ts'
import type { Route, TuneMode } from '../../routes.ts'
import { exploreSetup } from '../../settings.ts'
import type { Settings } from '../../settings.ts'
import { Echo } from './Echo.tsx'
import { NoteLens } from './NoteLens.tsx'
import { useGatedPlayer } from './play.ts'
import { exploreContext } from './tune.ts'
import { TunerPanel } from './TunerPanel.tsx'
import styles from './Tune.module.css'

const TABS: { mode: TuneMode; label: string }[] = [
  { mode: 'tuner', label: 'Tuner' },
  { mode: 'notes', label: 'Note lens' },
  { mode: 'echo', label: 'Echo' },
]

const HINTS: Record<TuneMode, string> = {
  tuner: 'Listen to tune your strings to the current setup.',
  notes: 'Listen to see where any note you play lives on the neck.',
  echo: 'Listen to answer the app’s notes on your banjo.',
}

interface Props {
  route: Extract<Route, { view: 'tune' }>
  settings: Settings
}

/**
 * The mic views: a banjo tuner, a note lens, and call-and-response. The mic checks, it doesn't
 * grade: everything shown is a fact about what was heard, kept for this visit only. Leaving
 * the view lets go of the mic (it stays on if the dock is still using it).
 */
export function Tune({ route, settings }: Props) {
  const mode = route.mode ?? 'tuner'
  const { tuning, capo, fifth, fifthSpike, fifthTune, labels, leftHanded } = settings
  const setup = useMemo(() => exploreSetup({ tuning, capo, fifth, fifthSpike, fifthTune }), [tuning, capo, fifth, fifthSpike, fifthTune])
  const mic = useMic()
  const player = useGatedPlayer()
  const listening = mic.status === 'running'
  // Explore's last key and chord, read once per visit; the key can be changed here.
  const ctx = useMemo(() => exploreContext(exploreHash('keys'), exploreHash('chords')), [])
  const [keyName, setKeyName] = useState<SpelledNote>(ctx.key)

  return (
    <section className={styles.page} aria-labelledby="tune-title">
      <header className={styles.head}>
        <h1 id="tune-title">Tune</h1>
        <nav aria-label="Tune views" className={styles.tabs}>
          {TABS.map((t) => (
            <a
              key={t.mode}
              className={styles.tab}
              href={formatRoute({ view: 'tune', mode: t.mode })}
              aria-current={mode === t.mode ? 'page' : undefined}
            >
              {t.label}
            </a>
          ))}
        </nav>
      </header>

      <MicBar mic={mic} hint={HINTS[mode]} />

      {mode === 'tuner' && <TunerPanel setup={setup} listening={listening} player={player} />}
      {mode === 'notes' && (
        <NoteLens
          setup={setup}
          listening={listening}
          player={player}
          keyName={keyName}
          onKey={setKeyName}
          labels={labels}
          leftHanded={leftHanded}
        />
      )}
      {mode === 'echo' && (
        <Echo setup={setup} listening={listening} player={player} ctx={{ ...ctx, key: keyName }} labels={labels} leftHanded={leftHanded} />
      )}
    </section>
  )
}
