// Shared types for the Tabs view (contract agreed 2026-11-28). Storage: library lane
// (tabStore.ts); the player screen: player lane (Player.tsx).
import type { Tab, TabMeasure } from '../../../domain/types.ts'
import type { TabEdits } from '../../../theory/index.ts'

/** What a #/tabs/<id> link carries; applied once per navigation, then saved to prefs. */
export interface TabQuery {
  /** Fraction of full speed, 0.25–1.5. */
  speed?: number
  /** Semitones, −12…12. */
  semi?: number
  /** A part letter ("B"), "all", or printed measure numbers "9-18". */
  loop?: string
  /** Printed measure number where the cursor starts. */
  at?: number
}

/** Remembered per tab. No dates, counts or history (PRINCIPLES: no practice log). */
export interface TabPrefs {
  /** Fraction of full speed. */
  speed: number
  semi: number
  /** A part letter, or printed measure numbers (inclusive). */
  loop: { part: string } | { from: number; to: number } | null
  loopOn: boolean
  /** Count-in bars before play from stopped. */
  countIn: number
  click: boolean
}

export const DEFAULT_TAB_PREFS: TabPrefs = { speed: 1, semi: 0, loop: null, loopOn: false, countIn: 1, click: false }

/** Everything a library row needs, without loading the tab or the PDF. */
export interface TabMeta {
  /** 12 hex of a pure-JS hash of the PDF bytes (crypto.subtle is missing on plain-http dev URLs). */
  id: string
  /** From the effective title: "greasy-coat". */
  slug: string
  title: string
  subtitle?: string
  fileName: string
  size: number
  /** "A modal · Sawmill gDGCD · capo 2 · 18 bars", from the effective tab. */
  setupLine: string
  /** Warnings not marked "looks right". */
  openWarnings: number
  prefs: TabPrefs
}

/** A stored tab: the reader's untouched output and the learner's fixes. */
export interface TabRecord {
  parsed: Tab
  edits: TabEdits
  /** READER_VERSION that produced `parsed`. */
  reader: number
}

export interface PlayerProps {
  meta: TabMeta
  record: TabRecord
  /** The route's query, applied once per navigation; null when the link had none. */
  query: TabQuery | null
  /** Save this tab's prefs. Carries the id, so a late flush (on leaving) lands on the right tab. */
  onPrefs: (id: string, prefs: TabPrefs) => void
  onEdits: (edits: TabEdits) => void
  /** The original PDF bytes (null if the browser cleared them). */
  loadPdf: () => Promise<ArrayBuffer | null>
}

export interface OriginalProps {
  loadPdf: () => Promise<ArrayBuffer | null>
  /** The effective tab's measures (their `source` boxes) and page sizes. */
  measures: readonly TabMeasure[]
  pages?: Tab['pages']
  /** Printed-order index of the measure to show (its line) and outline. */
  current: number | null
  /** Printed-order indexes of the looped measures (inclusive), shaded in the strip. */
  loop?: { start: number; end: number } | null
  onSeekMeasure?: (index: number) => void
}
