import {
  Canvas,
  Rectangle,
  VStack,
  ZStack,
  useEffect,
  useMemo,
  useState,
  type CanvasRenderingContext,
  type Font,
} from "scripting"

import type { ChapterSession } from "../app/comic"
import type { PageTranslations } from "../app/pageTranslation"
import type { SlotHalf } from "../engine/pageslots"
import {
  segmentPage,
  type BlockPlacement,
  type MeasureText,
  type PageSegment,
  type PlacementFrame,
  type TranslatedPage,
} from "../engine/translate/index"
import type { LocaleId } from "../i18n"

const FONT_NAMES: Record<LocaleId, string> = {
  "zh-Hant": "PingFangTC-Medium",
  "zh-Hans": "PingFangSC-Medium",
  en: "HelveticaNeue-Medium",
}
const MEASURE_SIZE = 100
const COMPACT_WIDTH = 1.6
const VISIBLE_THRESHOLD = 0.05

interface KnownPlacements {
  key: string
  placed: BlockPlacement[]
}

const knownPlacements: WeakMap<TranslatedPage, KnownPlacements> = new WeakMap()

function placementsOf(page: TranslatedPage, frame: PlacementFrame, measure: MeasureText): BlockPlacement[] {
  const key: string = `${frame.width}|${frame.height}|${frame.half ?? ""}`
  const known: KnownPlacements | undefined = knownPlacements.get(page)
  if (known?.key === key) return known.placed
  const placed: BlockPlacement[] = page.place(frame, measure)
  knownPlacements.set(page, { key, placed })
  return placed
}

function fontOf(name: string, size: number): Font {
  return { name, size } as unknown as Font
}

function measureWith(ctx: CanvasRenderingContext, fontName: string): MeasureText {
  return text => {
    ctx.font = fontOf(fontName, MEASURE_SIZE)
    return ctx.measureText(text).width / MEASURE_SIZE
  }
}

function tracePanel(ctx: CanvasRenderingContext, { panel, radius }: BlockPlacement): void {
  const right: number = panel.x + panel.width
  const bottom: number = panel.y + panel.height
  ctx.beginPath()
  ctx.moveTo(panel.x + radius, panel.y)
  ctx.arcTo(right, panel.y, right, bottom, radius)
  ctx.arcTo(right, bottom, panel.x, bottom, radius)
  ctx.arcTo(panel.x, bottom, panel.x, panel.y, radius)
  ctx.arcTo(panel.x, panel.y, right, panel.y, radius)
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

export function TranslationOverlay({ pages, width, height, half }: {
  pages: TranslatedPage[]
  width: number
  height: number
  half?: SlotHalf
}) {
  const fontName: string = FONT_NAMES[pages[0].target]
  return (
    <Canvas
      opaque={false}
      allowsHitTesting={false}
      frame={{ width, height }}
      draw={ctx => {
        const measure: MeasureText = measureWith(ctx, fontName)
        const placements: BlockPlacement[] = pages.flatMap(page => placementsOf(page, { width, height, half }, measure))
        ctx.textAlign = "center"
        ctx.textBaseline = "middle"
        for (const placed of placements) drawBlock(ctx, placed, fontName)
      }}
    />
  )
}

function SegmentMarker({ height, onVisible }: { height: number; onVisible: (visible: boolean) => void }) {
  useEffect(() => () => onVisible(false), [])
  return (
    <Rectangle
      fill="clear"
      frame={{ maxWidth: "infinity", height }}
      onScrollVisibilityChange={{ threshold: VISIBLE_THRESHOLD, onChanged: onVisible }}
    />
  )
}

function samePages(a: TranslatedPage[], b: TranslatedPage[]): boolean {
  return a.length === b.length && a.every((page, at) => page === b[at])
}

export function PageTranslationLayer({ translations, session, index, width, height, half }: {
  translations: PageTranslations
  session: ChapterSession
  index: number
  width: number
  height: number
  half?: SlotHalf
}) {
  const [pages, setPages] = useState<TranslatedPage[]>(() => translations.pagesOf(session, index))
  const aspect: number | null = session.aspectOf(index)
  const segments: PageSegment[] = useMemo(() => (aspect ? segmentPage(aspect) : []), [aspect])
  useEffect(() => {
    const sync = (): void => {
      const next: TranslatedPage[] = translations.pagesOf(session, index)
      setPages(previous => (samePages(previous, next) ? previous : next))
    }
    sync()
    return translations.subscribe(sync)
  }, [translations, session, index])
  const translated: TranslatedPage[] = useMemo(() => pages.filter(page => page.blocks.length > 0), [pages])
  return (
    <ZStack frame={{ width, height }} allowsHitTesting={false}>
      <VStack spacing={0}>
        {segments.map(segment => (
          <SegmentMarker
            key={segment.id}
            height={(segment.ownedTo - segment.ownedFrom) * height}
            onVisible={visible => translations.setVisible(session, index, segment.id, visible)}
          />
        ))}
      </VStack>
      {translated.length > 0 ? (
        <TranslationOverlay key="text" pages={translated} width={width} height={height} half={half} />
      ) : null}
    </ZStack>
  )
}
