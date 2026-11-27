import type { FileEvidence } from './riskSignals'

// ── What a file says about itself ────────────────────────────────────────────
// Read from the uploaded bytes, in the browser at upload and again on the
// server from the stored copy (the server never trusts the browser's answer).
//
//   JPEG  EXIF: camera make, the software that last saved it, when it was taken
//   PNG   tEXt "Software" (editors write it); phones save screenshots as PNG
//   PDF   Producer / Creator, creation vs modification date, and how many
//         times it was saved (each incremental save appends another %%EOF)
//   any   C2PA content credentials: AI image tools embed a manifest whose
//         digital source type says "trained algorithmic media". Absence
//         proves nothing; presence is strong.
//
// Only the few tags needed are read; anything malformed yields "unknown",
// never a throw.
// ─────────────────────────────────────────────────────────────────────────────

const latin1 = (bytes: Uint8Array, from = 0, to = bytes.length) => {
  let s = ''
  for (let i = from; i < Math.min(to, bytes.length); i++) s += String.fromCharCode(bytes[i])
  return s
}

export function fileKind(bytes: Uint8Array): 'jpeg' | 'png' | 'pdf' | null {
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'jpeg'
  if (bytes[0] === 0x89 && latin1(bytes, 1, 4) === 'PNG') return 'png'
  if (latin1(bytes, 0, 5) === '%PDF-') return 'pdf'
  return null
}

// ── JPEG EXIF ────────────────────────────────────────────────────────────────
interface Exif { make: string | null; software: string | null; takenAt: string | null }

export function readExif(bytes: Uint8Array): Exif {
  const none: Exif = { make: null, software: null, takenAt: null }
  let p = 2
  while (p + 4 < bytes.length && bytes[p] === 0xff) {
    const marker = bytes[p + 1]
    const len = (bytes[p + 2] << 8) | bytes[p + 3]
    if (marker === 0xe1 && latin1(bytes, p + 4, p + 10) === 'Exif\0\0') return parseTiff(bytes, p + 10) ?? none
    if (marker === 0xda) break // image data starts: no EXIF after this
    p += 2 + len
  }
  return none
}

function parseTiff(b: Uint8Array, t: number): Exif | null {
  const order = latin1(b, t, t + 2)
  if (order !== 'II' && order !== 'MM') return null
  const little = order === 'II'
  const u16 = (o: number) => (little ? b[t + o] | (b[t + o + 1] << 8) : (b[t + o] << 8) | b[t + o + 1])
  const u32 = (o: number) =>
    little
      ? b[t + o] + b[t + o + 1] * 0x100 + b[t + o + 2] * 0x10000 + b[t + o + 3] * 0x1000000
      : b[t + o] * 0x1000000 + b[t + o + 1] * 0x10000 + b[t + o + 2] * 0x100 + b[t + o + 3]
  const ascii = (entry: number) => {
    const count = u32(entry + 4)
    const at = count <= 4 ? entry + 8 : u32(entry + 8)
    return latin1(b, t + at, t + at + count).replace(/\0+$/, '').trim() || null
  }
  const out: Exif = { make: null, software: null, takenAt: null }
  const walk = (ifd: number, depth: number) => {
    if (depth > 2 || t + ifd + 2 > b.length) return
    const n = u16(ifd)
    for (let i = 0; i < n && i < 200; i++) {
      const e = ifd + 2 + i * 12
      if (t + e + 12 > b.length) return
      const tag = u16(e)
      if (tag === 0x010f) out.make = ascii(e)
      else if (tag === 0x0131) out.software = ascii(e)
      else if (tag === 0x9003 || (tag === 0x0132 && !out.takenAt)) {
        // "2026:11:23 21:48:05" → 2026-11-23
        const m = ascii(e)?.match(/^(\d{4}):(\d{2}):(\d{2})/)
        if (m) out.takenAt = `${m[1]}-${m[2]}-${m[3]}`
      } else if (tag === 0x8769) walk(u32(e + 8), depth + 1) // Exif sub-IFD
    }
  }
  walk(u32(4), 0)
  return out
}

// ── PNG text chunks ──────────────────────────────────────────────────────────
export function pngSoftware(bytes: Uint8Array): string | null {
  let p = 8
  while (p + 8 < bytes.length) {
    const len = bytes[p] * 0x1000000 + bytes[p + 1] * 0x10000 + bytes[p + 2] * 0x100 + bytes[p + 3]
    const type = latin1(bytes, p + 4, p + 8)
    if (type === 'tEXt' || type === 'iTXt') {
      const [key, ...rest] = latin1(bytes, p + 8, p + 8 + len).split('\0')
      if (key === 'Software') return rest.join(' ').trim() || null
    }
    if (type === 'IEND') break
    p += 12 + len
  }
  return null
}

// ── PDF ──────────────────────────────────────────────────────────────────────
interface PdfInfo { producer: string | null; creator: string | null; modifiedAfterCreation: boolean; revisions: number }

export function readPdfInfo(bytes: Uint8Array): PdfInfo {
  const text = latin1(bytes)
  const field = (name: string) =>
    text.match(new RegExp(`/${name}\\s*\\(((?:\\\\.|[^\\\\)])*)\\)`))?.[1]?.replace(/\\(.)/g, '$1').trim() || null
  const created = field('CreationDate')?.match(/\d{12}/)?.[0]
  const modified = field('ModDate')?.match(/\d{12}/)?.[0]
  return {
    producer: field('Producer'),
    creator: field('Creator'),
    // Compared to the minute: some generators stamp the two a second apart.
    modifiedAfterCreation: !!created && !!modified && modified > created,
    revisions: Math.max(1, (text.match(/%%EOF/g) ?? []).length),
  }
}

// ── C2PA ─────────────────────────────────────────────────────────────────────
export function contentCredentials(bytes: Uint8Array): { present: boolean; ai: boolean; generator: string | null } {
  const text = latin1(bytes)
  const present = /c2pa/.test(text) && /jumb|c2pa\.claim|c2pa\.actions/.test(text)
  const ai = present && /trainedAlgorithmicMedia/.test(text)
  const generator = present ? text.match(/claim_generator[^A-Za-z]{0,4}([A-Za-z][\w .\-/]{2,60})/)?.[1]?.replace(/\s+https?.*$/, '').trim() ?? null : null
  return { present, ai, generator }
}

// ── All of it ────────────────────────────────────────────────────────────────
export function readFileEvidence(bytes: Uint8Array): FileEvidence | null {
  const kind = fileKind(bytes)
  if (!kind) return null
  const c2pa = contentCredentials(bytes)
  const ai = { aiGenerated: c2pa.ai, aiGenerator: c2pa.ai ? c2pa.generator : null }
  if (kind === 'pdf') return { kind: 'pdf', ...readPdfInfo(bytes), ...ai }
  if (kind === 'png') {
    // Phones and computers save screenshots as PNG; cameras never do.
    const software = pngSoftware(bytes)
    return { kind: 'image', software, cameraMake: null, screenshot: !software || /screenshot|snipping/i.test(software), ...ai }
  }
  const exif = readExif(bytes)
  return { kind: 'image', software: exif.software, cameraMake: exif.make, capturedAt: exif.takenAt, screenshot: false, ...ai }
}
