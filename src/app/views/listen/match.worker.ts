// Runs the recording matcher off the main thread, reporting progress as it goes.
import { analysisSteps } from '../../../audio/ear/analysis.ts'
import type { MatchReply, MatchRequest } from './matchRunner.ts'

// tsconfig has the DOM lib, not WebWorker; this is the slice of the worker scope we use.
const scope = self as unknown as {
  onmessage: ((e: MessageEvent<MatchRequest>) => void) | null
  postMessage(msg: MatchReply): void
}

scope.onmessage = ({ data }) => {
  try {
    const steps = analysisSteps(data.samples, data.sampleRate)
    for (;;) {
      const r = steps.next()
      if (r.done) {
        scope.postMessage({ type: 'done', id: data.id, analysis: r.value })
        return
      }
      scope.postMessage({ type: 'progress', id: data.id, progress: r.value })
    }
  } catch (e) {
    scope.postMessage({ type: 'error', id: data.id, error: String(e) })
  }
}
