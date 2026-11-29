// Wiring tests: the player against a fake Web Audio graph, a fake pluck cache and a fake click
// lease. Time is driven by hand (audio clock and timers together).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Midi, Tab, TabEvent, TabNote } from '../../domain/types.ts'
import { SAMPLE_TAB } from '../../theory/sampleTab.ts'
import { buildTimeline, secondsPerTick, type TabTimeline } from '../../theory/timeline.ts'
import { advance, FakeContext, FakeNode, type FakeBuffer, type FakeSource } from '../fakeAudio.ts'
import type { ClickLease, PlannedTick } from '../metronome.ts'
import { TONE, type Variant } from '../tone.ts'
import type { TabPlayerState } from '../types.ts'
import { createTabPlayer, LEAD, LOOKAHEAD, type PluckCache } from './player.ts'

const BAR = 192
const n = (string: TabNote['string'], fret: number, more: Partial<TabNote> = {}): TabNote => ({ string, fret, ...more })
const ev = (tick: number, duration: number, notes: TabNote[], brush = false): TabEvent => ({ tick, duration, notes, ...(brush ? { brush } : {}) })
const tabOf = (events: TabEvent[][], more: Partial<Tab> = {}): TabTimeline =>
  buildTimeline({
    title: 't',
    setup: { tuning: 'open-g', capo: 0 },
    timeSignature: { beats: 4, unit: 4 },
    measures: events.map((e, i) => ({ number: i + 1, length: BAR, events: e })),
    warnings: [],
    tempo: 120,
    ...more,
  })
/** Quarter notes on string 3, `bars` bars. */
const quarters = (bars: number) => tabOf(Array.from({ length: bars }, () => [0, 48, 96, 144].map((t) => ev(t, 48, [n(3, 0)]))))
const SPT = secondsPerTick(120)

/** A pluck cache whose buffers say what they are. `have` null = everything is cached. */
function fakeCache(have: Set<string> | null = null) {
  const warmed: { midi: Midi; variant: Variant; priority: number }[] = []
  const pending: { resolve: () => void }[] = []
  const buffer = (key: string): FakeBuffer => ({ length: 96000, duration: 2, sampleRate: 48000, key, copyToChannel() {} })
  const cached = (m: Midi, v: Variant) => !have || have.has(`${v}:${m}`)
  const cache: PluckCache = {
    get: (m, v) => (cached(m, v) ? (buffer(`${v}:${m}`) as unknown as AudioBuffer) : null),
    nearest(m, v) {
      for (let d = 0; d <= 6; d++)
        for (const x of [m - d, m + d]) for (const w of [v, 'bright' as const]) if (cached(x, w)) return { buffer: buffer(`${w}:${x}`) as unknown as AudioBuffer, midi: x }
      return null
    },
    warm(midis, variant, priority) {
      for (const midi of midis) warmed.push({ midi, variant, priority })
    },
    ready(midis, variant) {
      return new Promise((resolve) =>
        pending.push({
          resolve: () => {
            for (const m of midis) have?.add(`${variant}:${m}`)
            resolve()
          },
        }),
      )
    },
  }
  const finish = async () => {
    for (const p of pending.splice(0)) p.resolve()
    await vi.advanceTimersByTimeAsync(0)
  }
  return { cache, warmed, finish }
}

function fakeLease() {
  const booked: PlannedTick[] = []
  let leases = 0
  let current: (ClickLease & { held: boolean }) | null = null
  let revoke: () => void = () => {}
  const lease = (onRevoked: () => void): ClickLease => {
    leases++
    const l = {
      held: true,
      book: (c: PlannedTick) => void (l.held && booked.push(c)),
      release: () => void (l.held = false),
    }
    current = l
    revoke = () => {
      l.held = false
      onRevoked()
    }
    return l
  }
  return { lease, booked, count: () => leases, held: () => !!current?.held, revoke: () => revoke() }
}

let ctx: FakeContext
let dest: FakeNode
let hidden = false

function setup(have: Set<string> | null = null) {
  const c = fakeCache(have)
  const l = fakeLease()
  const player = createTabPlayer({
    graph: () => ({ ctx: ctx as unknown as AudioContext, destination: dest as unknown as AudioNode }),
    cache: c.cache,
    lease: l.lease,
    hidden: () => hidden,
  })
  return { player, ...c, ...l }
}

const notes = () => ctx.started
const key = (s: FakeSource) => s.buffer?.key
/** Source started at (about) a time. */
const at = (t: number) => notes().find((s) => Math.abs(s.startAt - t) < 1e-9)!

beforeEach(() => {
  vi.useFakeTimers()
  ctx = new FakeContext()
  dest = new FakeNode()
  hidden = false
})

afterEach(() => {
  vi.useRealTimers()
})

describe('tab player', () => {
  it('books the first window at now + LEAD, on the planner’s times', async () => {
    const { player } = setup()
    player.load(quarters(4))
    player.setCountIn(0)
    ctx.currentTime = 1
    player.play()
    expect(player.state().phase).toBe('playing')
    expect(notes().map((s) => s.startAt)).toEqual([1 + LEAD])
    await advance(ctx, 1000)
    expect(notes().map((s) => s.startAt)).toEqual([0, 1, 2].map((k) => expect.closeTo(1 + LEAD + k * 48 * SPT, 12)))
    expect(notes().every((s) => key(s) === 'bright:55' && s.amp.gain.value === TONE.tab.strikeGain)).toBe(true)
  })

  it('waits for cold pitches, then starts in time; a miss mid-tune plays a stand-in and asks for it', async () => {
    const have = new Set<string>()
    const tl = tabOf([[ev(0, 96, [n(3, 0)]), ev(96, 96, [n(3, 0)])], [], [ev(0, 96, [n(3, 1)])]]) // 55, 55, 56
    const { player, finish, warmed } = setup(have)
    const seen: TabPlayerState['phase'][] = []
    player.subscribe(() => seen.push(player.state().phase))
    player.load(tl)
    player.setCountIn(0)
    player.play()
    expect(player.state().phase).toBe('waiting')
    expect(player.position()).toBeNull()
    await advance(ctx, 100)
    expect(notes()).toHaveLength(0)
    await finish()
    expect(player.state().phase).toBe('playing')
    const t0 = notes()[0]!.startAt
    expect(t0).toBeCloseTo(ctx.currentTime + LEAD, 9)
    await advance(ctx, 2 * BAR * SPT * 1000 + 200)
    // m. 3's 56 isn't cached (the wait covered two bars): 55 stands in, a semitone up.
    const late = notes().at(-1)!
    expect(late.startAt).toBeCloseTo(t0 + 2 * BAR * SPT, 9)
    expect(key(late)).toBe('bright:55')
    expect(late.playbackRate.value).toBeCloseTo(2 ** (1 / 12), 12)
    expect(warmed).toContainEqual({ midi: 56, variant: 'bright', priority: 0 })
    expect(seen).toEqual(['stopped', 'stopped', 'waiting', 'playing']) // load, setCountIn, play
  })

  it('damps per string: the drone and a same-pitch note on string 1 ring together', async () => {
    const tl = tabOf([[ev(0, 96, [n(5, 0), n(1, 5)]), ev(48, 48, [n(3, 0)]), ev(96, 48, [n(3, 2)]), ev(144, 48, [n(1, 0)])]])
    const { player } = setup()
    player.load(tl)
    player.setCountIn(0)
    player.play()
    await advance(ctx, 2000)
    const t0 = LEAD
    const [drone, high] = [notes().find((s) => s.startAt === t0 && key(s) === 'bright:67')!, notes().filter((s) => s.startAt === t0)]
    expect(high).toHaveLength(2) // string 5 open and string 1 fret 5: both G4
    const s3a = at(t0 + 48 * SPT)
    const s3b = at(t0 + 96 * SPT)
    // String 3's second note releases its first, at its own start.
    expect(s3a.amp.gain.events.at(-1)).toMatchObject({ type: 'target', value: 0, time: expect.closeTo(t0 + 96 * SPT, 12) })
    expect(s3b.stopAt).toBe(Infinity)
    // String 1's open note releases its fret-5 note; the drone is never touched.
    const s1 = high.find((s) => s !== drone)!
    expect(s1.amp.gain.events.at(-1)).toMatchObject({ type: 'target', time: expect.closeTo(t0 + 144 * SPT, 12) })
    expect(drone.amp.gain.events).toEqual([])
    expect(drone.stopAt).toBe(Infinity)
  })

  it('articulates hammers (legato) and pulls (round), cutting the note before', async () => {
    const tl = tabOf([[ev(0, 48, [n(3, 0)]), ev(48, 48, [n(3, 2, { technique: 'hammer' })]), ev(96, 48, [n(3, 0, { technique: 'pull' })]), ev(144, 48, [n(1, 0, { muted: true })])]])
    const { player } = setup()
    player.load(tl)
    player.setCountIn(0)
    player.play()
    await advance(ctx, 2000)
    const [strike, hammer, pull, dead] = notes()
    expect([key(strike!), key(hammer!), key(pull!), key(dead!)]).toEqual(['bright:55', 'legato:57', 'round:55', 'round:62'])
    expect([hammer!.amp.gain.value, pull!.amp.gain.value]).toEqual([TONE.tab.hammer.gain, TONE.tab.pull.gain])
    const tau = TONE.tab.cutMs / 1000 / 5
    expect(strike!.stopAt).toBeCloseTo(hammer!.startAt + tau * 10, 12)
    expect(hammer!.stopAt).toBeCloseTo(pull!.startAt + tau * 10, 12)
    // A dead note is a short thump.
    expect(dead!.amp.gain.events[0]).toMatchObject({ type: 'target', value: 0, time: expect.closeTo(dead!.startAt + TONE.tab.muted.releaseMs / 1000, 12) })
    expect(dead!.stopAt - dead!.startAt).toBeLessThan(0.1)
  })

  it('slides the ringing voice; falls back to a scoop, or re-articulates a wide slide', async () => {
    const tl = tabOf([
      [ev(0, 48, [n(1, 2)]), ev(48, 48, [n(1, 4, { technique: 'slide' })]), ev(96, 48, [n(2, 0)]), ev(144, 48, [n(2, 0, { muted: true })])],
      [ev(0, 48, [n(2, 3, { technique: 'slide' })]), ev(48, 48, [n(3, 0)]), ev(96, 48, [n(3, 9, { technique: 'slide' })])],
    ])
    const { player } = setup()
    player.load(tl)
    player.setCountIn(0)
    player.play()
    await advance(ctx, 3000)
    const t = (tick: number) => LEAD + tick * SPT
    const first = at(t(0))
    expect(notes().filter((s) => Math.abs(s.startAt - t(48)) < 1e-9)).toHaveLength(0) // no new attack
    const g = Math.min(TONE.tab.slideMs / 1000, (48 * SPT) / 2)
    expect(first.playbackRate.events).toEqual([
      { type: 'set', value: 1, time: expect.closeTo(t(48) - g, 12) },
      { type: 'exp', value: expect.closeTo(2 ** (2 / 12), 12), time: expect.closeTo(t(48), 12) },
    ])
    // String 2's muted note leaves nothing ringing: the slide to fret 3 scoops in from fret 0.
    const scoop = at(t(BAR))
    expect(key(scoop)).toBe('legato:62')
    expect(scoop.playbackRate.events[0]).toMatchObject({ type: 'set', value: expect.closeTo(2 ** (-3 / 12), 12) })
    expect(scoop.playbackRate.events[1]).toMatchObject({ type: 'exp', value: 1 })
    // 0 → 9 is too wide to glide: a fresh soft voice, no scoop.
    const wide = at(t(BAR + 96))
    expect(key(wide)).toBe('legato:64')
    expect(wide.playbackRate.events).toEqual([])
  })

  it('transposes from the frontier: booked notes keep their pitch, ringing strings are damped', async () => {
    const { player, warmed } = setup()
    player.load(tabOf([[ev(0, 192, [n(5, 0)]), ev(48, 48, [n(3, 0)]), ev(96, 48, [n(3, 0)]), ev(144, 48, [n(3, 0)])], [ev(0, 192, [n(3, 0)])]]))
    player.setCountIn(0)
    player.play()
    await advance(ctx, 400)
    const booked = notes().map((s) => [s.startAt, key(s)])
    warmed.length = 0
    player.setTranspose(2)
    expect(notes().map((s) => [s.startAt, key(s)])).toEqual(booked)
    // The drone (booked at the start) is released where the change lands.
    const drone = notes()[0]!
    expect(drone.amp.gain.events.at(-1)).toMatchObject({ type: 'target', value: 0 })
    const landed = drone.amp.gain.events.at(-1)!.time
    expect(landed).toBeGreaterThan(ctx.currentTime)
    expect(landed).toBeLessThanOrEqual(ctx.currentTime + LOOKAHEAD + 1e-9)
    expect(warmed.filter((w) => w.priority === 0).map((w) => w.midi).sort()).toEqual([57, 69])
    await advance(ctx, 2000)
    const later = notes().filter((s) => s.startAt > landed)
    expect(later.length).toBeGreaterThan(0)
    expect(later.every((s) => key(s) === 'bright:57')).toBe(true)
  })

  it('changes tempo without moving a booked note', async () => {
    const { player } = setup()
    player.load(quarters(8))
    player.setCountIn(0)
    player.play()
    await advance(ctx, 600)
    const booked = notes().map((s) => s.startAt)
    player.setTempo(60)
    expect(player.state().tempo).toBe(60)
    expect(notes().map((s) => s.startAt)).toEqual(booked)
    await advance(ctx, 3000)
    expect(notes().slice(0, booked.length).map((s) => s.startAt)).toEqual(booked)
    const gaps = notes().slice(booked.length + 1).map((s, i) => s.startAt - notes()[booked.length + i]!.startAt)
    expect(gaps.every((g) => Math.abs(g - 48 * secondsPerTick(60)) < 1e-9)).toBe(true)
  })

  it('stops with a fade, silences what is booked, gives back the click, and books nothing more', async () => {
    const { player, held } = setup()
    player.load(quarters(8))
    player.setClick({ on: true, subdivision: 1, accent: true })
    player.play()
    await advance(ctx, 2500)
    expect(held()).toBe(true)
    const now = ctx.currentTime
    player.stop()
    const fade = TONE.mix.stopFadeMs / 1000
    expect(notes().every((s) => s.stopAt <= now + fade + 1e-9)).toBe(true)
    expect(notes().some((s) => s.startAt > now)).toBe(true) // booked, unstarted: never sound
    expect(held()).toBe(false)
    expect(player.position()).toBeNull()
    expect(player.state().phase).toBe('stopped')
    expect(player.state().ended).toBeFalsy()
    const count = notes().length
    await advance(ctx, 1000)
    expect(notes()).toHaveLength(count)
  })

  it('reports the heard position, holding through a counted-in bar', async () => {
    const { player, booked } = setup()
    player.load(quarters(4))
    expect(player.position()).toBeNull()
    player.play()
    expect(player.state().phase).toBe('count-in')
    const lat = ctx.outputLatency
    const beat = 48 * SPT
    const counts: number[] = []
    for (let k = 0; k < 4; k++) {
      ctx.currentTime = LEAD + lat + k * beat + 0.001
      counts.push(player.position()!.countIn)
      expect(player.position()!.tick).toBe(0)
    }
    expect(counts).toEqual([4, 3, 2, 1])
    ctx.currentTime = 0
    await advance(ctx, 4 * beat * 1000 + 200)
    expect(booked.map((c) => c.time)).toEqual([0, 1, 2, 3].map((k) => expect.closeTo(LEAD + k * beat, 12)))
    expect(player.state().phase).toBe('playing')
    const p = player.position()!
    expect(p.countIn).toBe(0)
    expect(p.tick).toBeCloseTo((ctx.currentTime - lat - LEAD - 4 * beat) / SPT, 6)
    // The click was off: the count-in's lease is given back once it has sounded.
    expect(booked).toHaveLength(4)
  })

  it('keeps one state object until something changes, and notifies only on changes', async () => {
    const { player, finish } = setup(new Set())
    const phases: string[] = []
    player.subscribe(() => phases.push(player.state().phase))
    player.load(quarters(1))
    const s = player.state()
    expect(player.state()).toBe(s)
    player.setTempo(120) // unchanged
    expect(player.state()).toBe(s)
    player.play()
    await finish()
    await advance(ctx, 4500)
    expect(phases).toEqual(['stopped', 'waiting', 'count-in', 'playing', 'stopped'])
    // The tune rang out on its own: no fade.
    expect(notes().at(-1)!.stopAt).toBe(Infinity)
    // It says it reached the end, until the next play() or stop().
    expect(player.state().ended).toBe(true)
    player.play()
    expect(player.state().ended).toBe(false)
    player.stop()
    expect(player.state()).toMatchObject({ phase: 'stopped', ended: false })
  })

  it('books further ahead while hidden', async () => {
    const { player } = setup()
    player.load(quarters(8))
    player.setCountIn(0)
    hidden = true
    player.play()
    expect(notes().length).toBeGreaterThanOrEqual(Math.floor(1.5 / (48 * SPT)))
    player.stop()
    hidden = false
    ctx.started.length = 0
    player.play()
    expect(notes()).toHaveLength(1)
  })

  it('loops on the audio clock and wraps exactly', async () => {
    const { player } = setup()
    const tl = quarters(4)
    player.load(tl)
    player.setCountIn(0)
    player.setLoop({ start: BAR, end: 2 * BAR })
    expect(player.state().loop).toEqual({ start: BAR, end: 2 * BAR })
    player.play()
    await advance(ctx, 4500)
    const times = notes().map((s) => s.startAt)
    expect(times.slice(0, 9)).toEqual(Array.from({ length: 9 }, (_, k) => expect.closeTo(LEAD + k * 48 * SPT, 12)))
    // Too short a loop is widened to a beat.
    player.setLoop({ start: 0, end: 10 })
    expect(player.state().loop).toEqual({ start: 0, end: 48 })
  })

  it('takes the click for the tab while on, and lets the dock take it back', async () => {
    const { player, held, revoke, booked, count } = setup()
    player.load(quarters(8))
    player.setCountIn(0)
    player.play()
    expect(count()).toBe(0)
    player.setClick({ on: true, subdivision: 2, accent: true })
    expect(held()).toBe(true)
    await advance(ctx, 1000)
    expect(booked.some((c) => c.kind === 'sub')).toBe(true)
    revoke() // the dock's start() or stop()
    expect(player.state().click.on).toBe(false)
    expect(player.state().phase).toBe('playing')
    const n = booked.length
    await advance(ctx, 1000)
    expect(booked).toHaveLength(n)
  })

  it('seeks while playing without a count-in', async () => {
    const { player } = setup()
    player.load(quarters(8))
    player.play()
    await advance(ctx, 3000)
    const now = ctx.currentTime
    player.play(4 * BAR)
    expect(player.state().phase).toBe('playing')
    const fresh = notes().filter((s) => s.startAt > now)
    expect(fresh[fresh.length - 1]!.startAt).toBeCloseTo(now + LEAD, 9)
  })

  it('load() stops, clears the loop and adopts the tempo; dispose() disconnects and ignores later calls', async () => {
    const { player } = setup()
    player.load(quarters(4))
    player.setLoop({ start: 0, end: BAR })
    player.setTempo(80)
    player.setTranspose(3)
    player.play()
    await advance(ctx, 500)
    player.load({ ...quarters(2), tempo: 100 })
    expect(player.state()).toMatchObject({ phase: 'stopped', loop: null, tempo: 100, transpose: 3 })
    player.play()
    await advance(ctx, 100)
    player.dispose()
    expect(player.state()).toMatchObject({ status: 'empty', phase: 'stopped' })
    const count = notes().length
    player.play()
    player.load(quarters(1))
    await advance(ctx, 500)
    expect(notes()).toHaveLength(count)
    expect(player.state().status).toBe('empty')
  })

  it('plays SAMPLE_TAB in its printed order, transposed as a capo', async () => {
    const { player } = setup()
    const tl = buildTimeline(SAMPLE_TAB)
    player.load(tl)
    player.setCountIn(0)
    player.setTempo(300)
    player.setTranspose(2)
    player.play()
    const spt = secondsPerTick(300)
    await advance(ctx, (tl.range.end * spt + 1) * 1000)
    expect(player.state().phase).toBe('stopped')
    // Every attack (slides glide, so they don't attack) on its tick, brushes staggered, two
    // semitones up.
    const gap = (d: number, k: number) => Math.min(TONE.tab.brushMs / 1000, (TONE.tab.brushMaxShare * d * spt) / (k - 1))
    const expected = tl.events.flatMap((e) =>
      e.notes
        .filter((x) => x.technique !== 'slide')
        .map((x) => [x.midi + 2, e.tick * spt + (e.brush ? (x.brushOrder ?? 0) * gap(e.duration, e.notes.length) : 0)]),
    )
    const heard = notes().map((s) => [Number(key(s)!.split(':')[1]), s.startAt - LEAD])
    const byTime = (a: number[], b: number[]) => a[1]! - b[1]! || a[0]! - b[0]!
    expect(heard.sort(byTime)).toEqual(expected.sort(byTime).map(([m, t]) => [m, expect.closeTo(t!, 9)]))
  })
})

