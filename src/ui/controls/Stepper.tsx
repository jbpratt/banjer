import type { ReactNode } from 'react'
import styles from './Stepper.module.css'

export interface StepperProps {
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
  /** Shown under the row, e.g. "same as capo 4 · sounds in B". */
  detail?: ReactNode
}

/** "+2", "0", "−3": a signed number with a real minus sign. */
const signed = (n: number) => (n > 0 ? `+${n}` : n < 0 ? `−${-n}` : '0')

/** − slider + with the value shown and a reset, like the metronome's tempo row. */
export function Stepper({ id, label, unit, short, min, max, step, value, onChange, detail }: StepperProps) {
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
      {detail !== undefined && <p className={styles.detail}>{detail}</p>}
    </div>
  )
}
