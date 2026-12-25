import type { SourceLanguage } from "./language"
import type { PageSegment } from "./segments"

export interface Box {
  x: number
  y: number
  width: number
  height: number
}

export type RegionKind = "bubble" | "text" | "free"

export interface RecognizedRegion {
  kind: RegionKind
  score: number
  box: Box
}

export interface RecognizedLine {
  box: Box
  text: string
  background: string
}

export interface RecognizedPage {
  width: number
  height: number
  regions: RecognizedRegion[]
  lines: RecognizedLine[]
}

export interface SpeechBlock {
  id: string
  text: string
  vertical: boolean
  box: Box
  background: string
}

const KIND_PRIORITY: Record<RegionKind, number> = { bubble: 0, text: 1, free: 2 }
const DUPLICATE_OVERLAP = 0.7
const RUBY_RATIO = 0.6
const VERTICAL_BUBBLE_INSET = 0.78
const HORIZONTAL_BUBBLE_INSET = 0.7
const TEXT_PADDING = 6
const PAPER = "#ffffff"
const PAPER_CHANNEL = 230
export const MIN_FONT = 6
export const MAX_FONT = 22
const READABLE = /[\p{L}\p{N}]/u
const KANA_ONLY = /^[\p{Script=Hiragana}\p{Script=Katakana}ー]+$/u
const NARRATION: Record<SourceLanguage, RegExp> = {
  ja: /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u,
  en: /^(?!.*(?:https?:|www\.|\.(?:com|net|org|to|io|me)\b)).*\p{Script=Latin}/iu,
  ko: /\p{Script=Hangul}/u,
}
const LINE_SEPARATOR: Record<SourceLanguage, string> = { ja: "", en: " ", ko: " " }

function corrected(text: string, language: SourceLanguage): string {
  return language === "ko" ? text.replace(/[\u110fコ]/g, "ㅋ") : text
}

function right(box: Box): number {
  return box.x + box.width
}

function bottom(box: Box): number {
  return box.y + box.height
}

function area(box: Box): number {
  return Math.max(0, box.width) * Math.max(0, box.height)
}

function fromEdges(x0: number, y0: number, x1: number, y1: number): Box {
  return { x: x0, y: y0, width: Math.max(0, x1 - x0), height: Math.max(0, y1 - y0) }
}

function intersect(a: Box, b: Box): Box {
  return fromEdges(Math.max(a.x, b.x), Math.max(a.y, b.y), Math.min(right(a), right(b)), Math.min(bottom(a), bottom(b)))
}

function union(a: Box, b: Box): Box {
  return fromEdges(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.max(right(a), right(b)), Math.max(bottom(a), bottom(b)))
}

function inflate(box: Box, amount: number): Box {
  return fromEdges(box.x - amount, box.y - amount, right(box) + amount, bottom(box) + amount)
}

function scaleFromCenter(box: Box, scale: number): Box {
  const width: number = box.width * scale
  const height: number = box.height * scale
  return { x: box.x + (box.width - width) / 2, y: box.y + (box.height - height) / 2, width, height }
}

function holdsCenter(outer: Box, inner: Box): boolean {
  const x: number = inner.x + inner.width / 2
  const y: number = inner.y + inner.height / 2
  return x >= outer.x && x <= right(outer) && y >= outer.y && y <= bottom(outer)
}

function containersOf(regions: RecognizedRegion[]): RecognizedRegion[] {
  const ordered: RecognizedRegion[] = [...regions].sort(
    (a, b) => KIND_PRIORITY[a.kind] - KIND_PRIORITY[b.kind] || b.score - a.score
  )
  const kept: RecognizedRegion[] = []
  for (const region of ordered) {
    const covered: boolean = kept.some(other =>
      region.kind === "bubble"
        ? area(intersect(other.box, region.box)) > DUPLICATE_OVERLAP * Math.min(area(other.box), area(region.box))
        : holdsCenter(other.box, region.box)
    )
    if (!covered) kept.push(region)
  }
  return kept
}

function isVertical(lines: RecognizedLine[]): boolean {
  return lines.reduce((sum, { box }) => sum + box.height - box.width, 0) > 0
}

function withoutRuby(lines: RecognizedLine[]): RecognizedLine[] {
  const vertical: boolean = isVertical(lines)
  const annotates = (ruby: Box, body: Box): boolean => {
    const thickness: number = vertical ? body.width : body.height
    if ((vertical ? ruby.width : ruby.height) >= RUBY_RATIO * thickness) return false
    const gap: number = vertical ? ruby.x - right(body) : body.y - bottom(ruby)
    const center: number = vertical ? ruby.y + ruby.height / 2 : ruby.x + ruby.width / 2
    const start: number = vertical ? body.y : body.x
    const end: number = vertical ? bottom(body) : right(body)
    return Math.abs(gap) < thickness / 2 && center >= start && center <= end
  }
  return lines.filter(line => !KANA_ONLY.test(line.text) || !lines.some(other => annotates(line.box, other.box)))
}

function clusterBy(lines: RecognizedLine[], start: (box: Box) => number, size: (box: Box) => number): RecognizedLine[][] {
  const groups: RecognizedLine[][] = []
  for (const line of lines) {
    const group = groups.find(items => {
      const other: Box = items[0].box
      const overlap: number =
        Math.min(start(other) + size(other), start(line.box) + size(line.box)) - Math.max(start(other), start(line.box))
      return overlap > 0.5 * Math.min(size(other), size(line.box))
    })
    if (group) group.push(line)
    else groups.push([line])
  }
  return groups
}

function readingOrder(lines: RecognizedLine[], vertical: boolean): RecognizedLine[] {
  if (vertical) {
    return clusterBy(lines, box => box.x, box => box.width)
      .sort((a, b) => b[0].box.x - a[0].box.x)
      .flatMap(column => column.sort((a, b) => a.box.y - b.box.y))
  }
  return clusterBy(lines, box => box.y, box => box.height)
    .sort((a, b) => a[0].box.y - b[0].box.y)
    .flatMap(row => row.sort((a, b) => a.box.x - b.box.x))
}

function largest(lines: RecognizedLine[]): RecognizedLine {
  return lines.reduce((best, line) => (area(line.box) > area(best.box) ? line : best))
}

function bubbleBackground(lines: RecognizedLine[]): string {
  const color: string = largest(lines).background
  const isPaper: boolean = [1, 3, 5].every(at => parseInt(color.slice(at, at + 2), 16) >= PAPER_CHANNEL)
  return isPaper ? PAPER : color
}

export function blocksOnPage(blocks: SpeechBlock[], segment: PageSegment): SpeechBlock[] {
  const { id, top, bottom, ownedFrom, ownedTo } = segment
  return blocks
    .map(block => ({
      ...block,
      id: `${id}:${block.id}`,
      box: { ...block.box, y: top + block.box.y * (bottom - top), height: block.box.height * (bottom - top) },
    }))
    .filter(({ box }) => {
      const center: number = box.y + box.height / 2
      return center >= ownedFrom && (center < ownedTo || ownedTo === 1)
    })
}

export function speechBlocks(page: RecognizedPage, language: SourceLanguage): SpeechBlock[] {
  const containers: RecognizedRegion[] = containersOf(page.regions)
  const groups: Map<number, RecognizedLine[]> = new Map()
  for (const line of page.lines) {
    let owner: number = -1
    containers.forEach(({ box }, index) => {
      if (holdsCenter(box, line.box) && (owner < 0 || area(box) < area(containers[owner].box))) owner = index
    })
    if (owner >= 0) groups.set(owner, [...(groups.get(owner) ?? []), line])
  }

  const blocks: SpeechBlock[] = []
  for (const [owner, lines] of groups) {
    const container: RecognizedRegion = containers[owner]
    const free: boolean = container.kind === "free"
    const body: RecognizedLine[] = free ? withoutRuby(lines) : lines
    const text: string = readingOrder(body, language === "ja" && isVertical(body))
      .map(line => corrected(line.text, language))
      .join(LINE_SEPARATOR[language])
    if (!(free ? NARRATION[language] : READABLE).test(text)) continue
    const bounds: Box = inflate(lines.map(line => line.box).reduce(union), TEXT_PADDING)
    const vertical: boolean = language === "ja" && isVertical(lines)
    const inset: number = vertical ? VERTICAL_BUBBLE_INSET : HORIZONTAL_BUBBLE_INSET
    const cover: Box = free ? bounds : union(bounds, scaleFromCenter(container.box, inset))
    const box: Box = intersect(cover, { x: 0, y: 0, width: page.width, height: page.height })
    blocks.push({
      id: String(owner),
      text,
      vertical,
      background: free ? largest(lines).background : bubbleBackground(lines),
      box: {
        x: box.x / page.width,
        y: box.y / page.height,
        width: box.width / page.width,
        height: box.height / page.height,
      },
    })
  }
  return blocks.sort((a, b) => a.box.y - b.box.y || b.box.x - a.box.x)
}
