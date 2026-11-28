import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Midi } from '../../../domain/types.ts'
import { getEngine } from '../../audio.ts'
import { createPlaybackGate } from '../../mic.ts'
import type { PlaybackGate } from '../../mic.ts'

/** How long the app lets its own note ring before fading it, ms. */
export const SOUND_MS = 1400
/**
 * Mic stays deaf this long after the fade starts: the 60 ms fade, room ring, and pitch events
 * arriving 60–80 ms after the sound they describe.
 */
export const TAIL_MS = 350

export interface GatedPlayer {
  gate: PlaybackGate
  /** The mic is deaf right now because the app is sounding. */
  gated: boolean
  /** Play a note (from a gesture), deafening the mic until it and its tail are gone. */
  play: (midis: readonly Midi[]) => void
}

/** Plays notes while keeping the mic from hearing them. Cancels its timers on unmount. */
export function useGatedPlayer(): GatedPlayer {
  const gate = useMemo(createPlaybackGate, [])
  const [gated, setGated] = useState(false)
  const timers = useRef(new Set<number>())
  const playId = useRef(0)

  useEffect(() => {
    const t = timers.current
    return () => {
      for (const id of t) clearTimeout(id)
      t.clear()
    }
  }, [])

  const later = useCallback((ms: number, fn: () => void) => {
    const id = window.setTimeout(() => {
      timers.current.delete(id)
      fn()
    }, ms)
    timers.current.add(id)
  }, [])

  const play = useCallback(
    (midis: readonly Midi[]) => {
      const e = getEngine()
      void e.unlock().catch(() => {})
      e.audition(midis)
      const id = ++playId.current
      gate.hold(SOUND_MS + TAIL_MS, performance.now())
      setGated(true)
      later(SOUND_MS, () => {
        if (playId.current === id) e.stop()
      })
      later(SOUND_MS + TAIL_MS + 10, () => {
        if (gate.isOpen(performance.now())) setGated(false)
      })
    },
    [gate, later],
  )

  return { gate, gated, play }
}
