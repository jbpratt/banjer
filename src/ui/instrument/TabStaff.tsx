import { Fragment, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { MODES, STRINGS, openMidi, pitchClass, prettyNote, spell } from '../../theory/index.ts'
import { useElementWidth, usePrefersReducedMotion } from './hooks.ts'
import {
  eventAt,
  eventBox,
  eventWords,
  hitTest,
  layoutStaff,
  staffMetrics,
  stepCursor,
  xAt,
  type ArcBox,
  type BarBox,
  type LineBox,
  type StaffLayout,
  type StaffMetrics,
} from './tabLayout.ts'
import type { TabCursor, TabStaffProps } from './types.ts'
import styles from './TabStaff.module.css'

/** Before the first measure, lay out at a typical desktop width so the first paint is close. */
const FALLBACK_WIDTH = 960

type Range = { from: number; to: number }

/** A measure range split into one span per line it touches. */
function spans(L: StaffLayout, r: Range): { line: LineBox; x1: number; x2: number; first: boolean; last: boolean }[] {
  const from = Math.max(0, Math.min(r.from, r.to))
  const to = Math.min(L.measures.length - 1, Math.max(r.from, r.to))
  const out: { line: LineBox; x1: number; x2: number; first: boolean; last: boolean }[] = []
  for (let i = from; i <= to; i++) {
    const b = L.measures[i]!
    const prev = out[out.length - 1]
    if (prev && prev.line.index === b.line) prev.x2 = b.x + b.width
    else out.push({ line: L.lines[b.line]!, x1: b.x, x2: b.x + b.width, first: i === from, last: false })
  }
  const last = out[out.length - 1]
  if (last) last.last = true
  return out
}

function Bar({ bar, line, M }: { bar: BarBox; line: LineBox; M: StaffMetrics }) {
  const y1 = line.stringY[0]
  const y5 = line.stringY[4]
  const thin = (x: number) => <line className={styles.bar} x1={x} x2={x} y1={y1} y2={y5} />
  const thick = (x: number) => <rect className={styles.barThick} x={x - 2} y={y1 - 0.75} width={4} height={y5 - y1 + 1.5} />
  const dots = (x: number) => {
    const a = (line.stringY[1] + line.stringY[2]) / 2
    const b = (line.stringY[2] + line.stringY[3]) / 2
    const r = M.compact ? 2.25 : 2.75
    return (
      <>
        <circle className={styles.repeatDot} cx={x} cy={a} r={r} />
        <circle className={styles.repeatDot} cx={x} cy={b} r={r} />
      </>
    )
  }
  const x = bar.x
  switch (bar.kind) {
    case 'single':
      return thin(x)
    case 'final':
      return (
        <>
          {thin(x - 6)}
          {thick(x)}
        </>
      )
    case 'repeatStart':
      return (
        <>
          {thick(x + 2)}
          {thin(x + 7)}
          {dots(x + 12)}
        </>
      )
    case 'repeatEnd':
      return (
        <>
          {dots(x - 12)}
          {thin(x - 7)}
          {thick(x - 2)}
        </>
      )
    case 'repeatBoth':
      return (
        <>
          {dots(x - 10)}
          {thin(x - 5)}
          {thick(x)}
          {thin(x + 5)}
          {dots(x + 10)}
        </>
      )
  }
}

function Arc({ arc, M }: { arc: ArcBox; M: StaffMetrics }) {
  const { x1, x2, y } = arc
  if (arc.kind === 'slide') {
    const d = M.lineGap * 0.2
    const [ya, yb] = arc.rising ? [y + d, y - d] : [y - d, y + d]
    return <line className={styles.arc} x1={x1} x2={x2} y1={arc.openStart ? (ya + yb) / 2 : ya} y2={arc.openEnd ? (ya + yb) / 2 : yb} />
  }
  // A cubic whose controls sit at 4/3 of the height peaks at the arc height.
  const h = M.arcH * (4 / 3)
  const top = y - h
  const path = arc.openEnd
    ? `M ${x1} ${y} C ${x1 + (x2 - x1) * 0.25} ${top} ${x2} ${top} ${x2} ${top + h * 0.2}`
    : arc.openStart
      ? `M ${x1} ${top + h * 0.2} C ${x1} ${top} ${x2 - (x2 - x1) * 0.25} ${top} ${x2} ${y}`
      : `M ${x1} ${y} C ${x1 + 2} ${top} ${x2 - 2} ${top} ${x2} ${y}`
  return (
    <>
      <path className={styles.arc} d={path} />
      {arc.label && (
        <text className={styles.arcLabel} x={arc.openStart ? (x1 + x2) / 2 + 4 : (x1 + x2) / 2} y={y - M.arcH - 3} textAnchor="middle">
          {arc.label}
        </text>
      )}
    </>
  )
}

/** The smallest a fitted staff is drawn: below this its digits get hard to read. */
const MIN_FIT_SCALE = 0.7

/** The nearest ancestor that scrolls vertically on its own, or null for the page. */
function scrollParent(el: Element): HTMLElement | null {
  for (let p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
    const o = getComputedStyle(p).overflowY
    if ((o === 'auto' || o === 'scroll') && p.scrollHeight > p.clientHeight) return p
  }
  return null
}

export function TabStaff({
  measures,
  setup,
  tonality,
  labels = 'degree',
  timeSignature,
  transpose = 0,
  parts,
  cursor,
  playing,
  position,
  loop,
  selection,
  flags,
  onSeek,
  onSelect,
  follow = false,
  coveredTop,
  fitHeight,
  label,
  className,
}: TabStaffProps) {
  const stripRef = useRef<HTMLDivElement>(null)
  const svgRef = useRef<SVGSVGElement>(null)
  const ruleRef = useRef<SVGGElement>(null)
  const reduced = usePrefersReducedMotion()
  const measured = useElementWidth(stripRef)
  const width = measured.width || FALLBACK_WIDTH
  const M = useMemo(() => staffMetrics(width, measured.rem), [width, measured.rem])
  // `k` < 1 draws the staff smaller to fit `fitHeight`: laid out at width / k (more measures per
  // line) and scaled to the real width. Pointer and scroll math converts with it.
  const { L, k } = useMemo(() => {
    const base = layoutStaff(measures, width, M, { parts, flags })
    if (!fitHeight || base.height <= fitHeight) return { L: base, k: 1 }
    for (let k = 0.95; k >= MIN_FIT_SCALE - 1e-9; k -= 0.05) {
      const scaled = layoutStaff(measures, width / k, M, { parts, flags })
      if (scaled.height * k <= fitHeight) return { L: scaled, k }
    }
    return { L: base, k: 1 }
  }, [measures, width, M, parts, flags, fitHeight])
  const [said, setSaid] = useState('')
  const ctx = useMemo(
    () => ({ setup, tonality, labels, transpose, ...(timeSignature ? { timeSignature } : {}) }),
    [setup, tonality, labels, transpose, timeSignature],
  )

  const cur = cursor ? eventBox(L, cursor) : null
  const curLine = cur ? L.lines[cur.line] : undefined
  const ruleTop = -M.digitSize * 0.38 - 12
  const ruleBottom = (line: LineBox) => line.stemBottom - line.stringY[0] + 2

  // The heard position, polled per frame while playing. It moves the rule directly (no
  // re-render); under reduced motion it snaps to each event instead of travelling.
  useEffect(() => {
    const el = ruleRef.current
    if (!el || !playing || !position) return
    let raf = 0
    const frame = () => {
      const p = position()
      const box = p ? L.measures[p.measure] : undefined
      const m = p ? measures[p.measure] : undefined
      if (p && box && m) {
        const ei = reduced ? eventAt(m, p.tick) : null
        const x = reduced ? (ei === null ? box.xs[0]! : (eventBox(L, { measure: p.measure, event: ei })?.x ?? box.xs[0]!)) : xAt(L, p.measure, p.tick)!
        el.setAttribute('transform', `translate(${x} ${L.lines[box.line]!.stringY[0]})`)
        el.style.visibility = ''
      } else if (!cur) el.style.visibility = 'hidden'
      raf = requestAnimationFrame(frame)
    }
    frame()
    return () => cancelAnimationFrame(raf)
  }, [playing, position, L, measures, reduced, cur])

  // Page turns: when play moves onto a new line, bring that line to the top of what's visible
  // (under anything covering the top), so the lines after it show below.
  const followLine = playing && follow && cur ? cur.line : null
  const coveredRef = useRef(coveredTop)
  coveredRef.current = coveredTop
  useEffect(() => {
    if (followLine === null) return
    const svg = svgRef.current
    const line = L.lines[followLine]
    if (!svg || !line) return
    // The page, or a scrolling box the staff sits in (an expanded view).
    const scroller = scrollParent(svg)
    const view = scroller ? scroller.getBoundingClientRect() : { top: 0, bottom: window.innerHeight }
    const top = svg.getBoundingClientRect().top + line.labelTop * k
    const bottom = svg.getBoundingClientRect().top + (line.stemBottom + M.footH) * k
    const covered = Math.max(view.top, coveredRef.current?.() ?? 0)
    const gap = 8
    // Already in place (or the whole line fits where it is and the next one shows too)? Leave it.
    if (top >= covered && top <= covered + gap * 3) return
    const lineH = bottom - top
    if (top >= covered && bottom + lineH <= view.bottom) return
    ;(scroller ?? window).scrollBy({ top: top - covered - gap, behavior: reduced ? 'auto' : 'smooth' })
  }, [followLine, L, k, M.footH, reduced])

  // ── Pointer: click to seek, drag or Shift-click to select measures ──────────
  const drag = useRef<{ from: number; x0: number; y0: number; hit: { measure: number; event: number | null }; moved: boolean } | null>(null)
  const anchor = useRef<{ anchor: number; head: number } | null>(null)

  const local = (e: PointerEvent) => {
    const r = svgRef.current?.getBoundingClientRect()
    return r ? { x: (e.clientX - r.left) / k, y: (e.clientY - r.top) / k } : { x: 0, y: 0 }
  }
  const measureStart = (mi: number): TabCursor | null => {
    const m = measures[mi]
    if (!m || m.events.length === 0) return null
    let best = 0
    m.events.forEach((e, i) => {
      if (e.tick < m.events[best]!.tick) best = i
    })
    return { measure: mi, event: best }
  }
  const select = (r: Range) => {
    anchor.current = { anchor: r.from, head: r.to }
    onSelect?.({ from: Math.min(r.from, r.to), to: Math.max(r.from, r.to) })
  }

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    const p = local(e)
    const hit = hitTest(L, p.x, p.y)
    if (!hit) return
    if (e.shiftKey && onSelect) {
      e.preventDefault()
      const from = anchor.current?.anchor ?? selection?.from ?? cursor?.measure ?? hit.measure
      select({ from, to: hit.measure })
      return
    }
    drag.current = { from: hit.measure, x0: p.x, y0: p.y, hit, moved: false }
    e.currentTarget.setPointerCapture(e.pointerId)
  }
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current
    if (!d || !onSelect) return
    const p = local(e)
    if (!d.moved && Math.hypot(p.x - d.x0, p.y - d.y0) < 8) return
    const hit = hitTest(L, p.x, p.y)
    if (!hit) return
    if (!d.moved && hit.measure === d.from && Math.abs(p.x - d.x0) < 24) return
    d.moved = true
    select({ from: d.from, to: hit.measure })
  }
  const onPointerUp = () => {
    const d = drag.current
    drag.current = null
    if (!d || d.moved) return
    const at = d.hit.event !== null ? { measure: d.hit.measure, event: d.hit.event } : measureStart(d.hit.measure)
    if (at) {
      anchor.current = null
      onSeek?.(at)
    }
  }

  // ── Keyboard: one tab stop, the cursor moves by arrows ──────────────────────
  const announce = (text: string) => setSaid((s) => (s === text ? `${text} ` : text))
  const seek = (at: TabCursor | null) => {
    if (!at) return
    anchor.current = null
    onSeek?.(at)
    announce(eventWords(measures, at, ctx))
  }
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return
    const k = e.key
    if (e.shiftKey && (k === 'ArrowLeft' || k === 'ArrowRight')) {
      if (!onSelect) return
      e.preventDefault()
      const a = anchor.current ?? { anchor: selection?.from ?? cursor?.measure ?? 0, head: selection?.to ?? cursor?.measure ?? 0 }
      const head = Math.max(0, Math.min(measures.length - 1, a.head + (k === 'ArrowLeft' ? -1 : 1)))
      select({ from: a.anchor, to: head })
      const lo = measures[Math.min(a.anchor, head)]?.number
      const hi = measures[Math.max(a.anchor, head)]?.number
      announce(lo === hi ? `Selected measure ${lo}` : `Selected measures ${lo} to ${hi}`)
      return
    }
    const loopStart = loop ? measureStart(Math.min(loop.from, loop.to)) : null
    const loopEnd = loop ? stepCursor(measures.slice(0, Math.max(loop.from, loop.to) + 1), null, 'last') : null
    const move =
      k === 'ArrowLeft'
        ? stepCursor(measures, cursor, 'prev')
        : k === 'ArrowRight'
          ? stepCursor(measures, cursor, 'next')
          : k === 'Home'
            ? (loopStart ?? stepCursor(measures, cursor, 'first'))
            : k === 'End'
              ? (loopEnd ?? stepCursor(measures, cursor, 'last'))
              : k === 'PageUp'
                ? stepCursor(measures, cursor, 'prevMeasure')
                : k === 'PageDown'
                  ? stepCursor(measures, cursor, 'nextMeasure')
                  : undefined
    if (move === undefined) return
    e.preventDefault()
    seek(move)
  }

  // ── Drawing ─────────────────────────────────────────────────────────────────
  const inLoop = (mi: number) => !!loop && mi >= Math.min(loop.from, loop.to) && mi <= Math.max(loop.from, loop.to)
  const minor = tonality ? MODES[tonality.mode].minor : false
  const names = STRINGS.map((s) => {
    const pc = pitchClass(openMidi(setup, s) + transpose)
    const n = prettyNote(tonality ? spell(pc, tonality.tonic, minor) : spell(pc))
    return s === 5 ? n.toLowerCase() : n
  })
  const loopSpans = loop ? spans(L, loop) : []
  const selSpans = selection ? spans(L, selection) : []
  const selLabel = selection
    ? (() => {
        const a = measures[Math.min(selection.from, selection.to)]?.number
        const b = measures[Math.max(selection.from, selection.to)]?.number
        return a === b ? `m. ${a}` : `m. ${a}–${b}`
      })()
    : ''

  return (
    <figure className={[styles.figure, className].filter(Boolean).join(' ')} data-compact={M.compact || undefined}>
      <div
        ref={stripRef}
        className={styles.strip}
        tabIndex={0}
        role="group"
        aria-roledescription="tab staff"
        aria-label={label}
        aria-keyshortcuts="ArrowLeft ArrowRight Home End PageUp PageDown Shift+ArrowLeft Shift+ArrowRight"
        onKeyDown={onKeyDown}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={() => (drag.current = null)}
      >
        <svg ref={svgRef} className={styles.svg} width={width} height={L.height * k} viewBox={`0 0 ${width / k} ${L.height}`} aria-hidden="true">
          {/* Loop band, selection outline */}
          {loopSpans.map((s) => (
            <g key={`loop-${s.line.index}`}>
              <rect className={styles.loopBand} x={s.x1} y={s.line.labelTop} width={s.x2 - s.x1} height={s.line.stemBottom + 4 - s.line.labelTop} rx={4} />
              {s.first && <path className={styles.loopBracket} d={`M ${s.x1 + 7} ${s.line.labelTop + 1} H ${s.x1 + 1} V ${s.line.labelTop + M.labelH}`} />}
              {s.last && <path className={styles.loopBracket} d={`M ${s.x2 - 7} ${s.line.labelTop + 1} H ${s.x2 - 1} V ${s.line.labelTop + M.labelH}`} />}
            </g>
          ))}
          {playing && cur && <rect className={styles.band} x={cur.column.x} y={cur.column.y} width={cur.column.w} height={cur.column.h} rx={4} />}

          {L.lines.map((line) => {
            const last = L.measures[line.measures[line.measures.length - 1]!]!
            const x1 = last.x + last.width
            return (
              <g key={line.index}>
                {line.stringY.map((y, i) => (
                  <line key={i} className={styles.string} x1={line.x0} x2={x1} y1={y} y2={y} />
                ))}
                {line.index === 0 &&
                  line.stringY.map((y, i) => (
                    <text key={i} className={styles.name} x={M.inset / 2 - 1} y={y} textAnchor="middle" dominantBaseline="central" fontSize={M.smallSize}>
                      {names[i]}
                    </text>
                  ))}
              </g>
            )
          })}

          {L.bars.map((b, i) => (
            <Bar key={i} bar={b} line={L.lines[b.line]!} M={M} />
          ))}

          {L.voltas.map((v, i) => (
            <g key={i}>
              <path
                className={styles.volta}
                d={`M ${v.x1} ${v.hookLeft ? v.y + M.voltaH * 0.6 : v.y} V ${v.y} H ${v.x2} ${v.hookRight ? `V ${v.y + M.voltaH * 0.6}` : ''}`}
              />
              {v.label && (
                <text className={styles.voltaLabel} x={v.x1 + 5} y={v.y + M.smallSize + 1} fontSize={M.smallSize}>
                  {v.label}
                </text>
              )}
            </g>
          ))}

          <g fontSize={M.smallSize}>
            {L.numbers.map((n) => (
              <text key={n.measure} className={styles.number} x={n.x} y={n.y}>
                {n.text}
              </text>
            ))}
            {L.flags.map((f) => (
              <g key={f.measure} className={styles.flag}>
                <text x={f.x} y={f.y}>
                  ⚠
                </text>
                <title>{f.text}</title>
              </g>
            ))}
            {L.parts.map((p) => (
              <g key={p.measure} className={styles.part}>
                <rect x={p.x} y={p.y - M.smallSize + 0.5} width={p.w} height={M.smallSize + 4} rx={2} />
                <text x={p.x + p.w / 2} y={p.y} textAnchor="middle">
                  {p.text}
                </text>
              </g>
            ))}
          </g>

          {selSpans.map((s) => (
            <g key={`sel-${s.line.index}`}>
              <rect className={styles.selection} x={s.x1 + 1} y={s.line.labelTop + 1} width={s.x2 - s.x1 - 2} height={s.line.stemBottom + 3 - s.line.labelTop} rx={4} />
              {s.first && (
                <text className={styles.selLabel} x={s.x2 - 6} y={s.line.labelBaseline} textAnchor="end" fontSize={M.smallSize}>
                  {selLabel}
                </text>
              )}
            </g>
          ))}

          {/* Playhead: solid and travelling while playing; dashed "play starts here" when stopped.
              Under the notes, so the knockouts keep the digits readable. */}
          {cur && curLine && !playing && (
            <line className={styles.ruleStopped} x1={cur.x} x2={cur.x} y1={curLine.stringY[0] + ruleTop} y2={curLine.stemBottom + 2} />
          )}
          {playing && (cur || position) && (
            <g ref={ruleRef} className={styles.rule} transform={cur && curLine ? `translate(${cur.x} ${curLine.stringY[0]})` : undefined} style={cur ? undefined : { visibility: 'hidden' }}>
              <line x1={0} x2={0} y1={ruleTop} y2={ruleBottom(curLine ?? L.lines[0]!)} />
              <path d={`M -5 ${ruleTop - 7} h 10 l -5 7 z`} />
            </g>
          )}
          {/* Notes: knockout, digit, circle; stems, flags, dots; brush brackets */}
          <g fontSize={M.digitSize}>
            {L.measures.map((box) =>
              box.events.map((ev) => {
                const now = playing && cursor?.measure === ev.measure && cursor.event === ev.event
                const knock = now ? styles.knockNow : inLoop(ev.measure) ? styles.knockLoop : styles.knock
                const line = L.lines[ev.line]!
                return (
                  <g key={`${ev.measure}-${ev.event}`} className={now ? styles.now : undefined}>
                    {ev.notes.map((n) => (
                      <Fragment key={n.string}>
                        <rect className={knock} x={n.knock.x} y={n.knock.y} width={n.knock.w} height={n.knock.h} rx={2} />
                        {n.circled && <circle className={styles.circle} cx={n.x} cy={n.y} r={M.digitSize * 0.56} />}
                        <text className={styles.digit} x={n.x} y={n.y} textAnchor="middle" dominantBaseline="central" fontSize={n.circled ? M.digitSize * 0.82 : undefined}>
                          {n.text}
                        </text>
                      </Fragment>
                    ))}
                    {ev.stem && <line className={styles.stem} x1={ev.x} x2={ev.x} y1={ev.stem.y1} y2={ev.stem.y2} />}
                    {ev.stem &&
                      Array.from({ length: ev.flag }, (_, k) => {
                        const y = ev.stem!.y2 - k * M.beamGap
                        return <path key={k} className={styles.stem} d={`M ${ev.x} ${y} q ${M.charW * 0.55} -2 ${M.charW * 0.75} -${M.beamGap * 1.6}`} />
                      })}
                    {ev.dots.map((d, k) => (
                      <circle key={k} className={styles.noteDot} cx={d.x} cy={d.y} r={M.compact ? 1.75 : 2.1} />
                    ))}
                    {ev.brush && (
                      <path className={styles.brush} d={`M ${ev.brush.x + 4} ${ev.brush.y1} H ${ev.brush.x} V ${ev.brush.y2} H ${ev.brush.x + 4}`} />
                    )}
                    {ev.measure === cursor?.measure && ev.event === cursor.event && (
                      <rect className={styles.cursorRing} x={ev.column.x - 2} y={ev.column.y - 2} width={ev.column.w + 4} height={line.stringY[4] + M.digitSize * 0.5 + 4 - ev.column.y} rx={5} />
                    )}
                  </g>
                )
              }),
            )}
          </g>
          {L.beams.map((b, i) => (
            <rect key={i} className={styles.beam} x={b.x1 - 0.6} y={b.y - M.beamW} width={b.x2 - b.x1 + 1.2} height={M.beamW} />
          ))}
          {L.tuplets.map((t, i) => (
            <text key={i} className={styles.tuplet} x={t.x} y={t.y} textAnchor="middle" fontSize={M.smallSize * 0.9}>
              3
            </text>
          ))}
          {L.arcs.map((a, i) => (
            <Arc key={i} arc={a} M={M} />
          ))}

        </svg>
      </div>
      <p className="visually-hidden" role="status" aria-live="polite" aria-atomic="true">
        {said}
      </p>
    </figure>
  )
}
