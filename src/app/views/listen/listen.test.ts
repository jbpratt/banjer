import { describe, expect, it } from 'vitest'
import { formatRoute, parseRoute } from '../../routes.ts'
import {
  LOOP_LIMITS,
  dragRegion,
  formatListenQuery,
  formatTime,
  hitTest,
  linkUpdate,
  nudgeRegion,
  parseListenQuery,
  parseLoopStore,
  sourceKey,
  suggestLoopName,
  urlName,
  withLoop,
  withoutLoop,
} from './listen.ts'
import type { LoopStore } from './listen.ts'

const MP3 = 'https://www.slippery-hill.com/audio/Cluck_Old_Hen.mp3'

describe('listen route and links', () => {
  it('routes #/listen with its whole query, even a raw ? inside the source URL', () => {
    expect(parseRoute('#/listen')).toEqual({ view: 'listen' })
    expect(parseRoute('#/listen?')).toEqual({ view: 'listen' })
    expect(parseRoute('#/listen?src=https://x.org/a.mp3?v=2&a=1')).toEqual({ view: 'listen', query: 'src=https://x.org/a.mp3?v=2&a=1' })
    expect(formatRoute({ view: 'listen' })).toBe('#/listen')
    expect(formatRoute({ view: 'listen', query: 'src=x' })).toBe('#/listen?src=x')
  })

  it('parses a link, clamping to the view’s ranges', () => {
    const q = `src=${encodeURIComponent(MP3)}&a=12.5&b=20&speed=0.7&semi=-2&cents=30`
    expect(parseListenQuery(q)).toEqual({ src: MP3, a: 12.5, b: 20, speed: 0.7, semi: -2, cents: 30 })
    expect(parseListenQuery(`src=${MP3}&speed=0.1&semi=40&cents=-300.4`)).toEqual({ src: MP3, speed: 0.4, semi: 12, cents: -100 })
    expect(parseListenQuery(`src=${MP3}&speed=2`)?.speed).toBe(1)
    expect(parseListenQuery(`src=${MP3}&semi=1.6`)?.semi).toBe(2)
  })

  it('drops bad numbers and refuses links without an http(s) source', () => {
    expect(parseListenQuery(`src=${MP3}&a=-1&b=x&speed=0&cents=`)).toEqual({ src: MP3 })
    expect(parseListenQuery('a=1&b=2')).toBeNull()
    expect(parseListenQuery('src=javascript:alert(1)')).toBeNull()
    expect(parseListenQuery('src=file:///tmp/a.mp3')).toBeNull()
    expect(parseListenQuery(undefined)).toBeNull()
  })

  it('round-trips a link and leaves defaults out', () => {
    const link = { src: `${MP3}?x=1&y=2`, a: 3.14159, b: 9, speed: 0.75, semi: -2, cents: 15 }
    const q = formatListenQuery(link)
    expect(parseListenQuery(q)).toEqual({ ...link, a: 3.14 })
    expect(formatListenQuery({ src: MP3, speed: 1, semi: 0, cents: 0 })).toBe(`src=${encodeURIComponent(MP3)}`)
  })

  it('keys sources by URL, or by file name and size', () => {
    expect(sourceKey({ kind: 'url', url: MP3, name: 'x' })).toBe(`url:${MP3}`)
    expect(sourceKey({ kind: 'file', name: 'Soldier’s Joy.mp3', size: 1234 })).toBe('file:Soldier’s Joy.mp3:1234')
    expect(urlName('https://tile.loc.gov/storage/afc/Bonaparte%27s%20Retreat.mp3')).toBe("Bonaparte's Retreat.mp3")
    expect(urlName('https://example.org/')).toBe('example.org')
  })
})

describe('loop region math', () => {
  const R = { start: 10, end: 20 }
  const D = 300

  it('grabs the nearer edge, the inside, or empty wave', () => {
    // 300 s over 300 px: one second per pixel.
    expect(hitTest(12, R, 300, D)).toBe('start')
    expect(hitTest(25, R, 300, D)).toBe('end')
    expect(hitTest(15, R, 300, D, 2)).toBe('move')
    expect(hitTest(100, R, 300, D)).toBe('new')
  })

  it('stops a dragged edge at the 90 s cap and says so', () => {
    expect(dragRegion('end', R, 0, 50, D)).toEqual({ region: { start: 10, end: 50 }, capped: false })
    expect(dragRegion('end', R, 0, 200, D)).toEqual({ region: { start: 10, end: 100 }, capped: true })
    expect(dragRegion('start', { start: 100, end: 200 }, 0, 0, D)).toEqual({ region: { start: 110, end: 200 }, capped: true })
  })

  it('keeps edges in order and in the recording', () => {
    expect(dragRegion('start', R, 0, 30, D).region).toEqual({ start: 19.95, end: 20 })
    expect(dragRegion('end', R, 0, -5, D).region.end).toBeCloseTo(10.05)
    expect(dragRegion('end', { start: 280, end: 290 }, 0, 400, D).region).toEqual({ start: 280, end: 300 })
  })

  it('moves a region whole, stopping at either end', () => {
    expect(dragRegion('move', R, 15, 25, D).region).toEqual({ start: 20, end: 30 })
    expect(dragRegion('move', R, 15, 0, D).region).toEqual({ start: 0, end: 10 })
    expect(dragRegion('move', R, 15, 400, D).region).toEqual({ start: 290, end: 300 })
  })

  it('draws a new region either way from the press, capped from the press', () => {
    expect(dragRegion('new', R, 50, 40, D)).toEqual({ region: { start: 40, end: 50 }, capped: false })
    expect(dragRegion('new', R, 50, 200, D)).toEqual({ region: { start: 50, end: 140 }, capped: true })
    expect(dragRegion('new', R, 200, 50, D)).toEqual({ region: { start: 110, end: 200 }, capped: true })
  })

  it('nudges an edge from the keyboard', () => {
    expect(nudgeRegion(R, 'start', -0.1, D).region.start).toBeCloseTo(9.9)
    expect(nudgeRegion(R, 'end', 5, D).region).toEqual({ start: 10, end: 25 })
    expect(nudgeRegion(R, 'end', D, D)).toEqual({ region: { start: 10, end: 100 }, capped: true })
  })

  it('formats times as m:ss.s', () => {
    expect(formatTime(0)).toBe('0:00.0')
    expect(formatTime(65.34)).toBe('1:05.3')
    expect(formatTime(59.96)).toBe('1:00.0')
  })
})

describe('saved loops', () => {
  const K = 'url:https://x.org/a.mp3'

  it('parses defensively', () => {
    expect(parseLoopStore(null)).toEqual({})
    expect(parseLoopStore('nope')).toEqual({})
    expect(parseLoopStore('[1,2]')).toEqual({})
    const raw = JSON.stringify({
      [K]: [
        { name: ' A part ', start: 1, end: 9 },
        { name: 'A part', start: 2, end: 3 },
        { name: '', start: 1, end: 2 },
        { name: 'back', start: 5, end: 4 },
        { name: 'nan', start: 'x', end: 4 },
      ],
      bogus: [{ name: 'x', start: 0, end: 1 }],
      'file:a.mp3:1': 'not a list',
    })
    expect(parseLoopStore(raw)).toEqual({ [K]: [{ name: 'A part', start: 1, end: 9 }] })
  })

  it('keeps only a name and a region: no dates or counts survive', () => {
    const raw = JSON.stringify({ [K]: [{ name: 'B', start: 1, end: 2, savedAt: 123, plays: 9 }] })
    expect(parseLoopStore(raw)[K]).toEqual([{ name: 'B', start: 1, end: 2 }])
  })

  it('saves, replaces by name, and forgets', () => {
    let s = withLoop({}, K, { name: 'A part', start: 1, end: 2 })
    s = withLoop(s, K, { name: 'B part', start: 3, end: 4 })
    s = withLoop(s, K, { name: 'A part', start: 5, end: 6 })
    expect(s[K]).toEqual([
      { name: 'A part', start: 5, end: 6 },
      { name: 'B part', start: 3, end: 4 },
    ])
    s = withoutLoop(s, K, 'A part')
    expect(s[K]).toEqual([{ name: 'B part', start: 3, end: 4 }])
    expect(withoutLoop(s, K, 'B part')).toEqual({})
  })

  it('drops the least recently saved sources past the limit', () => {
    let s: LoopStore = {}
    for (let i = 0; i < LOOP_LIMITS.sources + 2; i++) s = withLoop(s, `file:${i}:1`, { name: 'A', start: 0, end: 1 })
    s = withLoop(s, 'file:2:1', { name: 'B', start: 0, end: 1 })
    const keys = Object.keys(s)
    expect(keys).toHaveLength(LOOP_LIMITS.sources)
    expect(keys).not.toContain('file:0:1')
    expect(keys.at(-1)).toBe('file:2:1')
    expect(parseLoopStore(JSON.stringify(s))).toEqual(s)
  })

  it('suggests part names', () => {
    expect(suggestLoopName([])).toBe('A part')
    expect(suggestLoopName([{ name: 'A part', start: 0, end: 1 }])).toBe('B part')
  })
})

describe('link application', () => {
  const Q0 = `src=${encodeURIComponent(MP3)}&speed=0.7`
  it('applies a delivered link once per looper', () => {
    const first = linkUpdate({ looper: null, query: null }, 'L1', Q0)
    expect(first?.link?.src).toBe(MP3)
    expect(linkUpdate(first!.seen, 'L1', Q0)).toBeNull()
    // A new looper (the view remounted) applies it afresh.
    expect(linkUpdate(first!.seen, 'L2', Q0)?.link?.speed).toBe(0.7)
  })

  it("doesn't re-arm the original link after the view rewrites the address and loads something else", () => {
    // Opened #/listen?Q0, then the speed changed (the hash is rewritten quietly; the route still
    // says Q0), then a file was opened: the effect re-runs with the same route query.
    const seen = linkUpdate({ looper: null, query: null }, 'L', Q0)!.seen
    expect(linkUpdate(seen, 'L', Q0)).toBeNull()
  })

  it('applies a new link, and remembers a route with no link', () => {
    const seen = linkUpdate({ looper: null, query: null }, 'L', Q0)!.seen
    const none = linkUpdate(seen, 'L', undefined)
    expect(none).toEqual({ seen: { looper: 'L', query: null }, link: null })
    expect(linkUpdate(none!.seen, 'L', Q0)?.link?.src).toBe(MP3)
  })
})
