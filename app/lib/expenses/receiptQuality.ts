import type { Pixels } from './imageHash'

// ── Photo quality gate ───────────────────────────────────────────────────────
// Runs on an uploaded image BEFORE it is read, and says exactly what to fix:
// the four guidelines shown on the upload screen, measured.
//
//   edges       a darker margin round the paper on all four sides, so the
//               whole receipt is in the picture (a side where the paper runs
//               off the frame is where the total usually went missing)
//   sharpness   variance of the Laplacian; blur flattens edges between ink
//               and paper
//   light       too dark overall, or a blown-out glare patch on the paper
//   resolution  enough pixels for small print
//
// Nothing here blocks: a receipt that fails can still be submitted, marked
// incomplete for finance. The thresholds are deliberately forgiving and are
// to be tuned on real uploads (each result is stored with the receipt).
// ─────────────────────────────────────────────────────────────────────────────

export type Side = 'top' | 'right' | 'bottom' | 'left'

export interface QualityReport {
  // Sides where the paper reaches the edge of the picture. Null when the
  // background is as light as the paper (a flatbed scan): edges can't be told.
  cutOff: Side[] | null
  sharpness: number
  sharp: boolean
  tooDark: boolean
  glare: boolean
  lowResolution: boolean
  problems: string[] // plain sentences, in the order of the guidelines
}

export const MIN_SHORT_SIDE = 800
// Laplacian variance on the 600 px grey image. The usual "blurred" cut-off for
// this measure; a 4 px blur of printed text measures ~140, a 6 px blur ~80.
export const MIN_SHARPNESS = 100
// A side counts as cut off when paper covers more than this share of it.
const TOUCHING = 0.15

// Grey image, scaled so its long side is at most `max` pixels (speed, and a
// fair sharpness measure at any upload size).
function grey(img: Pixels, max = 600): { w: number; h: number; g: Float32Array } {
  const scale = Math.min(1, max / Math.max(img.width, img.height))
  const w = Math.max(1, Math.round(img.width * scale))
  const h = Math.max(1, Math.round(img.height * scale))
  const g = new Float32Array(w * h)
  for (let y = 0; y < h; y++) {
    const sy = Math.min(img.height - 1, Math.floor(y / scale))
    for (let x = 0; x < w; x++) {
      const sx = Math.min(img.width - 1, Math.floor(x / scale))
      const i = (sy * img.width + sx) * 4
      g[y * w + x] = 0.299 * img.data[i] + 0.587 * img.data[i + 1] + 0.114 * img.data[i + 2]
    }
  }
  return { w, h, g }
}

function laplacianVariance(w: number, h: number, g: Float32Array): number {
  let sum = 0
  let sumSq = 0
  let n = 0
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x
      const v = 4 * g[i] - g[i - 1] - g[i + 1] - g[i - w] - g[i + w]
      sum += v
      sumSq += v * v
      n++
    }
  }
  if (!n) return 0
  const mean = sum / n
  return sumSq / n - mean * mean
}

// Share of the outermost row or column on one side that is paper-bright: how
// much of that edge of the picture the receipt covers.
function paperOnBorder(w: number, h: number, g: Float32Array, side: Side, paperFloor: number): number {
  const along = side === 'top' || side === 'bottom' ? w : h
  let bright = 0
  for (let k = 0; k < along; k++) {
    const [x, y] = side === 'top' ? [k, 0] : side === 'bottom' ? [k, h - 1] : side === 'left' ? [0, k] : [w - 1, k]
    if (g[y * w + x] >= paperFloor) bright++
  }
  return bright / along
}

// The paper's brightness: the bright end of the middle region (ink is dark,
// so the median of the middle undersells the paper). Blown-out pixels are
// left out, or a glare patch would pass for the paper itself; if nearly
// everything is blown out, the paper is white (a scan).
function paperBrightness(w: number, h: number, g: Float32Array): number {
  const values: number[] = []
  let blown = 0
  for (let y = Math.floor(h * 0.3); y < Math.ceil(h * 0.7); y++) {
    for (let x = Math.floor(w * 0.3); x < Math.ceil(w * 0.7); x++) {
      if (g[y * w + x] >= 252) blown++
      else values.push(g[y * w + x])
    }
  }
  if (values.length < blown * 0.1) return 255
  values.sort((a, b) => a - b)
  return values[Math.floor(values.length * 0.8)] ?? 0
}

export function assessQuality(img: Pixels): QualityReport {
  const { w, h, g } = grey(img)
  const paper = paperBrightness(w, h, g)
  const sides: Side[] = ['top', 'right', 'bottom', 'left']
  const covered = sides.map(s => paperOnBorder(w, h, g, s, paper - 40))
  // Paper-bright all round: a white scanner lid, not a receipt filling the frame.
  const cutOff = covered.every(c => c > 0.9) ? null : sides.filter((_, i) => covered[i] > TOUCHING)

  const sharpness = laplacianVariance(w, h, g)
  const mean = g.reduce((a, b) => a + b, 0) / g.length
  let blown = 0
  let onPaper = 0
  for (const v of g) {
    if (v >= paper - 40) {
      onPaper++
      if (v >= 252) blown++
    }
  }
  const tooDark = mean < 60
  // Glare: a large share of the paper blown to pure white, on paper that isn't
  // itself scanned pure white.
  const glare = paper < 245 && onPaper > 0 && blown / onPaper > 0.08
  const lowResolution = Math.min(img.width, img.height) < MIN_SHORT_SIDE

  const problems: string[] = []
  if (cutOff && cutOff.length) problems.push(`The receipt runs off the picture at the ${cutOff.join(' and ')}: get all four edges in view.`)
  if (sharpness < MIN_SHARPNESS) problems.push('The picture is blurred: hold still, or tap to focus.')
  if (tooDark) problems.push('The picture is too dark: move to better light.')
  if (glare) problems.push('There is glare on the receipt: tilt it away from the light.')
  if (lowResolution) problems.push('The picture is small: small print may not read. Upload the original photo, not a thumbnail.')

  return { cutOff, sharpness, sharp: sharpness >= MIN_SHARPNESS, tooDark, glare, lowResolution, problems }
}
