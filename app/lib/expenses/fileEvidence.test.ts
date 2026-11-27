import { describe, it, expect } from 'vitest'
import { readFileEvidence } from './fileEvidence'

const ascii = (s: string) => [...s].map(c => c.charCodeAt(0))

// A minimal little-endian JPEG with an EXIF block: IFD0 holds Make and
// Software, and points to an Exif sub-IFD holding DateTimeOriginal.
function jpeg(make: string, software: string, taken: string): Uint8Array {
  const strings = [make + '\0', software + '\0', taken + '\0']
  const ifd0 = 8
  const ifd0Size = 2 + 3 * 12 + 4
  const sub = ifd0 + ifd0Size
  const subSize = 2 + 12 + 4
  let data = sub + subSize
  const tiff: number[] = [...ascii('II'), 42, 0, 8, 0, 0, 0]
  const u16 = (v: number) => [v & 255, v >> 8]
  const u32 = (v: number) => [v & 255, (v >> 8) & 255, (v >> 16) & 255, v >>> 24]
  const offsets = strings.map(s => { const at = data; data += s.length; return at })
  tiff.push(...u16(3))
  tiff.push(...u16(0x010f), ...u16(2), ...u32(strings[0].length), ...u32(offsets[0]))
  tiff.push(...u16(0x0131), ...u16(2), ...u32(strings[1].length), ...u32(offsets[1]))
  tiff.push(...u16(0x8769), ...u16(4), ...u32(1), ...u32(sub))
  tiff.push(...u32(0))
  tiff.push(...u16(1), ...u16(0x9003), ...u16(2), ...u32(strings[2].length), ...u32(offsets[2]), ...u32(0))
  for (const s of strings) tiff.push(...ascii(s))
  const app1 = [...ascii('Exif\0\0'), ...tiff]
  return new Uint8Array([0xff, 0xd8, 0xff, 0xe1, (app1.length + 2) >> 8, (app1.length + 2) & 255, ...app1, 0xff, 0xda, 0, 2])
}

function png(software?: string): Uint8Array {
  const chunk = (type: string, body: number[]) => [0, 0, body.length >> 8, body.length & 255, ...ascii(type), ...body, 0, 0, 0, 0]
  return new Uint8Array([0x89, ...ascii('PNG\r\n\x1a\n'), ...chunk('IHDR', new Array(13).fill(0)), ...(software ? chunk('tEXt', ascii('Software\0' + software)) : []), ...chunk('IEND', [])])
}

const pdf = (body: string) => new Uint8Array(ascii('%PDF-1.7\n' + body))

describe('file evidence', () => {
  it('reads camera, software and capture date from a JPEG', () => {
    expect(readFileEvidence(jpeg('Phonemaker', 'Adobe Photoshop 26.0', '2026:11:23 21:48:05'))).toMatchObject({
      kind: 'image', cameraMake: 'Phonemaker', software: 'Adobe Photoshop 26.0', capturedAt: '2026-11-23', screenshot: false,
    })
  })

  it('treats a PNG as a screenshot unless an editor signed it', () => {
    expect(readFileEvidence(png())).toMatchObject({ kind: 'image', screenshot: true, cameraMake: null })
    expect(readFileEvidence(png('GIMP 2.10'))).toMatchObject({ software: 'GIMP 2.10', screenshot: false })
  })

  it('reads PDF producer, a later modification and the number of saves', () => {
    const once = readFileEvidence(pdf('<< /Producer (Uber Receipts) /CreationDate (D:20261123091200Z) /ModDate (D:20261123091200Z) >>\n%%EOF'))
    expect(once).toMatchObject({ kind: 'pdf', producer: 'Uber Receipts', modifiedAfterCreation: false, revisions: 1 })
    const edited = readFileEvidence(pdf('<< /Producer (iLovePDF) /CreationDate (D:20261125220500Z) /ModDate (D:20261126101500Z) >>\n%%EOF\nmore\n%%EOF'))
    expect(edited).toMatchObject({ producer: 'iLovePDF', modifiedAfterCreation: true, revisions: 2 })
  })

  it('notices C2PA credentials that say the image was made by AI', () => {
    const marked = new Uint8Array([...jpeg('PhoneCo', 'CameraApp 1.0', '2026:11:23 10:00:00'), ...ascii('jumb c2pa c2pa.actions claim_generator: Image Maker/2.1 http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia')])
    expect(readFileEvidence(marked)).toMatchObject({ aiGenerated: true, aiGenerator: 'Image Maker/2.1' })
    expect(readFileEvidence(jpeg('PhoneCo', 'CameraApp 1.0', '2026:11:23 10:00:00'))).toMatchObject({ aiGenerated: false })
  })

  it('says nothing about a file it does not recognise', () => {
    expect(readFileEvidence(new Uint8Array(ascii('hello')))).toBeNull()
  })
})
