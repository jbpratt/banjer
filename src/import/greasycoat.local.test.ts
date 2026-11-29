// Acceptance test on the real Greasy Coat tab (local only: fixtures/local/ is gitignored; it's
// someone else's arrangement and must never be committed). Skipped when the files are missing.
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import type { Tab, TabMeasure } from '../domain/types.ts'
import { readTabPdf } from './index.ts'

const dir = fileURLToPath(new URL('../../fixtures/local/', import.meta.url))
const pdf = `${dir}Am_GreasyCoat.pdf`
const expectedPath = `${dir}greasycoat.expected.json`
const present = existsSync(pdf) && existsSync(expectedPath)

/** The musical content of a measure, without its source box or event positions. */
function content(m: TabMeasure) {
  const { source: _source, events, ...rest } = m
  void _source
  return { ...rest, events: events.map(({ sourceX: _x, ...e }) => (void _x, e)) }
}

describe.skipIf(!present)('Am_GreasyCoat.pdf (local fixture)', () => {
  it('reads to exactly the expected tab, with no warnings', async () => {
    const bytes = readFileSync(pdf)
    const data = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
    const tab = await readTabPdf(data, { fileName: 'Am_GreasyCoat.pdf' })
    const expected = JSON.parse(readFileSync(expectedPath, 'utf8')) as Tab

    expect(tab.warnings).toEqual([])
    expect(tab.title).toBe(expected.title)
    expect(tab.subtitle).toBe(expected.subtitle)
    expect(tab.author).toBe(expected.author)
    expect(tab.setup).toEqual(expected.setup)
    expect(tab.tuningText).toBe(expected.tuningText)
    expect(tab.timeSignature).toEqual(expected.timeSignature)
    expect(tab.key).toEqual({ tonic: 'A', text: 'A Modal' })
    expect(tab.guessed).toEqual(['timeSignature'])
    expect(tab.tempo).toBeUndefined()
    expect(tab.pages).toEqual([{ width: 612, height: 792 }])
    expect(tab.measures.map(content)).toEqual(expected.measures.map(content))
    tab.measures.forEach((m, i) => {
      const want = expected.measures[i]?.source
      expect(m.source?.page).toBe(want?.page)
      expect(m.source?.staff).toBe(want?.staff)
      for (const k of ['x', 'y', 'width', 'height'] as const) expect(Math.abs((m.source?.[k] ?? NaN) - (want?.[k] ?? NaN))).toBeLessThanOrEqual(1)
      for (const e of m.events) expect(e.sourceX).toBeGreaterThan(m.source?.x ?? Infinity)
    })
  })
})
