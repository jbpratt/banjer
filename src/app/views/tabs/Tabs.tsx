import { useCallback, useEffect, useRef, useState } from 'react'
import { READER_VERSION, TabReadError, readTabPdf } from '../../../import/index.ts'
import type { TabEdits } from '../../../theory/index.ts'
import { SAMPLE_TAB } from '../../../theory/sampleTab.ts'
import { formatRoute } from '../../routes.ts'
import type { Route } from '../../routes.ts'
import { Library } from './Library.tsx'
import type { ImportItem } from './Library.tsx'
import { Player } from './Player.tsx'
import * as store from './tabStore.ts'
import { checkLink, fetchProblem, isPdf, linkErrorText, linkName, makeMeta, readErrorText, prefsQuery, resolveTab, tabId, withPrefs } from './tabs.ts'
import type { TabMeta, TabPrefs, TabQuery, TabRecord } from './tabTypes.ts'
import styles from './Tabs.module.css'

/**
 * Tabs that couldn't be saved (a private window, quota): kept for this visit, like Takes'
 * unsaved map. Module-level, so leaving the view and coming back keeps them.
 */
const unsaved = new Map<string, { meta: TabMeta; record: TabRecord; pdf: ArrayBuffer | null }>()

type Source = { kind: 'file'; file: File } | { kind: 'link'; url: string } | { kind: 'sample' }

type Outcome =
  | { status: 'done'; id: string; title: string; unsaved: boolean }
  | { status: 'dup'; id: string; title: string }
  | { status: 'failed'; error: string }

/** The tab open in the player, and the navigation that opened it (its link applies once). */
interface Opened {
  meta: TabMeta
  record: TabRecord
  nav: number
  query: TabQuery | null
  shared: boolean
}

interface Props {
  route: Extract<Route, { view: 'tabs' }>
  /** The app's navigation count: a link is applied once per navigation. */
  nav: number
}

const sampleBytes = () => new TextEncoder().encode(JSON.stringify(SAMPLE_TAB))

/**
 * The Tabs view: the library at `#/tabs`, a tab's player at `#/tabs/<id-or-slug>`. Owns the
 * import queue, so imports keep going while a tab is open.
 */
export function Tabs({ route, nav }: Props) {
  const [metas, setMetas] = useState<TabMeta[] | null>(null)
  const metasRef = useRef<TabMeta[]>([])
  const [items, setItems] = useState<ImportItem[]>([])
  const [opened, setOpened] = useState<Opened | null>(null)
  const [missing, setMissing] = useState(false)
  const chain = useRef<Promise<unknown>>(Promise.resolve())
  const itemKey = useRef(0)

  const putMetas = useCallback((next: TabMeta[]) => {
    metasRef.current = next
    setMetas(next)
  }, [])

  useEffect(() => {
    let live = true
    void store.listMeta().then((list) => {
      if (!live) return
      const ids = new Set(list.map((m) => m.id))
      putMetas([...list, ...[...unsaved.values()].map((u) => u.meta).filter((m) => !ids.has(m.id))])
    })
    return () => {
      live = false
    }
  }, [putMetas])

  const addMeta = (meta: TabMeta) => putMetas([...metasRef.current.filter((m) => m.id !== meta.id), meta])

  // ── Import ─────────────────────────────────────────────────────────────

  const readOne = async (src: Source): Promise<Outcome> => {
    let buf: ArrayBuffer
    let fileName: string
    if (src.kind === 'sample') {
      buf = sampleBytes().buffer as ArrayBuffer
      fileName = ''
    } else if (src.kind === 'file') {
      fileName = src.file.name
      try {
        buf = await src.file.arrayBuffer()
      } catch (e) {
        return { status: 'failed', error: readErrorText(e) }
      }
    } else {
      fileName = linkName(src.url)
      const checked = checkLink(src.url, window.location.protocol)
      if (!('url' in checked)) return { status: 'failed', error: linkErrorText(checked) }
      try {
        const res = await fetch(checked.url)
        if (!res.ok) throw Object.assign(new Error(), { status: res.status })
        buf = await res.arrayBuffer()
      } catch (e) {
        return { status: 'failed', error: linkErrorText(fetchProblem(e)) }
      }
    }
    const bytes = new Uint8Array(buf)
    if (src.kind !== 'sample' && !isPdf(bytes)) {
      return { status: 'failed', error: src.kind === 'link' ? linkErrorText({ kind: 'not-pdf' }) : readErrorText(new TabReadError('not-pdf', '')) }
    }
    const id = tabId(bytes)
    const known = metasRef.current.find((m) => m.id === id)
    if (known) return { status: 'dup', id, title: known.title }
    let record: TabRecord
    if (src.kind === 'sample') record = { parsed: SAMPLE_TAB, edits: {}, reader: READER_VERSION }
    else {
      try {
        // The reader may transfer its input to a worker: keep our own copy to store.
        record = { parsed: await readTabPdf(buf.slice(0), { fileName }), edits: {}, reader: READER_VERSION }
      } catch (e) {
        return { status: 'failed', error: readErrorText(e) }
      }
    }
    const meta = makeMeta(id, record, { fileName, size: src.kind === 'sample' ? 0 : buf.byteLength })
    const pdf = src.kind === 'sample' ? null : buf
    const saved = await store.saveTab(meta, record, pdf)
    if (!saved) unsaved.set(id, { meta, record, pdf })
    addMeta(meta)
    return { status: 'done', id, title: meta.title, unsaved: !saved }
  }

  /** Read sources one at a time, each with its own row; resolves with their outcomes. */
  const enqueue = (sources: Source[]): Promise<Outcome[]> => {
    const batch = itemKey.current + 1
    const added: ImportItem[] = sources.map((s) => ({
      key: ++itemKey.current,
      batch,
      name: s.kind === 'file' ? s.file.name : s.kind === 'link' ? linkName(s.url) : 'Sample tune',
      status: 'waiting',
    }))
    // A new batch replaces the last one's finished rows; failures stay until dismissed.
    setItems((prev) => [...prev.filter((i) => i.status === 'waiting' || i.status === 'reading' || i.status === 'failed'), ...added])
    const run = chain.current.then(async () => {
      const out: Outcome[] = []
      for (const [i, src] of sources.entries()) {
        const key = added[i]!.key
        setItems((prev) => prev.map((it) => (it.key === key ? { ...it, status: 'reading' } : it)))
        const o = await readOne(src).catch((e: unknown): Outcome => ({ status: 'failed', error: readErrorText(e) }))
        out.push(o)
        setItems((prev) => prev.map((it) => (it.key === key ? { ...it, ...o } : it)))
      }
      return out
    })
    chain.current = run.catch(() => {})
    return run
  }

  const onFiles = (files: File[]) => {
    if (!files.length) return
    void enqueue(files.map((file) => ({ kind: 'file', file }))).then((out) => {
      const only = out.length === 1 ? out[0] : undefined
      // One file opens straight into its player; several stay on the library.
      if (only?.status === 'done') window.location.hash = formatRoute({ view: 'tabs', id: only.id })
    })
  }

  const onLink = (url: string) => {
    void enqueue([{ kind: 'link', url }]).then(([o]) => {
      if (o && o.status !== 'failed') window.location.hash = formatRoute({ view: 'tabs', id: o.id })
    })
  }

  const onSample = () => void enqueue([{ kind: 'sample' }])

  // `#/tabs?src=<url>`: import (or find) once per navigation, then replace the address.
  const srcNav = useRef<number | null>(null)
  useEffect(() => {
    if (!route.src || metas === null || srcNav.current === nav) return
    srcNav.current = nav
    void enqueue([{ kind: 'link', url: route.src }]).then(([o]) => {
      if (o && o.status !== 'failed') window.location.replace(formatRoute({ view: 'tabs', id: o.id }))
    })
    // Once per navigation, after the library loads (enqueue reads only refs).
  }, [route.src, nav, metas === null])

  const onDismiss = (key: number) => setItems((prev) => prev.filter((i) => i.key !== key))

  const onDelete = async (id: string) => {
    unsaved.delete(id)
    await store.deleteTab(id)
    putMetas(metasRef.current.filter((m) => m.id !== id))
    setItems((prev) => prev.filter((i) => !('id' in i) || i.id !== id))
  }

  // ── Open a tab ─────────────────────────────────────────────────────────

  useEffect(() => {
    if (!route.id || metas === null) return
    const found = resolveTab(metas, route.id)
    if (!found) {
      setOpened(null)
      setMissing(true)
      return
    }
    setMissing(false)
    if (opened && opened.meta.id === found.meta.id && opened.nav === nav) return
    let live = true
    const id = found.meta.id
    const mem = unsaved.get(id)
    void (mem ? Promise.resolve(mem.record) : store.loadRecord(id)).then((record) => {
      if (!live) return
      if (!record) {
        setOpened(null)
        setMissing(true)
        return
      }
      setOpened({ meta: found.meta, record, nav, query: route.query ?? null, shared: found.shared })
    })
    return () => {
      live = false
    }
    // Per navigation and when the library loads, not per prefs change.
  }, [route.id, nav, metas === null])

  const current = route.id && opened && !missing ? opened : null

  useEffect(() => {
    document.title = current ? `${current.meta.title} · Tabs · Banjer` : 'Tabs · Banjer'
  }, [current?.meta.title])

  // Keep the address a link to what you hear, quietly (no hashchange): on opening (restored
  // prefs included) and after each saved change. Player already debounces its changes.
  const routeId = route.id
  const prefs = current?.meta.prefs
  useEffect(() => {
    if (!routeId || !prefs) return
    const hash = formatRoute({ view: 'tabs', id: routeId, query: prefsQuery(prefs) })
    if (window.location.hash !== hash) window.history.replaceState(window.history.state, '', hash)
  }, [routeId, prefs])
  const currentId = current?.meta.id

  const openedRef = useRef(opened)
  openedRef.current = opened

  // Saved straight away, by id: a flush as the player closes can't be lost or land on another tab.
  const onPrefs = useCallback(
    (id: string, next: TabPrefs) => {
      const { metas: list, meta } = withPrefs(metasRef.current, id, next)
      if (!meta) return
      putMetas(list)
      const mem = unsaved.get(id)
      if (mem) unsaved.set(id, { ...mem, meta })
      else void store.updateTab(meta)
      const o = openedRef.current
      if (o && o.meta.id === id) setOpened({ ...o, meta })
    },
    [putMetas],
  )

  const onEdits = useCallback(
    (edits: TabEdits) => {
      const o = openedRef.current
      if (!o) return
      const record = { ...o.record, edits }
      const meta = makeMeta(o.meta.id, record, o.meta, o.meta.prefs)
      putMetas(metasRef.current.map((m) => (m.id === meta.id ? meta : m)))
      const mem = unsaved.get(meta.id)
      if (mem) unsaved.set(meta.id, { ...mem, meta, record })
      else void store.updateTab(meta, record)
      setOpened({ ...o, meta, record })
    },
    [putMetas],
  )

  const loadPdf = useCallback(async (): Promise<ArrayBuffer | null> => {
    if (!currentId) return null
    const mem = unsaved.get(currentId)
    if (mem) return mem.pdf ? mem.pdf.slice(0) : null
    return store.loadPdf(currentId)
  }, [currentId])

  // ── Render ─────────────────────────────────────────────────────────────

  if (route.id) {
    if (missing) {
      return (
        <section className={styles.page} aria-labelledby="tabs-title">
          <p>
            <a href={formatRoute({ view: 'tabs' })}>‹ Tabs</a>
          </p>
          <h1 id="tabs-title">Tab not found</h1>
          <p className={styles.notice} role="alert">
            That tab isn’t in this browser. It may have been cleared. Open its PDF again to bring it back.
          </p>
        </section>
      )
    }
    if (!current) return <p className={styles.muted}>Opening…</p>
    return (
      <>
        {current.shared && (
          <p className={styles.notice} role="status">
            More than one tab is called “{current.meta.title}”; this is the first. The library lists them all.
          </p>
        )}
        {unsaved.has(current.meta.id) && (
          <p className={styles.notice} role="status">
            Couldn’t save this tab in this browser. It lasts until you leave.
          </p>
        )}
        <Player key={current.meta.id} meta={current.meta} record={current.record} query={current.query} onPrefs={onPrefs} onEdits={onEdits} loadPdf={loadPdf} />
      </>
    )
  }

  return (
    <Library
      metas={metas}
      items={items}
      unsaved={(id) => unsaved.has(id)}
      onFiles={onFiles}
      onLink={onLink}
      onSample={onSample}
      onDismiss={onDismiss}
      onDelete={(id) => void onDelete(id)}
      linkValue={route.src}
    />
  )
}
