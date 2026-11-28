// AudioWorklet processor for the mic: posts mono blocks stamped with the context frame of
// their first sample, so every analysis result lands on the AudioContext clock. No imports:
// this file is bundled on its own and loaded with audioWorklet.addModule().

// tsconfig has the DOM lib, not AudioWorklet; this is the slice of the worklet scope we use.
interface WorkletProcessor {
  readonly port: MessagePort
}
declare const AudioWorkletProcessor: { prototype: WorkletProcessor; new (): WorkletProcessor }
declare const currentFrame: number
declare function registerProcessor(name: string, ctor: new () => WorkletProcessor): void

/** Frames per posted block: ~11 ms at 48 kHz, four render quanta. */
const BLOCK = 512

export interface CaptureMessage {
  /** Context frame of samples[0]. Consecutive blocks are contiguous unless the input dropped out. */
  frame: number
  samples: Float32Array<ArrayBuffer>
}

class Capture extends AudioWorkletProcessor {
  private buf = new Float32Array(BLOCK)
  private n = 0
  private start = 0
  private alive = true

  constructor() {
    super()
    this.port.onmessage = (e: MessageEvent) => {
      if (e.data === 'stop') {
        this.flush()
        this.alive = false
      }
    }
  }

  private flush(): void {
    if (this.n === 0) return
    const samples = this.n === BLOCK ? this.buf : this.buf.slice(0, this.n)
    this.port.postMessage({ frame: this.start, samples } satisfies CaptureMessage, [samples.buffer])
    this.buf = new Float32Array(BLOCK)
    this.n = 0
  }

  process(inputs: Float32Array[][]): boolean {
    // The node is set to one channel (explicit, "speakers"), so Web Audio has already mixed to mono.
    const input = inputs[0]?.[0]
    if (!input) {
      // No input this quantum (not connected yet, or the track ended): close the block so the
      // next one starts a fresh, contiguous run.
      this.flush()
      return this.alive
    }
    for (let i = 0; i < input.length; i++) {
      if (this.n === 0) this.start = currentFrame + i
      this.buf[this.n++] = input[i]!
      if (this.n === BLOCK) this.flush()
    }
    return this.alive
  }
}

registerProcessor('banjer-capture', Capture)
