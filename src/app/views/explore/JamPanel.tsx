import { useId, useMemo } from 'react'
import type { Setup } from '../../../domain/types.ts'
import { describeSetup, retunePlan, setupsFor } from '../../../theory/index.ts'
import type { ModeId, ModeKeyInfo } from '../../../theory/index.ts'
import { updateSettings } from '../../settingsStore.ts'
import styles from './Explore.module.css'
import { DRONE_ROLE, droneCheck, jamRow, jamSettings, keyModeTitle, sameSetup } from './keys.ts'
import k from './Keys.module.css'

interface Props {
  info: ModeKeyInfo
  mode: ModeId
  /** The board's current setup, to check its drone and mark the way in use. */
  setup: Setup
}

/** Rows shown before "more ways". */
const SHOWN = 3

/**
 * "Play in A dorian": the ways to get a banjo into this key (tuning, capo, 5th string) and
 * a check of what the current 5th string does over I. "Use this" sets every view's board.
 */
export function JamPanel({ info, mode, setup }: Props) {
  const titleId = useId()
  const ways = useMemo(() => setupsFor(info.key, mode), [info.key, mode])
  const check = droneCheck(setup, info)
  const title = keyModeTitle(info.key, mode)
  const role = DRONE_ROLE[check.drone.role]

  const row = (j: (typeof ways)[number]) => {
    const r = jamRow(j)
    const inUse = sameSetup(setup, j.setup)
    const retune = j.setup.tuning === setup.tuning ? null : retunePlan(setup.tuning, j.setup.tuning).text.replace(/^[^:]*: /, '')
    return (
      <li key={`${j.setup.tuning}:${j.setup.capo}`} className={k.jamRow} data-current={inUse || undefined}>
        <span className={k.jamWhat}>
          <strong>{r.tuning}</strong>
          <span>
            {r.capo} · {r.fifth} · {r.drone}
          </span>
          {retune && <span className={k.jamRetune}>From here: {retune}</span>}
        </span>
        {inUse ? (
          <span className={k.inUse}>✓ In use</span>
        ) : (
          <button type="button" className={styles.small} onClick={() => updateSettings(jamSettings(j))}>
            Use this<span className="visually-hidden">: {describeSetup(j)}</span>
          </button>
        )}
      </li>
    )
  }

  return (
    <section className={k.jam} aria-labelledby={titleId}>
      <h2 id={titleId} className={k.jamTitle}>
        Play in {title}
      </h2>
      <p className={k.jamCheck} data-clash={check.clash || undefined} role="status">
        <span aria-hidden="true">{check.clash ? '⚠' : role.glyph}</span> Now: {check.text}
      </p>
      {ways.length === 0 ? (
        <p className={k.jamNone}>No tuning here reaches {title} with a capo at 0–7 and its 5th string on 1 or 5.</p>
      ) : (
        <>
          <ul className={k.jamList} role="list">
            {ways.slice(0, SHOWN).map(row)}
          </ul>
          {ways.length > SHOWN && (
            <details className={k.jamMore}>
              <summary>
                {ways.length - SHOWN} more way{ways.length - SHOWN === 1 ? '' : 's'}
              </summary>
              <ul className={k.jamList} role="list">
                {ways.slice(SHOWN).map(row)}
              </ul>
            </details>
          )}
        </>
      )}
    </section>
  )
}
