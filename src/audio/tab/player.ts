// The tab player: thin Web Audio wiring around the pure planner (plan.ts). A timer wakes every
// 25 ms and books what's due in the next ~150 ms on the AudioContext clock; it never decides
// when a note sounds. Notes are the engine's pre-rendered plucks, one voice slot per string.
import type { Midi } from '../../domain/types.ts'
import { barTicks } from '../../theory/tab.ts'
import type { TabTimeline, TickRange, TimelineNote } from '../../theory/timeline.ts'
import type { ClickLease } from '../metronome.ts'
import { TONE, type Variant } from '../tone.ts'
import { TAB_LIMITS, type TabClick, type TabPlayer, type TabPlayerState, type TabPlayhead } from '../types.ts'
import { frontierTime, planWindow, playheadAt, reloop, retempo, startPlan, type PlannedNote, type TabPlan } from './plan.ts'

/** What the tab player needs from the engine's pluck cache. */
export interface PluckCache {
  /** The cached buffer, or null. Never renders: the scheduler must not block. */
  get(midi: Midi, variant: Variant): AudioBuffer | null
  /** The nearest cached pitch (this variant, else 'bright', within ±6), for a stand-in at 2^(Δ/12). */
  nearest(midi: Midi, variant: Variant): { buffer: AudioBuffer; midi: Midi } | null
  /** Queue renders; deduplicated. Priority 0 now, 1 soon, 2 background (render.ts BACKGROUND). */
  warm(midis: Iterable<Midi>, variant: Variant, priority: number): void
  /** Resolves when all are cached or after `timeoutMs`. Renders inline only when there are no workers. */
  ready(midis: Iterable<Midi>, variant: Variant, timeoutMs: number): Promise<void>
}

export interface TabPlayerGraph {
  ctx: AudioContext
  /** The node feeding the master mix. */
  destination: AudioNode
}

export interface TabPlayerOptions {
  /** Called lazily, on first need. */
  graph: () => TabPlayerGraph
  cache: PluckCache
  /** The metronome's click, for the count-in and the tab's click. */
  lease: (onRevoked: () => void) => ClickLease
  /** Whether the page is hidden (a longer horizon rides out throttled timers). Default: document.hidden. */
  hidden?: () => boolean
}

/** How often the scheduler wakes, ms. */
const WAKE_MS = 25
/** How far ahead notes are booked, seconds: changes land within this. */
export const LOOKAHEAD = 0.15
/** The horizon while the page is hidden, where timers may be throttled to 1 Hz. */
export const HIDDEN_LOOKAHEAD = 1.5
/** The first note (or count-in click) after play(), seconds. */
export const LEAD = 0.05
/** How long play() waits for the first bars' pitches before starting anyway, ms. */
const READY_MS = 1000
/** Bars from the start whose pitches play() waits for. */
const FIRST_BARS = 2
/** Give the click back this long after the count-in, so the lease's fade can't clip its last beat. */
const LEASE_TAIL = 0.05
/** Render priorities (as the engine's). */
const NOW = 0
const SOON = 1
const LATER = 2

interface Voice {
  src: AudioBufferSourceNode
  amp: GainNode
  /** Booked start, context seconds. */
  start: number
  /** When it was released; Infinity while it rings. */
  releaseAt: number
  /** The pitch it sounds now (a slide changes it). */
  midi: Midi
  /** Its playbackRate now. */
  rate: number
  /** When its buffer runs out. */
  end: number
}

interface Bus {
  input: GainNode
  sources: Set<AudioBufferSourceNode>
}

function stopAt(src: AudioScheduledSourceNode, time: number): void {
  try {
    src.stop(time)
  } catch {
    // Already stopped.
  }
}

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x))

/** How a note is sounded, before slides (which may reuse the ringing voice). */
function articulation(n: TimelineNote, brush: boolean): { variant: Variant; gain: number } {
  const t = TONE.tab
  if (n.muted) return t.muted
  if (n.technique === 'hammer' && n.from !== undefined) return t.hammer
  if (n.technique === 'pull' && n.from !== undefined) return t.pull
  if (n.technique === 'slide' && n.from !== undefined) return t.scoop
  return { variant: 'bright', gain: brush ? t.brushGain : t.strikeGain }
}

/** The pitches these notes need, per variant, at a transpose. */
function wants(notes: Iterable<{ note: TimelineNote; brush: boolean }>, semitones: number): Map<Variant, Set<Midi>> {
  const out = new Map<Variant, Set<Midi>>()
  for (const { note, brush } of notes) {
    const { variant } = articulation(note, brush)
    let set = out.get(variant)
    if (!set) out.set(variant, (set = new Set()))
    set.add(note.midi + semitones)
  }
  return out
}

function* allNotes(tl: TabTimeline, from = -Infinity, to = Infinity) {
  for (const e of tl.events) {
    if (e.tick < from || e.tick >= to) continue
    for (const note of e.notes) yield { note, brush: e.brush }
  }
}

function sameClick(a: TabClick, b: TabClick): boolean {
  return a.on === b.on && a.subdivision === b.subdivision && a.accent === b.accent
}

export function createTabPlayer(opts: TabPlayerOptions): TabPlayer {
  const { cache } = opts
  const hidden = opts.hidden ?? (() => typeof document !== 'undefined' && document.hidden)
  const listeners = new Set<() => void>()
  const planOpts = { brushGap: TONE.tab.brushMs / 1000, brushShare: TONE.tab.brushMaxShare }

  let snapshot: TabPlayerState = {
    status: 'empty',
    phase: 'stopped',
    tempo: 90,
    transpose: 0,
    loop: null,
    click: { on: false, subdivision: 1, accent: true },
    countIn: 1,
  }
  let tl: TabTimeline | null = null
  let plan: TabPlan | null = null
  let ended = false
  let timer: ReturnType<typeof setInterval> | null = null
  let lease: ClickLease | null = null
  /** Bumped by every play()/stop(), so a stale wait for renders doesn't start a run. */
  let run = 0
  let disposed = false
  let level = 1
  let levelNode: GainNode | null = null
  let bus: Bus | null = null
  /** One voice slot per string (index 0 = string 1). */
  const slots: (Voice | null)[] = [null, null, null, null, null]

  function setState(patch: Partial<TabPlayerState>): void {
    snapshot = { ...snapshot, ...patch }
    for (const fn of listeners) {
      try {
        fn()
      } catch (e) {
        console.error(e)
      }
    }
  }

  function ctx(): AudioContext {
    return opts.graph().ctx
  }

  function ensureBus(): Bus {
    const g = opts.graph()
    if (!levelNode) {
      levelNode = g.ctx.createGain()
      levelNode.gain.value = level
      levelNode.connect(g.destination)
    }
    if (!bus) {
      const input = g.ctx.createGain()
      input.connect(levelNode)
      bus = { input, sources: new Set() }
    }
    return bus
  }

  /** Fade out everything booked or ringing, and start the next run on a fresh bus. */
  function silence(): void {
    for (let i = 0; i < slots.length; i++) slots[i] = null
    const b = bus
    if (!b) return
    bus = null
    if (b.sources.size === 0) {
      b.input.disconnect()
      return
    }
    const now = ctx().currentTime
    const fade = TONE.mix.stopFadeMs / 1000
    b.input.gain.cancelScheduledValues(now)
    b.input.gain.setValueAtTime(b.input.gain.value, now)
    b.input.gain.setTargetAtTime(0, now, fade / 8)
    for (const src of b.sources) stopAt(src, now + fade)
    // Graph cleanup only; the sound itself is already scheduled on the audio clock.
    setTimeout(() => b.input.disconnect(), fade * 1000 + 250)
  }

  function release(v: Voice, at: number, ms: number): void {
    if (at >= v.releaseAt) return
    const tau = ms / 1000 / 5
    v.amp.gain.cancelScheduledValues(at)
    v.amp.gain.setTargetAtTime(0, at, tau)
    stopAt(v.src, at + tau * 10)
    v.releaseAt = at
  }

  function releaseLease(): void {
    const l = lease
    lease = null
    l?.release()
  }

  function takeLease(): void {
    if (lease?.held) return
    const l = opts.lease(() => {
      if (lease !== l) return
      lease = null
      // The dock took the click back: the tab plays on without it.
      if (plan) plan = { ...plan, click: { ...plan.click, on: false } }
      if (snapshot.click.on) setState({ click: { ...snapshot.click, on: false } })
    })
    lease = l
  }

  /** A cached buffer for this pitch, or the nearest one at the rate that makes up the difference. */
  function bufferFor(midi: Midi, variant: Variant): { buffer: AudioBuffer; rate: number } | null {
    const exact = cache.get(midi, variant)
    if (exact) return { buffer: exact, rate: 1 }
    cache.warm([midi], variant, NOW)
    const near = cache.nearest(midi, variant)
    return near ? { buffer: near.buffer, rate: 2 ** ((midi - near.midi) / 12) } : null
  }

  /** A new voice on `string`, damping the one before it there (cut short for hammers and pulls). */
  function voice(string: number, t: number, midi: Midi, variant: Variant, gain: number, cutMs: number): Voice | null {
    const got = bufferFor(midi, variant)
    if (!got) return null
    const b = ensureBus()
    const c = ctx()
    const src = c.createBufferSource()
    src.buffer = got.buffer
    src.playbackRate.value = got.rate
    const amp = c.createGain()
    amp.gain.value = gain
    src.connect(amp).connect(b.input)
    const prev = slots[string - 1]
    if (prev && prev.start < t) release(prev, t, cutMs)
    const v: Voice = { src, amp, start: t, releaseAt: Infinity, midi, rate: got.rate, end: t + got.buffer.duration / got.rate }
    src.start(t)
    slots[string - 1] = v
    b.sources.add(src)
    src.onended = () => {
      b.sources.delete(src)
      amp.disconnect()
      if (slots[string - 1] === v) slots[string - 1] = null
    }
    return v
  }

  /** Slide the voice ringing on this string to `midi`, arriving at `t`. False if there's none to slide. */
  function glide(string: number, from: Midi, midi: Midi, t: number): boolean {
    const v = slots[string - 1]
    if (!v || v.releaseAt !== Infinity || v.midi !== from || v.start >= t || v.end <= t) return false
    const d = midi - from
    if (Math.abs(d) > TONE.tab.maxGlideSemitones) return false
    const g = Math.min(TONE.tab.slideMs / 1000, (t - v.start) / 2)
    const rate = v.rate * 2 ** (d / 12)
    v.src.playbackRate.setValueAtTime(v.rate, t - g)
    v.src.playbackRate.exponentialRampToValueAtTime(rate, t)
    v.end = t + ((v.end - t) * v.rate) / rate
    v.rate = rate
    v.midi = midi
    return true
  }

  function book(p: PlannedNote): void {
    const e = tl!.events[p.event]!
    const n = e.notes[p.note]!
    const s = snapshot.transpose
    const midi = n.midi + s
    const t = p.time
    const tab = TONE.tab
    if (n.technique === 'slide' && !n.muted && n.from !== undefined) {
      const from = n.from + s
      if (glide(n.string, from, midi, t)) return
      // Nothing to glide (a loop wrapped into it, a transpose, a long rest): scoop in, or
      // re-articulate a slide too wide to glide.
      const v = voice(n.string, t, midi, tab.scoop.variant, tab.scoop.gain, tab.cutMs)
      if (v && Math.abs(midi - from) <= tab.maxGlideSemitones && midi !== from) {
        const g = tab.slideMs / 1000
        v.src.playbackRate.setValueAtTime(v.rate * 2 ** ((from - midi) / 12), t)
        v.src.playbackRate.exponentialRampToValueAtTime(v.rate, t + g)
      }
      return
    }
    const { variant, gain } = articulation(n, e.brush)
    const left = n.technique !== undefined && n.from !== undefined
    const v = voice(n.string, t, midi, variant, gain, left ? tab.cutMs : TONE.damp.releaseMs)
    if (v && n.muted) release(v, t + tab.muted.releaseMs / 1000, tab.muted.releaseMs)
  }

  function finish(): void {
    if (timer !== null) clearInterval(timer)
    timer = null
    plan = null
    ended = false
    releaseLease()
    setState({ phase: 'stopped', ended: true })
  }

  function wake(): void {
    if (!plan || !tl) return
    const c = ctx()
    const now = c.currentTime
    if (!ended) {
      const r = planWindow(tl, plan, now, now + (hidden() ? HIDDEN_LOOKAHEAD : LOOKAHEAD), planOpts)
      plan = r.plan
      ended = r.ended
      for (const n of r.notes) book(n)
      for (const k of r.clicks) if (lease?.held) lease.book(k)
    }
    const heard = now - (c.outputLatency || c.baseLatency || 0)
    const entered = plan.entered
    if (snapshot.phase === 'count-in' && entered !== null && heard >= entered) setState({ phase: 'playing' })
    if (lease && !snapshot.click.on && entered !== null && now > entered + LEASE_TAIL) releaseLease()
    if (ended && playheadAt(plan, heard).tick >= tl.range.end) finish()
  }

  /** Start booking from `from` now that its pitches are in (or the wait gave up). */
  function begin(from: number, bars: number): void {
    if (!tl) return
    const c = ctx()
    if (c.state !== 'running') void c.resume().catch(() => {})
    plan = startPlan(tl, c.currentTime + LEAD, from, snapshot.tempo, snapshot.loop, snapshot.click, bars)
    ended = false
    if (snapshot.click.on || plan.preroll.length > 0) takeLease()
    setState({ phase: plan.preroll.length > 0 ? 'count-in' : 'playing' })
    wake()
    timer = setInterval(wake, WAKE_MS)
  }

  /** Stop booking and silence the run (the timeline, tempo and loop stay). */
  function halt(): void {
    run++
    if (timer !== null) clearInterval(timer)
    timer = null
    plan = null
    ended = false
    silence()
    releaseLease()
  }

  function prewarm(semitones: number, priority: number): void {
    if (!tl) return
    for (const [variant, midis] of wants(allNotes(tl), semitones)) cache.warm(midis, variant, priority)
  }

  return {
    load(timeline) {
      if (disposed) return
      halt()
      tl = timeline
      setState({
        status: 'ready',
        phase: 'stopped',
        loop: null,
        tempo: clamp(timeline.tempo, TAB_LIMITS.bpm.min, TAB_LIMITS.bpm.max),
      })
      prewarm(snapshot.transpose, SOON)
      for (const d of [-1, 1, -2, 2]) prewarm(snapshot.transpose + d, LATER)
    },

    play(fromTick) {
      if (disposed || !tl) return
      const seeking = snapshot.phase === 'playing' || snapshot.phase === 'count-in'
      const loop = snapshot.loop
      let from = fromTick ?? loop?.start ?? 0
      from = clamp(Number.isFinite(from) ? from : 0, tl.range.start, Math.max(tl.range.start, tl.range.end - 1))
      if (loop && (from < loop.start || from >= loop.end)) from = loop.start
      halt()
      if (snapshot.ended) setState({ ended: false })
      // Resume inside the gesture, even if sound starts later (after renders land).
      const c = ctx()
      if (c.state !== 'running') void c.resume().catch(() => {})
      const token = run
      const bars = seeking ? 0 : snapshot.countIn
      // Wait for the first bars' pitches (and the loop's top) rather than start ragged.
      const span = FIRST_BARS * barTicks(tl.timeSignature)
      const first = [...allNotes(tl, from, from + span), ...(loop ? allNotes(tl, loop.start, Math.min(loop.end, loop.start + span)) : [])]
      const need = wants(first, snapshot.transpose)
      const missing = [...need].filter(([variant, midis]) => [...midis].some((m) => !cache.get(m, variant)))
      if (missing.length === 0) return begin(from, bars)
      setState({ phase: 'waiting' })
      void Promise.all(missing.map(([variant, midis]) => cache.ready(midis, variant, READY_MS))).then(() => {
        if (run === token && !disposed) begin(from, bars)
      })
    },

    stop() {
      if (disposed) return
      halt()
      if (snapshot.phase !== 'stopped' || snapshot.ended) setState({ phase: 'stopped', ended: false })
    },

    setTempo(bpm) {
      if (disposed || !Number.isFinite(bpm)) return
      const tempo = clamp(bpm, TAB_LIMITS.bpm.min, TAB_LIMITS.bpm.max)
      if (tempo === snapshot.tempo) return
      if (plan) plan = retempo(plan, tempo)
      setState({ tempo })
    },

    setTranspose(semitones) {
      if (disposed || !Number.isFinite(semitones)) return
      const transpose = clamp(Math.round(semitones), TAB_LIMITS.semitones.min, TAB_LIMITS.semitones.max)
      if (transpose === snapshot.transpose) return
      if (plan) {
        // The old key stops where the new one starts, the drone included.
        const at = Math.max(frontierTime(plan), ctx().currentTime)
        for (const v of slots) if (v && v.start < at) release(v, at, TONE.damp.releaseMs)
      }
      setState({ transpose })
      prewarm(transpose, NOW)
      for (const d of [-1, 1, -2, 2]) prewarm(transpose + d, LATER)
    },

    setLoop(range) {
      if (disposed) return
      let loop: TickRange | null = null
      if (range && tl && Number.isFinite(range.start) && Number.isFinite(range.end)) {
        const { start: lo, end: hi } = tl.range
        const beat = Math.min(tl.beatTicks, hi - lo)
        let start = clamp(range.start, lo, hi)
        let end = clamp(range.end, lo, hi)
        if (end - start < beat) end = Math.min(hi, start + beat)
        if (end - start < beat) start = Math.max(lo, end - beat)
        if (end > start) loop = { start, end }
      }
      const old = snapshot.loop
      if (old === loop || (old && loop && old.start === loop.start && old.end === loop.end)) return
      if (plan && tl) plan = reloop(tl, plan, loop)
      setState({ loop })
    },

    setCountIn(bars) {
      if (disposed || !Number.isFinite(bars)) return
      const countIn = clamp(Math.round(bars), TAB_LIMITS.countIn.min, TAB_LIMITS.countIn.max)
      if (countIn !== snapshot.countIn) setState({ countIn })
    },

    setClick(c) {
      if (disposed) return
      const click: TabClick = { on: !!c.on, subdivision: c.subdivision === 2 ? 2 : 1, accent: !!c.accent }
      if (sameClick(click, snapshot.click)) return
      if (plan) {
        plan = { ...plan, click }
        if (click.on) takeLease()
        else if (plan.entered !== null && ctx().currentTime > plan.entered + LEASE_TAIL) releaseLease()
      }
      setState({ click })
    },

    position(): TabPlayhead | null {
      if (!plan || !tl || snapshot.phase === 'waiting' || snapshot.phase === 'stopped') return null
      const c = ctx()
      const p = playheadAt(plan, c.currentTime - (c.outputLatency || c.baseLatency || 0))
      return { tick: clamp(p.tick, tl.range.start, tl.range.end), countIn: p.countIn }
    },

    state: () => snapshot,

    subscribe(fn) {
      listeners.add(fn)
      return () => {
        listeners.delete(fn)
      }
    },

    setLevel(l) {
      if (!Number.isFinite(l)) return
      level = clamp(l, 0, 1)
      if (levelNode) levelNode.gain.setTargetAtTime(level, ctx().currentTime, 0.02)
    },

    dispose() {
      if (disposed) return
      halt()
      disposed = true
      tl = null
      levelNode?.disconnect()
      levelNode = null
      setState({ status: 'empty', phase: 'stopped', loop: null })
      listeners.clear()
    },
  }
}
