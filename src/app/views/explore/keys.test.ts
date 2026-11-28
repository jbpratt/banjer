import { describe, expect, it } from 'vitest'
import type { Setup } from '../../../domain/types.ts'
import { modeKey, openMidi, setupsFor, soundingMidi } from '../../../theory/index.ts'
import type { JamSetup, SpelledNote } from '../../../theory/index.ts'
import { formatRoute, parseRoute } from '../../routes.ts'
import { DEFAULT_SETTINGS, exploreSetup, parseSettings } from '../../settings.ts'
import { exploreTitle, keyChordText, keyMarkers, keyRing, keyTapText } from './lab.ts'
import {
  barreChords,
  cadence,
  dominantChord,
  droneCheck,
  halfStepsAfter,
  jamRow,
  jamSettings,
  keyModeTitle,
  modeChangeText,
  parentMajor,
  sameSetup,
  signatureChord,
  setupSummary,
  tunedFifthLabel,
  withDrone,
} from './keys.ts'

const OPEN_G: Setup = { tuning: 'open-g', capo: 0, fifthRaise: 0 }

describe('key mode routes', () => {
  it('reads and writes the mode after the key; major is never written', () => {
    expect(parseRoute('#/explore/keys/A/dorian')).toEqual({ view: 'explore', mode: 'keys', subject: 'A', keyMode: 'dorian' })
    expect(formatRoute({ view: 'explore', mode: 'keys', subject: 'A', keyMode: 'dorian' })).toBe('#/explore/keys/A/dorian')
    expect(formatRoute({ view: 'explore', mode: 'keys', subject: 'G', keyMode: 'major' })).toBe('#/explore/keys/G')
    expect(parseRoute('#/explore/keys/G')).toEqual({ view: 'explore', mode: 'keys', subject: 'G' })
    expect(parseRoute('#/explore/keys/C%23/mixolydian')).toMatchObject({ subject: 'C#', keyMode: 'mixolydian' })
  })

  it('reads unknown modes, major, and modes outside Keys as nothing', () => {
    expect(parseRoute('#/explore/keys/G/major')).toEqual({ view: 'explore', mode: 'keys', subject: 'G' })
    expect(parseRoute('#/explore/keys/G/lydian')).toEqual({ view: 'explore', mode: 'keys', subject: 'G' })
    expect(parseRoute('#/explore/chords/G/dorian')).toEqual({ view: 'explore', mode: 'chords', subject: 'G' })
    expect(parseRoute('#/explore/keys/A/dorian?capo=2')).toMatchObject({ keyMode: 'dorian', setup: { capo: 2 } })
  })

  it('round-trips every mode', () => {
    for (const keyMode of ['mixolydian', 'dorian', 'aeolian'] as const) {
      const r = { view: 'explore', mode: 'keys', subject: 'Bb', keyMode } as const
      expect(parseRoute(formatRoute(r))).toEqual(r)
    }
  })

  it('titles the page with the mode', () => {
    expect(exploreTitle('keys', 'G', 'A', 'dorian')).toBe('A dorian · Keys · Banjer')
    expect(exploreTitle('keys', 'G', 'F#')).toBe('F♯ major · Keys · Banjer')
    expect(keyModeTitle('Bb', 'mixolydian')).toBe('B♭ mixolydian')
  })
})

describe('modes in Keys', () => {
  it('states each changed degree as a one-fret edit, spelled by letter', () => {
    expect(modeKey('G', 'mixolydian').fromMajor.map(modeChangeText)).toEqual(['♭7: lower the 7th one fret (F♯ → F)'])
    expect(modeKey('A', 'dorian').fromMajor.map(modeChangeText)).toEqual([
      '♭3: lower the 3rd one fret (C♯ → C)',
      '♭7: lower the 7th one fret (G♯ → G)',
    ])
    expect(modeKey('E', 'aeolian').fromMajor.map(modeChangeText)).toEqual([
      '♭3: lower the 3rd one fret (G♯ → G)',
      '♭6: lower the 6th one fret (C♯ → C)',
      '♭7: lower the 7th one fret (D♯ → D)',
    ])
    expect(modeKey('G', 'major').fromMajor).toEqual([])
  })

  it('finds the major key with the same notes', () => {
    expect(parentMajor('A', 'dorian')).toBe('G')
    expect(parentMajor('D', 'mixolydian')).toBe('G')
    expect(parentMajor('E', 'aeolian')).toBe('G')
    expect(parentMajor('F', 'dorian')).toBe('Eb')
    expect(parentMajor('G', 'major')).toBe('G')
  })

  it('places the half steps by degree', () => {
    expect(halfStepsAfter(modeKey('G', 'major'))).toEqual(['3', '7'])
    expect(halfStepsAfter(modeKey('G', 'mixolydian'))).toEqual(['3', '6'])
    expect(halfStepsAfter(modeKey('A', 'dorian'))).toEqual(['2', '6'])
    expect(halfStepsAfter(modeKey('E', 'aeolian'))).toEqual(['2', '5'])
  })

  it('goes home V7 → I in major and ♭VII → I in the modes', () => {
    const g = cadence(modeKey('G', 'major'))
    expect([g.from.root + g.fromQuality, g.text]).toEqual(['D7', 'V7 → I'])
    const mixo = cadence(modeKey('G', 'mixolydian'))
    expect([mixo.from.root + mixo.fromQuality, mixo.to.root + mixo.to.triad, mixo.text]).toEqual(['F', 'G', '♭VII → I'])
    const dor = cadence(modeKey('A', 'dorian'))
    expect([dor.from.root + dor.fromQuality, dor.to.root + dor.to.triad, dor.text]).toEqual(['G', 'Am', '♭VII → i'])
    expect(signatureChord(modeKey('G', 'major'))).toBeNull()
  })

  it('finds the dominant 7th and the major chords for barres', () => {
    expect(dominantChord(modeKey('G', 'major'))?.numeral7).toBe('V7')
    expect(dominantChord(modeKey('G', 'mixolydian'))?.numeral7).toBe('I7')
    expect(dominantChord(modeKey('A', 'dorian'))?.numeral7).toBe('IV7')
    expect(barreChords(modeKey('G', 'major')).map((c) => c.numeral)).toEqual(['I', 'IV', 'V'])
    expect(barreChords(modeKey('G', 'mixolydian')).map((c) => c.numeral)).toEqual(['I', 'IV', '♭VII'])
    expect(barreChords(modeKey('A', 'dorian')).map((c) => c.numeral)).toEqual(['IV', '♭VII'])
  })

  it('numbers the ring, board, taps and chord text by the mode', () => {
    const a = modeKey('A', 'dorian')
    const ring = keyRing(a, null, 'dorian')
    expect(ring.notes.map((n) => n.label)).toEqual(['1', '2', '♭3', '4', '5', '6', '♭7'])
    expect(ring.notes.map((n) => n.semis)).toEqual([0, 2, 3, 5, 7, 9, 10])
    expect(ring.label).toBe('A dorian: A B C D E F♯ G')
    const g = modeKey('G', 'mixolydian')
    expect(keyChordText(g, g.chords[6]!, false, 'mixolydian')).toBe('F = F A C — degrees ♭7 2 4 of G mixolydian')
    expect(keyTapText(OPEN_G, { string: 1, fret: 3 }, 'G', 'mixolydian')).toBe('String 1, fret 3, F (♭7)')
    const labels = new Set(keyMarkers(OPEN_G, 'G', [0, 5], null, 'degree', 'mixolydian').map((m) => m.label))
    expect(labels.has('♭7')).toBe(true)
    expect(labels.has('7')).toBe(false)
  })
})

describe('drone in Keys', () => {
  it('adds the open 5th string to a strum without one, and keeps an authored one', () => {
    expect(withDrone(OPEN_G, { inner: [50, 55], drone: null })).toEqual({ inner: [50, 55], drone: 67 })
    expect(withDrone(OPEN_G, { inner: [50], drone: 69 }).drone).toBe(69)
  })

  it('states the drone over I and flags a clash', () => {
    expect(droneCheck(OPEN_G, modeKey('G', 'major'))).toMatchObject({ clash: false, text: '5th string G: 1 over G, a chord tone.' })
    // Open G capo 2 with the 5th left open: G over A major is ♭7, a color.
    const capoOpen: Setup = { tuning: 'open-g', capo: 2, fifthRaise: 0 }
    expect(droneCheck(capoOpen, modeKey('A', 'major'))).toMatchObject({ clash: false, text: '5th string G: ♭7 over A, a color.' })
    // G over E major: the ♯9 rubs the 3rd.
    const e = droneCheck(OPEN_G, modeKey('E', 'major'))
    expect(e.clash).toBe(true)
    expect(e.text).toBe('5th string G: ♯9 over E. It clashes with the I chord.')
  })
})

describe('jam-key finder', () => {
  const find = (key: SpelledNote, mode: Parameters<typeof setupsFor>[1], pred: (j: JamSetup) => boolean) =>
    setupsFor(key, mode).find(pred)!

  it('maps a jam setup onto settings and back to the same sound', () => {
    const a = find('A', 'major', (j) => j.setup.tuning === 'open-g' && j.setup.capo === 2)
    expect(jamSettings(a)).toEqual({ tuning: 'open-g', capo: 2, fifth: 'capo', fifthSpike: 0, fifthTune: 0 })
    const d = find('D', 'major', (j) => j.setup.tuning === 'open-g' && j.setup.capo === 0)
    expect(jamSettings(d)).toEqual({ tuning: 'open-g', capo: 0, fifth: 'tuned', fifthSpike: 2, fifthTune: 0 })
    const bb = find('Bb', 'major', (j) => j.setup.tuning === 'open-g' && j.setup.capo === 3)
    expect(jamSettings(bb)).toEqual({ tuning: 'open-g', capo: 3, fifth: 'tuned', fifthSpike: 0, fifthTune: -2 })
    const g5 = find('G', 'major', (j) => j.setup.tuning === 'open-g' && j.setup.capo === 5)
    expect(jamSettings(g5)).toEqual({ tuning: 'open-g', capo: 5, fifth: 'open', fifthSpike: 0, fifthTune: 0 })
    for (const key of ['G', 'D', 'A', 'C', 'F', 'Bb'] as const) {
      for (const j of setupsFor(key)) expect(sameSetup(exploreSetup(jamSettings(j)), j.setup)).toBe(true)
    }
  })

  it('keeps a tuned 5th string through settings parsing', () => {
    expect(parseSettings(JSON.stringify({ fifth: 'tuned', fifthSpike: 2, fifthTune: -1 }))).toMatchObject({ fifth: 'tuned', fifthSpike: 2, fifthTune: -1 })
    expect(parseSettings(JSON.stringify({ fifth: 'tuned', fifthSpike: 9, fifthTune: 40 }))).toMatchObject({ fifthSpike: 0, fifthTune: 0 })
    expect(parseSettings(JSON.stringify({ fifthTune: 1.5 })).fifthTune).toBe(0)
    const settings = parseSettings(JSON.stringify(DEFAULT_SETTINGS))
    expect(settings).toMatchObject({ fifthSpike: 0, fifthTune: 0 })
  })

  it('migrates an old raised fifthRaise to a spike, as it was drawn and played', () => {
    const old = parseSettings(JSON.stringify({ tuning: 'open-g', capo: 0, fifth: 'tuned', fifthRaise: 2 }))
    expect(old).toMatchObject({ fifth: 'tuned', fifthSpike: 2, fifthTune: 0 })
    const setup = exploreSetup(old)
    expect(openMidi(setup, 5)).toBe(69) // A4: spiked at 7
    expect(soundingMidi(setup, { string: 5, fret: 9 })).toBe(71) // fretted notes stay put
  })

  it('migrates an old lowered fifthRaise to a retune', () => {
    const old = parseSettings(JSON.stringify({ tuning: 'open-g', capo: 3, fifth: 'tuned', fifthRaise: -2 }))
    expect(old).toMatchObject({ fifth: 'tuned', fifthSpike: 0, fifthTune: -2 })
    expect(old).not.toHaveProperty('fifthRaise')
    const setup = exploreSetup(old)
    expect(openMidi(setup, 5)).toBe(65) // F4
    expect(soundingMidi(setup, { string: 5, fret: 6 })).toBe(66) // F♯4
    expect(parseSettings(JSON.stringify({ fifth: 'tuned', fifthRaise: 40 }))).toMatchObject({ fifthSpike: 0, fifthTune: 0 })
  })

  it('describes a setup in glanceable parts', () => {
    const a = find('A', 'dorian', (j) => j.setup.tuning === 'sawmill')
    expect(jamRow(a)).toEqual({ tuning: 'Sawmill (G modal)', capo: 'capo 2', fifth: '5th spiked at 7 (A)', drone: 'drone on 1' })
    const bb = setupsFor('Bb', 'major')[0]!
    expect(jamRow(bb).fifth).toBe('5th tuned down 2 (F)')
  })

  it('summarizes the board setup on one line', () => {
    expect(setupSummary(OPEN_G, 'G', { fifth: false, labels: 'Degrees', strum: 'Down' })).toBe('Open G · no capo · Degrees · Down')
    const capo2: Setup = { tuning: 'open-g', capo: 2, fifthRaise: 2 }
    expect(setupSummary(capo2, 'A', { fifth: true, labels: 'Notes' })).toBe('Open G · capo 2 · 5th A · Notes')
    expect(setupSummary({ tuning: 'open-g', capo: 3, fifthRaise: 0, fifthTune: -2 }, 'Bb', { fifth: true, labels: 'Notes' })).toContain('5th F')
  })

  it('labels a tuned 5th string in the key', () => {
    expect(tunedFifthLabel({ tuning: 'open-g', capo: 0, fifthRaise: 2 }, 'D')).toBe('Spiked at fret 7 (A)')
    expect(tunedFifthLabel({ tuning: 'open-g', capo: 3, fifthRaise: 0, fifthTune: -2 }, 'Bb')).toBe('Tuned down 2 to F')
    expect(tunedFifthLabel({ tuning: 'open-g', capo: 0, fifthRaise: 2, fifthTune: -1 }, 'Ab')).toBe('Spiked at fret 7, tuned down 1 to A♭')
    expect(tunedFifthLabel({ tuning: 'open-g', capo: 7, fifthRaise: 0 }, 'D')).toBe('Under the capo (A)')
  })
})
