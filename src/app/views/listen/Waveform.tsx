import { useEffect, useRef, useState } from 'react'
import type { KeyboardEvent, PointerEvent } from 'react'
import { peaks } from '../../../audio/index.ts'
import type { LoopRegion } from '../../../audio/index.ts'
import { REGION, dragRegion, formatTime, hitTest, nudgeRegion, spokenTime, timeToX, xToTime } from './listen.ts'
import type { Grab } from './listen.ts'
import styles from './Listen.module.css'

interface Props {
  samples: Float32Array
  sampleRate: number
  region: LoopRegion
  /** A finished edit: a drag released, or a key press on a handle. */
  onRegion: (region: LoopRegion) => void
  /** Where the loop is, seconds, or null when silent. Polled per frame while `playing`. */
  position: () => number | null
  playing: boolean
}

interface Drag {
  grab: Grab
  from: LoopRegion
  t0: number
  x0: number
  moved: boolean
}

const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches

/**
 * The whole recording as a waveform, with the loop region over it: drag an edge (A or B) to
 * move it, drag inside to slide the region, or drag across empty wave for a new one. Both
 * edges are sliders for the keyboard. Edits are handed up on release, so a drag renders once.
 */
export function Waveform({ samples, sampleRate, region, onRegion, position, playing }: Props) {
  const wrap = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const head = useRef<HTMLDivElement>(null)
  const drag = useRef<Drag | null>(null)
  const [width, setWidth] = useState(0)
  const [preview, setPreview] = useState<LoopRegion | null>(null)
  const [capped, setCapped] = useState(false)
  const [scheme, setScheme] = useState(0)
  const duration = samples.length / sampleRate
  const shown = preview ?? region

  useEffect(() => {
    const el = wrap.current
    if (!el) return
    const ro = new ResizeObserver(() => setWidth(el.clientWidth))
    ro.observe(el)
    setWidth(el.clientWidth)
    return () => ro.disconnect()
  }, [])

  // Redraw when the theme flips (system scheme or the app's data-theme), for the wave color.
  useEffect(() => {
    const bump = () => setScheme((n) => n + 1)
    const mq = matchMedia('(prefers-color-scheme: dark)')
    mq.addEventListener('change', bump)
    const mo = new MutationObserver(bump)
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    return () => {
      mq.removeEventListener('change', bump)
      mo.disconnect()
    }
  }, [])

  useEffect(() => {
    const c = canvas.current
    if (!c || width <= 0) return
    const dpr = window.devicePixelRatio || 1
    const w = Math.round(width * dpr)
    const h = Math.round(c.clientHeight * dpr)
    c.width = w
    c.height = h
    const g = c.getContext('2d')
    if (!g) return
    g.clearRect(0, 0, w, h)
    g.fillStyle = getComputedStyle(c).color
    const p = peaks(samples, w)
    let top = 0
    for (let i = 0; i < w; i++) top = Math.max(top, Math.abs(p.min[i]!), Math.abs(p.max[i]!))
    const scale = top > 0 ? (h / 2) * (0.95 / top) : 0
    const mid = h / 2
    for (let i = 0; i < w; i++) {
      const y0 = mid - p.max[i]! * scale
      const y1 = mid - p.min[i]! * scale
      g.fillRect(i, y0, 1, Math.max(1, y1 - y0))
    }
  }, [samples, width, scheme])

  // The playhead: moved by style per frame (no re-render), or a few times a second with
  // reduced motion, so it steps instead of sweeping.
  useEffect(() => {
    const el = head.current
    if (!el) return
    if (!playing || width <= 0) {
      el.hidden = true
      return
    }
    let raf = 0
    let timer = 0
    const draw = () => {
      const t = position()
      el.hidden = t === null
      if (t !== null) el.style.transform = `translateX(${timeToX(t, width, duration)}px)`
    }
    if (reducedMotion()) {
      draw()
      timer = window.setInterval(draw, 500)
    } else {
      const frame = () => {
        draw()
        raf = requestAnimationFrame(frame)
      }
      raf = requestAnimationFrame(frame)
    }
    return () => {
      cancelAnimationFrame(raf)
      clearInterval(timer)
    }
  }, [playing, width, duration, position])

  const localX = (e: PointerEvent) => e.clientX - (wrap.current?.getBoundingClientRect().left ?? 0)

  const onDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || width <= 0) return
    const x = localX(e)
    const target = e.target as HTMLElement
    const edge = target.dataset.edge as 'start' | 'end' | undefined
    const grab = edge ?? hitTest(x, region, width, duration)
    drag.current = { grab, from: region, t0: xToTime(x, width, duration), x0: x, moved: false }
    e.currentTarget.setPointerCapture(e.pointerId)
    if (edge) (target as HTMLElement).focus()
  }

  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current
    if (!d) return
    const x = localX(e)
    if (!d.moved && Math.abs(x - d.x0) < 4) return
    d.moved = true
    const r = dragRegion(d.grab, d.from, d.t0, xToTime(x, width, duration), duration)
    setPreview(r.region)
    setCapped(r.capped && r.region.end - r.region.start >= REGION.max - 1e-6)
  }

  const onUp = () => {
    const d = drag.current
    drag.current = null
    if (d?.moved && preview) onRegion(preview)
    setPreview(null)
  }

  const onKey = (edge: 'start' | 'end') => (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 1 : 0.1
    const delta =
      e.key === 'ArrowLeft' || e.key === 'ArrowDown'
        ? -step
        : e.key === 'ArrowRight' || e.key === 'ArrowUp'
          ? step
          : e.key === 'PageDown'
            ? -5
            : e.key === 'PageUp'
              ? 5
              : e.key === 'Home'
                ? -Infinity
                : e.key === 'End'
                  ? Infinity
                  : 0
    if (delta === 0) return
    e.preventDefault()
    const r = nudgeRegion(region, edge, Number.isFinite(delta) ? delta : delta < 0 ? -duration : duration, duration)
    setCapped(r.capped && r.region.end - r.region.start >= REGION.max - 1e-6)
    if (r.region.start !== region.start || r.region.end !== region.end) onRegion(r.region)
  }

  const a = timeToX(shown.start, width, duration)
  const b = timeToX(shown.end, width, duration)
  const len = shown.end - shown.start

  const handle = (edge: 'start' | 'end') => {
    const t = shown[edge]
    const letter = edge === 'start' ? 'A' : 'B'
    return (
      <div
        className={styles.handle}
        data-edge={edge}
        role="slider"
        tabIndex={0}
        aria-label={`Loop ${edge} (${letter})`}
        aria-valuemin={0}
        aria-valuemax={Math.round(duration * 10) / 10}
        aria-valuenow={Math.round(t * 10) / 10}
        aria-valuetext={formatTime(t)}
        aria-orientation="horizontal"
        style={{ transform: `translateX(${edge === 'start' ? a : b}px)` }}
        onKeyDown={onKey(edge)}
      >
        <span className={styles.handleTab} data-edge={edge} aria-hidden="true">
          {letter}
        </span>
      </div>
    )
  }

  return (
    <div className={styles.wave}>
      <div
        ref={wrap}
        className={styles.waveArea}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
      >
        <canvas ref={canvas} className={styles.canvas} aria-hidden="true" />
        <div className={styles.region} style={{ transform: `translateX(${a}px)`, width: `${Math.max(1, b - a)}px` }} aria-hidden="true" />
        <div ref={head} className={styles.playhead} hidden aria-hidden="true" />
        {handle('start')}
        {handle('end')}
      </div>
      <p className={styles.readout}>
        <span>
          A {formatTime(shown.start)} · B {formatTime(shown.end)}
        </span>
        <span className={styles.muted}>
          {len.toFixed(1)} s of {formatTime(duration)}
          <span className="visually-hidden"> ({spokenTime(len)} loop)</span>
        </span>
      </p>
      <p className={styles.capNote} role="status">
        {capped ? `Loops stop at ${REGION.max} s: that edge won't go further.` : ''}
      </p>
    </div>
  )
}
