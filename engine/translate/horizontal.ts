import type { LocaleId } from "../../i18n"
import { MAX_FONT } from "./layout"
import { wordStarts } from "./words"

export interface HorizontalLayout {
  fontSize: number
  lineHeight: number
  lines: string[]
  width: number
  height: number
}

export function textSize({ lines, fontSize, lineHeight }: HorizontalLayout, measure: MeasureText = estimateWidth) {
  return { width: Math.max(...lines.map(measure), 0) * fontSize, height: lines.length * lineHeight }
}

export type MeasureText = (text: string) => number

interface Token {
  text: string
  width: number
  space: boolean
}

const MIN_FONT = 8
const FONT_STEP = 0.5
const LINE_HEIGHT = 1.22
const WIDTH_MARGIN = 1.06
const WHOLE_WORD_FONT_RATIO = 0.85
const BALANCE_STEP = 0.25

const TOKEN = /\s+|[\p{Ps}\p{Pi}"…]*(?:[\p{Script=Latin}\p{N}'’-]+|\S)[\p{Pe}\p{Pf}\p{Po}]*/gu

const GLYPH_WIDTHS: [RegExp, number][] = [
  [/[iljI.,'’!:;|]/, 0.3],
  [/[ftr()[\]"“”\s-]/, 0.4],
  [/[mwMW]/, 0.9],
  [/[A-Z]/, 0.7],
  [/[\p{Script=Latin}\p{N}?]/u, 0.6],
]

function glyphWidth(char: string): number {
  return GLYPH_WIDTHS.find(([pattern]) => pattern.test(char))?.[1] ?? 1
}

function estimateWidth(text: string): number {
  return [...text].reduce((sum, char) => sum + glyphWidth(char), 0)
}

function wrap(tokens: Token[], capacity: number): string[] {
  const lines: string[] = []
  let line: string = ""
  let used: number = 0
  for (const token of tokens) {
    if (line && !token.space && used + token.width > capacity) {
      lines.push(line.trimEnd())
      line = ""
      used = 0
    }
    if (!line && token.space) continue
    line += token.text
    used += token.width
  }
  if (line) lines.push(line.trimEnd())
  return lines
}

function balanced(tokens: Token[], capacity: number, widest: number): string[] {
  const greedy: string[] = wrap(tokens, capacity)
  let best: string[] = greedy
  for (let narrower: number = capacity - BALANCE_STEP; narrower >= widest; narrower -= BALANCE_STEP) {
    const lines: string[] = wrap(tokens, narrower)
    if (lines.length > greedy.length) break
    best = lines
  }
  return best
}

function characterRuns(text: string): string[] {
  return text.match(TOKEN) ?? [text]
}

function wordRuns(text: string, locale: LocaleId): string[] {
  const starts: Set<number> = new Set(wordStarts(text, locale))
  const runs: string[] = []
  let at: number = 0
  for (const run of characterRuns(text)) {
    const continues: boolean = runs.length > 0 && !starts.has(at) && !!run.trim() && !!runs[runs.length - 1].trim()
    if (continues) runs[runs.length - 1] += run
    else runs.push(run)
    at += run.length
  }
  return runs
}

function fit(runs: string[], width: number, height: number, measure: MeasureText): HorizontalLayout {
  const tokens: Token[] = runs.map(run => ({ text: run, width: measure(run) * WIDTH_MARGIN, space: !run.trim() }))
  const widest: number = Math.max(...tokens.map(token => (token.space ? 0 : token.width)))
  for (let fontSize: number = MAX_FONT; fontSize >= MIN_FONT; fontSize -= FONT_STEP) {
    if (widest * fontSize > width) continue
    const lines: string[] = balanced(tokens, width / fontSize, widest)
    const lineHeight: number = fontSize * LINE_HEIGHT
    if (lines.length * lineHeight <= height) return { fontSize, lineHeight, lines, width, height }
  }
  const needed: number = Math.max(width, widest * MIN_FONT)
  const lines: string[] = wrap(tokens, needed / MIN_FONT)
  return {
    fontSize: MIN_FONT,
    lineHeight: MIN_FONT * LINE_HEIGHT,
    lines,
    width: needed,
    height: Math.max(height, lines.length * MIN_FONT * LINE_HEIGHT),
  }
}

export function layoutHorizontal(
  text: string,
  width: number,
  height: number,
  locale: LocaleId,
  measure: MeasureText = estimateWidth
): HorizontalLayout {
  const loose: HorizontalLayout = fit(characterRuns(text), width, height, measure)
  if (!locale.startsWith("zh")) return loose
  const whole: HorizontalLayout = fit(wordRuns(text, locale), width, height, measure)
  const fits: boolean = whole.width <= loose.width && whole.height <= loose.height
  return fits && whole.fontSize >= loose.fontSize * WHOLE_WORD_FONT_RATIO ? whole : loose
}
