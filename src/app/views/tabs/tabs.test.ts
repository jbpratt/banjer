import { describe, expect, it } from 'vitest'
import { TabReadError } from '../../../import/index.ts'
import { SAMPLE_TAB } from '../../../theory/sampleTab.ts'
import {
  checkLink,
  clampPrefs,
  fetchProblem,
  fnv1a64,
  formatTabQuery,
  importSummary,
  isPdf,
  linkErrorText,
  makeMeta,
  parseMeta,
  parseTabQuery,
  prefsLine,
  prefsQuery,
  readErrorText,
  resolveTab,
  setupLine,
  slugify,
  sortMetas,
  tabId,
  withPrefs,
  withQuery,
} from './tabs.ts'
import { DEFAULT_TAB_PREFS } from './tabTypes.ts'
import type { TabMeta } from './tabTypes.ts'

const utf8 = (s: string) => new TextEncoder().encode(s)

/** Reference FNV-1a 64 with BigInt. */
function fnvRef(bytes: Uint8Array): string {
  let h = 0xcbf29ce484222325n
  for (const b of bytes) h = ((h ^ BigInt(b)) * 0x100000001b3n) & 0xffffffffffffffffn
  return h.toString(16).padStart(16, '0')
}

describe('fnv1a64 and tabId', () => {
  it('matches the published vectors', () => {
    expect(fnv1a64(utf8(''))).toBe('cbf29ce484222325')
    expect(fnv1a64(utf8('a'))).toBe('af63dc4c8601ec8c')
    expect(fnv1a64(utf8('foobar'))).toBe('85944171f73967e8')
  })

  it('matches a BigInt reference over every byte value', () => {
    const bytes = new Uint8Array(4096).map((_, i) => (i * 131 + (i >> 3)) & 0xff)
    expect(fnv1a64(bytes)).toBe(fnvRef(bytes))
  })

  it('takes 12 hex for the id', () => {
    expect(tabId(utf8('a'))).toBe('af63dc4c8601')
  })
})

describe('isPdf', () => {
  it('checks the magic bytes, not a content type', () => {
    expect(isPdf(utf8('%PDF-1.4\n…'))).toBe(true)
    expect(isPdf(utf8('\n\n%PDF-1.7'))).toBe(true)
    expect(isPdf(utf8('<!doctype html><html>'))).toBe(false)
    expect(isPdf(utf8(''))).toBe(false)
  })
})

describe('tab query', () => {
  it('parses and clamps', () => {
    expect(parseTabQuery('speed=0.7&semi=2&loop=B&at=5')).toEqual({ speed: 0.7, semi: 2, loop: 'B', at: 5 })
    expect(parseTabQuery('speed=0.1&semi=13.6')).toEqual({ speed: 0.25, semi: 12 })
    expect(parseTabQuery('speed=2')).toEqual({ speed: 1.5 })
    expect(parseTabQuery('loop=b')).toEqual({ loop: 'B' })
    expect(parseTabQuery('loop=18-9')).toEqual({ loop: '9-18' })
    expect(parseTabQuery('loop=all')).toEqual({ loop: 'all' })
    expect(parseTabQuery('loop=AB&at=-1&speed=0')).toBeUndefined()
    expect(parseTabQuery('')).toBeUndefined()
    expect(parseTabQuery(undefined)).toBeUndefined()
  })

  it('formats in a fixed order and round-trips', () => {
    const q = { at: 3, loop: '9-18', semi: -2, speed: 0.65 }
    expect(formatTabQuery(q)).toBe('speed=0.65&semi=-2&loop=9-18&at=3')
    expect(parseTabQuery(formatTabQuery(q))).toEqual(q)
    expect(formatTabQuery({})).toBe('')
  })
})

describe('prefs', () => {
  it('clamps stored prefs and fills defaults', () => {
    expect(clampPrefs(null)).toEqual(DEFAULT_TAB_PREFS)
    expect(clampPrefs({ speed: 7, semi: -30, loop: { from: 9, to: 18 }, loopOn: true, countIn: 9, click: 'yes' })).toEqual({
      speed: 1.5,
      semi: -12,
      loop: { from: 9, to: 18 },
      loopOn: true,
      countIn: 2,
      click: false,
    })
    expect(clampPrefs({ loop: { from: 5, to: 2 } }).loop).toBeNull()
    expect(clampPrefs({ loop: { part: 'B' } }).loop).toEqual({ part: 'B' })
  })

  it('writes only non-default prefs into the address', () => {
    expect(prefsQuery(DEFAULT_TAB_PREFS)).toEqual({})
    expect(prefsQuery({ ...DEFAULT_TAB_PREFS, speed: 0.7, semi: 2, loop: { part: 'B' }, loopOn: true })).toEqual({ speed: 0.7, semi: 2, loop: 'B' })
    expect(prefsQuery({ ...DEFAULT_TAB_PREFS, loop: { from: 9, to: 18 }, loopOn: false })).toEqual({})
    expect(prefsQuery({ ...DEFAULT_TAB_PREFS, loop: null, loopOn: true })).toEqual({ loop: 'all' })
  })

  it('applies a link to prefs and back', () => {
    const p = withQuery(DEFAULT_TAB_PREFS, { speed: 0.6, loop: '9-18', at: 4 })
    expect(p).toMatchObject({ speed: 0.6, loop: { from: 9, to: 18 }, loopOn: true })
    expect(prefsQuery(p)).toEqual({ speed: 0.6, loop: '9-18' })
    expect(withQuery(DEFAULT_TAB_PREFS, { loop: 'B' }).loop).toEqual({ part: 'B' })
  })

  it('saves prefs to the tab they belong to, not whichever is open', () => {
    const row = (id: string): TabMeta => ({ id, slug: id, title: id, fileName: '', size: 0, setupLine: '', openWarnings: 0, prefs: DEFAULT_TAB_PREFS })
    const list = [row('a'), row('b')]
    const next = { ...DEFAULT_TAB_PREFS, speed: 0.6 }
    const out = withPrefs(list, 'a', next)
    expect(out.meta).toEqual({ ...row('a'), prefs: next })
    expect(out.metas.map((m) => m.prefs.speed)).toEqual([0.6, 1])
    expect(list[0]!.prefs.speed).toBe(1)
    expect(withPrefs(list, 'gone', next).meta).toBeNull()
  })

  it('reads remembered settings as a row line', () => {
    expect(prefsLine(DEFAULT_TAB_PREFS)).toBe('')
    expect(prefsLine({ ...DEFAULT_TAB_PREFS, speed: 0.7, semi: 2, loop: { part: 'B' }, loopOn: true })).toBe('70% · +2 · loop B')
    expect(prefsLine({ ...DEFAULT_TAB_PREFS, semi: -3 })).toBe('−3')
  })
})

describe('slugs and rows', () => {
  it('slugifies titles', () => {
    expect(slugify('Greasy Coat')).toBe('greasy-coat')
    expect(slugify("Soldier's Joy")).toBe('soldiers-joy')
    expect(slugify('  Café — Tune #2 ')).toBe('cafe-tune-2')
    expect(slugify('★')).toBe('tab')
  })

  it('makes the setup line from the effective tab', () => {
    expect(setupLine(SAMPLE_TAB)).toBe('G major · Open G gDGBD · no capo · 7 bars')
    const greasy = { ...SAMPLE_TAB, key: { tonic: 'A' as const, text: 'A Modal' }, setup: { tuning: 'sawmill' as const, capo: 2 } }
    expect(setupLine(greasy)).toBe('A modal · Sawmill gDGCD · capo 2 · 7 bars')
  })

  it('makes meta with fixes applied and counts open warnings', () => {
    const parsed = {
      ...SAMPLE_TAB,
      warnings: [
        { id: 'timeSignature', text: 'No time signature printed.', field: 'timeSignature' as const },
        { id: 'tempo', text: 'No tempo printed.', field: 'tempo' as const },
      ],
    }
    const meta = makeMeta('0123456789ab', { parsed, edits: { title: 'My Breakdown', checked: ['tempo'] }, reader: 1 }, { fileName: 'b.pdf', size: 10 })
    // The reader's (less the checked tempo) and the form's (m. 4), as the player's panel counts them.
    expect(meta).toMatchObject({ id: '0123456789ab', slug: 'my-breakdown', title: 'My Breakdown', openWarnings: 2, prefs: DEFAULT_TAB_PREFS })
    const checked = makeMeta('x', { parsed, edits: { checked: ['tempo', 'form:ending-repeat:m4'] }, reader: 1 }, { fileName: '', size: 0 })
    expect(checked.openWarnings).toBe(1)
    // A timeline warning counts too: m. 1 opens with a tie to nothing (plus m. 4's form warning).
    const [m1, ...rest] = SAMPLE_TAB.measures
    const [e1, ...events] = m1!.events
    const tied = { ...SAMPLE_TAB, measures: [{ ...m1!, events: [{ ...e1!, notes: [{ string: 3 as const, fret: 0, tie: true }] }, ...events] }, ...rest] }
    expect(makeMeta('y', { parsed: tied, edits: {}, reader: 1 }, { fileName: '', size: 0 }).openWarnings).toBe(2)
    expect(parseMeta(JSON.parse(JSON.stringify(meta)))).toEqual(meta)
    expect(parseMeta({ id: 1 })).toBeNull()
  })

  const meta = (id: string, title: string): TabMeta => ({
    id,
    slug: slugify(title),
    title,
    fileName: '',
    size: 0,
    setupLine: '',
    openWarnings: 0,
    prefs: DEFAULT_TAB_PREFS,
  })

  it('sorts alphabetically and resolves id, then a unique slug', () => {
    const metas = [meta('bbbbbbbbbbbb', 'Greasy Coat'), meta('aaaaaaaaaaaa', 'Cluck Old Hen'), meta('cccccccccccc', 'Greasy Coat')]
    expect(sortMetas(metas).map((m) => m.title)).toEqual(['Cluck Old Hen', 'Greasy Coat', 'Greasy Coat'])
    expect(resolveTab(metas, 'cccccccccccc')).toEqual({ meta: metas[2], shared: false })
    expect(resolveTab(metas, 'cluck-old-hen')).toEqual({ meta: metas[1], shared: false })
    expect(resolveTab(metas, 'greasy-coat')).toEqual({ meta: metas[0], shared: true })
    expect(resolveTab(metas, 'nope')).toBeNull()
  })
})

describe('import errors', () => {
  it('names each reader failure', () => {
    expect(readErrorText(new TabReadError('not-pdf', ''))).toBe('That isn’t a PDF.')
    expect(readErrorText(new TabReadError('encrypted', ''))).toBe('This PDF is password-protected.')
    expect(readErrorText(new TabReadError('no-text', ''))).toMatch(/scan.*TablEdit/)
    expect(readErrorText(new TabReadError('no-tab', ''))).toBe('Couldn’t find a 5-line banjo tab staff in this PDF.')
    expect(readErrorText(new TabReadError('failed', 'The tab reader isn’t built yet.'))).toBe('Couldn’t read this PDF. The tab reader isn’t built yet.')
    expect(readErrorText(new Error('boom'))).toBe('Couldn’t read this PDF (boom).')
  })

  it('checks links before fetching', () => {
    expect(checkLink('https://raw.githubusercontent.com/a/b/main/t.pdf', 'https:')).toEqual({ url: 'https://raw.githubusercontent.com/a/b/main/t.pdf' })
    expect(checkLink('http://example.com/t.pdf', 'https:')).toEqual({ kind: 'mixed' })
    expect(checkLink('http://example.com/t.pdf', 'http:')).toEqual({ url: 'http://example.com/t.pdf' })
    expect(checkLink('ftp://x/t.pdf', 'https:')).toEqual({ kind: 'bad-url' })
    expect(checkLink('not a link', 'https:')).toEqual({ kind: 'bad-url' })
  })

  it('names fetch failures honestly', () => {
    expect(linkErrorText(fetchProblem(new TypeError('Failed to fetch')))).toMatch(/CORS/)
    expect(linkErrorText(fetchProblem({ status: 404 }))).toBe('That link answered 404.')
    expect(linkErrorText({ kind: 'mixed' })).toMatch(/secure.*http:\/\//)
    expect(linkErrorText({ kind: 'not-pdf' })).toMatch(/web page, not a PDF/)
  })

  it('summarises a batch', () => {
    expect(importSummary(0, 0, 0)).toBe('')
    expect(importSummary(1, 0, 4)).toBe('Reading 2 of 4…')
    expect(importSummary(3, 1, 4)).toBe('Read 3 of 4 tabs. 1 couldn’t be read.')
    expect(importSummary(1, 0, 1)).toBe('Read 1 of 1 tab.')
  })
})
