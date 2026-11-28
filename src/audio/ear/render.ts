// Off-main-thread loop rendering for the looper: one module worker running process.ts. A
// 10 s region at half speed is ~100 ms of CPU, far too long for the main thread.
import { renderLoop, type LoopSource, type ProcessParams } from './process.ts'

export interface LoopRenderRequest extends LoopSource {
  id: number
  params: ProcessParams
}

export type LoopRenderReply = { id: number; samples: Float32Array<ArrayBuffer> } | { id: number; error: string }

/** Renders loop regions asynchronously. */
export interface LoopRenderer {
  /**
   * Render `src` (see renderLoop). The samples may be transferred to a worker, so pass a
   * copy you don't need afterwards. Rejects if rendering fails or the worker dies.
   */
  render(src: LoopSource, params: ProcessParams): Promise<Float32Array<ArrayBuffer>>
}

/** Renders on the calling thread (Node tests, or no Worker). */
export const inlineRenderer: LoopRenderer = {
  render: async (src, params) => renderLoop(src, params),
}

interface Pending {
  resolve(samples: Float32Array<ArrayBuffer>): void
  reject(err: Error): void
}

/** A renderer backed by one lazily spawned worker. Once the worker dies every call rejects. */
export function createLoopWorker(): LoopRenderer {
  const pending = new Map<number, Pending>()
  let worker: Worker | null = null
  let dead: Error | null = null
  let nextId = 1

  function fail(err: Error): void {
    dead = err
    worker?.terminate()
    worker = null
    for (const p of pending.values()) p.reject(err)
    pending.clear()
  }

  function spawn(): Worker | null {
    if (worker || dead) return worker
    try {
      const w = new Worker(new URL('./render.worker.ts', import.meta.url), { type: 'module' })
      w.onmessage = (e: MessageEvent<LoopRenderReply>) => {
        const p = pending.get(e.data.id)
        if (!p) return
        pending.delete(e.data.id)
        if ('samples' in e.data) p.resolve(e.data.samples)
        else p.reject(new Error(e.data.error))
      }
      w.onerror = (e) => fail(new Error(`loop worker: ${e.message}`))
      w.onmessageerror = () => fail(new Error('loop worker: bad message'))
      worker = w
    } catch (e) {
      fail(e instanceof Error ? e : new Error(String(e)))
    }
    return worker
  }

  return {
    render(src, params) {
      const w = spawn()
      if (!w) return Promise.reject(dead ?? new Error('loop worker: unavailable'))
      const id = nextId++
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject })
        const { samples, sampleRate, pre, post } = src
        const msg: LoopRenderRequest = { id, samples, sampleRate, pre, post, params }
        w.postMessage(msg, [samples.buffer])
      })
    },
  }
}
