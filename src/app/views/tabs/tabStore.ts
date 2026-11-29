// Tabs in IndexedDB, in three stores so listing never reads a tab or its PDF: 'meta' (the
// library row), 'tab' (the reader's output and the learner's fixes) and 'pdf' (the original
// bytes, read only for Original). No timestamps or counters. Every call fails soft: no
// IndexedDB, a private window, or eviction just means the tab lasts for this visit.
import type { TabMeta, TabRecord } from './tabTypes.ts'
import { parseMeta } from './tabs.ts'

const DB = 'banjer-tabs'
const META = 'meta'
const TAB = 'tab'
const PDF = 'pdf'

let opening: Promise<IDBDatabase | null> | null = null

function open(): Promise<IDBDatabase | null> {
  opening ??= new Promise<IDBDatabase | null>((resolve) => {
    try {
      if (typeof indexedDB === 'undefined') return resolve(null)
      const req = indexedDB.open(DB, 1)
      req.onupgradeneeded = () => {
        const db = req.result
        const meta = db.createObjectStore(META, { keyPath: 'id' })
        meta.createIndex('slug', 'slug')
        db.createObjectStore(TAB)
        db.createObjectStore(PDF)
      }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => resolve(null)
      req.onblocked = () => resolve(null)
    } catch {
      resolve(null)
    }
  }).then((db) => {
    if (!db) opening = null
    return db
  })
  return opening
}

function done(tx: IDBTransaction): Promise<boolean> {
  return new Promise((resolve) => {
    tx.oncomplete = () => resolve(true)
    tx.onerror = () => resolve(false)
    tx.onabort = () => resolve(false)
  })
}

function result<T>(req: IDBRequest<T>): Promise<T | null> {
  return new Promise((resolve) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => resolve(null)
  })
}

function parseRecord(v: unknown): TabRecord | null {
  if (!v || typeof v !== 'object') return null
  const o = v as Partial<TabRecord>
  if (!o.parsed || typeof o.parsed !== 'object' || !Array.isArray(o.parsed.measures)) return null
  return {
    parsed: o.parsed,
    edits: o.edits && typeof o.edits === 'object' ? o.edits : {},
    reader: typeof o.reader === 'number' ? o.reader : 0,
  }
}

/** Every library row (unsorted). */
export async function listMeta(): Promise<TabMeta[]> {
  const db = await open()
  if (!db) return []
  try {
    const all = await result(db.transaction(META, 'readonly').objectStore(META).getAll())
    return (all ?? []).map(parseMeta).filter((m): m is TabMeta => m !== null)
  } catch {
    return []
  }
}

export async function loadRecord(id: string): Promise<TabRecord | null> {
  const db = await open()
  if (!db) return null
  try {
    return parseRecord(await result(db.transaction(TAB, 'readonly').objectStore(TAB).get(id)))
  } catch {
    return null
  }
}

/** The original PDF bytes, or null if there are none (the sample) or the browser cleared them. */
export async function loadPdf(id: string): Promise<ArrayBuffer | null> {
  const db = await open()
  if (!db) return null
  try {
    const v = await result(db.transaction(PDF, 'readonly').objectStore(PDF).get(id))
    return v instanceof ArrayBuffer ? v : ArrayBuffer.isView(v) ? (v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength) as ArrayBuffer) : null
  } catch {
    return null
  }
}

let askedPersist = false

/** Save a new tab in one transaction. On the first save asks the browser to keep the data. */
export async function saveTab(meta: TabMeta, record: TabRecord, pdf: ArrayBuffer | null): Promise<boolean> {
  if (!askedPersist) {
    askedPersist = true
    void navigator.storage?.persist?.().catch(() => false)
  }
  const db = await open()
  if (!db) return false
  try {
    const tx = db.transaction([META, TAB, PDF], 'readwrite')
    tx.objectStore(META).put(meta)
    tx.objectStore(TAB).put(record, meta.id)
    if (pdf) tx.objectStore(PDF).put(pdf, meta.id)
    return await done(tx)
  } catch {
    return false
  }
}

/** Prefs (meta only) or fixes (meta and the record), in one transaction. */
export async function updateTab(meta: TabMeta, record?: TabRecord): Promise<boolean> {
  const db = await open()
  if (!db) return false
  try {
    const tx = db.transaction(record ? [META, TAB] : [META], 'readwrite')
    tx.objectStore(META).put(meta)
    if (record) tx.objectStore(TAB).put(record, meta.id)
    return await done(tx)
  } catch {
    return false
  }
}

/** Delete a tab, its fixes and its PDF. */
export async function deleteTab(id: string): Promise<boolean> {
  const db = await open()
  if (!db) return false
  try {
    const tx = db.transaction([META, TAB, PDF], 'readwrite')
    tx.objectStore(META).delete(id)
    tx.objectStore(TAB).delete(id)
    tx.objectStore(PDF).delete(id)
    return await done(tx)
  } catch {
    return false
  }
}
