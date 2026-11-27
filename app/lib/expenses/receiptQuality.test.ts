import { describe, it, expect } from 'vitest'
import type { Pixels } from './imageHash'
import { assessQuality } from './receiptQuality'

// Synthetic photos: a white receipt with dark text lines on a dark table.
// `paper` is the receipt's box as fractions of the picture; it may run off it.
function photo(opts: { w?: number; h?: number; paper?: [number, number, number, number]; table?: number; blur?: number; light?: number; glare?: boolean } = {}): Pixels {
  const w = opts.w ?? 900
  const h = opts.h ?? 1200
  const [px0, py0, px1, py1] = opts.paper ?? [0.15, 0.1, 0.85, 0.9]
  const table = opts.table ?? 60
  const light = opts.light ?? 1
  const g = new Float32Array(w * h)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const fx = x / w
      const fy = y / h
      let v = table
      if (fx >= px0 && fx <= px1 && fy >= py0 && fy <= py1) {
        v = 235
        // Text: 14 px lines every 40 px, broken into words.
        if (y % 40 < 14 && (x % 90) < 70 && fx > px0 + 0.05 && fx < px1 - 0.05) v = 35
        if (opts.glare && fx > 0.4 && fx < 0.7 && fy > 0.3 && fy < 0.6) v = 255
      }
      g[y * w + x] = Math.min(255, v * light)
    }
  }
  const r = opts.blur ?? 0
  const out = r ? boxBlur(g, w, h, r) : g
  const data = new Uint8ClampedArray(w * h * 4)
  out.forEach((v, i) => data.set([v, v, v, 255], i * 4))
  return { width: w, height: h, data }
}

function boxBlur(g: Float32Array, w: number, h: number, r: number): Float32Array {
  const pass = (src: Float32Array, dx: number, dy: number) => {
    const dst = new Float32Array(src.length)
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let sum = 0
        let n = 0
        for (let k = -r; k <= r; k++) {
          const xx = x + k * dx
          const yy = y + k * dy
          if (xx >= 0 && xx < w && yy >= 0 && yy < h) {
            sum += src[yy * w + xx]
            n++
          }
        }
        dst[y * w + x] = sum / n
      }
    }
    return dst
  }
  return pass(pass(g, 1, 0), 0, 1)
}

describe('photo quality gate', () => {
  it('passes a sharp, well-lit receipt with all four edges in view', () => {
    const q = assessQuality(photo())
    expect(q.cutOff).toEqual([])
    expect(q.problems).toEqual([])
  })

  it('names the side where the receipt runs off the picture', () => {
    expect(assessQuality(photo({ paper: [0.15, 0.1, 0.85, 1.2] })).cutOff).toEqual(['bottom'])
    expect(assessQuality(photo({ paper: [-0.1, -0.1, 0.85, 0.9] })).cutOff).toEqual(['top', 'left'])
  })

  it("can't judge edges on a white flatbed scan, and doesn't pretend to", () => {
    expect(assessQuality(photo({ table: 235 })).cutOff).toBeNull()
  })

  it('notices blur, darkness, glare and a thumbnail', () => {
    expect(assessQuality(photo({ blur: 6 })).sharp).toBe(false)
    expect(assessQuality(photo({ light: 0.25 })).tooDark).toBe(true)
    expect(assessQuality(photo({ glare: true })).glare).toBe(true)
    expect(assessQuality(photo({ w: 300, h: 400 })).lowResolution).toBe(true)
  })
})
