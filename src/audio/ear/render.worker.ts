// Renders looper regions off the main thread. process.ts is pure, so this is just a message loop.
import { renderLoop } from './process.ts'
import type { LoopRenderReply, LoopRenderRequest } from './render.ts'

// tsconfig has the DOM lib, not WebWorker; this is the slice of the worker scope we use.
const scope = self as unknown as {
  onmessage: ((e: MessageEvent<LoopRenderRequest>) => void) | null
  postMessage(msg: LoopRenderReply, transfer?: Transferable[]): void
}

scope.onmessage = ({ data: { id, samples, sampleRate, pre, post, params } }) => {
  try {
    const out = renderLoop({ samples, sampleRate, pre, post }, params)
    scope.postMessage({ id, samples: out }, [out.buffer])
  } catch (e) {
    scope.postMessage({ id, error: String(e) })
  }
}
