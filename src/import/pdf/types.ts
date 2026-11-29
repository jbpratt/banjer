// Drawing primitives from a PDF page, in one coordinate system: PDF points from the page's
// top-left, y down (after the CTM, the page's /Rotate and its view box). The pdf.js adapter
// (extract.ts) produces them; the recognizer (../recognize) reads them and never sees pdf.js.

export interface TextRun {
  text: string
  /** Left end of the baseline. */
  x: number
  /** Baseline. */
  y: number
  /** Advance width. */
  width: number
  /** Effective font size (the em, in points). */
  size: number
  /** Font id, stable across the document's pages (key into PdfDoc.fonts). */
  font: string
}

export interface FontInfo {
  /** Base font name without its subset tag ("Helvetica"), when known. */
  name: string
  bold: boolean
}

/** One straight piece of a stroked path. */
export interface Segment {
  x1: number
  y1: number
  x2: number
  y2: number
  /** Effective line width in points (at paint time). */
  lineWidth: number
  /** Id of the path it came from: pieces of one polyline share it. */
  path: number
  /** The subpath was closed (an outline: a rect, a box). */
  closed: boolean
}

/** A filled straight-edged subpath (no curves). */
export interface Fill {
  x: number
  y: number
  w: number
  h: number
  /** An axis-aligned rectangle. */
  rect: boolean
  path: number
}

/** A subpath with Bézier curves (arcs, circles, dots). */
export interface Curve {
  /** [x, y] pairs: the start point, then three per cubic (quadratics are raised to cubics). */
  points: number[]
  cubics: number
  /** Bounding box of the curve itself (not of its control points). */
  x: number
  y: number
  w: number
  h: number
  /** Closed explicitly, or ends where it starts. */
  closed: boolean
  stroke: boolean
  fill: boolean
  lineWidth: number
  path: number
}

export interface PagePrimitives {
  width: number
  height: number
  texts: TextRun[]
  segments: Segment[]
  fills: Fill[]
  curves: Curve[]
}

export interface PdfDoc {
  pages: PagePrimitives[]
  fonts: Record<string, FontInfo>
  /** From the Info dictionary. */
  info: { title?: string; author?: string; creator?: string }
}
