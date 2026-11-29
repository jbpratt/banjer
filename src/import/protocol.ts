// Messages between readTabPdf and the reader worker.
import type { Tab } from '../domain/types.ts'
import type { TabReadErrorCode } from './errors.ts'
import type { RecognizeOptions } from './recognize/index.ts'

export const READ_REQUEST = 'banjer:tab-read'
export const READ_RESULT = 'banjer:tab-read-result'

export interface ReadRequest {
  kind: typeof READ_REQUEST
  id: number
  data: ArrayBuffer
  opts: RecognizeOptions
}

export type ReadResult =
  | { kind: typeof READ_RESULT; id: number; tab: Tab; error?: undefined }
  | { kind: typeof READ_RESULT; id: number; tab?: undefined; error: { code: TabReadErrorCode; message: string } }
