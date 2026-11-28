// Runs the mic trackers off the main thread. analyzer.ts is pure, so this is just a message loop.
import { createAnalyzer, type AnalysisReply, type AnalysisRequest } from './analyzer.ts'

// tsconfig has the DOM lib, not WebWorker; this is the slice of the worker scope we use.
const scope = self as unknown as {
  onmessage: ((e: MessageEvent<AnalysisRequest>) => void) | null
  postMessage(msg: AnalysisReply): void
}

const analyzer = createAnalyzer()

scope.onmessage = ({ data }) => {
  try {
    if (data.type === 'add') analyzer.add(data.id, data.spec)
    else if (data.type === 'remove') analyzer.remove(data.id)
    else {
      const results = analyzer.push(data.samples, data.startFrame, data.sampleRate)
      if (results.length > 0) scope.postMessage({ type: 'results', results })
    }
  } catch (e) {
    scope.postMessage({ type: 'error', error: String(e) })
  }
}
