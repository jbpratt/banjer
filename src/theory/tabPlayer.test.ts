// Key inference, the transpose readout, form warnings and spoken events (src/theory/tab.ts).
import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { Tab, TabMeasure } from '../domain/types.ts'
import { SAMPLE_TAB, SAMPLE_TAB_ORDER } from './sampleTab.ts'
import { applyEdits, degreeLabel, describeEvent, formMarks, formWarnings, inferKey, playOrderText, spellInKey, transposeInfo } from './tab.ts'

const GREASY = new URL('../../fixtures/local/greasycoat.expected.json', import.meta.url)

/** The local-only Greasy Coat transcription as a Tab (nulls dropped, warnings as plain text). */
function greasyCoat(): Tab | null {
  if (!existsSync(GREASY)) return null
  const raw = JSON.parse(readFileSync(GREASY, 'utf8'), (_, v: unknown) => (v === null ? undefined : v)) as Tab & { warnings: unknown[] }
  return { ...raw, warnings: [] }
}

/** Measures with only form marks, for form tests. */
function formTab(marks: Partial<TabMeasure>[]): Tab {
  return {
    ...SAMPLE_TAB,
    measures: marks.map((m, i) => ({ number: i + 1, length: 192, events: [], ...m })),
  }
}

describe('inferKey', () => {
  it('keeps a printed key and mode', () => {
    expect(inferKey(SAMPLE_TAB)).toEqual({ tonic: 'G', mode: 'major', guessed: [] })
  })

  it('takes the tonic from the tuning and capo when none is printed', () => {
    const { key: _, ...noKey } = SAMPLE_TAB
    void _
    const k = inferKey({ ...noKey, setup: { tuning: 'open-g', capo: 2 } })
    expect(k.tonic).toBe('A')
    expect(k.guessed).toEqual(['tonic', 'mode'])
  })

  it('reads the mode from the 3rd, 6th and 7th', () => {
    // Open G, no capo, G tonic: a B (3) and an F (♭7) make it mixolydian.
    const tune = (frets: number[]): Tab => ({
      ...SAMPLE_TAB,
      key: { tonic: 'G' },
      measures: [{ number: 1, length: 192, events: frets.map((f, i) => ({ tick: i * 24, duration: 24, notes: [{ string: 1 as const, fret: f }] })) }],
    })
    // String 1 open is D: fret 1 = E♭, 2 = E, 3 = F, 4 = F♯.
    expect(inferKey(tune([2, 4])).mode).toBe('major') // E (6), F♯ (7)
    expect(inferKey(tune([2, 3])).mode).toBe('mixolydian') // E (6), F (♭7)
    expect(inferKey(tune([1, 3])).mode).toBe('aeolian') // E♭ (♭6), F (♭7)
  })

  it('breaks a tie toward the modes the tuning suits, and says why', () => {
    // Sawmill (G modal) with B♭ and F but no 6th: dorian (listed before aeolian), "no 6th".
    const t: Tab = {
      ...SAMPLE_TAB,
      setup: { tuning: 'sawmill', capo: 0 },
      key: { tonic: 'G' },
      measures: [
        {
          number: 1,
          length: 192,
          events: [
            { tick: 0, duration: 48, notes: [{ string: 2, fret: 3 }] }, // C + 3 = E♭
          ],
        },
      ],
    }
    // E♭ is the ♭6 of G: aeolian outright.
    expect(inferKey(t).mode).toBe('aeolian')
    const noSixth: Tab = {
      ...t,
      measures: [
        {
          number: 1,
          length: 192,
          events: [
            { tick: 0, duration: 48, notes: [{ string: 3, fret: 3 }] }, // G + 3 = B♭ (♭3)
            { tick: 48, duration: 48, notes: [{ string: 2, fret: 5 }] }, // C + 5 = F (♭7)
          ],
        },
      ],
    }
    expect(inferKey(noSixth)).toEqual({ tonic: 'G', mode: 'dorian', guessed: ['mode'], reason: 'no 6th in the tune' })
  })

  it('reads Greasy Coat as A dorian (local fixture)', () => {
    const tab = greasyCoat()
    if (!tab) return
    const k = inferKey(tab)
    expect(k.tonic).toBe('A')
    expect(k.mode).toBe('dorian')
  })
})

describe('degreeLabel and spellInKey', () => {
  const aDorian = { tonic: 'A' as const, mode: 'dorian' as const }
  it('labels by the mode, spelled by letter', () => {
    expect(degreeLabel(aDorian, 57)).toBe('1')
    expect(degreeLabel(aDorian, 60)).toBe('♭3')
    expect(degreeLabel(aDorian, 66)).toBe('6')
    expect(degreeLabel(aDorian, 67)).toBe('♭7')
    expect(degreeLabel(aDorian, 63)).toBe('♭5')
    expect(spellInKey(aDorian, 6)).toBe('F#')
    expect(spellInKey({ tonic: 'F', mode: 'major' }, 10)).toBe('Bb')
  })
})

describe('transposeInfo', () => {
  const sawmill2 = { tuning: 'sawmill' as const, capo: 2, fifthRaise: 2 }
  const aDorian = { tonic: 'A' as const, mode: 'dorian' as const }

  it('reads a transpose as a capo move', () => {
    const t = transposeInfo(sawmill2, 2, aDorian)
    expect(t.text).toBe('+2 · same as capo 4 · sounds in B')
    expect(t.setup).toEqual({ tuning: 'sawmill', capo: 4, fifthRaise: 4 })
    expect(t.retune).toBe(0)
    expect(transposeInfo(sawmill2, 0, aDorian).text).toBe('0 · capo 2 · sounds in A')
    expect(transposeInfo(sawmill2, -2, aDorian).text).toBe('−2 · same as no capo · sounds in G')
  })

  it('tunes down below the nut and up past capo 12', () => {
    const down = transposeInfo(sawmill2, -5, aDorian)
    expect(down.text).toBe('−5 · same as no capo and tune down 3 · sounds in E')
    expect(down.setup.capo).toBe(0)
    expect(down.retune).toBe(-3)
    const up = transposeInfo(sawmill2, 12, aDorian)
    expect(up.text).toBe('+12 · same as capo 12 and tune up 2 · sounds in A')
    expect(up.retune).toBe(2)
  })

  it('spells the key for the mode', () => {
    expect(transposeInfo({ tuning: 'open-g', capo: 0 }, 3, { tonic: 'G', mode: 'major' }).key).toBe('Bb')
    expect(transposeInfo(sawmill2, -3, aDorian).key).toBe('F#')
  })

  it('moves a spike set apart from the capo along with it', () => {
    const open = { tuning: 'sawmill' as const, capo: 2, fifthRaise: 0 }
    expect(transposeInfo(open, 2, aDorian).setup).toEqual({ tuning: 'sawmill', capo: 4, fifthRaise: 2 })
    expect(transposeInfo(open, -1, aDorian).setup).toEqual({ tuning: 'sawmill', capo: 1, fifthRaise: 0, fifthTune: -1 })
  })
})

describe('formWarnings', () => {
  it('flags an ending that also starts a repeat, with a fix that clears it', () => {
    const ws = formWarnings(SAMPLE_TAB)
    expect(ws).toHaveLength(1)
    const w = ws[0]!
    expect(w).toMatchObject({ id: 'form:ending-repeat:m4', field: 'repeats', measure: 4 })
    expect(w.text).toBe("Measure 4 is a 2nd ending and also starts a repeat, so B's second time starts at 4 and runs a bar longer.")
    expect(w.fix?.label).toBe('Start B at 5')
    const fixed = applyEdits(SAMPLE_TAB, { form: w.fix!.form })
    expect(formMarks(fixed.measures[3]!)).toEqual({ endings: [2] })
    expect(formMarks(fixed.measures[4]!)).toEqual({ repeatStart: true })
    expect(formWarnings(fixed)).toEqual([])
  })

  it('letters parts after a pickup as the timeline does (A, B: the pickup is no part)', () => {
    const pickup: TabMeasure = { number: 0, length: 48, events: [{ tick: 0, duration: 48, notes: [{ string: 1, fret: 0 }] }] }
    const ws = formWarnings({ ...SAMPLE_TAB, measures: [pickup, ...SAMPLE_TAB.measures] })
    expect(ws.map((w) => w.text)).toEqual(["Measure 4 is a 2nd ending and also starts a repeat, so B's second time starts at 4 and runs a bar longer."])
    expect(ws[0]!.fix?.label).toBe('Start B at 5')
  })

  it('flags Greasy Coat m. 9 (local fixture)', () => {
    const tab = greasyCoat()
    if (!tab) return
    const ws = formWarnings(tab)
    expect(ws.map((w) => w.id)).toEqual(['form:ending-repeat:m9'])
    expect(ws[0]!.fix?.label).toBe('Start B at 10')
  })

  it('flags a 1st ending with no repeat sign, and a repeat that never ends', () => {
    const ws = formWarnings(formTab([{}, { endings: [1] }, { endings: [2] }, { repeatStart: true }, {}]))
    expect(ws.map((w) => w.id)).toEqual(['form:ending-no-repeat:m2', 'form:repeat-no-end:m4'])
  })

  it('accepts a 1st ending that runs two bars to its repeat sign', () => {
    expect(formWarnings(formTab([{ repeatStart: true }, { endings: [1] }, { endings: [1], repeatEnd: true }, { endings: [2] }]))).toEqual([])
  })
})

describe('playOrderText', () => {
  it('joins runs of measures', () => {
    expect(playOrderText(SAMPLE_TAB_ORDER)).toBe('1–3, 1–2, 4–6, 4–5, 7')
    const greasy = [...range(1, 8), ...range(1, 7), ...range(9, 17), ...range(9, 16), 18]
    expect(playOrderText(greasy)).toBe('1–8, 1–7, 9–17, 9–16, 18')
    expect(playOrderText([])).toBe('')
    expect(playOrderText([5])).toBe('5')
  })
})

describe('describeEvent', () => {
  const ctx = { setup: SAMPLE_TAB.setup, key: { tonic: 'G' as const, mode: 'major' as const } }
  const m2 = SAMPLE_TAB.measures[1]!

  it('says string, fret, degree and note, with the technique and where it comes from', () => {
    expect(describeEvent(m2.events[1]!, { ...ctx, previous: m2.events[0]! })).toBe('string 3, fret 2, 2, A, hammer-on from open')
    expect(describeEvent(m2.events[0]!, { ...ctx, labels: 'note' })).toBe('string 3, open, G, 1')
  })

  it('reads a brush and the position', () => {
    const at = { measure: 2, timeSignature: SAMPLE_TAB.timeSignature }
    expect(describeEvent(m2.events[4]!, { ...ctx, at })).toBe('Measure 2, beat 3: brush: string 1, open, 5, D; string 2, open, 3, B; string 3, open, 1, G')
    expect(describeEvent(m2.events[3]!, { ...ctx, at })).toBe('Measure 2, beat 2 and: string 5, open, 1, G')
  })

  it('speaks accidentals in words', () => {
    // Sawmill G dorian: string 3 fret 3 is B♭, the ♭3.
    const s = describeEvent({ tick: 0, duration: 24, notes: [{ string: 3, fret: 3 }] }, { setup: { tuning: 'sawmill', capo: 0 }, key: { tonic: 'G', mode: 'dorian' } })
    expect(s).toBe('string 3, fret 3, flat 3, B flat')
  })
})

function range(a: number, b: number): number[] {
  return Array.from({ length: b - a + 1 }, (_, i) => a + i)
}
