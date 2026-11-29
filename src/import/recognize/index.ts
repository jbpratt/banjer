// The recognizer: page primitives → Tab (algorithm.md). Pure: no pdf.js, no DOM.
//
// Every tolerance is a multiple of a staff's line spacing `s`, so nothing depends on a page's
// scale or a driver's coordinate system. Anything doubtful becomes a TabWarning.
import type { StringNum, Tab, TabEvent, TabField, TabMeasure, TabNote, TabTechnique, TabWarning } from '../../domain/types.ts'
import { TUNINGS } from '../../theory/tunings.ts'
import { TabReadError } from '../errors.ts'
import type { PdfDoc } from '../pdf/types.ts'
import { findAuthor, findCapo, findFifthRaise, findKey, findTempo, findTuning, isDate, labelsToTuningText, samePcs } from './header.ts'
import { findStaves, prepPage, type Prepped, type Seg, type Staff, type Txt } from './staves.ts'
import { chain, commonest, median, mode, round2 } from './util.ts'

export interface RecognizeOptions {
  /** The file's name, used for the title when none is printed. */
  fileName?: string
}

const TPQ = 48

// ── Internal shapes ────────────────────────────────────────────────────────

interface Digit {
  txt: Txt
  string: StringNum
  fret: number
  lineY: number
  muted?: boolean
  paren?: boolean
  technique?: TabTechnique
  tie?: boolean
}

interface Stem {
  seg: Seg
  x: number
  /** The end away from the base (toward the digits). */
  tip: number
}

interface Ev {
  digits: Digit[]
  cx: number
  /** Leftmost digit edge. */
  left: number
  stem: Stem | null
  circled: boolean
  beams: number
  flags: number
  dotted: boolean
  tuplet: number
  duration: number | null
  brush: boolean
}

interface Cluster {
  x: number
  xlo: number
  xhi: number
  thick: boolean
  repeatStart: boolean
  repeatEnd: boolean
}

interface M {
  staff: Staff
  pageStaff: number
  x0: number
  x1: number
  inner0: number
  inner1: number
  repeatStart: boolean
  repeatEnd: boolean
  repeatTimes?: number
  endings?: number[]
  label?: string
  printed?: number
  events: Ev[]
  rests: number[]
  number: number
}

interface Ctx {
  digitKey: string
  warnings: TabWarning[]
  /** Last note per string so far (for slurs and ties across a system break). */
  last: Map<StringNum, number>
  openVolta: number[] | null
  pendingRepeatStart: boolean
  measures: M[]
  slides: M[]
  brushes: M[]
  flags: M[]
  odd: Set<string>
  timeSig: { beats: number; unit: number } | null
  labels: string[] | null
}

const warn = (ctx: Pick<Ctx, 'warnings'>, id: string, field: TabField, text: string, measure?: number) => {
  if (ctx.warnings.some((w) => w.id === id)) return
  ctx.warnings.push(measure === undefined ? { id, field, text } : { id, field, text, measure })
}

const isDigits = (t: string) => /^\d{1,2}$/.test(t)

function lineOf(st: Staff, y: number): number | null {
  const k = Math.round((y - st.top) / st.s)
  if (k < 0 || k > st.lines.length - 1) return null
  return Math.abs(y - (st.lines[k] ?? 0)) <= 0.35 * st.s ? k : null
}

// ── Entry ──────────────────────────────────────────────────────────────────

export function recognizeTab(doc: PdfDoc, opts: RecognizeOptions = {}): Tab {
  const pages = doc.pages.map((p, i) => prepPage(p, i))
  const textCount = pages.reduce((n, p) => n + p.texts.length, 0)
  if (textCount === 0) {
    throw new TabReadError('no-text', 'This PDF has no text in it, so it’s probably a scan or a photo. Banjer can only read tabs made by tab software (like TablEdit), not pictures of tabs.')
  }

  const ctx: Ctx = { digitKey: '', warnings: [], last: new Map(), openVolta: null, pendingRepeatStart: false, measures: [], slides: [], brushes: [], flags: [], odd: new Set(), timeSig: null, labels: null }

  const scans = pages.map(findStaves)
  const all = scans.flatMap((sc) => sc.staves)
  for (const sc of scans) for (const o of sc.odd) ctx.odd.add(`${o.page}:${o.lines}`)

  // The digit font: most common font among digit runs sitting on staff lines.
  const keys: string[] = []
  for (const st of all) {
    const page = pages[st.page]
    for (const t of page?.texts ?? []) {
      if (isDigits(t.t) && t.cx >= st.x0 - st.s && t.cx <= st.x1 + st.s && lineOf(st, t.capC) !== null) keys.push(t.key)
    }
  }
  const digitKey = mode(keys)
  const oddNote = [...ctx.odd].map((k) => Number(k.split(':')[1]))
  if (!digitKey) {
    if (!all.length && oddNote.length) {
      throw new TabReadError('no-tab', `This looks like tab for a ${oddNote[0]}-string instrument. Banjer reads 5-string banjo tab.`)
    }
    throw new TabReadError('no-tab', all.length
      ? 'Found staff lines but no fret numbers Banjer can read. The PDF may draw its numbers as shapes instead of text.'
      : 'Couldn’t find a tab staff in this PDF.')
  }
  ctx.digitKey = digitKey

  // Tab staves have fret numbers on their lines; a notation staff has note heads instead.
  const tabStaves = all.filter((st) => {
    const page = pages[st.page]
    if (!page) return false
    const digits = page.texts.filter((t) => t.key === digitKey && /^(\d{1,2}|\(\d{1,2}\)|[xX])$/.test(t.t) && t.cx >= st.x0 - st.s && t.cx <= st.x1 + st.s && lineOf(st, t.capC) !== null).length
    const heads = page.curves.filter((c) => c.fill && c.w >= 0.9 * st.s && c.w <= 1.7 * st.s && c.h >= 0.6 * st.s && c.h <= 1.2 * st.s && c.y + c.h / 2 > st.top - 0.6 * st.s && c.y + c.h / 2 < st.bottom + 0.6 * st.s).length
    return digits > 0 && heads < digits
  })
  if (!tabStaves.length) throw new TabReadError('no-tab', 'Couldn’t find a tab staff in this PDF.')
  if (oddNote.length) {
    warn(ctx, 'staff:lines', 'notes', `Skipped a ${oddNote[0]}-line staff; Banjer reads 5-string banjo tab only.`)
  }

  // Reading order: page, then top to bottom.
  tabStaves.sort((a, b) => a.page - b.page || a.top - b.top)
  const perPage = new Map<number, number>()
  for (const st of tabStaves) {
    const page = pages[st.page]
    if (!page) continue
    const n = (perPage.get(st.page) ?? 0) + 1
    perPage.set(st.page, n)
    readStaff(page, st, n, tabStaves, all, ctx)
  }
  const pagesWithTab = new Set(tabStaves.map((s) => s.page))
  pages.forEach((_, i) => {
    if (!pagesWithTab.has(i)) warn(ctx, `page:${i + 1}`, 'notes', `Page ${i + 1} has no tab staff Banjer could read.`)
  })

  // Measure numbers, checked against what's printed.
  ctx.measures.forEach((m, i) => (m.number = i + 1))
  const off = ctx.measures.find((m) => m.printed !== undefined && m.printed !== m.number)
  if (off) warn(ctx, 'numbers', 'notes', `The printed measure numbers don’t match the count (measure ${off.number} is printed as ${off.printed}); Banjer numbers measures from 1.`, off.number)

  const firstStaff = tabStaves[0] as Staff
  const firstPage = pages[firstStaff.page] as Prepped
  const header = readHeader(firstPage, firstStaff, doc, opts, ctx)
  const timing = assignTicks(ctx, header.timeSignature)

  const guessed: TabField[] = [...header.guessed]
  if (timing.inferred) guessed.push('timeSignature')

  if (ctx.slides.length) warn(ctx, 'slides', 'notes', `Read slides from slanted lines (${list(ctx.slides)}); check them.`)
  if (ctx.brushes.length) warn(ctx, 'brushes', 'notes', `Read brushes from the arrows beside chords (${list(ctx.brushes)}); check them.`)
  if (ctx.flags.length) warn(ctx, 'flags', 'rhythm', `Read note values from flags on single stems (${list(ctx.flags)}); check the rhythm there.`)
  const creator = doc.info.creator
  if (creator && !/tabledit/i.test(creator)) {
    warn(ctx, 'creator', 'notes', `This PDF was made by ${creator}, not TablEdit. Banjer knows TablEdit’s layout best, so check the notes.`)
  }

  const tab: Tab = {
    title: header.title,
    setup: header.setup,
    timeSignature: timing.timeSignature,
    measures: timing.measures,
    pages: doc.pages.map((p) => ({ width: round2(p.width), height: round2(p.height) })),
    warnings: ctx.warnings,
  }
  if (header.subtitle) tab.subtitle = header.subtitle
  if (header.author) tab.author = header.author
  if (header.tuningText) tab.tuningText = header.tuningText
  if (header.key) tab.key = header.key
  if (header.tempo) tab.tempo = header.tempo
  if (guessed.length) tab.guessed = guessed
  // Order the object like the contract for readable JSON.
  return {
    title: tab.title,
    ...(tab.subtitle ? { subtitle: tab.subtitle } : {}),
    ...(tab.author ? { author: tab.author } : {}),
    setup: tab.setup,
    ...(tab.tuningText ? { tuningText: tab.tuningText } : {}),
    ...(tab.key ? { key: tab.key } : {}),
    timeSignature: tab.timeSignature,
    ...(tab.tempo ? { tempo: tab.tempo } : {}),
    measures: tab.measures,
    ...(tab.pages ? { pages: tab.pages } : {}),
    ...(tab.guessed ? { guessed: tab.guessed } : {}),
    warnings: tab.warnings,
  }
}

function list(ms: M[]): string {
  const nums = [...new Set(ms.map((m) => m.number))]
  return nums.length === 1 ? `measure ${nums[0]}` : `measures ${nums.join(', ')}`
}

// ── One staff ──────────────────────────────────────────────────────────────

function readStaff(page: Prepped, st: Staff, pageStaff: number, tabStaves: Staff[], allStaves: Staff[], ctx: Ctx) {
  const s = st.s
  const used = new Set<object>()
  const isBar = (g: Seg) => g.vertical && Math.abs(g.ya - st.top) < 0.25 * s && Math.abs(g.yb - st.bottom) < 0.25 * s && g.xa > st.x0 - 3 * s && g.xa < st.x1 + 3 * s

  // ── Bar marks and clusters
  type Mark = { x: number; x0: number; x1: number; kind: 'thin' | 'normal' | 'thick' }
  const marks: Mark[] = []
  const thickFills = page.fills.filter((f) => f.rect && !f.converted && Math.abs(f.y - st.top) < 0.25 * s && Math.abs(f.y + f.h - st.bottom) < 0.25 * s && f.w >= 0.15 * s && f.w <= 0.7 * s && f.x > st.x0 - 3 * s && f.x < st.x1 + 3 * s)
  for (const f of thickFills) {
    marks.push({ x: f.x + f.w / 2, x0: f.x, x1: f.x + f.w, kind: 'thick' })
    used.add(f)
  }
  for (const g of page.segs) {
    if (!isBar(g)) continue
    used.add(g)
    // The outline of a filled thick bar: the fill already counts.
    if (g.closed && thickFills.some((f) => g.xa >= f.x - 0.1 * s && g.xa <= f.x + f.w + 0.1 * s)) continue
    const kind = g.lw >= 0.2 * s ? 'thick' : g.lw >= 0.12 * s ? 'normal' : 'thin'
    if (marks.some((m) => m.kind === kind && Math.abs(m.x - g.xa) < 0.05 * s)) continue
    marks.push({ x: g.xa, x0: g.xa - g.lw / 2, x1: g.xa + g.lw / 2, kind })
  }
  const dots = [...page.curves.filter((c) => c.fill), ...page.fills.filter((f) => !f.rect)].filter((d) => {
    const cy = d.y + d.h / 2
    return d.w >= 0.2 * s && d.w <= 0.55 * s && d.h >= 0.2 * s && d.h <= 0.55 * s &&
      (Math.abs(cy - (st.top + 1.5 * s)) < 0.25 * s || Math.abs(cy - (st.top + 2.5 * s)) < 0.25 * s) &&
      d.x > st.x0 - 3 * s && d.x < st.x1 + 3 * s
  })
  const clusters: Cluster[] = chain(marks, (m) => m.x, 0.6 * s).map((g) => {
    const xlo = Math.min(...g.map((m) => m.x0))
    const xhi = Math.max(...g.map((m) => m.x1))
    const normals = g.filter((m) => m.kind === 'normal')
    const x = normals.length === 1 ? (normals[0]?.x ?? 0) : (xlo + xhi) / 2
    let left = false
    let right = false
    for (const d of dots) {
      const dx = d.x + d.w / 2
      if (dx >= xlo - 1.2 * s && dx < xlo) (left = true), used.add(d)
      else if (dx > xhi && dx <= xhi + 1.2 * s) (right = true), used.add(d)
    }
    return { x, xlo, xhi, thick: g.some((m) => m.kind === 'thick'), repeatStart: right, repeatEnd: left }
  })

  // ── Text on this staff
  const texts = page.texts
  const consumed = new Set<Txt>()
  const inX = (x: number) => x >= st.x0 - 0.5 * s && x <= st.x1 + 0.5 * s

  // Printed time signature: big stacked digits at the start of the staff.
  const big = texts.filter((t) => isDigits(t.t) && t.size >= 1.3 * s && t.capC > st.top - 0.5 * s && t.capC < st.bottom + 0.5 * s && t.cx < st.x0 + 10 * s && t.cx > st.x0 - s)
  for (const upper of big) {
    const lower = big.find((t) => t !== upper && Math.abs(t.cx - upper.cx) < 0.8 * s && t.capC > upper.capC + 0.8 * s)
    if (!lower || upper.capC > st.top + 2 * s) continue
    consumed.add(upper)
    consumed.add(lower)
    if (!ctx.timeSig) ctx.timeSig = { beats: Number(upper.t), unit: Number(lower.t) }
  }
  // A "TAB" clef.
  for (const t of texts) {
    if (/^(T|A|B|TAB)$/.test(t.t) && t.key !== ctx.digitKey && t.cx < st.x0 + 4 * s && t.capC > st.top - 0.5 * s && t.capC < st.bottom + 0.5 * s) consumed.add(t)
  }

  const digits: Digit[] = []
  const labels: Txt[] = []
  for (const t of texts) {
    if (consumed.has(t) || t.key !== ctx.digitKey || !inX(t.cx)) continue
    const k = lineOf(st, t.capC)
    if (k === null) {
      if (/^\d{1,2}$/.test(t.t) && t.capC > st.top && t.capC < st.bottom) {
        consumed.add(t)
        warn(ctx, `notes:offline:${st.page}:${Math.round(t.cx)}`, 'notes', `A fret number (${t.t}) on page ${st.page + 1} sits between two strings; skipped it.`)
      }
      continue
    }
    const string = (k + 1) as StringNum
    const lineY = st.lines[k] ?? 0
    let m: RegExpExecArray | null
    if ((m = /^(\d{1,2})$/.exec(t.t))) digits.push({ txt: t, string, fret: Number(m[1]), lineY })
    else if ((m = /^\((\d{1,2})\)$/.exec(t.t))) digits.push({ txt: t, string, fret: Number(m[1]), lineY, paren: true })
    else if ((m = /^<(\d{1,2})>$/.exec(t.t))) digits.push({ txt: t, string, fret: Number(m[1]), lineY })
    else if (/^[xX]$/.test(t.t)) digits.push({ txt: t, string, fret: 0, lineY, muted: true })
    else if (/^[A-Ga-g](#|b|♯|♭)?$/.test(t.t)) labels.push(t)
    else continue
    consumed.add(t)
  }
  // String labels sit left of the first note; anything else in the label shape is a stray.
  const firstX = Math.min(...digits.map((d) => d.txt.x), Infinity)
  const stringLabels = labels.filter((l) => l.cx < firstX && l.cx < st.x0 + 3 * s).sort((a, b) => a.capC - b.capC)
  if (stringLabels.length === 5 && !ctx.labels) ctx.labels = stringLabels.map((l) => l.t)

  // ── Stems, beams, circles
  const thin = page.segs.filter((g) => g.vertical && !used.has(g) && g.lw < 0.12 * s && g.len >= 0.4 * s && g.xa > st.x0 - s && g.xa < st.x1 + s)
  const down = thin.filter((g) => g.yb > st.bottom + 0.5 * s && g.yb < st.bottom + 3.5 * s && g.ya > st.top - 0.5 * s)
  const up = thin.filter((g) => g.ya < st.top - 0.5 * s && g.ya > st.top - 3.5 * s && g.yb < st.bottom + 0.5 * s)
  const dirDown = down.length >= up.length
  const cands = dirDown ? down : up
  const baseEnd = (g: Seg) => (dirDown ? g.yb : g.ya)
  const baseKey = mode(cands.map((g) => Math.round(baseEnd(g) / (0.1 * s))))
  const base = baseKey === undefined ? (dirDown ? st.bottom + 1.66 * s : st.top - 1.66 * s) : baseKey * 0.1 * s
  const stems: Stem[] = cands.filter((g) => Math.abs(baseEnd(g) - base) <= 0.3 * s).map((g) => ({ seg: g, x: g.xa, tip: dirDown ? g.ya : g.yb }))
  const nearBase = (y0: number, y1: number) => (dirDown ? y0 >= base - 1.5 * s && y1 <= base + 0.4 * s : y1 <= base + 1.5 * s && y0 >= base - 0.4 * s)
  type Beam = { xa: number; xb: number; y: number; src: object }
  const beams: Beam[] = []
  for (const f of page.fills) {
    if (f.h <= 0.25 * s && f.w >= 0.4 * s && nearBase(f.y, f.y + f.h) && f.x > st.x0 - s && f.x < st.x1 + s) beams.push({ xa: f.x, xb: f.x + f.w, y: f.y + f.h / 2, src: f })
  }
  for (const g of page.segs) {
    if (g.horizontal && !g.fromFill && g.lw >= 0.04 * s && g.len >= 0.4 * s && g.len <= 15 * s && nearBase(g.ya - g.lw / 2, g.yb + g.lw / 2) && g.xa > st.x0 - s && g.xb < st.x1 + s) beams.push({ xa: g.xa, xb: g.xb, y: g.ya, src: g })
  }
  const beamLevels = (x: number) => {
    const over = beams.filter((b) => x >= b.xa - 0.1 * s && x <= b.xb + 0.1 * s)
    for (const b of over) used.add(b.src)
    return chain(over, (b) => b.y, 0.2 * s).length
  }
  const circles = page.curves.filter((c) => c.stroke && !c.fill && c.closed && c.w >= 0.7 * s && c.w <= 1.9 * s && Math.abs(c.w - c.h) <= 0.2 * s)
  const smallDots = [...page.curves.filter((c) => c.fill), ...page.fills.filter((f) => !f.rect)].filter((d) => !used.has(d) && d.w >= 0.12 * s && d.w <= 0.45 * s && d.h >= 0.12 * s && d.h <= 0.45 * s)

  // ── Events
  const evs: Ev[] = chain(digits, (d) => d.txt.cx, 0.4 * s).map((g) => {
    const byString = new Map<StringNum, Digit>()
    for (const d of g) {
      if (byString.has(d.string)) warn(ctx, `notes:double:${st.page}:${Math.round(d.txt.cx)}`, 'notes', `Two fret numbers on string ${d.string} at one beat (page ${st.page + 1}); kept the first.`)
      else byString.set(d.string, d)
    }
    const ds = [...byString.values()].sort((a, b) => a.string - b.string)
    const cx = ds.reduce((a, d) => a + d.txt.cx, 0) / ds.length
    return { digits: ds, cx, left: Math.min(...ds.map((d) => d.txt.x)), stem: null, circled: false, beams: 0, flags: 0, dotted: false, tuplet: 1, duration: null, brush: false }
  })
  for (const e of evs) {
    const stem = stems.filter((m) => Math.abs(m.x - e.cx) <= 0.5 * s).sort((a, b) => Math.abs(a.x - e.cx) - Math.abs(b.x - e.cx))[0]
    if (stem) {
      e.stem = stem
      used.add(stem.seg)
      e.beams = beamLevels(stem.x)
    }
    const circ = circles.find((c) => e.digits.some((d) => Math.abs(c.x + c.w / 2 - d.txt.cx) < 0.4 * s && Math.abs(c.y + c.h / 2 - d.lineY) < 0.45 * s))
    if (circ) {
      e.circled = true
      for (const c of circles) if (e.digits.some((d) => Math.abs(c.x + c.w / 2 - d.txt.cx) < 0.4 * s && Math.abs(c.y + c.h / 2 - d.lineY) < 0.45 * s)) used.add(c)
    }
  }
  // Flags on unbeamed stems: short strokes or curves leaving the stem's base end.
  for (const e of evs) {
    if (!e.stem || e.beams || e.circled) continue
    const sx = e.stem.x
    const marks2: number[] = []
    const touches = (x: number, y: number) => Math.abs(x - sx) < 0.35 * s && Math.abs(y - base) < 1.2 * s
    for (const g of page.segs) {
      if (used.has(g) || g.vertical || g.horizontal || g.len > 2 * s) continue
      if ((touches(g.x1, g.y1) && g.x2 > sx + 0.2 * s) || (touches(g.x2, g.y2) && g.x1 > sx + 0.2 * s)) {
        marks2.push(touches(g.x1, g.y1) ? g.y1 : g.y2)
        used.add(g)
      }
    }
    for (const c of page.curves) {
      if (used.has(c) || c.closed || c.w > 2 * s) continue
      const x0 = c.points[0] ?? 0
      const y0 = c.points[1] ?? 0
      if (touches(x0, y0) && c.x + c.w > sx + 0.2 * s) {
        marks2.push(y0)
        used.add(c)
      }
    }
    e.flags = chain(marks2, (y) => y, 0.2 * s).length
  }
  // Augmentation dots: right of the stem in the stem band, or right of a circle.
  for (const e of evs) {
    const hit = smallDots.find((d) => {
      const dx = d.x + d.w / 2
      const dy = d.y + d.h / 2
      if (e.stem) {
        const band = dirDown ? dy > st.bottom + 0.3 * s && dy < base + 0.5 * s : dy < st.top - 0.3 * s && dy > base - 0.5 * s
        if (band && dx > e.stem.x + 0.15 * s && dx <= e.stem.x + 1.2 * s) return true
      }
      return e.circled && e.digits.some((g) => Math.abs(dy - g.lineY) < 0.6 * s && dx > g.txt.cx + 0.5 * s && dx < g.txt.cx + 1.6 * s)
    })
    if (hit) {
      e.dotted = true
      used.add(hit)
    }
  }
  // Tuplets: a small number beyond the beams, centred on a beam group.
  for (const t of texts) {
    if (consumed.has(t) || !/^[356]$/.test(t.t) || !inX(t.cx)) continue
    const beyond = dirDown ? t.y > base && t.y < base + 3 * s : t.y < base && t.y > base - 3 * s
    if (!beyond) continue
    const beam = beams.find((b) => t.cx >= b.xa - 0.6 * s && t.cx <= b.xb + 0.6 * s)
    if (!beam) continue
    consumed.add(t)
    const ratio = t.t === '5' ? 4 / 5 : 2 / 3
    for (const e of evs) if (e.stem && e.stem.x >= beam.xa - 0.1 * s && e.stem.x <= beam.xb + 0.1 * s) e.tuplet = ratio
  }
  for (const e of evs) {
    let d: number | null = null
    if (e.circled) d = e.stem ? 2 * TPQ : 4 * TPQ
    else if (e.stem) {
      const n = e.beams || e.flags
      d = TPQ / 2 ** Math.min(n, 4)
    }
    if (d !== null && e.dotted) d *= 1.5
    if (d !== null && e.tuplet !== 1) d = Math.round(d * e.tuplet)
    e.duration = d
  }

  // ── Measures
  let lead: Cluster | null = null
  let interior = clusters
  if (clusters[0] && clusters[0].xlo < st.x0 + 0.6 * s) {
    lead = clusters[0]
    interior = clusters.slice(1)
  }
  const ms: M[] = []
  let start = { x: st.x0, edge: lead ? lead.xhi : st.x0, repeatStart: (lead?.repeatStart ?? false) || ctx.pendingRepeatStart }
  ctx.pendingRepeatStart = false
  const make = (x1: number, inner1: number, end: Cluster | null): M => ({
    staff: st, pageStaff, x0: start.x, x1, inner0: start.edge, inner1, repeatStart: start.repeatStart, repeatEnd: end?.repeatEnd ?? false,
    events: evs.filter((e) => e.cx > start.edge && e.cx < inner1), rests: [], number: 0,
  })
  interior.forEach((b, i) => {
    const last = i === interior.length - 1
    const evAfter = evs.some((e) => e.cx > b.xhi)
    if (last && b.repeatStart && !b.repeatEnd && !evAfter && b.xhi > st.x1 - 0.8 * s) {
      // ‖: at the end of a system opens the next system's first measure.
      const m = make(b.x, b.xlo, null)
      if (m.events.length) ms.push(m)
      ctx.pendingRepeatStart = true
      return
    }
    ms.push(make(b.x, b.xlo, b))
    start = { x: b.x, edge: b.xhi, repeatStart: b.repeatStart }
  })
  if (evs.some((e) => e.cx > start.edge) && start.x < st.x1 - s) ms.push(make(st.x1, st.x1 + s, null))

  // ── Slurs: arcs between notes; the label says hammer, pull or slide
  const matchEnd = (x: number) =>
    evs
      .map((e) => ({ e, d: Math.min(e.stem ? Math.abs(x - e.stem.x) : Infinity, Math.abs(x - e.cx) * 0.5) }))
      .filter(({ e, d }) => d <= 0.35 * s || Math.abs(x - e.cx) <= 0.7 * s)
      .sort((a, b) => a.d - b.d)[0]?.e
  const measureOf = (x: number) => ms.find((m) => x > m.inner0 - 0.1 * s && x < m.inner1 + 0.1 * s) ?? ms[ms.length - 1]
  const numberOf = (x: number) => {
    const m = measureOf(x)
    return m ? ctx.measures.length + ms.indexOf(m) + 1 : undefined
  }
  for (const c of page.curves) {
    if (!c.stroke || c.fill || c.closed || c.cubics < 1 || c.cubics > 3 || used.has(c)) continue
    const x0 = c.points[0] ?? 0
    const y0 = c.points[1] ?? 0
    const x3 = c.points[c.points.length - 2] ?? 0
    const y3 = c.points[c.points.length - 1] ?? 0
    const span = Math.abs(x3 - x0)
    if (Math.abs(y3 - y0) > 0.35 * s || span < 0.6 * s || span > 10 * s) continue
    const ends = (y0 + y3) / 2
    if (ends < st.top - 2 * s || ends > st.bottom + 2 * s || Math.min(x0, x3) < st.x0 - s || Math.max(x0, x3) > st.x1 + s) continue
    const above = ends - c.y > c.y + c.h - ends
    const lift = above ? ends - c.y : c.y + c.h - ends
    if (lift < 0.12 * s || lift > 1.5 * s) continue
    used.add(c)
    const [L, R] = x0 <= x3 ? [{ x: x0, y: y0 }, { x: x3, y: y3 }] : [{ x: x3, y: y3 }, { x: x0, y: y0 }]
    const src = matchEnd(L.x)
    const dst = matchEnd(R.x)
    const apex = above ? c.y : c.y + c.h
    const mid = (L.x + R.x) / 2
    const label = texts.find((t) => !consumed.has(t) && Math.abs(t.cx - mid) <= 0.8 * s && (above ? t.y <= apex + 0.1 * s && t.y >= apex - 1.6 * s : t.y >= apex && t.y <= apex + 2 * s) && /^[A-Za-z]{1,3}\.?$/.test(t.t))
    if (label) consumed.add(label)
    if (!dst || dst === src) {
      if (R.x < st.x1 - 0.8 * s) warn(ctx, `notes:arc:${st.page}:${Math.round(R.x)}`, 'notes', `A slur in measure ${numberOf(L.x)} doesn’t end on a note; skipped it.`, numberOf(L.x))
      continue
    }
    const offset = above ? 0.6 * s : -0.6 * s
    const pick = (e: Ev, y: number, prefer?: Set<StringNum>) => {
      const pool = prefer && e.digits.some((d) => prefer.has(d.string)) ? e.digits.filter((d) => prefer.has(d.string)) : e.digits
      return [...pool].sort((a, b) => Math.abs(a.lineY - (y + offset)) - Math.abs(b.lineY - (y + offset)))[0]
    }
    const srcDigit = src ? pick(src, L.y) : undefined
    const dstDigit = pick(dst, R.y, srcDigit ? new Set([srcDigit.string]) : src ? new Set(src.digits.map((d) => d.string)) : undefined)
    if (!dstDigit) continue
    const fromFret = srcDigit && srcDigit.string === dstDigit.string ? srcDigit.fret : src ? undefined : ctx.last.get(dstDigit.string)
    const word = label?.t.replace(/\.$/, '').toLowerCase()
    const tech: TabTechnique | 'tie' | null =
      word === 'h' || word === 'ho' ? 'hammer' : word === 'p' || word === 'po' ? 'pull' : word === 's' || word === 'sl' ? 'slide' : word === 't' ? 'tie' : null
    const mnum = numberOf(R.x)
    if (tech === 'tie' || (!label && fromFret === dstDigit.fret)) {
      dstDigit.tie = true
    } else if (tech) {
      dstDigit.technique = tech
    } else {
      dstDigit.technique = fromFret !== undefined && dstDigit.fret < fromFret ? 'pull' : 'hammer'
      warn(ctx, `notes:slur:m${mnum}`, 'notes', `A slur in measure ${mnum} has no H or P${label ? ` (it says “${label.t}”)` : ''}; read it as a ${dstDigit.technique === 'pull' ? 'pull-off' : 'hammer-on'}.`, mnum)
    }
  }

  // Slides drawn as a slanted line from one fret number to the next on the same string.
  for (const g of page.segs) {
    if (used.has(g) || g.vertical || g.horizontal || g.lw >= 0.15 * s || g.len < 0.5 * s || g.len > 5 * s) continue
    const [L, R] = g.x1 <= g.x2 ? [{ x: g.x1, y: g.y1 }, { x: g.x2, y: g.y2 }] : [{ x: g.x2, y: g.y2 }, { x: g.x1, y: g.y1 }]
    const from = digits.find((d) => Math.abs(L.x - (d.txt.x + d.txt.w)) <= 0.8 * s && Math.abs(L.y - d.lineY) <= 0.8 * s)
    const to = from && digits.find((d) => d !== from && d.string === from.string && Math.abs(R.x - d.txt.x) <= 0.8 * s && Math.abs(R.y - d.lineY) <= 0.8 * s)
    if (!from || !to) continue
    used.add(g)
    if (!to.technique) to.technique = 'slide'
    const m = measureOf(to.txt.cx)
    if (m) ctx.slides.push(m)
  }

  // Brushes: a vertical arrow just left of a chord.
  for (const g of page.segs) {
    if (used.has(g) || !g.vertical || g.lw >= 0.15 * s || g.len < 0.8 * s || g.ya < st.top - 1.2 * s || g.yb > st.bottom + 1.2 * s) continue
    const e = evs.find((e) => e.digits.length >= 2 && e.left - g.xa >= 0 && e.left - g.xa <= 1.6 * s && g.ya <= Math.min(...e.digits.map((d) => d.lineY)) + 0.3 * s && g.yb >= Math.max(...e.digits.map((d) => d.lineY)) - 0.3 * s)
    if (!e) continue
    const head = (x: number, y: number) => Math.abs(x - g.xa) < 0.5 * s && Math.abs(y - g.ya) < 0.8 * s || Math.abs(x - g.xa) < 0.5 * s && Math.abs(y - g.yb) < 0.8 * s
    const shape = [...page.fills.filter((f) => !f.rect && f.w < s && f.h < s), ...page.curves.filter((c) => c.w < s && c.h < s)].find((f) => head(f.x + f.w / 2, f.y + f.h / 2))
    const strokes = page.segs.filter((h) => h !== g && !h.vertical && !h.horizontal && h.len < s && (head(h.x1, h.y1) || head(h.x2, h.y2)))
    if (!shape && strokes.length < 2) continue
    used.add(g)
    if (shape) used.add(shape)
    for (const h of strokes) used.add(h)
    e.brush = true
    const m = measureOf(e.cx)
    if (m) ctx.brushes.push(m)
  }
  for (const t of texts) {
    if (consumed.has(t) || !/^(br\.?|brush)$/i.test(t.t)) continue
    const e = evs.find((e) => Math.abs(e.cx - t.cx) < 0.8 * s && t.y < Math.min(...e.digits.map((d) => d.lineY)))
    if (e) {
      e.brush = true
      consumed.add(t)
    }
  }

  // ── Voltas: a bracket above the staff with a hook down at its left end.
  type Volta = { xa: number; xb: number; y: number; nums: number[]; closed: boolean }
  const voltas: Volta[] = []
  // Lines of any staff (a notation staff above, say) are never brackets.
  const onStaffLine = (h: Seg) => allStaves.some((o) => o.page === st.page && h.xa >= o.x0 - 1 && h.xb <= o.x1 + 1 && o.lines.some((y) => Math.abs(y - h.ya) < 0.1))
  for (const h of page.segs) {
    if (onStaffLine(h)) continue
    if (!h.horizontal || h.fromFill || h.lw >= 0.15 * s || h.len < 1.5 * s || h.ya < st.top - 5.5 * s || h.ya > st.top - 1.2 * s || h.xb < st.x0 || h.xa > st.x1 + s) continue
    if (voltas.some((v) => Math.abs(v.y - h.ya) < 0.1 * s && Math.abs(v.xa - h.xa) < 0.2 * s)) continue
    const hook = (x: number) => page.segs.find((v) => v.vertical && Math.abs(v.xa - x) <= 0.25 * s && Math.abs(v.ya - h.ya) <= 0.2 * s && v.len >= 0.4 * s && v.len <= 2 * s)
    const leftHook = hook(h.xa)
    const rightHook = hook(h.xb)
    const continuation = !leftHook && h.xa < st.x0 + 1.5 * s && ctx.openVolta
    if (!leftHook && !continuation) continue
    used.add(h)
    if (leftHook) used.add(leftHook)
    if (rightHook) used.add(rightHook)
    const label = texts.find((t) => !consumed.has(t) && /^\d+\.?(?:\s*(?:,|&|-|–|and)\s*\d+\.?)*$/.test(t.t) && t.x >= h.xa - 0.5 * s && t.x <= h.xa + 3 * s && t.y >= h.ya && t.y <= h.ya + 2.2 * s)
    let nums: number[] = []
    if (label) {
      consumed.add(label)
      const parts = label.t.replace(/\./g, '').split(/\s*(?:,|&|and)\s*/)
      for (const p of parts) {
        const r = /^(\d+)\s*[-–]\s*(\d+)$/.exec(p)
        if (r) for (let n = Number(r[1]); n <= Number(r[2]) && n < 20; n++) nums.push(n)
        else if (/^\d+$/.test(p)) nums.push(Number(p))
      }
    } else if (continuation) {
      nums = ctx.openVolta ?? []
    }
    voltas.push({ xa: h.xa, xb: h.xb, y: h.ya, nums, closed: !!rightHook })
  }
  ctx.openVolta = null
  for (const v of voltas) {
    const under = ms.filter((m) => {
      const c = (m.x0 + m.x1) / 2
      return c >= v.xa - 0.2 * s && c <= v.xb + 0.2 * s
    })
    for (const m of under) {
      if (v.nums.length) m.endings = [...new Set([...(m.endings ?? []), ...v.nums])].sort((a, b) => a - b)
      else {
        const n = ctx.measures.length + ms.indexOf(m) + 1
        warn(ctx, `repeats:volta:m${n}`, 'repeats', `The ending bracket over measure ${n} has no number; ignored it.`, n)
      }
    }
    if (!v.closed && v.xb > st.x1 - 0.8 * s && v.nums.length) ctx.openVolta = v.nums
  }

  // ── Measure numbers, section labels, repeat counts, instructions
  for (const t of texts) {
    if (consumed.has(t) || !isDigits(t.t) || t.key === ctx.digitKey) continue
    if (t.y < st.top - 1.8 * s || t.y > st.top + 0.1 * s) continue
    const m = ms.find((m) => Math.abs(t.cx - m.x0) <= 1.5 * s)
    if (!m) continue
    consumed.add(t)
    if (m.printed === undefined) m.printed = Number(t.t)
  }
  const boxes = closedBoxes(page.segs, s)
  for (const t of texts) {
    if (consumed.has(t) || !inX(t.cx) || t.y > st.top - 0.3 * s || t.y < st.top - 7 * s) continue
    // Only text above this staff and below the previous one.
    const prevStaff = tabStaves.filter((o) => o.page === st.page && o.bottom < st.top).sort((a, b) => b.bottom - a.bottom)[0]
    if (prevStaff && t.y < prevStaff.bottom + 2.5 * s) continue
    const boxed = boxes.some((b) => t.cx > b.xa && t.cx < b.xb && t.capC > b.ya && t.capC < b.yb)
    const word = /^(part\s+\w+|intro|outro|ending|break|verse|chorus|bridge|tag|turnaround)$/i.test(t.t)
    if ((boxed && /^[A-Z][A-Za-z0-9 ]{0,11}$/.test(t.t)) || word) {
      const m = ms.find((m) => t.cx >= m.x0 - s && t.cx <= m.x1)
      if (m && !m.label) {
        m.label = t.t
        consumed.add(t)
        continue
      }
    }
    const times = /^(?:x\s*(\d)|(\d)\s*x|play\s+(\d)\s+times)$/i.exec(t.t)
    if (times) {
      const m = ms.find((m) => m.repeatEnd && Math.abs(t.cx - m.x1) <= 4 * s)
      if (m) {
        m.repeatTimes = Number(times[1] ?? times[2] ?? times[3])
        consumed.add(t)
        continue
      }
    }
    if (/\b(D\.\s*C\.|D\.\s*S\.|Coda|Fine|Segno|To\s+Coda)\b/i.test(t.t)) {
      const n = numberOf(t.cx)
      warn(ctx, `repeats:jump:m${n}`, 'repeats', `“${t.t}” over measure ${n} isn’t played; Banjer plays repeats and endings only.`, n)
      consumed.add(t)
    }
  }
  // Rest candidates: unread ink in the staff or stem band where no note starts.
  const bandTop = dirDown ? st.top - 0.5 * s : base - 1 * s
  const bandBottom = dirDown ? base + 1 * s : st.bottom + 0.5 * s
  const nearOnset = (x: number) => evs.some((e) => Math.abs(x - e.cx) < 0.8 * s) || clusters.some((c) => x > c.xlo - s && x < c.xhi + s)
  const restAt = (x: number) => {
    const m = ms.find((m) => x > m.inner0 && x < m.inner1)
    if (m && !nearOnset(x)) m.rests.push(x)
  }
  for (const t of texts) {
    if (consumed.has(t) || !inX(t.cx) || t.capC < bandTop || t.capC > bandBottom) continue
    if (t.key === ctx.digitKey && lineOf(st, t.capC) !== null) {
      const n = numberOf(t.cx)
      warn(ctx, `notes:text:m${n}`, 'notes', `Couldn’t read “${t.t}” on the staff in measure ${n}; skipped it.`, n)
      continue
    }
    restAt(t.cx)
  }
  const unread = [...page.fills.filter((f) => !used.has(f) && !f.converted), ...page.curves.filter((c) => !used.has(c))]
  for (const f of unread) {
    const cy = f.y + f.h / 2
    if (cy > bandTop && cy < bandBottom && f.w < 2 * s && f.h < 3 * s && inX(f.x)) restAt(f.x + f.w / 2)
  }

  // Remember the last note per string for slurs across the break.
  for (const e of [...evs].sort((a, b) => a.cx - b.cx)) for (const d of e.digits) ctx.last.set(d.string, d.fret)
  for (const m of ms) {
    if (m.events.some((e) => e.flags > 0 && !e.beams)) ctx.flags.push(m)
  }
  for (const m of ms) ctx.measures.push(m)
}


/** Rectangles stroked as closed paths (boxes round section marks). */
function closedBoxes(segs: Seg[], s: number): { xa: number; xb: number; ya: number; yb: number }[] {
  const byPath = new Map<number, Seg[]>()
  for (const g of segs) if (g.closed && !g.fromFill) byPath.set(g.path, [...(byPath.get(g.path) ?? []), g])
  const out: { xa: number; xb: number; ya: number; yb: number }[] = []
  for (const gs of byPath.values()) {
    if (gs.length < 4 || !gs.every((g) => g.vertical || g.horizontal)) continue
    const xa = Math.min(...gs.map((g) => g.xa))
    const xb = Math.max(...gs.map((g) => g.xb))
    const ya = Math.min(...gs.map((g) => g.ya))
    const yb = Math.max(...gs.map((g) => g.yb))
    if (xb - xa >= 0.5 * s && xb - xa <= 8 * s && yb - ya >= 0.5 * s && yb - ya <= 4 * s) out.push({ xa, xb, ya, yb })
  }
  return out
}

// ── Header ─────────────────────────────────────────────────────────────────

interface Header {
  title: string
  subtitle?: string
  author?: string
  tuningText?: string
  key?: Tab['key']
  tempo?: number
  setup: Tab['setup']
  timeSignature: { beats: number; unit: number } | null
  guessed: TabField[]
}

function readHeader(page: Prepped, st: Staff, doc: PdfDoc, opts: RecognizeOptions, ctx: Ctx): Header {
  const s = st.s
  const runs = page.texts.filter((t) => t.y < st.top - 3 * s)
  // Lines: runs sharing a baseline, joined left to right.
  const lines = chain(runs, (t) => t.y, 0.3 * Math.min(...runs.map((r) => r.size), 12)).map((g) => {
    const sorted = [...g].sort((a, b) => a.x - b.x)
    let text = ''
    let end = -Infinity
    for (const t of sorted) {
      if (text && t.x - end > 0.15 * t.size && !/\s$/.test(text)) text += ' '
      text += t.text
      end = t.x + t.w
    }
    const x0 = Math.min(...sorted.map((t) => t.x))
    const x1 = Math.max(...sorted.map((t) => t.x + t.w))
    return { text: text.replace(/\s+/g, ' ').trim(), size: Math.max(...g.map((t) => t.size)), y: Math.min(...g.map((t) => t.y)), x0, x1 }
  }).filter((l) => l.text)

  const titleLine = [...lines].sort((a, b) => b.size - a.size || a.y - b.y)[0]
  const fromFile = opts.fileName?.replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ').trim()
  const title = titleLine?.text || doc.info.title || fromFile || 'Untitled tab'
  const rest = lines.filter((l) => l !== titleLine).sort((a, b) => a.y - b.y)
  let author: string | undefined
  const others: string[] = []
  for (const l of rest) {
    const a = findAuthor(l.text)
    if (a && !author) author = a
    else if (!isDate(l.text)) others.push(l.text)
  }
  if (!author && doc.info.author) author = doc.info.author
  const centre = (st.x0 + st.x1) / 2
  const subLine = rest.find((l) => !findAuthor(l.text) && !isDate(l.text) && Math.abs((l.x0 + l.x1) / 2 - centre) <= 3 * s && l.y > (titleLine?.y ?? -Infinity))
  const subtitle = subLine?.text
  const searchText = [subtitle ?? '', ...others].join('\n')

  const guessed: TabField[] = []
  const tuning = findTuning(searchText)
  const fromLabels = ctx.labels ? labelsToTuningText(ctx.labels) : null
  let tuningId = tuning?.tuning
  let tuningText = tuning?.text
  if (tuning && !tuning.exact) {
    warn(ctx, 'tuning', 'tuning', `Banjer doesn’t know the tuning “${tuning.text}”; using ${TUNINGS[tuning.tuning].name} (${TUNINGS[tuning.tuning].short}), the closest. Check it.`)
  }
  if (tuning && fromLabels && /^[a-g]/.test(tuning.text) && !samePcs(tuning.text, fromLabels)) {
    warn(ctx, 'tuning:labels', 'tuning', `The tuning says ${tuning.text} but the string labels read ${fromLabels}; using ${tuning.text}.`)
  }
  if (!tuning && fromLabels) {
    const t = findTuning(fromLabels)
    if (t) {
      tuningId = t.tuning
      tuningText = undefined
      if (!t.exact) warn(ctx, 'tuning', 'tuning', `The string labels read ${fromLabels}, a tuning Banjer doesn’t know; using ${TUNINGS[t.tuning].name}, the closest. Check it.`)
    }
  }
  if (!tuningId) {
    tuningId = 'open-g'
    guessed.push('tuning')
    warn(ctx, 'tuning', 'tuning', 'No tuning printed; assumed open G (gDGBD). Pick the right one if it isn’t.')
  }
  const capo = findCapo(searchText) ?? 0
  const fifthRaise = findFifthRaise(searchText) ?? capo
  const key = findKey(subtitle, searchText)
  const tempo = findTempo([searchText, ...page.texts.filter((t) => t.y < st.top && t.y > st.top - 7 * s).map((t) => t.t)].join('\n'))

  const h: Header = { title, setup: { tuning: tuningId, capo, fifthRaise }, timeSignature: ctx.timeSig, guessed }
  if (subtitle) h.subtitle = subtitle
  if (author) h.author = author
  if (tuningText && /^[a-g]/.test(tuningText)) h.tuningText = tuningText
  if (key) h.key = key.mode ? { tonic: key.tonic, mode: key.mode, text: key.text } : { tonic: key.tonic, text: key.text }
  if (tempo) h.tempo = tempo
  return h
}

// ── Ticks and the time signature ───────────────────────────────────────────

const SNAP = [6, 8, 12, 16, 18, 24, 32, 36, 48, 72, 96, 144, 192]

function assignTicks(ctx: Ctx, printed: { beats: number; unit: number } | null): { measures: TabMeasure[]; timeSignature: { beats: number; unit: number }; inferred: boolean } {
  const ms = ctx.measures
  // Spacing fallback for notes with no readable rhythm: points per tick from the known ones.
  const ratios: number[] = []
  for (const m of ms) {
    const evs = [...m.events].sort((a, b) => a.cx - b.cx)
    for (let i = 0; i + 1 < evs.length; i++) {
      const a = evs[i] as Ev
      const b = evs[i + 1] as Ev
      if (a.duration) ratios.push((b.cx - a.cx) / a.duration)
    }
  }
  const perTick = median(ratios)
  const unknownIn = new Set<M>()
  for (const m of ms) {
    const evs = [...m.events].sort((a, b) => a.cx - b.cx)
    evs.forEach((e, i) => {
      if (e.duration !== null) return
      unknownIn.add(m)
      const next = evs[i + 1]
      const dx = (next ? next.cx : m.inner1) - e.cx
      const est = Number.isFinite(perTick) && perTick > 0 ? dx / perTick : TPQ
      e.duration = SNAP.reduce((best, v) => (Math.abs(Math.log(v / est)) < Math.abs(Math.log(best / est)) ? v : best), TPQ)
    })
  }
  const sums = ms.map((m) => m.events.reduce((a, e) => a + (e.duration ?? 0), 0))
  let L: number
  let inferred = false
  let timeSignature: { beats: number; unit: number }
  if (printed && printed.beats > 0 && [1, 2, 4, 8, 16].includes(printed.unit)) {
    timeSignature = printed
    L = Math.round((printed.beats * 4 * TPQ) / printed.unit)
  } else {
    inferred = true
    // The commonest measure sum: a pickup or a short last bar is outvoted; a tie goes long.
    const nonzero = sums.filter((x) => x > 0)
    L = commonest(nonzero) ?? 4 * TPQ
    const agree = nonzero.filter((x) => x === L).length / Math.max(1, nonzero.length)
    if (L % TPQ === 0) timeSignature = { beats: L / TPQ, unit: 4 }
    else if (L % (TPQ / 2) === 0) timeSignature = { beats: L / (TPQ / 2), unit: 8 }
    else if (L % (TPQ / 4) === 0) timeSignature = { beats: L / (TPQ / 4), unit: 16 }
    else {
      timeSignature = { beats: 4, unit: 4 }
      L = 4 * TPQ
    }
    if (agree < 0.6) {
      warn(ctx, 'timeSignature', 'timeSignature', `No time signature printed, and the measures don’t agree on a length; guessed ${timeSignature.beats}/${timeSignature.unit}.`)
    }
  }
  const beatsOf = (ticks: number) => `${+(ticks / ((4 * TPQ) / timeSignature.unit)).toFixed(2)}`

  const out: TabMeasure[] = ms.map((m, i) => {
    const evs = [...m.events].sort((a, b) => a.cx - b.cx)
    let sum = sums[i] ?? 0
    const ticks: number[] = []
    let t = 0
    for (const e of evs) {
      ticks.push(t)
      t += e.duration ?? 0
    }
    let length = L
    const first = i === 0
    const last = i === ms.length - 1
    if (unknownIn.has(m)) {
      warn(ctx, `rhythm:m${m.number}`, 'rhythm', `Couldn’t read the rhythm in measure ${m.number}; spaced it from the layout. Check it.`, m.number)
    }
    if (!evs.length) {
      warn(ctx, `notes:empty:m${m.number}`, 'notes', `Measure ${m.number} has no notes Banjer could read; it plays as a rest.`, m.number)
    } else if (sum < L && m.rests.length) {
      // A rest mark: the missing time goes where the mark is.
      const at = Math.min(...m.rests)
      const k = evs.findIndex((e) => e.cx > at)
      const gap = L - sum
      if (k >= 0) for (let j = k; j < ticks.length; j++) ticks[j] = (ticks[j] ?? 0) + gap
      sum = L
      warn(ctx, `rhythm:m${m.number}`, 'rhythm', `Read a rest of ${beatsOf(gap)} beat${gap === (4 * TPQ) / timeSignature.unit ? '' : 's'} in measure ${m.number}; check it.`, m.number)
    } else if (sum !== L) {
      length = sum
      if (!((first || last) && sum < L)) {
        warn(ctx, `rhythm:m${m.number}`, 'rhythm', `Measure ${m.number} adds up to ${beatsOf(sum)} beats, not ${timeSignature.beats}; check its rhythm.`, m.number)
      }
    }
    const events: TabEvent[] = evs.map((e, j) => {
      const notes: TabNote[] = e.digits.map((d) => {
        const n: TabNote = { string: d.string, fret: d.fret }
        if (d.technique) n.technique = d.technique
        if (d.tie || d.paren) n.tie = true
        if (d.muted) n.muted = true
        return n
      })
      const ev: TabEvent = { tick: ticks[j] ?? 0, duration: e.duration ?? 0, notes }
      if (e.brush) ev.brush = true
      ev.sourceX = round2(e.stem?.x ?? e.cx)
      return ev
    })
    for (const e of evs) {
      for (const d of e.digits) {
        if (d.fret > 24) warn(ctx, `notes:fret:m${m.number}`, 'notes', `Fret ${d.fret} in measure ${m.number} is past the end of the neck; check it.`, m.number)
        if (d.string === 5 && d.fret >= 1 && d.fret <= 5) warn(ctx, `notes:fifth:m${m.number}`, 'notes', `The 5th string can’t be fretted at ${d.fret} (it starts at the 5th fret); check measure ${m.number}.`, m.number)
        if (d.paren) warn(ctx, `notes:tie:m${m.number}`, 'notes', `Read the fret number in brackets in measure ${m.number} as a held note; check it.`, m.number)
      }
    }
    const tm: TabMeasure = { number: m.number, length, events }
    if (m.repeatStart) tm.repeatStart = true
    if (m.repeatEnd) tm.repeatEnd = true
    if (m.repeatTimes && m.repeatTimes !== 2) tm.repeatTimes = m.repeatTimes
    if (m.endings?.length) tm.endings = m.endings
    if (m.label) tm.label = m.label
    tm.source = {
      page: m.staff.page + 1,
      staff: m.pageStaff,
      x: round2(m.x0),
      y: round2(m.staff.top),
      width: round2(m.x1 - m.x0),
      height: round2(m.staff.bottom - m.staff.top),
    }
    return tm
  })
  return { measures: out, timeSignature, inferred }
}

