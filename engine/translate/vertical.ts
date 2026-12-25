import type { LocaleId } from "../../i18n"
import { MAX_FONT, MIN_FONT } from "./layout"

export type CellKind = "glyph" | "compact" | "rotated"

export interface VerticalCell {
  kind: CellKind
  text: string
  length: number
  startsWord: boolean
}

export interface VerticalLayout {
  fontSize: number
  columnWidth: number
  cellHeight: number
  columns: VerticalCell[][]
}

interface BreakPlan {
  columns: VerticalCell[][]
  splitsWord: boolean
  breaksRule: boolean
}

interface PlanStep {
  cost: number
  start: number
}

const COLUMN_PITCH = 1.18
const CELL_PITCH = 1.06
const LATIN_ADVANCE = 0.6
const FONT_STEP = 0.5
const WHOLE_WORD_FONT_RATIO = 0.85
const WORD_SPLIT_COST = 100
const FORBIDDEN_COST = 10_000

const TOKEN = /[!?]{2,3}|[0-9]+|[A-Za-z][A-Za-z'’-]*|\s+|./gsu
const NEVER_FIRST = new Set([..."，。、！？：；︙﹂﹄︶︾︸﹈"])
const NEVER_LAST = new Set([..."﹁﹃︵︽︷﹇"])

const VERTICAL_FORMS: Record<string, string> = {
  "「": "﹁",
  "」": "﹂",
  "『": "﹃",
  "』": "﹄",
  "（": "︵",
  "）": "︶",
  "(": "︵",
  ")": "︶",
  "《": "︽",
  "》": "︾",
  "{": "︷",
  "}": "︸",
  "[": "﹇",
  "]": "﹈",
  "—": "︱",
  "─": "︱",
  "–": "︱",
  "-": "︱",
  "!": "！",
  "?": "？",
  ",": "，",
  ".": "。",
  ":": "：",
  ";": "；",
}

function normalize(text: string): string {
  return text
    .replace(/[０-９Ａ-Ｚａ-ｚ！？]/g, char => String.fromCharCode(char.charCodeAt(0) - 0xfee0))
    .replace(/[…⋯‥]+|[.。・]{2,}/g, "︙")
}

function wordStarts(text: string, locale: LocaleId): Set<number> {
  const segments = new Intl.Segmenter(locale, { granularity: "word" }).segment(text)
  const starts: number[] = Array.from(segments, segment => segment.index)
  return new Set(starts.filter(at => at === 0 || !/[0-9]/.test(text[at - 1])))
}

function cellsOf(source: string, locale: LocaleId): VerticalCell[] {
  const text: string = normalize(source)
  const starts: Set<number> = wordStarts(text, locale)
  const cells: VerticalCell[] = []
  for (const match of text.matchAll(TOKEN)) {
    const token: string = match[0]
    const at: number = match.index ?? 0
    if (/^\s/.test(token)) continue
    if (/^[!?]{2,3}$/.test(token) || /^[0-9]{2,3}$/.test(token)) {
      cells.push({ kind: "compact", text: token, length: 1, startsWord: starts.has(at) })
    } else if (/^[A-Za-z]/.test(token) && token.length > 1) {
      cells.push({ kind: "rotated", text: token, length: token.length * LATIN_ADVANCE, startsWord: starts.has(at) })
    } else {
      let offset: number = at
      for (const char of token) {
        cells.push({ kind: "glyph", text: VERTICAL_FORMS[char] ?? char, length: 1, startsWord: starts.has(offset) })
        offset += char.length
      }
    }
  }
  return cells
}

function neverFirst(cell: VerticalCell): boolean {
  return NEVER_FIRST.has(cell.text) || (cell.kind === "compact" && /^[!?]/.test(cell.text))
}

function splitsNumber(cells: VerticalCell[], at: number): boolean {
  return !cells[at].startsWord && /^[0-9]$/.test(cells[at].text) && /^[0-9]$/.test(cells[at - 1].text)
}

function forbidsBreak(cells: VerticalCell[], at: number): boolean {
  return neverFirst(cells[at]) || NEVER_LAST.has(cells[at - 1].text) || splitsNumber(cells, at)
}

function breakCost(cells: VerticalCell[], at: number): number {
  if (at === 0) return 0
  if (forbidsBreak(cells, at)) return FORBIDDEN_COST
  return cells[at].startsWord ? 0 : WORD_SPLIT_COST
}

function planColumns(cells: VerticalCell[], capacity: number, maxColumns: number): BreakPlan | null {
  let previous: (PlanStep | null)[] = cells.map(() => null)
  previous.unshift({ cost: 0, start: 0 })
  const history: (PlanStep | null)[][] = []
  let best: { cost: number; count: number } | null = null

  for (let count: number = 1; count <= Math.min(maxColumns, cells.length); count++) {
    const current: (PlanStep | null)[] = previous.map(() => null)
    for (let start: number = 0; start < cells.length; start++) {
      const before: PlanStep | null = previous[start]
      if (!before) continue
      const base: number = before.cost + breakCost(cells, start)
      let used: number = 0
      for (let end: number = start + 1; end <= cells.length; end++) {
        used += cells[end - 1].length
        if (used > capacity && end > start + 1) break
        const cost: number = base + (Math.max(0, capacity - used) / capacity) ** 2
        const known: PlanStep | null = current[end]
        if (!known || cost < known.cost) current[end] = { cost, start }
      }
    }
    history.push(current)
    const last: PlanStep | null = current[cells.length]
    if (last && (!best || last.cost < best.cost)) best = { cost: last.cost, count }
    previous = current
  }
  if (!best) return null

  const columns: VerticalCell[][] = []
  let splitsWord: boolean = false
  let breaksRule: boolean = false
  let end: number = cells.length
  for (let count: number = best.count; count > 0; count--) {
    const start: number = history[count - 1][end]?.start ?? 0
    columns.unshift(cells.slice(start, end))
    if (start > 0) {
      if (forbidsBreak(cells, start)) breaksRule = true
      else if (!cells[start].startsWord) splitsWord = true
    }
    end = start
  }
  return { columns, splitsWord, breaksRule }
}

export function layoutVertical(text: string, width: number, height: number, locale: LocaleId): VerticalLayout {
  const cells: VerticalCell[] = cellsOf(text, locale)
  const longest: number = cells.reduce((max, cell) => Math.max(max, cell.length), 1)
  const metrics = (fontSize: number) => {
    const columnWidth: number = fontSize * COLUMN_PITCH
    const cellHeight: number = fontSize * CELL_PITCH
    return { fontSize, columnWidth, cellHeight, capacity: Math.max(1, Math.floor(height / cellHeight)) }
  }

  let largest: VerticalLayout | null = null
  for (let size: number = MAX_FONT; size >= MIN_FONT; size -= FONT_STEP) {
    if (largest && size < largest.fontSize * WHOLE_WORD_FONT_RATIO) break
    const { capacity, ...measure } = metrics(size)
    if (longest > capacity) continue
    const plan: BreakPlan | null = planColumns(cells, capacity, Math.floor(width / measure.columnWidth))
    if (!plan || plan.breaksRule) continue
    const layout: VerticalLayout = { ...measure, columns: plan.columns }
    if (!plan.splitsWord) return layout
    largest ??= layout
  }
  if (largest) return largest

  const { capacity, ...measure } = metrics(MIN_FONT)
  return { ...measure, columns: planColumns(cells, capacity, cells.length)?.columns ?? [] }
}
