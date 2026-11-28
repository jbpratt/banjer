import { IN_TUNE_CENTS, NEEDLE_CENTS, centsDisplay } from './tune.ts'
import styles from './Tune.module.css'

const TICKS = [-50, -25, 0, 25, 50]

/**
 * A cents needle from 50¢ flat to 50¢ sharp with a bracketed ±3¢ in-tune zone. Being in
 * tune shows as a shape (the needle becomes a ring inside the brackets) and in words.
 */
export function Needle({ cents, live }: { cents: number | null; live: boolean }) {
  const d = cents === null ? null : centsDisplay(cents)
  const x = (c: number) => `${50 + (c / NEEDLE_CENTS) * 50}%`
  return (
    <div className={styles.needleWrap} data-idle={d === null || undefined} data-held={(d !== null && !live) || undefined}>
      <div className={styles.scale} aria-hidden="true">
        <span className={styles.zone} style={{ insetInlineStart: x(-IN_TUNE_CENTS), insetInlineEnd: x(-IN_TUNE_CENTS) }} />
        {TICKS.map((t) => (
          <span key={t} className={styles.tick} data-zero={t === 0 || undefined} style={{ insetInlineStart: x(t) }}>
            <span className={styles.tickLabel}>{t === 0 ? '0' : t > 0 ? `+${t}` : `−${-t}`}</span>
          </span>
        ))}
        {d && (
          <span
            className={d.inTune ? styles.pointerInTune : styles.pointer}
            data-off={d.offScale || undefined}
            style={{ insetInlineStart: x(d.needle * NEEDLE_CENTS) }}
          />
        )}
        <span className={styles.flatEnd}>♭ flat</span>
        <span className={styles.sharpEnd}>sharp ♯</span>
      </div>
      <p className={styles.readout}>
        {d ? (
          <>
            <span className={styles.readoutIcon} aria-hidden="true">
              {d.inTune ? '✓' : d.cents > 0 ? '▼' : '▲'}
            </span>
            <strong>{d.word}</strong>
            {!d.inTune && <span className={styles.muted}> · {d.text} · {d.advice}</span>}
            {!live && <span className={styles.muted}> (last reading)</span>}
          </>
        ) : (
          <span className={styles.muted}>Pluck the string and let it ring.</span>
        )}
      </p>
    </div>
  )
}
