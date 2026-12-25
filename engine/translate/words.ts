import type { LocaleId } from "../../i18n"

const segmenters: Map<LocaleId, Intl.Segmenter> = new Map()

function segmenterFor(locale: LocaleId): Intl.Segmenter {
  const known: Intl.Segmenter = segmenters.get(locale) ?? new Intl.Segmenter(locale, { granularity: "word" })
  segmenters.set(locale, known)
  return known
}

export function wordStarts(text: string, locale: LocaleId): number[] {
  return Array.from(segmenterFor(locale).segment(text), segment => segment.index)
}
