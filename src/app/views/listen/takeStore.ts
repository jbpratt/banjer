// Takes in IndexedDB: metadata (small, listed per loop) and 16-bit PCM (loaded to play), in
// two stores so listing never reads audio. Every call fails soft: no IndexedDB, a private
// window, or eviction just means no saved takes.
import { parseTakeMeta, sourceKeyRange } from './takes.ts'
import type { TakeMeta } from './takes.ts'

const DB = 'banjer-takes'
const META = 'meta'
const PCM = 'pcm'

let opening: Promise<IDBDatabase | null> | null = null

function open(): Promise<IDBDatabase | null> {
  opening ??= new Promise<IDBDatabase | null>((resolve) => {
    try {
      if (typeof indexedDB === 'undefined') return resolve(null)
      const req = indexedDB.open(DB, 1)
      req.onupgradeneeded = () => {
        const db = req.result
        const meta = db.createObjectStore(META, { keyPath: 'id' })
        meta.createIndex('loop', 'loop')
        db.createObjectStore(PCM)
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

/** Takes of these loops, by number. */
export async function listTakes(loops: readonly string[]): Promise<TakeMeta[]> {
  const db = await open()
  if (!db) return []
  try {
    const tx = db.transaction(META, 'readonly')
    const index = tx.objectStore(META).index('loop')
    const lists = await Promise.all(loops.map((l) => result(index.getAll(l))))
    return lists
      .flatMap((l) => l ?? [])
      .map(parseTakeMeta)
      .filter((t): t is TakeMeta => t !== null)
      .sort((a, b) => (a.loop === b.loop ? a.n - b.n : a.kind === 'loop' ? -1 : 1))
  } catch {
    return []
  }
}

/**
 * Every take of a source, over any loop: loops are keyed "<source>|<A–B>", so moving A or B
 * leaves earlier takes under a key of their own, and this is how they stay findable.
 */
export async function listSourceTakes(sourceKey: string): Promise<TakeMeta[]> {
  const db = await open()
  if (!db) return []
  try {
    const [lo, hi] = sourceKeyRange(sourceKey)
    const index = db.transaction(META, 'readonly').objectStore(META).index('loop')
    const got = await result(index.getAll(IDBKeyRange.bound(lo, hi)))
    return (got ?? []).map(parseTakeMeta).filter((t): t is TakeMeta => t !== null)
  } catch {
    return []
  }
}

export async function loadPcm(id: string): Promise<Int16Array | null> {
  const db = await open()
  if (!db) return null
  try {
    const v = await result(db.transaction(PCM, 'readonly').objectStore(PCM).get(id))
    return v instanceof Int16Array ? v : v instanceof ArrayBuffer ? new Int16Array(v) : null
  } catch {
    return null
  }
}

let askedPersist = false

/** Save a take. On the first save asks the browser to keep the data (it may still evict). */
export async function saveTake(meta: TakeMeta, pcm: Int16Array): Promise<boolean> {
  if (!askedPersist) {
    askedPersist = true
    void navigator.storage?.persist?.().catch(() => false)
  }
  const db = await open()
  if (!db) return false
  try {
    const tx = db.transaction([META, PCM], 'readwrite')
    tx.objectStore(META).put(meta)
    tx.objectStore(PCM).put(pcm, meta.id)
    return await done(tx)
  } catch {
    return false
  }
}

export async function updateTakeMeta(meta: TakeMeta): Promise<boolean> {
  const db = await open()
  if (!db) return false
  try {
    const tx = db.transaction(META, 'readwrite')
    tx.objectStore(META).put(meta)
    return await done(tx)
  } catch {
    return false
  }
}

export async function deleteTake(id: string): Promise<boolean> {
  const db = await open()
  if (!db) return false
  try {
    const tx = db.transaction([META, PCM], 'readwrite')
    tx.objectStore(META).delete(id)
    tx.objectStore(PCM).delete(id)
    return await done(tx)
  } catch {
    return false
  }
}
