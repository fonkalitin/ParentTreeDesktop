// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 ParentTree contributors
import { getNodesBounds, type Node } from '@xyflow/react'
import { toPng } from 'html-to-image'
import { jsPDF } from 'jspdf'
import type { CanvasFlowData } from '../layout/layoutTree'

/** Light paper-friendly background for PNG/PDF export. */
const EXPORT_BG = '#f7f8fa'
/** Margin around the tree, in flow pixels (scaled with the content). */
const PADDING = 48
/** Longest side of the exported sheet, in flow pixels. */
const MAX_SIDE = 8192
/** Safety limits for the browser canvas (dimension and total pixels). */
const MAX_CANVAS_SIDE = 16000
const MAX_CANVAS_AREA = 120_000_000
const EXPORT_CLASS = 'pt-export-light'
const TRANSLATE_RE = /translate\(\s*(-?[\d.]+)px\s*,\s*(-?[\d.]+)px\s*\)/

type Bounds = { x: number; y: number; width: number; height: number }

/**
 * Bounds of everything actually drawn on the canvas, in flow coordinates.
 * React Flow keeps `measured` sizes only in its internal store, so the nodes come
 * from the app store with width/height undefined; `getNodesBounds` would then
 * return a box made of positions only and the export would crop the tree.
 * Measuring the rendered `.react-flow__node` wrappers avoids that.
 */
function measureCanvasBounds(viewportEl: HTMLElement): Bounds | null {
  const nodes = viewportEl.querySelectorAll<HTMLElement>('.react-flow__node')
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let found = 0

  for (const el of nodes) {
    const width = el.offsetWidth
    const height = el.offsetHeight
    if (width < 1 || height < 1) continue
    const m = TRANSLATE_RE.exec(el.style.transform)
    if (!m) continue
    const x = Number.parseFloat(m[1])
    const y = Number.parseFloat(m[2])
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue
    minX = Math.min(minX, x)
    minY = Math.min(minY, y)
    maxX = Math.max(maxX, x + width)
    maxY = Math.max(maxY, y + height)
    found += 1
  }

  if (!found) return null
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY }
}

function safeName(title: string, ext: string) {
  const base = (title || 'дерево').replace(/[<>:"/\\|?*]+/g, '_').trim() || 'дерево'
  return `${base}.${ext}`
}

function downloadDataUrl(dataUrl: string, filename: string) {
  const a = document.createElement('a')
  a.href = dataUrl
  a.download = filename
  a.click()
}

/** Normalize data URLs for PDF export (jsPDF inserts `;filename=…`). */
export function normalizeExportDataUrl(dataUrl: string): string {
  const m = String(dataUrl).match(/^data:([^;,]+)(?:;[^,]*)*;base64,([\s\S]+)$/i)
  if (!m) return dataUrl
  return `data:${m[1]};base64,${m[2]}`
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer)
  const chunk = 0x8000
  let binary = ''
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

async function withExportLightTheme<T>(viewportEl: HTMLElement, run: () => Promise<T>): Promise<T> {
  const flowRoot = viewportEl.closest('.react-flow') as HTMLElement | null
  const targets = [viewportEl, flowRoot].filter((el): el is HTMLElement => Boolean(el))
  for (const el of targets) el.classList.add(EXPORT_CLASS)
  // Let the browser apply CSS before html-to-image clones computed styles.
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
  try {
    return await run()
  } finally {
    for (const el of targets) el.classList.remove(EXPORT_CLASS)
  }
}

export async function renderTreePng(
  nodes: Node<CanvasFlowData>[],
  options?: { pixelRatio?: number },
): Promise<{ dataUrl: string; width: number; height: number }> {
  if (!nodes.length) throw new Error('Нет узлов для экспорта')

  const viewportEl = document.querySelector('.react-flow__viewport') as HTMLElement | null
  if (!viewportEl) throw new Error('Холст дерева не найден')

  const bounds = measureCanvasBounds(viewportEl) ?? getNodesBounds(nodes)
  if (bounds.width < 1 || bounds.height < 1) throw new Error('Не удалось определить размеры дерева')

  // Fit the whole tree on one sheet: scale the content (never up) and add a margin
  // in output pixels so that nothing touches the edge.
  const zoom = Math.min(1, MAX_SIDE / bounds.width, MAX_SIDE / bounds.height)
  const width = Math.max(1, Math.round(bounds.width * zoom) + PADDING * 2)
  const height = Math.max(1, Math.round(bounds.height * zoom) + PADDING * 2)
  const x = PADDING - bounds.x * zoom
  const y = PADDING - bounds.y * zoom

  // A3+ sheets can exceed the browser canvas limits at pixelRatio 2.
  const requested = options?.pixelRatio ?? 2
  const pixelRatio = Math.max(
    1,
    Math.min(
      requested,
      MAX_CANVAS_SIDE / width,
      MAX_CANVAS_SIDE / height,
      Math.sqrt(MAX_CANVAS_AREA / (width * height)),
    ),
  )

  const dataUrl = await withExportLightTheme(viewportEl, () =>
    toPng(viewportEl, {
      backgroundColor: EXPORT_BG,
      width,
      height,
      pixelRatio,
      cacheBust: true,
      style: {
        width: `${width}px`,
        height: `${height}px`,
        transform: `translate(${x}px, ${y}px) scale(${zoom})`,
        transformOrigin: '0 0',
      },
      filter: (node) => {
        if (!(node instanceof HTMLElement)) return true
        return (
          !node.classList?.contains('react-flow__minimap') &&
          !node.classList?.contains('react-flow__controls') &&
          !node.classList?.contains('react-flow__panel') &&
          !node.classList?.contains('react-flow__handle')
        )
      },
    }),
  )

  return { dataUrl, width, height }
}

export async function exportTreePng(
  nodes: Node<CanvasFlowData>[],
  title: string,
  save?: (dataUrl: string, filename: string) => void | Promise<void>,
) {
  const { dataUrl } = await renderTreePng(nodes)
  const filename = safeName(title, 'png')
  const normalized = normalizeExportDataUrl(dataUrl)
  if (save) await save(normalized, filename)
  else downloadDataUrl(normalized, filename)
  return filename
}

export async function exportTreePdf(
  nodes: Node<CanvasFlowData>[],
  title: string,
  save?: (dataUrl: string, filename: string) => void | Promise<void>,
) {
  const { dataUrl, width, height } = await renderTreePng(nodes, { pixelRatio: 2 })
  const orient = width >= height ? 'landscape' : 'portrait'
  const pdf = new jsPDF({
    orientation: orient,
    unit: 'px',
    format: [width, height],
    hotfixes: ['px_scaling'],
  })
  pdf.addImage(dataUrl, 'PNG', 0, 0, width, height, undefined, 'FAST')
  const filename = safeName(title, 'pdf')
  // Prefer a clean data URL — jsPDF's datauristring includes `;filename=generated.pdf`
  // which broke Electron's export saver.
  const pdfDataUrl = `data:application/pdf;base64,${arrayBufferToBase64(pdf.output('arraybuffer'))}`
  if (save) await save(pdfDataUrl, filename)
  else pdf.save(filename)
  return filename
}
