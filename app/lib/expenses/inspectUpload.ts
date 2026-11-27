import { createHash } from 'node:crypto'
import { fileKind, readFileEvidence } from './fileEvidence'
import type { FileEvidence } from './riskSignals'

// ── What the server works out from an uploaded receipt ───────────────────────
// Everything from the bytes themselves, never from what the browser says: the
// file's real type (by its signature, not its name or the browser's label),
// its SHA-256, its perceptual hash (sharp: the same 9×8 grey difference hash
// as app/lib/expenses/imageHash.ts) and what the file says about itself.
// ─────────────────────────────────────────────────────────────────────────────

export const MAX_BYTES = 5 * 1024 * 1024

const TYPES = { jpeg: 'image/jpeg', png: 'image/png', pdf: 'application/pdf' } as const

export interface InspectedUpload {
  contentType: (typeof TYPES)[keyof typeof TYPES]
  sha256: string
  phash: string | null
  evidence: FileEvidence | null
}

export async function inspectUpload(bytes: Buffer): Promise<InspectedUpload | null> {
  const kind = fileKind(bytes)
  if (!kind) return null
  return {
    contentType: TYPES[kind],
    sha256: createHash('sha256').update(bytes).digest('hex'),
    phash: kind === 'pdf' ? null : await serverPhash(bytes),
    evidence: readFileEvidence(bytes),
  }
}

async function serverPhash(bytes: Buffer): Promise<string | null> {
  try {
    const { default: sharp } = await import('sharp')
    // rotate(): honour the photo's EXIF orientation, as the browser does.
    const { data } = await sharp(bytes).rotate().greyscale().resize(9, 8, { fit: 'fill' }).raw().toBuffer({ resolveWithObject: true })
    let hex = ''
    for (let row = 0; row < 8; row++) {
      let nibble = 0
      for (let col = 0; col < 8; col++) {
        nibble = (nibble << 1) | (data[row * 9 + col] > data[row * 9 + col + 1] ? 1 : 0)
        if (col % 4 === 3) {
          hex += nibble.toString(16)
          nibble = 0
        }
      }
    }
    return hex
  } catch {
    // A file sharp cannot decode still uploads; it just has no image hash.
    return null
  }
}

// A name safe to show and to send back as a download.
export function safeFilename(name: string, type: string): string {
  const ext = type === 'application/pdf' ? '.pdf' : type === 'image/png' ? '.png' : '.jpg'
  const base = name.replace(/\.[a-z0-9]{1,5}$/i, '').replace(/[^\w .()-]+/g, '').trim().slice(0, 120) || 'receipt'
  return base + ext
}
