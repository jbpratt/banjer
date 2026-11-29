// Test-only sinks for draw.ts: synthetic primitives (what the pdf.js adapter would produce), and
// a PDF content stream drawn the way TablEdit on the Mac does it (text, strokes and curves
// through a y-flipping `cm`; fills in raw page space).
import type { Curve, PagePrimitives, PdfDoc } from '../pdf/types.ts'
import { measure, type FontStyle, type Pt, type Sink } from './draw.ts'
import { writePdf } from './pdfWriter.ts'

const K = 0.5523 // circle by four cubics

function circlePoints(cx: number, cy: number, r: number): number[] {
  const k = K * r
  return [
    cx + r, cy,
    cx + r, cy + k, cx + k, cy + r, cx, cy + r,
    cx - k, cy + r, cx - r, cy + k, cx - r, cy,
    cx - r, cy - k, cx - k, cy - r, cx, cy - r,
    cx + k, cy - r, cx + r, cy - k, cx + r, cy,
  ]
}

export class PrimitiveSink implements Sink {
  pages: PagePrimitives[] = []
  private path = 0
  private get cur(): PagePrimitives {
    const p = this.pages[this.pages.length - 1]
    if (!p) throw new Error('no page')
    return p
  }
  page(width: number, height: number) {
    this.pages.push({ width, height, texts: [], segments: [], fills: [], curves: [] })
  }
  text(str: string, x: number, baseline: number, size: number, font: FontStyle) {
    this.cur.texts.push({ text: str, x, y: baseline, width: measure(str, size, font), size, font: font === 'bold' ? 'HB' : 'H' })
  }
  line(points: Pt[], width: number, closed = false) {
    const path = this.path++
    const pts = closed ? [...points, points[0] as Pt] : points
    for (let i = 0; i + 1 < pts.length; i++) {
      const [x1, y1] = pts[i] as Pt
      const [x2, y2] = pts[i + 1] as Pt
      this.cur.segments.push({ x1, y1, x2, y2, lineWidth: width, path, closed })
    }
  }
  fillRect(x: number, y: number, w: number, h: number, white = false) {
    if (white) return // the adapter drops knockouts
    this.cur.fills.push({ x, y, w, h, rect: true, path: this.path++ })
  }
  fillPoly(points: Pt[]) {
    const xs = points.map((p) => p[0])
    const ys = points.map((p) => p[1])
    this.cur.fills.push({ x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys), rect: false, path: this.path++ })
  }
  private curve(c: Omit<Curve, 'path'>) {
    this.cur.curves.push({ ...c, path: this.path++ })
  }
  circle(cx: number, cy: number, r: number, width: number) {
    this.curve({ points: circlePoints(cx, cy, r), cubics: 4, x: cx - r, y: cy - r, w: 2 * r, h: 2 * r, closed: true, stroke: true, fill: false, lineWidth: width })
  }
  dot(cx: number, cy: number, r: number) {
    this.curve({ points: circlePoints(cx, cy, r), cubics: 4, x: cx - r, y: cy - r, w: 2 * r, h: 2 * r, closed: true, stroke: false, fill: true, lineWidth: 0 })
  }
  arc(x0: number, x1: number, y: number, lift: number, width: number) {
    const apex = y + 0.75 * lift
    this.curve({ points: [x0, y, x0, y + lift, x1, y + lift, x1, y], cubics: 1, x: Math.min(x0, x1), y: Math.min(y, apex), w: Math.abs(x1 - x0), h: Math.abs(apex - y), closed: false, stroke: true, fill: false, lineWidth: width })
  }
  doc(info: PdfDoc['info'] = {}): PdfDoc {
    return { pages: this.pages, fonts: { H: { name: 'Helvetica', bold: false }, HB: { name: 'Helvetica-Bold', bold: true } }, info }
  }
}

const f = (n: number) => (Math.round(n * 1000) / 1000).toString()

/** Layout units like TablEdit's: strokes go through `q U 0 0 -U ox oy cm`. */
const U = 0.6672727
const OX = 22.40909

export class PdfSink implements Sink {
  pages: { width: number; height: number; content: string[] }[] = []
  private get cur() {
    const p = this.pages[this.pages.length - 1]
    if (!p) throw new Error('no page')
    return p
  }
  // Page point (top-left) → layout unit inside the flipped cm.
  private u = (x: number, y: number) => `${f((x - OX) / U)} ${f((y - 18) / U)}`
  private flipped(body: string) {
    this.cur.content.push(`q ${f(U)} 0 0 ${f(-U)} ${f(OX)} ${f(this.cur.height - 18)} cm ${body} Q`)
  }
  page(width: number, height: number) {
    this.pages.push({ width, height, content: [] })
  }
  text(str: string, x: number, baseline: number, size: number, font: FontStyle) {
    const esc = str.replace(/[\\()]/g, (c) => `\\${c}`)
    const s = size / U
    this.flipped(`BT /${font === 'bold' ? 'F2' : 'F1'} 1 Tf ${f(s)} 0 0 ${f(-s)} ${this.u(x, baseline)} Tm (${esc}) Tj ET`)
  }
  line(points: Pt[], width: number, closed = false) {
    // Width set outside the q…Q, in layout units (as TablEdit does).
    const [p0, ...rest] = points
    if (!p0) return
    const path = `${this.u(...p0)} m ${rest.map((p) => `${this.u(...p)} l`).join(' ')}${closed ? ' h' : ''} S`
    this.cur.content.push(`${f(width / U)} w`)
    this.flipped(path)
  }
  // Fills in raw page space (y up), no cm.
  private raw = (x: number, y: number) => `${f(x)} ${f(this.cur.height - y)}`
  fillRect(x: number, y: number, w: number, h: number, white = false) {
    const c = white ? '1 1 1 rg' : '0 0 0 rg'
    this.cur.content.push(`${c} ${this.raw(x, y + h)} ${f(w)} ${f(h)} re f 0 0 0 rg`)
  }
  fillPoly(points: Pt[]) {
    const [p0, ...rest] = points
    if (!p0) return
    this.cur.content.push(`${this.raw(...p0)} m ${rest.map((p) => `${this.raw(...p)} l`).join(' ')} h f`)
  }
  private bezier(pts: number[], close: boolean, paint: string, inLayout: boolean) {
    const P = (i: number) => (inLayout ? this.u(pts[i] ?? 0, pts[i + 1] ?? 0) : this.raw(pts[i] ?? 0, pts[i + 1] ?? 0))
    let s = `${P(0)} m`
    for (let i = 2; i + 5 < pts.length + 0; i += 6) s += ` ${P(i)} ${P(i + 2)} ${P(i + 4)} c`
    if (close) s += ' h'
    return `${s} ${paint}`
  }
  circle(cx: number, cy: number, r: number, width: number) {
    this.cur.content.push(`${f(width / U)} w`)
    this.flipped(this.bezier(circlePoints(cx, cy, r), true, 'S', true))
  }
  dot(cx: number, cy: number, r: number) {
    this.cur.content.push(this.bezier(circlePoints(cx, cy, r), false, 'f', false))
  }
  arc(x0: number, x1: number, y: number, lift: number, width: number) {
    this.cur.content.push(`${f(width / U)} w`)
    this.flipped(this.bezier([x0, y, x0, y + lift, x1, y + lift, x1, y], false, 'S', true))
  }
  pdf(info: { title?: string; author?: string; creator?: string } = {}): Uint8Array {
    return writePdf(this.pages.map((p) => ({ width: p.width, height: p.height, content: p.content.join('\n') })), info)
  }
}
