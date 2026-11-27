// ── Perceptual hash (dHash) ──────────────────────────────────────────────────
// A file hash (SHA-256) catches the SAME FILE uploaded twice. It misses the
// same bill photographed twice, cropped, or saved again as a JPEG, which is how
// a duplicate claim is usually made. A difference hash survives all three: the
// image is shrunk to 9×8 grey cells and each bit says whether a cell is
// brighter than its right-hand neighbour. Two photos of one bill differ in a
// few bits; two different bills differ in about half of the 64.
//
// Pure (works on RGBA pixels), so the browser computes it at upload and tests
// run it in Node on synthetic images.
// ─────────────────────────────────────────────────────────────────────────────

export interface Pixels {
  width: number
  height: number
  data: Uint8ClampedArray | number[] // RGBA, row-major
}

// Grey value of each cell in a cols × rows grid, by averaging the pixels it covers.
export function greyGrid(img: Pixels, cols: number, rows: number): number[] {
  const out = new Array<number>(cols * rows).fill(0)
  const counts = new Array<number>(cols * rows).fill(0)
  for (let y = 0; y < img.height; y++) {
    const r = Math.min(rows - 1, Math.floor((y * rows) / img.height))
    for (let x = 0; x < img.width; x++) {
      const c = Math.min(cols - 1, Math.floor((x * cols) / img.width))
      const i = (y * img.width + x) * 4
      out[r * cols + c] += 0.299 * img.data[i] + 0.587 * img.data[i + 1] + 0.114 * img.data[i + 2]
      counts[r * cols + c]++
    }
  }
  return out.map((v, i) => v / Math.max(1, counts[i]))
}

// 64-bit dHash as 16 hex characters.
export function dHash(img: Pixels): string {
  const g = greyGrid(img, 9, 8)
  let hex = ''
  for (let row = 0; row < 8; row++) {
    let nibble = 0
    for (let col = 0; col < 8; col++) {
      nibble = (nibble << 1) | (g[row * 9 + col] > g[row * 9 + col + 1] ? 1 : 0)
      if (col % 4 === 3) {
        hex += nibble.toString(16)
        nibble = 0
      }
    }
  }
  return hex
}

// Bits that differ between two hashes.
export function hammingHex(a: string, b: string): number {
  if (a.length !== b.length) return Infinity
  let bits = 0
  for (let i = 0; i < a.length; i++) {
    let x = parseInt(a[i], 16) ^ parseInt(b[i], 16)
    while (x) {
      bits += x & 1
      x >>= 1
    }
  }
  return bits
}

// At or under this many differing bits, two images are treated as the same
// bill. Re-photographs measure 0-6 bits; unrelated receipts around 32.
export const SAME_IMAGE_BITS = 6
