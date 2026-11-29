import { describe, expect, it } from 'vitest'
import { formatRoute, parseRoute } from './routes.ts'
import type { Route } from './routes.ts'

describe('tabs routes', () => {
  it('parses the library, a link import, and a tab', () => {
    expect(parseRoute('#/tabs')).toEqual({ view: 'tabs' })
    expect(parseRoute('#/tabs/')).toEqual({ view: 'tabs' })
    expect(parseRoute('#/tabs?src=https%3A%2F%2Fexample.com%2Fa.pdf')).toEqual({ view: 'tabs', src: 'https://example.com/a.pdf' })
    expect(parseRoute('#/tabs/greasy-coat')).toEqual({ view: 'tabs', id: 'greasy-coat' })
    expect(parseRoute('#/tabs/0123456789ab?speed=0.7&semi=2&loop=B&at=5')).toEqual({
      view: 'tabs',
      id: '0123456789ab',
      query: { speed: 0.7, semi: 2, loop: 'B', at: 5 },
    })
  })

  it('keeps a src link’s own query', () => {
    expect(parseRoute('#/tabs?src=https://raw.githubusercontent.com/x/y/main/a.pdf?raw=1')).toEqual({
      view: 'tabs',
      src: 'https://raw.githubusercontent.com/x/y/main/a.pdf?raw=1',
    })
  })

  it('clamps and drops what a link gets wrong', () => {
    expect(parseRoute('#/tabs/x?speed=9&semi=-40')).toEqual({ view: 'tabs', id: 'x', query: { speed: 1.5, semi: -12 } })
    expect(parseRoute('#/tabs/x?speed=abc&loop=%3F%3F&at=0')).toEqual({ view: 'tabs', id: 'x' })
  })

  it('round-trips', () => {
    const routes: Route[] = [
      { view: 'tabs' },
      { view: 'tabs', src: 'https://example.com/tabs/Am Greasy Coat.pdf?dl=1&x=2' },
      { view: 'tabs', id: 'greasy-coat' },
      { view: 'tabs', id: '0123456789ab', query: { speed: 0.65, semi: -3, loop: '9-18', at: 9 } },
      { view: 'tabs', id: 'a', query: { loop: 'all' } },
    ]
    for (const r of routes) expect(parseRoute(formatRoute(r))).toEqual(r)
    expect(formatRoute({ view: 'tabs', id: 'greasy-coat', query: { speed: 0.6, loop: 'B' } })).toBe('#/tabs/greasy-coat?speed=0.6&loop=B')
  })
})
