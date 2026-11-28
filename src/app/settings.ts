import type { Setup, TuningId } from '../domain/types.ts'
import { TUNINGS } from '../theory/index.ts'
import { clampBpm } from './tempo.ts'

export type Theme = 'auto' | 'light' | 'dark'
/** What Explore's fretboard markers show: chord or scale degrees, or note names. */
export type LabelMode = 'degree' | 'note'
/**
 * The 5th string: spiked with the capo (at fret 5 + capo), left open (under a capo at 6+ it
 * is clamped by the capo), or `tuned`: a jam setup's spike and/or retune from Keys,
 * `Settings.fifthSpike` and `Settings.fifthTune`.
 */
export type FifthMode = 'capo' | 'open' | 'tuned'
/**
 * How a chord sounds when tapped. `down`/`up`: one quick stroke across the strings (5 → 1 or
 * 1 → 5). `arpeggio`: one string at a time, 5 → 1. `brush`: the clawhammer brush, strings
 * 4 → 1 then the 5th-string thumb after a short gap.
 */
export type StrumStyle = 'down' | 'up' | 'arpeggio' | 'brush'

export const CAPO_MAX = 9

/** The metronome's last-used setup. Whether it is running is not saved. */
export interface MetronomeSettings {
  bpm: number
  beatsPerBar: 2 | 3 | 4
  /** 1 = a click per beat, 2 = eighths. */
  subdivision: 1 | 2
  /** Louder, higher click on beat 1. */
  accent: boolean
  /** The transport strip is showing. */
  open: boolean
}

export interface Settings {
  theme: Theme
  leftHanded: boolean
  labels: LabelMode
  /** 0–1. */
  volume: number
  /** Explore's tuning, kept so it survives leaving Explore and reloads. */
  tuning: TuningId
  /** Explore's capo fret for strings 1–4, 0–9. Subjects stay the sounding chord or key. */
  capo: number
  fifth: FifthMode
  /** When `fifth` is 'tuned': semitones the 5th string is spiked (`Setup.fifthRaise`), 0 to 7. */
  fifthSpike: number
  /** When `fifth` is 'tuned': semitones the 5th string is retuned (`Setup.fifthTune`), −5 to +7. */
  fifthTune: number
  strum: StrumStyle
  metronome: MetronomeSettings
  /**
   * Mic loopback latency, ms: how late the mic hears a click after it is booked (output +
   * acoustic + input). Null until Settings › Mic & timing has calibrated or estimated it.
   */
  micLatencyMs: number | null
  /** `measured` from heard clicks, or `estimated` from the output latency (headphones). */
  micLatencySource: MicLatencySource
}

export type MicLatencySource = 'measured' | 'estimated'
/** Saved latencies outside this are ignored, ms. */
export const MIC_LATENCY_MAX_MS = 1000

export const DEFAULT_SETTINGS: Settings = {
  theme: 'auto',
  leftHanded: false,
  labels: 'degree',
  volume: 0.8,
  tuning: 'open-g',
  capo: 0,
  fifth: 'capo',
  fifthSpike: 0,
  fifthTune: 0,
  strum: 'down',
  // Old-time tunes are mostly in 2.
  metronome: { bpm: 96, beatsPerBar: 2, subdivision: 1, accent: true, open: false },
  micLatencyMs: null,
  micLatencySource: 'estimated',
}

const THEMES: readonly Theme[] = ['auto', 'light', 'dark']
const FIFTHS: readonly FifthMode[] = ['capo', 'open', 'tuned']
export const FIFTH_TUNE_MIN = -5
export const FIFTH_TUNE_MAX = 7
export const FIFTH_SPIKE_MAX = 7
const STRUMS: readonly StrumStyle[] = ['down', 'up', 'arpeggio', 'brush']
const TUNING_IDS = Object.keys(TUNINGS) as TuningId[]

function pick<T>(v: unknown, allowed: readonly T[], fallback: T): T {
  return allowed.includes(v as T) ? (v as T) : fallback
}

const bool = (v: unknown, fallback: boolean) => (typeof v === 'boolean' ? v : fallback)

/** A capo fret 0–9, or null if `v` isn't a whole number in range. */
export function parseCapo(v: unknown): number | null {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v
  return typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= CAPO_MAX ? n : null
}

/** Explore's instrument setup from settings. */
export function exploreSetup(
  s: Pick<Settings, 'tuning' | 'capo' | 'fifth'> & Partial<Pick<Settings, 'fifthSpike' | 'fifthTune'>>,
): Setup {
  const { tuning, capo } = s
  if (s.fifth === 'capo') return { tuning, capo, fifthRaise: capo }
  if (s.fifth === 'open') return { tuning, capo, fifthRaise: 0 }
  const fifthTune = s.fifthTune ?? 0
  return { tuning, capo, fifthRaise: s.fifthSpike ?? 0, ...(fifthTune ? { fifthTune } : {}) }
}

function intIn(v: unknown, lo: number, hi: number): number {
  return typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi ? v : 0
}

/**
 * The 'tuned' 5th string. Before 2026-11 one `fifthRaise` held a spike (2, 4, 5) or a retune
 * (1, 2, −1…−3). Raised values were drawn and played as spikes, so they stay spikes; lowered
 * ones can only have been retunes.
 */
function parseFifth(v: Record<string, unknown>): Pick<Settings, 'fifthSpike' | 'fifthTune'> {
  if (!('fifthSpike' in v) && !('fifthTune' in v) && 'fifthRaise' in v) {
    const r = v.fifthRaise
    if (typeof r === 'number' && r > 0) return { fifthSpike: intIn(r, 0, FIFTH_SPIKE_MAX), fifthTune: 0 }
    return { fifthSpike: 0, fifthTune: intIn(r, FIFTH_TUNE_MIN, 0) }
  }
  return { fifthSpike: intIn(v.fifthSpike, 0, FIFTH_SPIKE_MAX), fifthTune: intIn(v.fifthTune, FIFTH_TUNE_MIN, FIFTH_TUNE_MAX) }
}

/** A saved latency, ms, or null if absent or out of range (settings before 2026-11-28 have none). */
export function parseMicLatency(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= MIC_LATENCY_MAX_MS ? v : null
}

function parseMetronome(raw: unknown): MetronomeSettings {
  const d = DEFAULT_SETTINGS.metronome
  if (typeof raw !== 'object' || raw === null) return { ...d }
  const v = raw as Record<string, unknown>
  return {
    bpm: typeof v.bpm === 'number' && Number.isFinite(v.bpm) ? clampBpm(v.bpm) : d.bpm,
    beatsPerBar: pick(v.beatsPerBar, [2, 3, 4] as const, d.beatsPerBar),
    subdivision: pick(v.subdivision, [1, 2] as const, d.subdivision),
    accent: bool(v.accent, d.accent),
    open: bool(v.open, d.open),
  }
}

export function parseSettings(raw: string | null): Settings {
  if (!raw) return { ...DEFAULT_SETTINGS }
  let v: Record<string, unknown>
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null) return { ...DEFAULT_SETTINGS }
    v = parsed as Record<string, unknown>
  } catch {
    return { ...DEFAULT_SETTINGS }
  }
  const d = DEFAULT_SETTINGS
  const volume = typeof v.volume === 'number' && Number.isFinite(v.volume) ? Math.min(1, Math.max(0, v.volume)) : d.volume
  return {
    theme: pick(v.theme, THEMES, d.theme),
    leftHanded: typeof v.leftHanded === 'boolean' ? v.leftHanded : d.leftHanded,
    // Before 2026-11 labels were auto | note | interval | finger | none; only `note` survives.
    labels: v.labels === 'note' ? 'note' : 'degree',
    volume,
    tuning: pick(v.tuning, TUNING_IDS, d.tuning),
    capo: parseCapo(v.capo) ?? d.capo,
    fifth: pick(v.fifth, FIFTHS, d.fifth),
    ...parseFifth(v),
    strum: pick(v.strum, STRUMS, d.strum),
    metronome: parseMetronome(v.metronome),
    micLatencyMs: parseMicLatency(v.micLatencyMs),
    micLatencySource: pick(v.micLatencySource, ['measured', 'estimated'] as const, d.micLatencySource),
  }
}

export function nextTheme(t: Theme): Theme {
  return t === 'auto' ? 'light' : t === 'light' ? 'dark' : 'auto'
}
