// pdf.js ships no types for its worker module; we only hand it to pdf.js's fake worker.
declare module 'pdfjs-dist/build/pdf.worker.mjs' {
  export const WorkerMessageHandler: unknown
}
