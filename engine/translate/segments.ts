export interface PageSegment {
  id: string
  top: number
  bottom: number
  ownedFrom: number
  ownedTo: number
  widths: number
}

const WHOLE_PAGE_RATIO = 2.2
const MAX_SEGMENT_RATIO = 1.8
const OVERLAP_RATIO = 0.4

export function segmentPage(aspect: number): PageSegment[] {
  const height: number = 1 / aspect
  const count: number =
    height < WHOLE_PAGE_RATIO ? 1 : Math.ceil((height - OVERLAP_RATIO) / (MAX_SEGMENT_RATIO - OVERLAP_RATIO))
  const size: number = (height + (count - 1) * OVERLAP_RATIO) / count
  return Array.from({ length: count }, (_, at): PageSegment => {
    const top: number = at * (size - OVERLAP_RATIO)
    const first: boolean = at === 0
    const last: boolean = at === count - 1
    return {
      id: `${at + 1}/${count}`,
      top: first ? 0 : top / height,
      bottom: last ? 1 : (top + size) / height,
      ownedFrom: first ? 0 : (top + OVERLAP_RATIO / 2) / height,
      ownedTo: last ? 1 : (top + size - OVERLAP_RATIO / 2) / height,
      widths: size,
    }
  })
}
