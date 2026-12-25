import { MAX_FONT } from "./layout"

export interface HorizontalLayout {
  fontSize: number
  lines: string[]
  width: number
  height: number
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

function textWidth(text: string): number {
  return [...text].reduce((sum, char) => sum + glyphWidth(char), 0) * WIDTH_MARGIN
}

function wrap(tokens: string[], capacity: number): string[] {
  const lines: string[] = []
  let line: string = ""
  for (const token of tokens) {
    if (line && textWidth((line + token).trimEnd()) > capacity) {
      lines.push(line.trimEnd())
      line = ""
    }
    line += line ? token : token.trimStart()
  }
  if (line.trim()) lines.push(line.trimEnd())
  return lines
}

export function layoutHorizontal(text: string, width: number, height: number): HorizontalLayout {
  const tokens: string[] = text.match(TOKEN) ?? [text]
  const widest: number = Math.max(...tokens.map(token => textWidth(token.trim())))
  for (let fontSize: number = MAX_FONT; fontSize >= MIN_FONT; fontSize -= FONT_STEP) {
    if (widest * fontSize > width) continue
    const lines: string[] = wrap(tokens, width / fontSize)
    if (lines.length * fontSize * LINE_HEIGHT <= height) return { fontSize, lines, width, height }
  }
  const needed: number = Math.max(width, widest * MIN_FONT)
  const lines: string[] = wrap(tokens, needed / MIN_FONT)
  return {
    fontSize: MIN_FONT,
    lines,
    width: needed,
    height: Math.max(height, lines.length * MIN_FONT * LINE_HEIGHT),
  }
}
