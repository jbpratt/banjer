// Pure helpers for the Tabs view: the route query, remembered prefs, ids and slugs, the library
// row's lines, and import errors in words a learner can act on.
import type { Tab, TabWarning } from '../../../domain/types.ts'
import { MODES, TUNINGS, applyEdits, buildTimeline, formWarnings, prettyNote } from '../../../theory/index.ts'
import type { FormWarning, TabEdits } from '../../../theory/index.ts'
import { TabReadError } from '../../../import/index.ts'
import { DEFAULT_TAB_PREFS } from './tabTypes.ts'
import type { TabMeta, TabPrefs, TabQuery, TabRecord } from './tabTypes.ts'

// ── Query and prefs ──────────────────────────────────────────────────────

export const SPEED_RANGE = { min: 0.25, max: 1.5 } as const
export const SEMI_RANGE = { min: -12, max: 12 } as const
export const COUNT_IN_MAX = 2

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
const round2 = (v: number) => Math.round(v * 100) / 100

/** A loop as a link writes it: a part letter, "all", or printed measure numbers "9-18". */
export function parseLoop(s: string): string | undefined {
  const t = s.trim()
  if (t === 'all') return t
  if (/^[A-Z]$/i.test(t)) return t.toUpperCase()
  const m = /^(\d{1,4})-(\d{1,4})$/.exec(t)
  if (!m) return undefined
  const a = Number(m[1])
  const b = Number(m[2])
  if (a < 1 || b < 1) return undefined
  return `${Math.min(a, b)}-${Math.max(a, b)}`
}

function finite(q: URLSearchParams, key: string): number | undefined {
  const v = q.get(key)
  if (v === null || v.trim() === '') return undefined
  const n = Number(v)
  return Number.isFinite(n) ? n : undefined
}

/** `speed=0.7&semi=2&loop=B&at=5`, clamped; undefined when nothing usable is in it. */
export function parseTabQuery(query: string | undefined): TabQuery | undefined {
  if (!query) return undefined
  const q = new URLSearchParams(query)
  const out: TabQuery = {}
  const speed = finite(q, 'speed')
  if (speed !== undefined && speed > 0) out.speed = round2(clamp(speed, SPEED_RANGE.min, SPEED_RANGE.max))
  const semi = finite(q, 'semi')
  if (semi !== undefined) out.semi = clamp(Math.round(semi), SEMI_RANGE.min, SEMI_RANGE.max)
  const loop = parseLoop(q.get('loop') ?? '')
  if (loop) out.loop = loop
  const at = finite(q, 'at')
  if (at !== undefined && at >= 1) out.at = Math.floor(at)
  return Object.keys(out).length ? out : undefined
}

/** The query string for a link, in a fixed order: `speed=0.7&semi=2&loop=B&at=5`. */
export function formatTabQuery(q: TabQuery): string {
  const out = new URLSearchParams()
  if (q.speed !== undefined) out.set('speed', String(round2(q.speed)))
  if (q.semi !== undefined) out.set('semi', String(Math.round(q.semi)))
  if (q.loop !== undefined) out.set('loop', q.loop)
  if (q.at !== undefined) out.set('at', String(Math.round(q.at)))
  return out.toString()
}

/** A loop pref as a link writes it ("B", "9-18"), or "all" for a loop with no region. */
export function loopText(loop: TabPrefs['loop']): string {
  if (!loop) return 'all'
  return 'part' in loop ? loop.part : `${loop.from}-${loop.to}`
}

/** A link's loop as a pref: "all" is the whole tune (no region). */
export function loopPref(s: string): TabPrefs['loop'] {
  if (s === 'all') return null
  const m = /^(\d+)-(\d+)$/.exec(s)
  return m ? { from: Number(m[1]), to: Number(m[2]) } : { part: s }
}

/** The non-default prefs as a link query, so the address is a link to what you hear. */
export function prefsQuery(p: TabPrefs): TabQuery {
  const q: TabQuery = {}
  if (Math.abs(p.speed - 1) >= 0.005) q.speed = round2(p.speed)
  if (p.semi) q.semi = p.semi
  if (p.loopOn) q.loop = loopText(p.loop)
  return q
}

/** The library with one tab's prefs replaced, by id (not whichever tab is open now), and that row; null if it's gone. */
export function withPrefs(metas: readonly TabMeta[], id: string, prefs: TabPrefs): { metas: TabMeta[]; meta: TabMeta | null } {
  const old = metas.find((m) => m.id === id)
  if (!old) return { metas: [...metas], meta: null }
  const meta = { ...old, prefs }
  return { metas: metas.map((m) => (m.id === id ? meta : m)), meta }
}

/** Prefs with a link's settings applied (speed, semi, loop; `at` is the cursor, not a pref). */
export function withQuery(p: TabPrefs, q: TabQuery): TabPrefs {
  return {
    ...p,
    ...(q.speed !== undefined ? { speed: q.speed } : {}),
    ...(q.semi !== undefined ? { semi: q.semi } : {}),
    ...(q.loop !== undefined ? { loop: loopPref(q.loop), loopOn: true } : {}),
  }
}

function parseLoopPref(v: unknown): TabPrefs['loop'] {
  if (!v || typeof v !== 'object') return null
  const o = v as Record<string, unknown>
  if (typeof o.part === 'string' && o.part) return { part: o.part.slice(0, 16) }
  const from = Number(o.from)
  const to = Number(o.to)
  if (Number.isInteger(from) && Number.isInteger(to) && from >= 1 && to >= from) return { from, to }
  return null
}

/** Stored prefs, defensively: anything missing or out of range falls back to the default. */
export function clampPrefs(v: unknown): TabPrefs {
  if (!v || typeof v !== 'object') return { ...DEFAULT_TAB_PREFS }
  const o = v as Record<string, unknown>
  const d = DEFAULT_TAB_PREFS
  const speed = Number(o.speed)
  const semi = Number(o.semi)
  const countIn = Number(o.countIn)
  return {
    speed: Number.isFinite(speed) && speed > 0 ? round2(clamp(speed, SPEED_RANGE.min, SPEED_RANGE.max)) : d.speed,
    semi: Number.isFinite(semi) ? clamp(Math.round(semi), SEMI_RANGE.min, SEMI_RANGE.max) : d.semi,
    loop: parseLoopPref(o.loop),
    loopOn: typeof o.loopOn === 'boolean' ? o.loopOn : d.loopOn,
    countIn: Number.isFinite(countIn) ? clamp(Math.round(countIn), 0, COUNT_IN_MAX) : d.countIn,
    click: typeof o.click === 'boolean' ? o.click : d.click,
  }
}

/** Non-default settings for a library row: "70% · +2 · loop B". Settings, not stats. */
export function prefsLine(p: TabPrefs): string {
  const parts: string[] = []
  if (Math.abs(p.speed - 1) >= 0.005) parts.push(`${Math.round(p.speed * 100)}%`)
  if (p.semi) parts.push(p.semi > 0 ? `+${p.semi}` : `−${-p.semi}`)
  if (p.loopOn) parts.push(p.loop ? `loop ${'part' in p.loop ? p.loop.part : `${p.loop.from}–${p.loop.to}`}` : 'loop all')
  return parts.join(' · ')
}

// ── Ids and slugs ────────────────────────────────────────────────────────

/**
 * 64-bit FNV-1a over the bytes, as 16 hex. Pure JS in 16-bit limbs (crypto.subtle is missing
 * on plain-http dev URLs, and BigInt per byte is slow on a large PDF).
 */
export function fnv1a64(bytes: Uint8Array): string {
  // Offset basis 0xcbf29ce484222325, low limb first.
  let h0 = 0x2325
  let h1 = 0x8422
  let h2 = 0x9ce4
  let h3 = 0xcbf2
  for (let i = 0; i < bytes.length; i++) {
    h0 ^= bytes[i]!
    // × prime 0x100000001b3 = h × 0x1b3 + (h << 40).
    const t0 = h0 * 0x1b3
    let t1 = h1 * 0x1b3
    let t2 = h2 * 0x1b3 + (h0 << 8)
    let t3 = h3 * 0x1b3 + (h1 << 8)
    t1 += t0 >>> 16
    h0 = t0 & 0xffff
    t2 += t1 >>> 16
    h1 = t1 & 0xffff
    t3 += t2 >>> 16
    h2 = t2 & 0xffff
    h3 = t3 & 0xffff
  }
  const hex = (n: number) => n.toString(16).padStart(4, '0')
  return hex(h3) + hex(h2) + hex(h1) + hex(h0)
}

/** A tab's id: 12 hex of the hash of its PDF bytes, so the same PDF always gets the same link. */
export function tabId(bytes: Uint8Array): string {
  return fnv1a64(bytes).slice(0, 12)
}

export const isTabId = (s: string) => /^[0-9a-f]{12}$/.test(s)

/** "Greasy Coat" → "greasy-coat"; never empty. */
export function slugify(title: string): string {
  const s = title
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/, '')
  return s || 'tab'
}

/** Whether the bytes start like a PDF (`%PDF-` within the first 1 KB, as readers allow). */
export function isPdf(bytes: Uint8Array): boolean {
  const n = Math.min(bytes.length - 4, 1024)
  for (let i = 0; i < n; i++) {
    if (bytes[i] === 0x25 && bytes[i + 1] === 0x50 && bytes[i + 2] === 0x44 && bytes[i + 3] === 0x46 && bytes[i + 4] === 0x2d) return true
  }
  return false
}

// ── Library rows ─────────────────────────────────────────────────────────

/** "A modal", "A dorian", "G major"; null with no key. */
export function keyText(tab: Tab): string | null {
  const k = tab.key
  if (!k) return null
  const tonic = prettyNote(k.tonic)
  if (k.mode) return `${tonic} ${MODES[k.mode].name.toLowerCase()}`
  const rest = k.text?.trim().replace(/^[A-G][#b♯♭]?\s*/, '')
  return rest ? `${tonic} ${rest.toLowerCase()}` : tonic
}

/** "A modal · Sawmill gDGCD · capo 2 · 18 bars", from the effective tab. */
export function setupLine(tab: Tab): string {
  const t = TUNINGS[tab.setup.tuning]
  const parts = [
    keyText(tab),
    `${t.name.replace(/\s*\(.*\)$/, '')} ${t.short}`,
    tab.setup.capo ? `capo ${tab.setup.capo}` : 'no capo',
    `${tab.measures.length} ${tab.measures.length === 1 ? 'bar' : 'bars'}`,
  ]
  return parts.filter((p): p is string => p !== null).join(' · ')
}

/** A warning as the player's panel lists it. */
export type PanelWarning = TabWarning & Pick<FormWarning, 'fix'>

/** The reader's warnings, then the form's, then the timeline's, minus those marked "looks right". */
export function panelWarnings(tab: Tab, timelineWarnings: readonly string[], checked: readonly string[] = []): PanelWarning[] {
  const all: PanelWarning[] = [
    ...tab.warnings,
    ...formWarnings(tab),
    ...timelineWarnings.map((text): PanelWarning => ({ id: `timeline:${text}`, text, field: 'repeats' })),
  ]
  const seen = new Set<string>()
  return all.filter((w) => {
    if (checked.includes(w.id) || seen.has(w.id)) return false
    seen.add(w.id)
    return true
  })
}

/** How many warnings the player's panel shows: reader, form and timeline, not marked "looks right". */
export function openWarnings(tab: Tab, edits: TabEdits): number {
  return panelWarnings(tab, buildTimeline(tab).warnings, edits.checked).length
}

/** The library row for a record, from its effective tab (fixes applied). */
export function makeMeta(
  id: string,
  record: TabRecord,
  file: { fileName: string; size: number },
  prefs: TabPrefs = DEFAULT_TAB_PREFS,
): TabMeta {
  const tab = applyEdits(record.parsed, record.edits)
  return {
    id,
    slug: slugify(tab.title),
    title: tab.title,
    ...(tab.subtitle ? { subtitle: tab.subtitle } : {}),
    fileName: file.fileName,
    size: file.size,
    setupLine: setupLine(tab),
    openWarnings: openWarnings(tab, record.edits),
    prefs,
  }
}

/** Stored meta, defensively; null if it isn't one. */
export function parseMeta(v: unknown): TabMeta | null {
  if (!v || typeof v !== 'object') return null
  const o = v as Record<string, unknown>
  if (typeof o.id !== 'string' || typeof o.title !== 'string') return null
  return {
    id: o.id,
    slug: typeof o.slug === 'string' && o.slug ? o.slug : slugify(o.title),
    title: o.title,
    ...(typeof o.subtitle === 'string' && o.subtitle ? { subtitle: o.subtitle } : {}),
    fileName: typeof o.fileName === 'string' ? o.fileName : '',
    size: typeof o.size === 'number' && o.size >= 0 ? o.size : 0,
    setupLine: typeof o.setupLine === 'string' ? o.setupLine : '',
    openWarnings: typeof o.openWarnings === 'number' && o.openWarnings >= 0 ? Math.floor(o.openWarnings) : 0,
    prefs: clampPrefs(o.prefs),
  }
}

/** Library order: alphabetical by title (not "recent": recency is a usage log). */
export function sortMetas(metas: readonly TabMeta[]): TabMeta[] {
  return [...metas].sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id))
}

/**
 * A route's id-or-slug: an exact id first, then a slug. `shared` is set when several tabs have
 * that slug (the first by id opens, with a notice).
 */
export function resolveTab(metas: readonly TabMeta[], key: string): { meta: TabMeta; shared: boolean } | null {
  const byId = metas.find((m) => m.id === key)
  if (byId) return { meta: byId, shared: false }
  const slug = key.toLowerCase()
  const bySlug = metas.filter((m) => m.slug === slug).sort((a, b) => a.id.localeCompare(b.id))
  return bySlug[0] ? { meta: bySlug[0], shared: bySlug.length > 1 } : null
}

// ── Import errors ────────────────────────────────────────────────────────

export const SCAN_TEXT =
  "This PDF is a picture of a page (a scan), so there's no text to read. Banjer reads PDFs exported from tab software such as TablEdit."

/** Why a file couldn't be read, in plain words. */
export function readErrorText(e: unknown): string {
  if (e instanceof TabReadError) {
    switch (e.code) {
      case 'not-pdf':
        return 'That isn’t a PDF.'
      case 'encrypted':
        return 'This PDF is password-protected.'
      case 'no-text':
        return SCAN_TEXT
      case 'no-tab':
        return 'Couldn’t find a 5-line banjo tab staff in this PDF.'
      case 'failed':
        return e.message ? `Couldn’t read this PDF. ${e.message}` : 'Couldn’t read this PDF.'
    }
  }
  const msg = e instanceof Error ? e.message : String(e)
  return msg ? `Couldn’t read this PDF (${msg}).` : 'Couldn’t read this PDF.'
}

export type LinkProblem =
  | { kind: 'bad-url' }
  | { kind: 'mixed' }
  | { kind: 'network' }
  | { kind: 'status'; status: number }
  | { kind: 'not-pdf' }

/** Why a link couldn't be fetched as a PDF. */
export function linkErrorText(p: LinkProblem): string {
  switch (p.kind) {
    case 'bad-url':
      return 'That isn’t an http(s) link to a PDF.'
    case 'mixed':
      return 'This page is secure, so the browser won’t fetch an http:// link. Download the PDF and open it here.'
    case 'network':
      return 'That site doesn’t let other pages read its files (CORS). This is common. Download the PDF and open it here.'
    case 'status':
      return `That link answered ${p.status}.`
    case 'not-pdf':
      return 'That link is a web page, not a PDF. Open the page and download the PDF itself.'
  }
}

/** A link worth fetching, or why not, before any request: an http link from an https page never loads. */
export function checkLink(s: string, pageProtocol: string): { url: string } | LinkProblem {
  let u: URL
  try {
    u = new URL(s.trim())
  } catch {
    return { kind: 'bad-url' }
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { kind: 'bad-url' }
  if (u.protocol === 'http:' && pageProtocol === 'https:') return { kind: 'mixed' }
  return { url: u.href }
}

/** A failed fetch: a TypeError is the browser refusing (CORS, offline), a status is the server. */
export function fetchProblem(e: unknown): LinkProblem {
  const status = (e as { status?: unknown } | null)?.status
  if (typeof status === 'number') return { kind: 'status', status }
  return { kind: 'network' }
}

/** A file name from a link: "Am_GreasyCoat.pdf". */
export function linkName(url: string): string {
  try {
    const last = new URL(url).pathname.split('/').filter(Boolean).pop()
    return last ? decodeURIComponent(last) : url
  } catch {
    return url
  }
}

/** "Read 3 of 4 tabs. 1 couldn't be read." */
export function importSummary(done: number, failed: number, total: number): string {
  if (total === 0) return ''
  const pending = total - done - failed
  const head = pending > 0 ? `Reading ${done + failed + 1} of ${total}…` : `Read ${done} of ${total} ${total === 1 ? 'tab' : 'tabs'}.`
  return failed ? `${head} ${failed} couldn’t be read.` : head
}
