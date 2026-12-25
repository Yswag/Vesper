export type SourceLanguage = "ja" | "en" | "ko"

export const SOURCE_LANGUAGES: SourceLanguage[] = ["ja", "en", "ko"]

export function isSourceLanguage(value: unknown): value is SourceLanguage {
  return SOURCE_LANGUAGES.some(language => language === value)
}

export function detectSourceLanguage(codes: string[]): SourceLanguage | null {
  const bases: Set<string> = new Set(codes.map(code => code.toLowerCase().split(/[-_]/)[0]))
  const [only] = bases
  return bases.size === 1 && isSourceLanguage(only) ? only : null
}
