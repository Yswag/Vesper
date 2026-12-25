import { MAX_FONT } from "./layout"

export interface HorizontalLayout {
  fontSize: number
  lineHeight: number
  lines: string[]
  width: number
  height: number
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

export function layoutHorizontal(
  text: string,
  width: number,
  height: number,
  measure: MeasureText = estimateWidth
): HorizontalLayout {
  const tokens: Token[] = (text.match(TOKEN) ?? [text]).map(token => ({
    text: token,
    width: measure(token) * WIDTH_MARGIN,
    space: !token.trim(),
  }))
  const widest: number = Math.max(...tokens.map(token => (token.space ? 0 : token.width)))
  for (let fontSize: number = MAX_FONT; fontSize >= MIN_FONT; fontSize -= FONT_STEP) {
    if (widest * fontSize > width) continue
    const lines: string[] = wrap(tokens, width / fontSize)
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
