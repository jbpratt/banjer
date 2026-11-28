import { useRef, useState } from 'react'
import type { Midi, Position, Setup } from '../../../domain/types.ts'
import { positionsForMidi } from '../../../theory/index.ts'
import { useMicPitch } from '../../mic.ts'
import type { PlaybackGate } from '../../mic.ts'
import { EMPTY_SETTLE, nearestNote, rankCandidates, settleNote } from './tune.ts'

/** Neck frets the Tune boards draw. */
export const BOARD_FRETS: readonly [number, number] = [0, 17]

export interface HeardNote {
  midi: Midi
  /** Cents off `midi` of the latest reading while it still sounds; the settling reading's otherwise. */
  cents: number
  /** Every position sounding it, nearest the previous heard note first. */
  ranked: Position[]
  /** Bumps on each new note or re-pluck. */
  serial: number
}

/**
 * The last settled note the mic heard (not while `gate` is closed), placed on the board.
 * `onNote` runs once per settled note or re-pluck.
 */
export function useHeardNote(
  listening: boolean,
  setup: Setup,
  gate: PlaybackGate,
  onNote?: (note: HeardNote) => void,
): [HeardNote | null, () => void] {
  const [heard, setHeard] = useState<HeardNote | null>(null)
  const settle = useRef(EMPTY_SETTLE)
  const previous = useRef<Position | null>(null)
  const serial = useRef(0)

  useMicPitch(listening, undefined, (p) => {
    const open = p !== null && gate.isOpen(performance.now())
    const n = open ? nearestNote(p.midi) : null
    settle.current = settleNote(settle.current, n?.midi ?? null)
    if (!n) return
    if (settle.current.fresh) {
      const ranked = rankCandidates(setup, positionsForMidi(setup, n.midi, BOARD_FRETS), previous.current)
      previous.current = ranked[0] ?? previous.current
      const note = { midi: n.midi, cents: n.cents, ranked, serial: ++serial.current }
      setHeard(note)
      onNote?.(note)
    } else if (heard && settle.current.candidate === heard.midi && settle.current.count > 4) {
      // Keep the cents live while the note rings, a few times a second.
      if (settle.current.count % 5 === 0) setHeard({ ...heard, cents: n.cents })
    }
  })

  const clear = () => {
    setHeard(null)
    settle.current = EMPTY_SETTLE
  }
  return [heard, clear]
}
