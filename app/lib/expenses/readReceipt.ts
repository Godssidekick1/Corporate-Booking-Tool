'use client'

import type { OEM, Worker as OcrWorker } from 'tesseract.js'
import { dHash, type Pixels } from './imageHash'
import { readFileEvidence } from './fileEvidence'
import { assessQuality, type QualityReport } from './receiptQuality'
import { parseReceipt, type ParseOptions, type ReceiptLine, type ReceiptReading } from './receiptParser'
import type { FileEvidence } from './riskSignals'

// ── Reading a receipt in the browser ─────────────────────────────────────────
// The upload screen calls readReceipt(file). Everything runs on the employee's
// computer: the engine files come from our own server (public/ocr, copied by
// scripts/copy-ocr-assets.mjs), and the image is not sent anywhere to be read.
//
//   PDF with a text layer   pdf.js text, exact (vendor and app invoices)
//   scanned PDF / image     quality gate, then Tesseract OCR with line
//                           confidences; a sideways photo is retried rotated
//
// The result is a SUGGESTION. The parser leaves doubtful fields blank, the
// employee confirms the rest, and the server re-checks what is submitted.
// ─────────────────────────────────────────────────────────────────────────────

export const ACCEPTED_TYPES = ['application/pdf', 'image/jpeg', 'image/png']
export const MAX_BYTES = 5 * 1024 * 1024
const MAX_PDF_PAGES = 5
// Long side of the image OCR works on: enough for small print, quick to read.
const OCR_LONG_SIDE = 2000

export interface ReceiptRead {
  reading: ReceiptReading
  source: 'pdf' | 'ocr'
  lines: ReceiptLine[]
  quality: QualityReport | null // null for a PDF with a text layer
  sha256: string
  phash: string | null
  evidence: FileEvidence | null
}

export class ReceiptFileProblem extends Error {}

export async function readReceipt(file: File, opts: ParseOptions, onProgress?: (step: string) => void): Promise<ReceiptRead> {
  if (!ACCEPTED_TYPES.includes(file.type)) throw new ReceiptFileProblem('Upload a JPG, PNG or PDF.')
  if (file.size > MAX_BYTES) throw new ReceiptFileProblem('That file is over 5 MB. Upload a smaller copy (a photo, not a scan at full resolution).')

  const bytes = new Uint8Array(await file.arrayBuffer())
  const sha256 = await sha256Hex(bytes)
  const evidence = readFileEvidence(bytes)

  if (file.type === 'application/pdf') {
    onProgress?.('Reading the PDF')
    const pdf = await pdfLines(bytes)
    if (pdf.textChars >= 20) {
      return { reading: parseReceipt({ lines: pdf.lines, source: 'pdf' }, opts), source: 'pdf', lines: pdf.lines, quality: null, sha256, phash: null, evidence }
    }
    // A scan saved as PDF: no text layer, so read the first page as an image.
    onProgress?.('This PDF is a scan; reading it as an image')
    const canvas = await pdf.renderFirstPage()
    return readCanvas(canvas, opts, { sha256, evidence }, onProgress)
  }

  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
  const scale = Math.min(1, OCR_LONG_SIDE / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(bitmap.width * scale)
  canvas.height = Math.round(bitmap.height * scale)
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  bitmap.close()
  const read = await readCanvas(canvas, opts, { sha256, evidence }, onProgress)
  // The quality gate judges the ORIGINAL resolution, not the copy OCR used.
  if (read.quality) read.quality.lowResolution = Math.min(canvas.width / scale, canvas.height / scale) < 800
  return read
}

async function readCanvas(
  canvas: HTMLCanvasElement,
  opts: ParseOptions,
  known: { sha256: string; evidence: FileEvidence | null },
  onProgress?: (step: string) => void,
): Promise<ReceiptRead> {
  const pixels = canvasPixels(canvas)
  const quality = assessQuality(pixels)
  const phash = dHash(pixels)

  onProgress?.('Reading the receipt')
  const worker = await ocrWorker()
  let lines = await ocrLines(worker, canvas)
  // Sideways or upside down: OCR is unsure of most lines. Try the other three
  // turns and keep the one it reads most confidently.
  if (meanConfidence(lines) < 60) {
    for (const turn of [90, 180, 270]) {
      onProgress?.('Trying the receipt the other way up')
      const rotated = await ocrLines(worker, rotate(canvas, turn))
      if (meanConfidence(rotated) > meanConfidence(lines) + 10) lines = rotated
    }
  }
  return { reading: parseReceipt({ lines, source: 'ocr' }, opts), source: 'ocr', lines, quality, sha256: known.sha256, phash, evidence: known.evidence }
}

// ── OCR ──────────────────────────────────────────────────────────────────────
let workerPromise: Promise<OcrWorker> | null = null

// One worker for the page's lifetime: loading the engine and language data
// costs a couple of seconds the first time only.
function ocrWorker(): Promise<OcrWorker> {
  workerPromise ??= import('tesseract.js').then(({ createWorker }) =>
    createWorker('eng', 1 as OEM /* LSTM only */, {
      workerPath: '/ocr/worker.min.js',
      corePath: '/ocr',
      langPath: '/ocr/lang',
      gzip: true,
      workerBlobURL: false,
    }),
  )
  return workerPromise
}

async function ocrLines(worker: OcrWorker, canvas: HTMLCanvasElement): Promise<ReceiptLine[]> {
  const { data } = await worker.recognize(canvas, {}, { blocks: true })
  const out: ReceiptLine[] = []
  for (const block of data.blocks ?? []) {
    for (const para of block.paragraphs) {
      for (const line of para.lines) {
        const text = line.text.trim()
        if (text) out.push({ text, confidence: line.confidence, height: line.bbox.y1 - line.bbox.y0 })
      }
    }
  }
  return out
}

function meanConfidence(lines: ReceiptLine[]): number {
  return lines.length ? lines.reduce((a, l) => a + (l.confidence ?? 0), 0) / lines.length : 0
}

// ── PDF ──────────────────────────────────────────────────────────────────────
async function pdfLines(bytes: Uint8Array) {
  const pdfjs = await import('pdfjs-dist')
  pdfjs.GlobalWorkerOptions.workerSrc = '/ocr/pdf.worker.min.mjs'
  // pdf.js takes ownership of the buffer it is given, so hand it a copy.
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise
  const lines: ReceiptLine[] = []
  let textChars = 0
  for (let n = 1; n <= Math.min(doc.numPages, MAX_PDF_PAGES); n++) {
    const page = await doc.getPage(n)
    const content = await page.getTextContent()
    // Text items carry their position; items on (nearly) the same baseline
    // make one line, read left to right, lines top to bottom.
    const rows: { y: number; height: number; items: { x: number; str: string }[] }[] = []
    for (const item of content.items) {
      if (!('str' in item) || !item.str.trim()) continue
      const [x, y] = [item.transform[4] as number, item.transform[5] as number]
      const row = rows.find(r => Math.abs(r.y - y) <= Math.max(2, item.height * 0.4))
      if (row) row.items.push({ x, str: item.str })
      else rows.push({ y, height: item.height, items: [{ x, str: item.str }] })
      textChars += item.str.trim().length
    }
    rows.sort((a, b) => b.y - a.y)
    for (const r of rows) lines.push({ text: r.items.sort((a, b) => a.x - b.x).map(i => i.str.trim()).join(' '), height: r.height })
  }
  return {
    lines,
    textChars,
    async renderFirstPage(): Promise<HTMLCanvasElement> {
      const page = await doc.getPage(1)
      const base = page.getViewport({ scale: 1 })
      const viewport = page.getViewport({ scale: Math.min(3, OCR_LONG_SIDE / Math.max(base.width, base.height)) })
      const canvas = document.createElement('canvas')
      canvas.width = Math.round(viewport.width)
      canvas.height = Math.round(viewport.height)
      await page.render({ canvas, viewport }).promise
      return canvas
    },
  }
}

// ── Helpers ──────────────────────────────────────────────────────────────────
async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes.slice().buffer)
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('')
}

function canvasPixels(canvas: HTMLCanvasElement): Pixels {
  const { data } = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height)
  return { width: canvas.width, height: canvas.height, data }
}

function rotate(src: HTMLCanvasElement, degrees: number): HTMLCanvasElement {
  const out = document.createElement('canvas')
  const quarter = degrees % 180 !== 0
  out.width = quarter ? src.height : src.width
  out.height = quarter ? src.width : src.height
  const ctx = out.getContext('2d')!
  ctx.translate(out.width / 2, out.height / 2)
  ctx.rotate((degrees * Math.PI) / 180)
  ctx.drawImage(src, -src.width / 2, -src.height / 2)
  return out
}
