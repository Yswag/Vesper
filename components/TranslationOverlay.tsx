import { Canvas, useEffect, useMemo, useState, type CanvasRenderingContext, type Font } from "scripting"

import type { ChapterSession } from "../app/comic"
import type { PageTranslations } from "../app/pageTranslation"
import type { SlotHalf } from "../engine/pageslots"
import type { BlockPlacement, MeasureText, TranslatedPage } from "../engine/translate/index"
import type { LocaleId } from "../i18n"

const FONT_NAMES: Record<LocaleId, string> = {
  "zh-Hant": "PingFangTC-Medium",
  "zh-Hans": "PingFangSC-Medium",
  en: "HelveticaNeue-Medium",
}
const MEASURE_SIZE = 100
const COMPACT_WIDTH = 1.6

function fontOf(name: string, size: number): Font {
  return { name, size } as unknown as Font
}

function measureWith(ctx: CanvasRenderingContext, fontName: string): MeasureText {
  return text => {
    ctx.font = fontOf(fontName, MEASURE_SIZE)
    return ctx.measureText(text).width / MEASURE_SIZE
  }
}

function tracePanel(ctx: CanvasRenderingContext, { box, radius }: BlockPlacement): void {
  const right: number = box.x + box.width
  const bottom: number = box.y + box.height
  ctx.beginPath()
  ctx.moveTo(box.x + radius, box.y)
  ctx.arcTo(right, box.y, right, bottom, radius)
  ctx.arcTo(right, bottom, box.x, bottom, radius)
  ctx.arcTo(box.x, bottom, box.x, box.y, radius)
  ctx.arcTo(box.x, box.y, right, box.y, radius)
  ctx.closePath()
}

function drawBlock(ctx: CanvasRenderingContext, placed: BlockPlacement, fontName: string): void {
  const { box, text } = placed
  const centerX: number = box.x + box.width / 2
  const centerY: number = box.y + box.height / 2
  ctx.fillStyle = placed.background
  tracePanel(ctx, placed)
  ctx.fill()
  ctx.fillStyle = placed.ink

  if (text.kind === "rows") {
    const { fontSize, lineHeight, lines } = text.layout
    ctx.font = fontOf(fontName, fontSize)
    const top: number = centerY - ((lines.length - 1) * lineHeight) / 2
    lines.forEach((line, row) => ctx.fillText(line, centerX, top + row * lineHeight))
    return
  }

  const { fontSize, columnWidth, cellHeight, columns } = text.layout
  const longest: number = Math.max(...columns.map(column => column.reduce((sum, cell) => sum + cell.length, 0)), 0)
  const top: number = centerY - (longest * cellHeight) / 2
  columns.forEach((column, at) => {
    const x: number = centerX + ((columns.length - 1) / 2 - at) * columnWidth
    let y: number = top
    for (const cell of column) {
      const height: number = cell.length * cellHeight
      const scale: number = cell.kind === "compact" ? Math.min(1, COMPACT_WIDTH / cell.text.length) : 1
      ctx.font = fontOf(fontName, fontSize * scale)
      if (cell.kind === "rotated") {
        ctx.save()
        ctx.translate(x, y + height / 2)
        ctx.rotate(Math.PI / 2)
        ctx.fillText(cell.text, 0, 0)
        ctx.restore()
      } else {
        ctx.fillText(cell.text, x, y + height / 2)
      }
      y += height
    }
  })
}

export function TranslationOverlay({ page, width, height, half }: {
  page: TranslatedPage
  width: number
  height: number
  half?: SlotHalf
}) {
  const fontName: string = FONT_NAMES[page.target]
  const placementsFor = useMemo(() => {
    let placed: BlockPlacement[] | null = null
    return (measure: MeasureText): BlockPlacement[] => (placed ??= page.place({ width, height, half }, measure))
  }, [page, width, height, half])
  return (
    <Canvas
      opaque={false}
      allowsHitTesting={false}
      frame={{ width, height }}
      draw={ctx => {
        const placements: BlockPlacement[] = placementsFor(measureWith(ctx, fontName))
        ctx.textAlign = "center"
        ctx.textBaseline = "middle"
        for (const placed of placements) drawBlock(ctx, placed, fontName)
      }}
    />
  )
}

export function PageTranslationLayer({ translations, session, index, width, height, half }: {
  translations: PageTranslations
  session: ChapterSession
  index: number
  width: number
  height: number
  half?: SlotHalf
}) {
  const [page, setPage] = useState<TranslatedPage | null>(() => translations.pageOf(session, index))
  useEffect(() => {
    const sync = (): void => setPage(translations.pageOf(session, index))
    sync()
    return translations.subscribe(sync)
  }, [translations, session, index])
  return page && page.blocks.length > 0 ? (
    <TranslationOverlay page={page} width={width} height={height} half={half} />
  ) : null
}
