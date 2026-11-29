/** Hash routes. No router: the hash is the whole navigation state. */
import type { TuningId } from '../domain/types.ts'
import { MODE_IDS, TUNINGS } from '../theory/index.ts'
import type { ModeId } from '../theory/index.ts'
import { parseCapo } from './settings.ts'
import { formatTabQuery, parseTabQuery } from './views/tabs/tabs.ts'
import type { TabQuery } from './views/tabs/tabTypes.ts'

export type ExploreMode = 'chords' | 'keys' | 'scales'
const EXPLORE_MODES: readonly ExploreMode[] = ['chords', 'keys', 'scales']

/** Tune's sub-views; the tuner is the default and is never written. */
export type TuneMode = 'tuner' | 'notes' | 'echo'
const TUNE_MODES: readonly TuneMode[] = ['tuner', 'notes', 'echo']

export type Route =
  /**
   * `subject`: a chord symbol in chords mode ('D7'), a key in keys mode ('G'). `keyMode`: the
   * key's mode in keys mode (`#/explore/keys/A/dorian`); absent means major, and major is never written.
   */
  | { view: 'explore'; mode?: ExploreMode; subject?: string; keyMode?: ModeId; setup?: RouteSetup }
  /** `query`: everything after `#/listen?`, parsed by the Listen view (`src`, `a`, `b`, …). */
  | { view: 'listen'; query?: string }
  /** The tuner and the mic drills: `#/tune`, `#/tune/notes`, `#/tune/echo`. */
  | { view: 'tune'; mode?: TuneMode }
  /**
   * The tab library (`#/tabs`), a link import (`#/tabs?src=<pdf url>`), or a tab by id or
   * slug with a link's settings (`#/tabs/greasy-coat?speed=0.7&semi=2&loop=B&at=5`).
   */
  | { view: 'tabs'; id?: string; src?: string; query?: TabQuery }
  | { view: 'settings' }
  | { view: 'gallery' }

/**
 * Board setup a link asks for (`#/explore/chords/A?t=open-g&capo=2`). Explore adopts it into
 * settings as if chosen, then drops the query. `formatRoute` never writes it.
 */
export interface RouteSetup {
  tuning?: TuningId
  capo?: number
}

function parseQuery(query: string | undefined): RouteSetup | undefined {
  if (!query) return undefined
  const q = new URLSearchParams(query)
  const out: RouteSetup = {}
  const t = q.get('t')
  if (t !== null && Object.hasOwn(TUNINGS, t)) out.tuning = t as TuningId
  const c = q.get('capo')
  const capo = c !== null && /^\d+$/.test(c) ? parseCapo(c) : null
  if (capo !== null) out.capo = capo
  return out.tuning !== undefined || out.capo !== undefined ? out : undefined
}

function seg(s: string | undefined): string | undefined {
  if (s === undefined || s === '') return undefined
  try {
    return decodeURIComponent(s)
  } catch {
    return undefined
  }
}

export function parseRoute(hash: string): Route {
  const [path, query] = hash.replace(/^#\/?/, '').split('?', 2)
  const [head, a, b, c] = path!.split('/')
  switch (head) {
    case 'settings':
      return { view: 'settings' }
    case 'gallery':
      return { view: 'gallery' }
    case 'tune': {
      const mode = TUNE_MODES.find((m) => m !== 'tuner' && m === a)
      return mode ? { view: 'tune', mode } : { view: 'tune' }
    }
    case 'tabs': {
      const id = seg(a)
      // The whole rest, as for Listen: a src link may carry its own '?'.
      const q = hash.indexOf('?')
      const rest = q >= 0 ? hash.slice(q + 1) : ''
      if (!id) {
        const src = rest ? new URLSearchParams(rest).get('src') : null
        return src ? { view: 'tabs', src } : { view: 'tabs' }
      }
      const tq = parseTabQuery(rest)
      return { view: 'tabs', id, ...(tq ? { query: tq } : {}) }
    }
    case 'listen': {
      // The whole rest: a link's audio URL may carry its own '?'.
      const q = hash.indexOf('?')
      return q >= 0 && q < hash.length - 1 ? { view: 'listen', query: hash.slice(q + 1) } : { view: 'listen' }
    }
    case 'explore': {
      const mode = EXPLORE_MODES.find((m) => m === a)
      const subject = mode ? seg(b) : undefined
      // Unknown modes ('lydian') and 'major' read as major.
      const keyMode = mode === 'keys' && subject ? MODE_IDS.find((m) => m !== 'major' && m === c) : undefined
      const setup = parseQuery(query)
      return {
        view: 'explore',
        ...(mode ? { mode } : {}),
        ...(subject ? { subject } : {}),
        ...(keyMode ? { keyMode } : {}),
        ...(setup ? { setup } : {}),
      }
    }
    default:
      return { view: 'explore' }
  }
}

export function formatRoute(r: Route): string {
  switch (r.view) {
    case 'settings':
      return '#/settings'
    case 'gallery':
      return '#gallery'
    case 'tune':
      return r.mode && r.mode !== 'tuner' ? `#/tune/${r.mode}` : '#/tune'
    case 'tabs': {
      if (!r.id) return r.src ? `#/tabs?${new URLSearchParams({ src: r.src })}` : '#/tabs'
      const q = r.query ? formatTabQuery(r.query) : ''
      return `#/tabs/${encodeURIComponent(r.id)}${q ? `?${q}` : ''}`
    }
    case 'listen':
      return r.query ? `#/listen?${r.query}` : '#/listen'
    case 'explore':
      if (!r.mode) return '#/explore'
      if (!r.subject) return `#/explore/${r.mode}`
      return `#/explore/${r.mode}/${encodeURIComponent(r.subject)}${r.mode === 'keys' && r.keyMode && r.keyMode !== 'major' ? `/${r.keyMode}` : ''}`
  }
}
