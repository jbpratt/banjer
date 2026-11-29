// End to end: a synthetic PDF of SAMPLE_TAB (drawn TablEdit-style, written by a tiny PDF
// writer) through real pdf.js extraction and recognition.
import { describe, expect, it } from 'vitest'
import { SAMPLE_TAB } from '../theory/sampleTab.ts'
import { readTabPdf, TabReadError } from './index.ts'
import { musical } from './test/compare.ts'
import { drawTab } from './test/draw.ts'
import { writePdf } from './test/pdfWriter.ts'
import { PdfSink } from './test/sinks.ts'

const buf = (bytes: Uint8Array): ArrayBuffer => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer

async function codeOf(p: Promise<unknown>): Promise<string> {
  try {
    await p
    return 'none'
  } catch (e) {
    return e instanceof TabReadError ? e.code : `other: ${String(e)}`
  }
}

describe('readTabPdf', () => {
  it('reads a PDF of SAMPLE_TAB back to SAMPLE_TAB', async () => {
    const sink = new PdfSink()
    drawTab(SAMPLE_TAB, sink)
    const tab = await readTabPdf(buf(sink.pdf({ creator: 'TablEdit' })))
    expect(musical(tab)).toEqual(musical(SAMPLE_TAB))
    expect(tab.guessed).toEqual(['timeSignature'])
    expect(tab.warnings.map((w) => w.id)).toEqual(['brushes'])
    expect(tab.pages).toEqual([{ width: 612, height: 792 }])
    const src = tab.measures[0]?.source
    expect(src).toMatchObject({ page: 1, staff: 1 })
    // Within float32 path data and layout-unit rounding of the page points drawn.
    expect(src?.x).toBeCloseTo(48, 1)
    expect(src?.y).toBeCloseTo(120, 1)
    expect(src?.height).toBeCloseTo(32, 1)
  })

  it('reads a two-page PDF', async () => {
    const sink = new PdfSink()
    drawTab(SAMPLE_TAB, sink, { perSystem: 2, systemsPerPage: 2 })
    const tab = await readTabPdf(buf(sink.pdf()))
    expect(musical(tab)).toEqual(musical(SAMPLE_TAB))
    expect(tab.pages).toHaveLength(2)
    expect(tab.measures[4]?.source).toMatchObject({ page: 2, staff: 1 })
  })

  it('rejects a file that isn’t a PDF', async () => {
    expect(await codeOf(readTabPdf(buf(new TextEncoder().encode('just some text, not a pdf'))))).toBe('not-pdf')
  })

  it('rejects a damaged PDF', async () => {
    expect(await codeOf(readTabPdf(buf(new TextEncoder().encode('%PDF-1.4\n%garbage with no objects\n'))))).toBe('not-pdf')
  })

  it('rejects a PDF with no text (a scan) as no-text', async () => {
    const lines = Array.from({ length: 5 }, (_, k) => `48 ${700 - k * 8} m 564 ${700 - k * 8} l S`).join('\n')
    expect(await codeOf(readTabPdf(buf(writePdf([{ width: 612, height: 792, content: lines }]))))).toBe('no-text')
  })

  it('rejects a PDF with text but no staff as no-tab', async () => {
    const content = 'BT /F1 12 Tf 72 720 Td (A letter, not a tab) Tj ET'
    expect(await codeOf(readTabPdf(buf(writePdf([{ width: 612, height: 792, content }]))))).toBe('no-tab')
  })
})
