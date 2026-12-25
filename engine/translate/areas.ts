import type { Box, SpeechBlock, VerticalRange } from "./layout"
import type { PageSegment } from "./segments"

export interface PageEdges {
  top: boolean
  bottom: boolean
}

export interface SegmentArea {
  kind: "segment"
  id: string
  segment: PageSegment
  pageWidths: number
  seams: PageEdges
}

export interface SeamArea {
  kind: "seam"
  id: "seam"
  upperWidths: number
  lowerWidths: number
  avoid: Box[]
}

export type PageArea = SegmentArea | SeamArea

export interface AreaBlocks {
  blocks: SpeechBlock[]
  touches: PageEdges
}

const SEAM_PART_WIDTHS = 0.8
const EDGE_WIDTHS = 0.015
const NEAR_SEAM_WIDTHS = 0.04
const DUPLICATE_OVERLAP = 0.3

export function segmentArea(segment: PageSegment, pageWidths: number, seams: PageEdges): SegmentArea {
  return { kind: "segment", id: segment.id, segment, pageWidths, seams }
}

export function seamArea(upperWidths: number, lowerWidths: number, avoid: Box[]): SeamArea {
  return { kind: "seam", id: "seam", upperWidths, lowerWidths, avoid }
}

export function piecesOf(area: PageArea): VerticalRange[] {
  if (area.kind === "segment") return [{ top: area.segment.top, bottom: area.segment.bottom }]
  return [
    { top: 1 - Math.min(1, SEAM_PART_WIDTHS / area.upperWidths), bottom: 1 },
    { top: 0, bottom: Math.min(1, SEAM_PART_WIDTHS / area.lowerWidths) },
  ]
}

function mapped(box: Box, map: (y: number) => number): Box {
  const top: number = map(box.y)
  return { ...box, y: top, height: map(box.y + box.height) - top }
}

function remapped(block: SpeechBlock, prefix: string, map: (y: number) => number): SpeechBlock {
  return {
    ...block,
    id: `${prefix}:${block.id}`,
    reach: { top: map(block.reach.top), bottom: map(block.reach.bottom) },
    box: mapped(block.box, map),
    source: mapped(block.source, map),
  }
}

function overlaps(a: Box, b: Box): boolean {
  const width: number = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
  const height: number = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
  if (width <= 0 || height <= 0) return false
  return width * height > DUPLICATE_OVERLAP * Math.min(a.width * a.height, b.width * b.height)
}

function segmentBlocks(found: SpeechBlock[], { id, segment, pageWidths, seams }: SegmentArea): AreaBlocks {
  const { top, bottom, ownedFrom, ownedTo } = segment
  const touches: PageEdges = { top: false, bottom: false }
  const blocks: SpeechBlock[] = found
    .map(block => remapped(block, id, y => top + y * (bottom - top)))
    .filter(({ box, reach }) => {
      const center: number = box.y + box.height / 2
      if (center < ownedFrom || (center >= ownedTo && ownedTo !== 1)) return false
      const onTop: boolean = seams.top && reach.top * pageWidths <= EDGE_WIDTHS
      const onBottom: boolean = seams.bottom && (1 - reach.bottom) * pageWidths <= EDGE_WIDTHS
      touches.top ||= onTop
      touches.bottom ||= onBottom
      return !onTop && !onBottom
    })
  return { blocks, touches }
}

function seamBlocks(found: SpeechBlock[], area: SeamArea): AreaBlocks {
  const [upper, lower] = piecesOf(area)
  const above: number = (upper.bottom - upper.top) * area.upperWidths
  const total: number = above + (lower.bottom - lower.top) * area.lowerWidths
  const blocks: SpeechBlock[] = found
    .filter(({ reach }) => reach.top * total - above < NEAR_SEAM_WIDTHS && reach.bottom * total - above > -NEAR_SEAM_WIDTHS)
    .map(block => remapped(block, area.id, y => 1 + (y * total - above) / area.upperWidths))
    .filter(({ box }) => !area.avoid.some(other => overlaps(box, other)))
  return { blocks, touches: { top: false, bottom: false } }
}

export function blocksInArea(found: SpeechBlock[], area: PageArea): AreaBlocks {
  return area.kind === "segment" ? segmentBlocks(found, area) : seamBlocks(found, area)
}

export function onPageBelow<T extends { box: Box; source: Box }>(block: T, upperWidths: number, lowerWidths: number): T {
  const map = (y: number): number => ((y - 1) * upperWidths) / lowerWidths
  return { ...block, box: mapped(block.box, map), source: mapped(block.source, map) }
}

export function onPageAbove<T extends { box: Box; source: Box }>(block: T, upperWidths: number, lowerWidths: number): T {
  const map = (y: number): number => 1 + (y * lowerWidths) / upperWidths
  return { ...block, box: mapped(block.box, map), source: mapped(block.source, map) }
}
