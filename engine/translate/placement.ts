import type { LocaleId } from "../../i18n"
import type { SlotHalf } from "../pageslots"
import { layoutHorizontal, textSize, type HorizontalLayout, type MeasureText } from "./horizontal"
import type { Box, SpeechBlock } from "./layout"
import { layoutVertical, type VerticalLayout } from "./vertical"

export interface TranslatedBlock extends SpeechBlock {
  translated: string
}

export type BlockText = { kind: "columns"; layout: VerticalLayout } | { kind: "rows"; layout: HorizontalLayout }

export interface BlockPlacement {
  id: string
  box: Box
  panel: Box
  radius: number
  background: string
  ink: string
  text: BlockText
}

export interface PlacementFrame {
  width: number
  height: number
  half?: SlotHalf
}

const TEXT_INSET = 3
const MAX_RADIUS = 10
const CROSSING_SLACK = 1
const RADIUS_RATIO = 0.25
const PANEL_PADDING = 4
const DARK_INK = "#000000"
const LIGHT_INK = "#ffffff"
const INK_THRESHOLD = 0.179

function luminance(color: string): number {
  const [r, g, b] = [1, 3, 5].map(at => {
    const value: number = parseInt(color.slice(at, at + 2), 16) / 255
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

export function inkOn(background: string): string {
  return luminance(background) > INK_THRESHOLD ? DARK_INK : LIGHT_INK
}

function centered(start: number, size: number, needed: number, limit: number): number {
  return Math.max(0, Math.min(limit - needed, start + (size - needed) / 2))
}

function centeredAcross(start: number, size: number, needed: number, limit: number): number {
  const crosses: boolean = start < -CROSSING_SLACK || start + size > limit + CROSSING_SLACK
  return crosses ? start + (size - needed) / 2 : centered(start, size, needed, limit)
}

function panelBehind(text: HorizontalLayout, box: Box, source: Box, measure?: MeasureText): Box {
  const size = textSize(text, measure)
  const centerX: number = box.x + box.width / 2
  const centerY: number = box.y + box.height / 2
  const left: number = Math.min(source.x, centerX - size.width / 2 - PANEL_PADDING)
  const top: number = Math.min(source.y, centerY - size.height / 2 - PANEL_PADDING)
  const right: number = Math.max(source.x + source.width, centerX + size.width / 2 + PANEL_PADDING)
  const bottom: number = Math.max(source.y + source.height, centerY + size.height / 2 + PANEL_PADDING)
  return { x: left, y: top, width: right - left, height: bottom - top }
}

function placeBlock(
  block: TranslatedBlock,
  page: { width: number; height: number },
  target: LocaleId,
  measure?: MeasureText
): BlockPlacement {
  const width: number = Math.max(1, block.box.width * page.width - TEXT_INSET * 2)
  const height: number = Math.max(1, block.box.height * page.height - TEXT_INSET * 2)
  const text: BlockText =
    block.vertical && target.startsWith("zh")
      ? { kind: "columns", layout: layoutVertical(block.translated, width, height, target) }
      : { kind: "rows", layout: layoutHorizontal(block.translated, width, height, target, measure) }
  const inner =
    text.kind === "columns"
      ? { width: Math.max(width, text.layout.columns.length * text.layout.columnWidth), height }
      : { width: text.layout.width, height: text.layout.height }
  const size = { width: inner.width + TEXT_INSET * 2, height: inner.height + TEXT_INSET * 2 }
  const box: Box = {
    x: centered(block.box.x * page.width, block.box.width * page.width, size.width, page.width),
    y: centeredAcross(block.box.y * page.height, block.box.height * page.height, size.height, page.height),
    ...size,
  }
  const source: Box = {
    x: block.source.x * page.width,
    y: block.source.y * page.height,
    width: block.source.width * page.width,
    height: block.source.height * page.height,
  }
  const panel: Box = text.kind === "rows" ? panelBehind(text.layout, box, source, measure) : box
  return {
    id: block.id,
    box,
    panel,
    radius: Math.min(MAX_RADIUS, Math.min(panel.width, panel.height) * RADIUS_RATIO),
    background: block.background,
    ink: inkOn(block.background),
    text,
  }
}

export function placeBlocks(
  blocks: TranslatedBlock[],
  { width, height, half }: PlacementFrame,
  target: LocaleId,
  measure?: MeasureText
): BlockPlacement[] {
  const page = { width: half ? width * 2 : width, height }
  const shift: number = half === "right" ? width : 0
  return blocks
    .map(block => placeBlock(block, page, target, measure))
    .map(placed => ({
      ...placed,
      box: { ...placed.box, x: placed.box.x - shift },
      panel: { ...placed.panel, x: placed.panel.x - shift },
    }))
    .filter(({ box }) => box.x < width && box.x + box.width > 0)
}
