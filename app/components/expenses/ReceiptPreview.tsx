'use client'

import { useEffect, useRef, useState } from 'react'

// ── A receipt on screen: image or PDF ────────────────────────────────────────
// PDFs are drawn with pdf.js onto canvases, NOT shown with <object>/<embed>:
// the site's security header sets object-src 'none' (next.config.ts), which
// blocks the browser's own PDF viewer, and that header stays. pdf.js is already
// on the page for reading receipts (app/lib/expenses/readReceipt), so this
// costs nothing extra and looks the same in every browser.
//
// `type` is the file's type when known (a file just chosen). For a saved
// receipt it is not, so the file is fetched once and its type taken from the
// response. Callers key it by `src`, so a new file starts from a fresh state.
// ─────────────────────────────────────────────────────────────────────────────

const MAX_PAGES = 5

type Shown = 'loading' | 'image' | 'pdf' | 'error'

export default function ReceiptPreview({ src, type, maxHeight }: { src: string; type?: string; maxHeight: number }) {
  const knownImage = !!type?.startsWith('image/')
  const [shown, setShown] = useState<Shown>(knownImage ? 'image' : 'loading')
  const pages = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (knownImage) return
    let cancelled = false
    let destroy: (() => void) | null = null
    ;(async () => {
      try {
        const res = await fetch(src)
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const bytes = new Uint8Array(await res.arrayBuffer())
        const isPdf = type === 'application/pdf' || (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) // %PDF
        if (cancelled) return
        if (!isPdf) {
          setShown('image')
          return
        }
        const pdfjs = await import('pdfjs-dist')
        pdfjs.GlobalWorkerOptions.workerSrc = '/ocr/pdf.worker.min.mjs'
        const task = pdfjs.getDocument({ data: bytes })
        destroy = () => void task.destroy()
        const doc = await task.promise
        const box = pages.current
        if (cancelled || !box) return
        box.replaceChildren()
        setShown('pdf')
        const width = box.clientWidth || 480
        const ratio = window.devicePixelRatio || 1
        for (let n = 1; n <= Math.min(doc.numPages, MAX_PAGES); n++) {
          const page = await doc.getPage(n)
          const base = page.getViewport({ scale: 1 })
          const viewport = page.getViewport({ scale: (width * ratio) / base.width })
          const canvas = document.createElement('canvas')
          canvas.width = Math.round(viewport.width)
          canvas.height = Math.round(viewport.height)
          canvas.setAttribute('aria-label', `The receipt, page ${n}`)
          Object.assign(canvas.style, { width: '100%', display: 'block', background: '#fff', borderRadius: '4px' })
          await page.render({ canvas, viewport }).promise
          if (cancelled) return
          box.appendChild(canvas)
        }
      } catch {
        if (!cancelled) setShown('error')
      }
    })()
    return () => {
      cancelled = true
      destroy?.()
    }
  }, [src, type, knownImage])

  if (shown === 'image') {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={src} alt="The receipt" onError={() => setShown('error')} style={{ maxWidth: '100%', maxHeight, objectFit: 'contain', borderRadius: 4, background: '#fff' }} />
  }

  return (
    <div style={{ width: '100%' }}>
      {shown === 'loading' && <div role="status" style={{ padding: 30, textAlign: 'center', color: '#C7CCE8', fontSize: 13 }}>Loading the receipt…</div>}
      {shown === 'error' && (
        <div role="alert" style={{ padding: 30, textAlign: 'center', color: '#C7CCE8', fontSize: 13 }}>
          This file can’t be shown here. <a href={src} target="_blank" rel="noreferrer" style={{ color: '#A9BDFF' }}>Open it</a>
        </div>
      )}
      {/* Pages are drawn into this box by the effect above; React renders nothing inside it. */}
      <div ref={pages} style={{ display: shown === 'pdf' ? 'flex' : 'none', flexDirection: 'column', gap: 8, maxHeight, overflowY: 'auto', width: '100%' }} />
    </div>
  )
}
