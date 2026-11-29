// Test-only: a minimal PDF writer. Uncompressed content streams, the two standard Helvetica
// fonts (F1 regular, F2 bold), an optional Info dictionary, and a correct xref table.

export interface PdfPage {
  width: number
  height: number
  /** Content stream operators (PDF user space, y up). */
  content: string
}

const enc = new TextEncoder()

export function writePdf(pages: PdfPage[], info: { title?: string; author?: string; creator?: string } = {}): Uint8Array {
  const objs: string[] = []
  const add = (body: string) => objs.push(body) // object number = index + 1
  const str = (s: string) => `(${s.replace(/[\\()]/g, (c) => `\\${c}`)})`
  add('<< /Type /Catalog /Pages 2 0 R >>')
  add('') // pages, filled in below
  add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>')
  add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>')
  const infoParts = [info.title && `/Title ${str(info.title)}`, info.author && `/Author ${str(info.author)}`, info.creator && `/Creator ${str(info.creator)}`].filter(Boolean)
  add(`<< ${infoParts.join(' ')} >>`)
  const kids: number[] = []
  for (const p of pages) {
    const contentNum = objs.length + 2
    add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${p.width} ${p.height}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentNum} 0 R >>`)
    kids.push(objs.length)
    add(`<< /Length ${enc.encode(p.content).length} >>\nstream\n${p.content}\nendstream`)
  }
  objs[1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`

  let out = '%PDF-1.4\n'
  const offsets: number[] = []
  objs.forEach((body, i) => {
    offsets.push(enc.encode(out).length)
    out += `${i + 1} 0 obj\n${body}\nendobj\n`
  })
  const xref = enc.encode(out).length
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`
  for (const o of offsets) out += `${String(o).padStart(10, '0')} 00000 n \n`
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return enc.encode(out)
}
