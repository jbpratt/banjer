import { useEffect, useMemo, useRef, useState } from 'react'
import type { PDFDocumentProxy } from 'pdfjs-dist'
// Only the worker's URL: pdf.js itself loads on first use, never with the app.
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import type { TabMeasure } from '../../../domain/types.ts'
import { lineCrop, lineOf } from './original.ts'
import type { Crop } from './original.ts'
import type { OriginalProps } from './tabTypes.ts'
import styles from './Tabs.module.css'

let pdfjs: Promise<typeof import('pdfjs-dist')> | null = null

function loadPdfjs() {
  pdfjs ??= import('pdfjs-dist').then((m) => {
    if (!m.GlobalWorkerOptions.workerSrc) m.GlobalWorkerOptions.workerSrc = workerUrl
    return m
  })
  return pdfjs
}

/** Printed digits at ≥ 14 px: TablEdit's are about 7 pt, so at least 2 px per point. */
const MIN_SCALE = 2
const MAX_SCALE = 3

type Status = { kind: 'loading' } | { kind: 'ready'; doc: PDFDocumentProxy } | { kind: 'gone' } | { kind: 'none' } | { kind: 'error' }

interface Drawn {
  key: string
  crop: Crop
  scale: number
  canvas: HTMLCanvasElement
}

async function draw(doc: PDFDocumentProxy, page: number, line: readonly TabMeasure[], width: number): Promise<Omit<Drawn, 'key'>> {
  const p = await doc.getPage(page)
  const base = p.getViewport({ scale: 1 })
  const crop = lineCrop(line, { width: base.width, height: base.height })
  const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, width / crop.width))
  const dpr = window.devicePixelRatio || 1
  const px = scale * dpr
  const canvas = document.createElement('canvas')
  canvas.width = Math.ceil(crop.width * px)
  canvas.height = Math.ceil(crop.height * px)
  await p.render({ canvas, viewport: p.getViewport({ scale: px }), transform: [1, 0, 0, 1, -crop.x * px, -crop.y * px] }).promise
  return { crop, scale, canvas }
}

/**
 * The printed staff line holding the current measure, cropped from the stored PDF, with the
 * same measure outlined. Click a measure to seek to it. A visual aid: the text view carries
 * the same facts for a screen reader.
 */
export function Original({ loadPdf, measures, current, loop, onSeekMeasure }: OriginalProps) {
  const hasSource = measures.some((m) => m.source)
  const [status, setStatus] = useState<Status>(hasSource ? { kind: 'loading' } : { kind: 'none' })
  const [drawn, setDrawn] = useState<Drawn | null>(null)
  const stripRef = useRef<HTMLDivElement>(null)
  const holderRef = useRef<HTMLDivElement>(null)
  const cache = useRef(new Map<string, Drawn>())

  // Load the PDF once per mount; drop it on the way out.
  useEffect(() => {
    if (!hasSource) return
    let live = true
    let task: { destroy: () => Promise<void> } | null = null
    void (async () => {
      try {
        const buf = await loadPdf()
        if (!live) return
        if (!buf) return setStatus({ kind: 'gone' })
        const lib = await loadPdfjs()
        // Left while pdf.js loaded: open nothing.
        if (!live) return
        const t = lib.getDocument({ data: new Uint8Array(buf) })
        task = t
        const doc = await t.promise
        if (live) setStatus({ kind: 'ready', doc })
        else void t.destroy()
      } catch {
        if (live) setStatus({ kind: 'error' })
      }
    })()
    return () => {
      live = false
      void task?.destroy()
      cache.current.clear()
    }
  }, [loadPdf, hasSource])

  const line = useMemo(() => lineOf(measures, current ?? 0), [measures, current])
  const lineKey = line ? `${line.page}:${line.staff}` : null

  // Draw the line when the playhead crosses into another one: an instant swap.
  useEffect(() => {
    if (status.kind !== 'ready' || !line || !lineKey) return
    const hit = cache.current.get(lineKey)
    if (hit) return setDrawn(hit)
    let live = true
    const width = stripRef.current?.clientWidth ?? 800
    const lineMeasures = line.indexes.map((i) => measures[i]!)
    draw(status.doc, line.page, lineMeasures, width)
      .then((d) => {
        const out = { key: lineKey, ...d }
        cache.current.set(lineKey, out)
        if (live) setDrawn(out)
      })
      .catch(() => {
        if (live) setStatus({ kind: 'error' })
      })
    return () => {
      live = false
    }
  }, [status, lineKey, line, measures])

  useEffect(() => {
    const holder = holderRef.current
    if (holder && drawn && holder.firstChild !== drawn.canvas) holder.replaceChildren(drawn.canvas)
  }, [drawn])

  // Keep the outlined measure in view when the line is wider than the strip.
  useEffect(() => {
    const strip = stripRef.current
    if (!strip || !drawn || current === null) return
    const src = measures[current]?.source
    if (!src || strip.scrollWidth <= strip.clientWidth) return
    const left = (src.x - drawn.crop.x) * drawn.scale
    const right = left + src.width * drawn.scale
    if (left < strip.scrollLeft || right > strip.scrollLeft + strip.clientWidth) strip.scrollLeft = Math.max(0, left - 16)
  }, [drawn, current, measures])

  if (status.kind === 'none') return <p className={styles.muted}>This tab has no printed original to compare.</p>
  if (status.kind === 'gone')
    return (
      <p className={styles.notice} role="status">
        The original PDF is gone from this browser. Open it again to compare.
      </p>
    )
  if (status.kind === 'error') return <p className={styles.muted}>Couldn’t draw the original PDF.</p>
  if (!line) return <p className={styles.muted}>This measure has no place in the printed original.</p>

  const shown = drawn && drawn.key === lineKey ? drawn : null
  const first = measures[line.indexes[0]!]!
  const last = measures[line.indexes[line.indexes.length - 1]!]!
  const label = `Original PDF, page ${line.page}, measures ${first.number} to ${last.number}${
    current !== null && measures[current] ? `; measure ${measures[current].number} outlined.` : '.'
  }`

  return (
    <div className={styles.original}>
      <div className={styles.strip} ref={stripRef}>
        {shown ? (
          <div className={styles.paper} style={{ width: shown.crop.width * shown.scale, height: shown.crop.height * shown.scale }}>
            <div ref={holderRef} role="img" aria-label={label} style={{ width: '100%', height: '100%' }} />
            <div aria-hidden="true">
              {line.indexes.map((i) => {
                const src = measures[i]!.source!
                const c = shown.crop
                const inLoop = loop ? i >= loop.start && i <= loop.end : false
                return (
                  <button
                    key={i}
                    type="button"
                    tabIndex={-1}
                    className={styles.box}
                    data-current={i === current || undefined}
                    data-loop={inLoop || undefined}
                    style={{
                      left: `${((src.x - c.x) / c.width) * 100}%`,
                      top: `${((src.y - c.y) / c.height) * 100}%`,
                      width: `${(src.width / c.width) * 100}%`,
                      height: `${(src.height / c.height) * 100}%`,
                    }}
                    onClick={() => onSeekMeasure?.(i)}
                  >
                    {i === current && <span className={styles.boxLabel}>m. {measures[i]!.number}</span>}
                  </button>
                )
              })}
            </div>
          </div>
        ) : (
          <p className={styles.muted} style={{ padding: 'var(--space-3)' }}>
            Drawing the original…
          </p>
        )}
      </div>
    </div>
  )
}
