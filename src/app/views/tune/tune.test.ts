import { describe, expect, it } from 'vitest'
import type { Setup } from '../../../domain/types.ts'
import { positionsForMidi, tunerTargets } from '../../../theory/index.ts'
import { formatRoute, parseRoute } from '../../routes.ts'
import {
  EMPTY_SETTLE,
  EMPTY_TUNER,
  STABLE_COUNT,
  centsDisplay,
  checkEcho,
  heardMarkers,
  heardRing,
  chordEchoDegrees,
  echoRange,
  exploreContext,
  makePrompt,
  nearestNote,
  nearestTarget,
  rankCandidates,
  settleNote,
  setupText,
  tunerReducer,
} from './tune.ts'
import type { ExploreContext, TunerState } from './tune.ts'

const OPEN_G: Setup = { tuning: 'open-g', capo: 0, fifthRaise: 0 }

describe('centsDisplay', () => {
  it('reads ±3¢ as in tune', () => {
    expect(centsDisplay(2.9)).toMatchObject({ inTune: true, word: 'In tune', advice: null, text: '+3¢' })
    expect(centsDisplay(-3)).toMatchObject({ inTune: true })
    expect(centsDisplay(3.2)).toMatchObject({ inTune: false, word: '3¢ sharp', advice: 'tune down' })
  })

  it('says which way to turn and uses a real minus sign', () => {
    expect(centsDisplay(-12.4)).toMatchObject({ text: '−12¢', word: '12¢ flat', advice: 'tune up' })
    expect(centsDisplay(0)).toMatchObject({ text: '0¢' })
  })

  it('clamps the needle and words big misses in semitones', () => {
    expect(centsDisplay(25).needle).toBeCloseTo(0.5)
    expect(centsDisplay(-230)).toMatchObject({ needle: -1, offScale: true, word: '2.3 semitones flat' })
  })
})

describe('nearestTarget', () => {
  const targets = tunerTargets(OPEN_G)
  it('picks the closest open string', () => {
    expect(nearestTarget(targets, 55.3)?.string).toBe(3)
    expect(nearestTarget(targets, 61.6)?.string).toBe(1)
    expect(nearestTarget(targets, 66.8)?.string).toBe(5)
    expect(nearestTarget([], 60)).toBeNull()
  })
})

describe('tunerReducer', () => {
  const read = (s: TunerState, midi: number, string: 1 | 2 | 3 | 4 | 5 = 3, target = 55) =>
    tunerReducer(s, { type: 'reading', string, target, midi })

  it('holds a reading once STABLE_COUNT readings agree, and keeps it through silence', () => {
    let s = EMPTY_TUNER
    for (let i = 0; i < STABLE_COUNT - 1; i++) s = read(s, 55.05 + i * 0.002)
    expect(s.held[3]).toBeUndefined()
    s = read(s, 55.06)
    expect(s.held[3]?.cents).toBeCloseTo(5.5, 0)
    s = tunerReducer(s, { type: 'gap' })
    expect(s.live).toBeNull()
    expect(s.held[3]).toBeDefined()
  })

  it('does not hold a wobbling pitch', () => {
    let s = EMPTY_TUNER
    for (let i = 0; i < STABLE_COUNT * 2; i++) s = read(s, 55 + (i % 2 ? 0.1 : -0.1))
    expect(s.held[3]).toBeUndefined()
  })

  it('keeps every string held at once and forgets retuned ones', () => {
    let s = EMPTY_TUNER
    for (let i = 0; i < STABLE_COUNT; i++) s = read(s, 55)
    for (let i = 0; i < STABLE_COUNT; i++) s = read(s, 49.9, 4, 50)
    expect(Object.keys(s.held).sort()).toEqual(['3', '4'])
    expect(s.held[4]?.cents).toBeCloseTo(-10)
    s = tunerReducer(s, { type: 'forget', strings: [4] })
    expect(Object.keys(s.held)).toEqual(['3'])
    expect(tunerReducer(s, { type: 'forget' })).toBe(EMPTY_TUNER)
  })

  it('starts a fresh window when the string changes', () => {
    let s = EMPTY_TUNER
    for (let i = 0; i < STABLE_COUNT - 1; i++) s = read(s, 55)
    s = read(s, 50, 4, 50)
    expect(s.recent).toHaveLength(1)
    expect(s.held[4]).toBeUndefined()
  })
})

describe('setupText', () => {
  it('shows the capo and the 5th string', () => {
    expect(setupText(OPEN_G, tunerTargets(OPEN_G)[4])).toBe('No capo · 5th string open (G)')
    const capo2: Setup = { tuning: 'open-g', capo: 2, fifthRaise: 2 }
    expect(setupText(capo2, tunerTargets(capo2)[4])).toBe('Capo 2 · 5th string up 2 (spike at fret 7, A)')
    const tunedDown: Setup = { tuning: 'open-g', capo: 3, fifthRaise: 0, fifthTune: -2 }
    expect(setupText(tunedDown, tunerTargets(tunedDown)[4])).toMatch(/^Capo 3 · 5th string tuned down 2 \(F\)$/)
  })
})

describe('note lens', () => {
  it('rounds to the nearest note with cents', () => {
    const n = nearestNote(61.8)
    expect(n.midi).toBe(62)
    expect(n.cents).toBeCloseTo(-20)
  })

  it('ranks candidates nearest the previous position, else lowest on the neck', () => {
    const d4 = positionsForMidi(OPEN_G, 62)
    expect(rankCandidates(OPEN_G, d4, null)[0]).toEqual({ string: 1, fret: 0 })
    // From up the neck on string 3, the D at string 3 fret 7 is nearest.
    expect(rankCandidates(OPEN_G, d4, { string: 3, fret: 5 })[0]).toEqual({ string: 3, fret: 7 })
    expect(rankCandidates(OPEN_G, d4, null)).toHaveLength(d4.length)
  })

  it('settles a note after a run of matching readings, once per pluck', () => {
    let s = EMPTY_SETTLE
    let fresh = 0
    for (const n of [60, 62, 62, 62, 62, 62, null, 62, 62, 62, 62]) {
      s = settleNote(s, n)
      if (s.fresh) fresh++
    }
    expect(fresh).toBe(2)
    expect(s.settled).toBe(62)
  })
})

describe('echo', () => {
  const ctx: ExploreContext = { key: 'G', chord: { root: 'D', quality: '7' } }
  const seq = (...xs: number[]) => {
    let i = 0
    return () => xs[i++ % xs.length]!
  }

  it('reads Explore memory for the key and chord, with fallbacks', () => {
    expect(exploreContext('#/explore/keys/F', '#/explore/chords/Bb7')).toEqual({ key: 'F', chord: { root: 'Bb', quality: '7' } })
    expect(exploreContext(undefined, undefined)).toEqual({ key: 'G', chord: { root: 'G', quality: '' } })
  })

  it('asks for the 3rd and 7th of a chord', () => {
    expect(chordEchoDegrees('7')).toEqual(['3', 'b7'])
    expect(chordEchoDegrees('m')).toEqual(['b3'])
    expect(chordEchoDegrees('6')).toEqual(['3', '6'])
    expect(chordEchoDegrees('5')).toEqual(['5'])
  })

  it('makes chord prompts spelled from the root', () => {
    const p = makePrompt('chord', OPEN_G, ctx, seq(0.9))
    expect(p).toMatchObject({ text: 'Play the ♭7 of D7.', target: 'C', targetPc: 0, degree: 'b7' })
    const bb: ExploreContext = { key: 'F', chord: { root: 'Bb', quality: 'm7' } }
    expect(makePrompt('chord', OPEN_G, bb, seq(0.9)).target).toBe('Ab')
  })

  it('makes degree prompts in the key and avoids repeating the last answer', () => {
    const first = makePrompt('degree', OPEN_G, ctx, seq(0.99))
    expect(first).toMatchObject({ text: 'Play the 7th of G major.', target: 'F#' })
    const next = makePrompt('degree', OPEN_G, ctx, seq(0.99), first)
    expect(next.target).not.toBe('F#')
    expect(makePrompt('degree', OPEN_G, ctx, seq(0)).text).toBe('Play the root of G major.')
  })

  it('makes same-note prompts inside the playable range', () => {
    const [lo, hi] = echoRange(OPEN_G)
    for (const r of [0, 0.5, 0.999]) {
      const p = makePrompt('same', OPEN_G, ctx, seq(r))
      expect(p.playMidi).toBeGreaterThanOrEqual(lo)
      expect(p.playMidi).toBeLessThanOrEqual(hi)
      expect(p.targetPc).toBe(p.playMidi! % 12)
    }
  })

  it('checks by pitch class, any octave, as a fact', () => {
    const p = makePrompt('chord', OPEN_G, ctx, seq(0.9))
    expect(checkEcho(p, ctx, 72)).toMatchObject({ match: true, played: 'C', text: 'That’s C, the ♭7 of D7.' })
    expect(checkEcho(p, ctx, 59)).toMatchObject({ match: false, played: 'B', text: 'You played B. The ♭7 of D7 is C.' })
    const same = { ...makePrompt('same', OPEN_G, ctx, seq(0)), playMidi: 57, targetPc: 9, target: 'A' as const }
    expect(checkEcho(same, ctx, 69).text).toBe('That’s A, the same note an octave up.')
    expect(checkEcho(same, ctx, 57).text).toBe('That’s A, the same note.')
  })
})

describe('tune routes', () => {
  it('round-trips the sub-views, with the tuner as the bare route', () => {
    expect(parseRoute('#/tune')).toEqual({ view: 'tune' })
    expect(parseRoute('#/tune/tuner')).toEqual({ view: 'tune' })
    expect(parseRoute('#/tune/bogus')).toEqual({ view: 'tune' })
    for (const mode of ['notes', 'echo'] as const) expect(parseRoute(formatRoute({ view: 'tune', mode }))).toEqual({ view: 'tune', mode })
    expect(formatRoute({ view: 'tune', mode: 'tuner' })).toBe('#/tune')
  })
})

describe('heard note board and ring', () => {
  it('fills only the nearest candidate and labels by degree or name', () => {
    const ranked = rankCandidates(OPEN_G, positionsForMidi(OPEN_G, 66), null)
    const ms = heardMarkers(66, ranked, 'G', 'degree')
    expect(ms.filter((m) => m.role === 'chord')).toHaveLength(1)
    expect(ms[0]).toMatchObject({ role: 'chord', state: 'active', label: '7', altLabel: 'F♯' })
    expect(ms.slice(1).every((m) => m.role === 'scale' && m.state === undefined)).toBe(true)
    expect(heardMarkers(70, [{ string: 1, fret: 8 }], 'F', 'note')[0]).toMatchObject({ label: 'B♭', altLabel: '4' })
  })

  it('adds a chromatic heard note to the ring in order', () => {
    const r = heardRing('G', 10)
    expect(r.notes.map((n) => n.semis)).toEqual([0, 2, 3, 4, 5, 7, 9, 11])
    expect(r.notes.find((n) => n.semis === 3)).toMatchObject({ name: 'B♭', role: 'chord', label: '♭3' })
    expect(heardRing('G', 2).notes.find((n) => n.semis === 7)).toMatchObject({ name: 'D', role: 'chord' })
    expect(heardRing('G', null).subtitle).toBeUndefined()
  })
})
