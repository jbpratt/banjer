// The pdf.js adapter: PDF bytes → per-page drawing primitives (types.ts), normalized to PDF
// points from the page's top-left, y down. pdf.js is passed in (load.ts picks the build), so
// this module never imports it at runtime.
//
// Paths come from the operator list: we track the CTM through save/restore/transform (and form
// XObjects) ourselves, because one PDF can mix spaces (TablEdit on the Mac draws text, strokes
// and curves through a y-flipping `cm` and fills in raw page space). Text comes from
// getTextContent, whose transforms already include the CTM.
import type * as PdfJs from 'pdfjs-dist'
import type { Curve, Fill, FontInfo, PagePrimitives, PdfDoc, Segment, TextRun } from './types.ts'

export type PdfJsModule = typeof PdfJs
type Matrix = [number, number, number, number, number, number]

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0]

function mul(m: Matrix, n: Matrix): Matrix {
  // m × n in PDF's row-vector convention: apply n, then m.
  return [
    m[0] * n[0] + m[2] * n[1],
    m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4],
    m[1] * n[4] + m[3] * n[5] + m[5],
  ]
}

const apply = (m: Matrix, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]
const scaleOf = (m: Matrix): number => Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]))

function asMatrix(v: unknown): Matrix | null {
  if (!v || typeof (v as ArrayLike<number>).length !== 'number') return null
  const a = Array.from(v as ArrayLike<number>)
  return a.length === 6 && a.every(Number.isFinite) ? (a as Matrix) : null
}

/** Colour → is it (near) white, or invisible? Knockouts are white boxes behind every glyph. */
function isWhite(args: unknown[]): boolean {
  const v = args[0]
  if (typeof v === 'string') {
    const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(v)
    if (!m) return false
    return [m[1], m[2], m[3]].every((h) => parseInt(h ?? '0', 16) > 242)
  }
  const nums = args.filter((x): x is number => typeof x === 'number')
  if (nums.length === 1) return (nums[0] ?? 0) > 0.95
  if (nums.length === 3) {
    const max = Math.max(...nums) > 1 ? 255 : 1
    return nums.every((c) => c / max > 0.95)
  }
  if (nums.length === 4) return nums.every((c) => c < 0.05)
  return false
}

interface GState {
  ctm: Matrix
  lineWidth: number
  fillWhite: boolean
  strokeWhite: boolean
}

type PathEl = { op: 'M' | 'L'; x: number; y: number } | { op: 'C'; pts: number[] } | { op: 'Z' }

/** Decode pdf.js path data: 0 moveTo, 1 lineTo, 2 curveTo, 3 quadraticCurveTo, 4 closePath. */
function decodePath(data: ArrayLike<number>): PathEl[] {
  const out: PathEl[] = []
  let cx = 0
  let cy = 0
  for (let i = 0; i < data.length; ) {
    const op = data[i++]
    const at = (k: number) => data[i + k] ?? 0
    if (op === 0 || op === 1) {
      cx = at(0)
      cy = at(1)
      out.push({ op: op === 0 ? 'M' : 'L', x: cx, y: cy })
      i += 2
    } else if (op === 2) {
      out.push({ op: 'C', pts: [at(0), at(1), at(2), at(3), at(4), at(5)] })
      cx = at(4)
      cy = at(5)
      i += 6
    } else if (op === 3) {
      const [qx, qy, x, y] = [at(0), at(1), at(2), at(3)]
      out.push({ op: 'C', pts: [cx + (2 / 3) * (qx - cx), cy + (2 / 3) * (qy - cy), x + (2 / 3) * (qx - x), y + (2 / 3) * (qy - y), x, y] })
      cx = x
      cy = y
      i += 4
    } else if (op === 4) {
      out.push({ op: 'Z' })
    } else {
      break // unknown op: stop rather than misread the rest
    }
  }
  return out
}

function bezierBox(p: number[]): { x0: number; y0: number; x1: number; y1: number } {
  let x0 = Infinity
  let y0 = Infinity
  let x1 = -Infinity
  let y1 = -Infinity
  const take = (x: number, y: number) => {
    x0 = Math.min(x0, x)
    y0 = Math.min(y0, y)
    x1 = Math.max(x1, x)
    y1 = Math.max(y1, y)
  }
  take(p[0] ?? 0, p[1] ?? 0)
  for (let k = 2; k + 5 < p.length + 0; k += 6) {
    const [ax, ay, bx, by, cx, cy] = p.slice(k, k + 6) as [number, number, number, number, number, number]
    const sx = p[k - 2] ?? 0
    const sy = p[k - 1] ?? 0
    for (let t = 1; t <= 16; t++) {
      const u = t / 16
      const v = 1 - u
      take(
        v * v * v * sx + 3 * v * v * u * ax + 3 * v * u * u * bx + u * u * u * cx,
        v * v * v * sy + 3 * v * v * u * ay + 3 * v * u * u * by + u * u * u * cy,
      )
    }
  }
  return { x0, y0, x1, y1 }
}

interface PaintMode {
  stroke: boolean
  fill: boolean
  close: boolean
}

class PageCollector {
  segments: Segment[] = []
  fills: Fill[] = []
  curves: Curve[] = []
  private nextPath = 0

  constructor(private readonly base: Matrix) {}

  paint(data: ArrayLike<number>, mode: PaintMode, gs: GState) {
    const m = mul(this.base, gs.ctm)
    const lineWidth = gs.lineWidth * scaleOf(gs.ctm)
    const stroke = mode.stroke && !gs.strokeWhite
    const fill = mode.fill && !gs.fillWhite
    if (!stroke && !fill) return
    // Split into subpaths at each moveTo.
    const subs: PathEl[][] = []
    for (const el of decodePath(data)) {
      if (el.op === 'M' || subs.length === 0) subs.push([])
      subs[subs.length - 1]?.push(el)
    }
    for (const sub of subs) this.subpath(sub, m, lineWidth, stroke, fill, mode.close)
  }

  private subpath(sub: PathEl[], m: Matrix, lineWidth: number, stroke: boolean, fill: boolean, close: boolean) {
    const path = this.nextPath++
    // Flatten to page points: a list of pieces, each a line or a cubic.
    const pts: number[] = [] // for the curve primitive
    const lines: [number, number, number, number][] = []
    let start: [number, number] | null = null
    let cur: [number, number] | null = null
    let cubics = 0
    let closed = close
    for (const el of sub) {
      if (el.op === 'M') {
        start = cur = apply(m, el.x, el.y)
        pts.push(cur[0], cur[1])
      } else if (el.op === 'L') {
        const p = apply(m, el.x, el.y)
        if (cur) lines.push([cur[0], cur[1], p[0], p[1]])
        else start = p
        cur = p
      } else if (el.op === 'C') {
        if (!cur) continue
        const a = apply(m, el.pts[0] ?? 0, el.pts[1] ?? 0)
        const b = apply(m, el.pts[2] ?? 0, el.pts[3] ?? 0)
        const c = apply(m, el.pts[4] ?? 0, el.pts[5] ?? 0)
        // Keep `pts` a chain of cubics: a straight piece before a curve becomes a flat cubic.
        const last: [number, number] = [pts[pts.length - 2] ?? cur[0], pts[pts.length - 1] ?? cur[1]]
        if (Math.hypot(last[0] - cur[0], last[1] - cur[1]) > 1e-6) pts.push(last[0], last[1], cur[0], cur[1], cur[0], cur[1])
        pts.push(a[0], a[1], b[0], b[1], c[0], c[1])
        cubics++
        cur = c
      } else {
        closed = true
        if (cur && start && Math.hypot(cur[0] - start[0], cur[1] - start[1]) > 1e-6) lines.push([cur[0], cur[1], start[0], start[1]])
        cur = start
      }
    }
    if (!start) return
    if (cubics > 0) {
      const box = bezierBox(pts)
      const endX = pts[pts.length - 2] ?? 0
      const endY = pts[pts.length - 1] ?? 0
      const ends = Math.hypot(endX - start[0], endY - start[1]) < 0.05
      this.curves.push({ points: pts, cubics, x: box.x0, y: box.y0, w: box.x1 - box.x0, h: box.y1 - box.y0, closed: closed || ends, stroke, fill, lineWidth, path })
      return
    }
    if (stroke) {
      for (const [x1, y1, x2, y2] of lines) {
        if (Math.hypot(x2 - x1, y2 - y1) < 1e-3) continue
        this.segments.push({ x1, y1, x2, y2, lineWidth, path, closed })
      }
    }
    if (fill && lines.length >= 2) {
      const xs = [start[0], ...lines.map((l) => l[2])]
      const ys = [start[1], ...lines.map((l) => l[3])]
      const x0 = Math.min(...xs)
      const y0 = Math.min(...ys)
      const x1 = Math.max(...xs)
      const y1 = Math.max(...ys)
      const eps = 0.01
      const rect = lines.every(([ax, ay, bx, by]) => Math.abs(ax - bx) < eps || Math.abs(ay - by) < eps) &&
        xs.every((x) => Math.abs(x - x0) < eps || Math.abs(x - x1) < eps) &&
        ys.every((y) => Math.abs(y - y0) < eps || Math.abs(y - y1) < eps)
      this.fills.push({ x: x0, y: y0, w: x1 - x0, h: y1 - y0, rect, path })
    }
  }
}

function paintModes(OPS: Record<string, number>): Map<number, PaintMode> {
  const modes = new Map<number, PaintMode>()
  const add = (name: string, stroke: boolean, fill: boolean, close: boolean) => {
    const code = OPS[name]
    if (code !== undefined) modes.set(code, { stroke, fill, close })
  }
  add('stroke', true, false, false)
  add('closeStroke', true, false, true)
  add('fill', false, true, true)
  add('eoFill', false, true, true)
  add('fillStroke', true, true, false)
  add('eoFillStroke', true, true, false)
  add('closeFillStroke', true, true, true)
  add('closeEOFillStroke', true, true, true)
  add('endPath', false, false, false)
  return modes
}

/** Read every page's primitives. Rejects with pdf.js's own errors (see read.ts for mapping). */
export async function extractPdf(pdfjs: PdfJsModule, data: Uint8Array): Promise<PdfDoc> {
  const task = pdfjs.getDocument({ data, verbosity: 0, useSystemFonts: false, disableFontFace: true, fontExtraProperties: true, stopAtErrors: false })
  let doc: Awaited<typeof task.promise>
  try {
    doc = await task.promise
  } catch (e) {
    // A damaged or encrypted file: free the loading task (and its worker) before passing it on.
    await task.destroy().catch(() => {})
    throw e
  }
  try {
    const OPS = pdfjs.OPS as unknown as Record<string, number>
    const op = (name: string) => OPS[name] ?? -1
    const modes = paintModes(OPS)
    const fonts: Record<string, FontInfo> = {}
    const pages: PagePrimitives[] = []
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p)
      const viewport = page.getViewport({ scale: 1 })
      const base = (asMatrix(viewport.transform) ?? IDENTITY) as Matrix
      const collector = new PageCollector(base)
      const list = await page.getOperatorList()
      const stack: GState[] = []
      let gs: GState = { ctm: IDENTITY, lineWidth: 1, fillWhite: false, strokeWhite: false }
      for (let i = 0; i < list.fnArray.length; i++) {
        const fn = list.fnArray[i]
        const args = (list.argsArray[i] ?? []) as unknown[]
        if (fn === op('save') || fn === op('paintFormXObjectBegin')) {
          stack.push(gs)
          gs = { ...gs }
          if (fn === op('paintFormXObjectBegin')) {
            const fm = asMatrix(args[0])
            if (fm) gs.ctm = mul(gs.ctm, fm)
          }
        } else if (fn === op('restore') || fn === op('paintFormXObjectEnd')) {
          gs = stack.pop() ?? gs
        } else if (fn === op('transform')) {
          const t = asMatrix(args)
          if (t) gs.ctm = mul(gs.ctm, t)
        } else if (fn === op('setLineWidth')) {
          const w = Number(args[0])
          if (Number.isFinite(w)) gs.lineWidth = w
        } else if (fn === op('setGState')) {
          for (const entry of (args[0] as unknown[] | undefined) ?? []) {
            if (Array.isArray(entry) && entry[0] === 'LW' && Number.isFinite(Number(entry[1]))) gs.lineWidth = Number(entry[1])
          }
        } else if (fn === op('setFillRGBColor') || fn === op('setFillGray') || fn === op('setFillCMYKColor') || fn === op('setFillColor')) {
          gs.fillWhite = isWhite(args)
        } else if (fn === op('setStrokeRGBColor') || fn === op('setStrokeGray') || fn === op('setStrokeCMYKColor') || fn === op('setStrokeColor')) {
          gs.strokeWhite = isWhite(args)
        } else if (fn === op('setFillTransparent')) {
          gs.fillWhite = true
        } else if (fn === op('setStrokeTransparent')) {
          gs.strokeWhite = true
        } else if (fn === op('constructPath')) {
          const mode = modes.get(Number(args[0]))
          const datas = args[1]
          if (!mode || !Array.isArray(datas)) continue
          for (const d of datas) if (d && typeof (d as ArrayLike<number>).length === 'number') collector.paint(d as ArrayLike<number>, mode, gs)
        }
      }

      const content = await page.getTextContent()
      const texts: TextRun[] = []
      for (const item of content.items) {
        if (!('str' in item) || !item.str.trim()) continue
        const t = asMatrix(item.transform)
        if (!t) continue
        const m = mul(base, t)
        const size = Math.hypot(m[2], m[3])
        if (size <= 0 || Math.abs(m[1]) > 0.05 * size || Math.abs(m[2]) > 0.05 * size) continue // rotated text
        texts.push({ text: item.str, x: m[4], y: m[5], width: item.width * Math.hypot(base[0], base[1]), size, font: item.fontName })
        if (!fonts[item.fontName]) fonts[item.fontName] = fontInfo(page, item.fontName)
      }
      pages.push({ width: viewport.width, height: viewport.height, texts, segments: collector.segments, fills: collector.fills, curves: collector.curves })
      page.cleanup()
    }
    const meta = await doc.getMetadata().catch(() => null)
    const raw = (meta?.info ?? {}) as Record<string, unknown>
    const str = (k: string) => (typeof raw[k] === 'string' && (raw[k] as string).trim() ? (raw[k] as string).trim() : undefined)
    const info: PdfDoc['info'] = {}
    const title = str('Title')
    const author = str('Author')
    const creator = str('Creator')
    if (title) info.title = title
    if (author) info.author = author
    if (creator) info.creator = creator
    return { pages, fonts, info }
  } finally {
    await task.destroy()
  }
}

function fontInfo(page: PdfJs.PDFPageProxy, id: string): FontInfo {
  try {
    if (page.commonObjs.has(id)) {
      const f = page.commonObjs.get(id) as { name?: string; bold?: boolean } | null
      const name = (f?.name ?? id).replace(/^[A-Z]{6}\+/, '')
      return { name, bold: !!f?.bold || /bold|black|heavy/i.test(name) }
    }
  } catch {
    // Font object not ready: fall through.
  }
  return { name: id, bold: false }
}
