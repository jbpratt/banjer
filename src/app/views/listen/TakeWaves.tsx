import { useEffect, useRef, useState } from 'react'
import { peaks } from '../../../audio/index.ts'
import type { LoopRegion } from '../../../audio/index.ts'
import styles from './Listen.module.css'

interface Props {
  /** The take as it plays (after line-up). */
  take: Float32Array
  sampleRate: number
  /** The loop the take was made over, tiled once per pass above it; null for a free take. */
  source: { samples: Float32Array; sampleRate: number; region: LoopRegion; passes: number } | null
  /** Seconds into the take being heard, or null. Polled per frame while `playing`. */
  position: () => number | null
  playing: boolean
}

function draw(c: HTMLCanvasElement, cols: { min: Float32Array; max: Float32Array }) {
  const dpr = window.devicePixelRatio || 1
  const w = Math.round(c.clientWidth * dpr)
  const h = Math.round(c.clientHeight * dpr)
  c.width = w
  c.height = h
  const g = c.getContext('2d')
  if (!g) return
  g.clearRect(0, 0, w, h)
  g.fillStyle = getComputedStyle(c).color
  const mid = h / 2
  for (let x = 0; x < cols.min.length; x++) {
    const top = mid - cols.max[x]! * mid
    const bottom = mid - cols.min[x]! * mid
    g.fillRect(x, top, 1, Math.max(1, bottom - top))
  }
}

/** The loop (tiled per pass) over the take, on one time axis, with a shared playhead. */
export function TakeWaves({ take, sampleRate, source, position, playing }: Props) {
  const wrap = useRef<HTMLDivElement>(null)
  const top = useRef<HTMLCanvasElement>(null)
  const bottom = useRef<HTMLCanvasElement>(null)
  const head = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const duration = take.length / sampleRate

  useEffect(() => {
    const el = wrap.current
    if (!el) return
    const ro = new ResizeObserver(() => setWidth(el.clientWidth))
    ro.observe(el)
    setWidth(el.clientWidth)
    return () => ro.disconnect()
  }, [])

  useEffect(() => {
    if (width <= 0) return
    const dpr = window.devicePixelRatio || 1
    const cols = Math.round(width * dpr)
    if (bottom.current) draw(bottom.current, peaks(take, cols))
    if (top.current && source) {
      const { samples, sampleRate: sr, region, passes } = source
      const per = Math.max(1, Math.round(cols / passes))
      const one = peaks(samples, per, region.start * sr, region.end * sr)
      const min = new Float32Array(cols)
      const max = new Float32Array(cols)
      for (let x = 0; x < cols; x++) {
        min[x] = one.min[x % per]!
        max[x] = one.max[x % per]!
      }
      draw(top.current, { min, max })
    }
  }, [take, source, width])

  useEffect(() => {
    const el = head.current
    if (!el) return
    if (!playing) {
      el.hidden = true
      return
    }
    let raf = 0
    const frame = () => {
      const p = position()
      if (p === null || duration <= 0) el.hidden = true
      else {
        el.hidden = false
        el.style.transform = `translateX(${(Math.min(1, Math.max(0, p / duration)) * width).toFixed(1)}px)`
      }
      raf = requestAnimationFrame(frame)
    }
    raf = requestAnimationFrame(frame)
    return () => cancelAnimationFrame(raf)
  }, [playing, position, duration, width])

  return (
    <div className={styles.takeWaves} ref={wrap}>
      {source && (
        <div className={styles.takeLane}>
          <span className={styles.laneLabel}>Loop</span>
          <canvas ref={top} className={styles.canvas} aria-hidden="true" />
        </div>
      )}
      <div className={styles.takeLane} data-take>
        <span className={styles.laneLabel}>Take</span>
        <canvas ref={bottom} className={styles.canvas} aria-hidden="true" />
      </div>
      <div ref={head} className={styles.playhead} hidden />
    </div>
  )
}
