// Copies the receipt reader's engine files from node_modules into public/ocr/,
// so the browser loads them from our own server and never from a CDN: the app
// runs on intranets where a CDN may be unreachable, and a receipt image is
// never sent anywhere to be read.
//
// Runs before `next dev` and `next build` (predev / prebuild). The copies are
// generated, so public/ocr/ is git-ignored; the packages are pinned in
// package.json, which is what a review should look at.
import { copyFileSync, mkdirSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const out = join(root, 'public', 'ocr')

const files = [
  // Tesseract's worker, and its LSTM-only engine builds (plain, SIMD, relaxed
  // SIMD). tesseract.js picks the one the browser supports.
  ['node_modules/tesseract.js/dist/worker.min.js', 'worker.min.js'],
  ['node_modules/tesseract.js-core/tesseract-core-lstm.wasm.js', 'tesseract-core-lstm.wasm.js'],
  ['node_modules/tesseract.js-core/tesseract-core-simd-lstm.wasm.js', 'tesseract-core-simd-lstm.wasm.js'],
  ['node_modules/tesseract.js-core/tesseract-core-relaxedsimd-lstm.wasm.js', 'tesseract-core-relaxedsimd-lstm.wasm.js'],
  // English language data (the fast integer model).
  ['node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz', 'lang/eng.traineddata.gz'],
  // pdf.js worker, for reading the text layer of PDF receipts.
  ['node_modules/pdfjs-dist/build/pdf.worker.min.mjs', 'pdf.worker.min.mjs'],
]

for (const [from, to] of files) {
  const src = join(root, from)
  const dest = join(out, to)
  mkdirSync(dirname(dest), { recursive: true })
  try {
    const same = statSync(dest).size === statSync(src).size
    if (same) continue
  } catch {
    // Not copied yet.
  }
  copyFileSync(src, dest)
  console.log(`[ocr] ${to}`)
}
