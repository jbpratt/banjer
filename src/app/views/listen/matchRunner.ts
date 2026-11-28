// Runs the matcher in a worker, or chunked on the main thread if workers fail, so the page
// stays responsive either way. One run at a time; a new run or cancel() drops the old one.
import { analysisSteps } from '../../../audio/ear/analysis.ts'
import type { RecordingAnalysis } from '../../../audio/ear/analysis.ts'

export interface MatchRequest {
  id: number
  samples: Float32Array<ArrayBuffer>
  sampleRate: number
}

export type MatchReply =
  | { type: 'progress'; id: number; progress: number }
  | { type: 'done'; id: number; analysis: RecordingAnalysis }
  | { type: 'error'; id: number; error: string }

export interface MatchRunner {
  /** Analyse a copy of `samples`. Rejects with 'cancelled' when superseded or cancelled. */
  run(samples: Float32Array, sampleRate: number, onProgress: (p: number) => void): Promise<RecordingAnalysis>
  cancel(): void
  dispose(): void
}

export function createMatchRunner(): MatchRunner {
  let worker: Worker | null = null
  let broken = false
  let nextId = 1
  let pending: { id: number; reject: (e: Error) => void; stop?: () => void } | null = null

  function getWorker(): Worker | null {
    if (worker || broken || typeof Worker !== 'function') return worker
    try {
      worker = new Worker(new URL('./match.worker.ts', import.meta.url), { type: 'module' })
    } catch {
      broken = true
    }
    return worker
  }

  function cancel(): void {
    const p = pending
    pending = null
    if (!p) return
    p.stop?.()
    p.reject(new Error('cancelled'))
  }

  function inline(samples: Float32Array, sampleRate: number, id: number, onProgress: (p: number) => void): Promise<RecordingAnalysis> {
    return new Promise((resolve, reject) => {
      const steps = analysisSteps(samples, sampleRate, {}, 8)
      let timer = 0
      pending = { id, reject, stop: () => clearTimeout(timer) }
      const tick = () => {
        if (pending?.id !== id) return
        try {
          const r = steps.next()
          if (r.done) {
            pending = null
            resolve(r.value)
          } else {
            onProgress(r.value)
            timer = window.setTimeout(tick, 0)
          }
        } catch (e) {
          pending = null
          reject(e instanceof Error ? e : new Error(String(e)))
        }
      }
      timer = window.setTimeout(tick, 0)
    })
  }

  return {
    run(samples, sampleRate, onProgress) {
      cancel()
      const id = nextId++
      const w = getWorker()
      if (!w) return inline(samples, sampleRate, id, onProgress)
      return new Promise((resolve, reject) => {
        const copy = samples.slice()
        pending = { id, reject }
        w.onmessage = (e: MessageEvent<MatchReply>) => {
          const m = e.data
          if (m.id !== pending?.id) return
          if (m.type === 'progress') onProgress(m.progress)
          else {
            pending = null
            if (m.type === 'done') resolve(m.analysis)
            else reject(new Error(m.error))
          }
        }
        w.onerror = (e) => {
          // The worker can't run here: do it inline from now on.
          e.preventDefault()
          broken = true
          worker?.terminate()
          worker = null
          if (pending?.id === id) {
            pending = null
            inline(samples, sampleRate, id, onProgress).then(resolve, reject)
          }
        }
        w.postMessage({ id, samples: copy, sampleRate } satisfies MatchRequest, [copy.buffer])
      })
    },
    cancel,
    dispose() {
      cancel()
      worker?.terminate()
      worker = null
    },
  }
}
