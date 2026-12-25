import { detectSourceLanguage, type SourceLanguage } from "../engine/translate/index"
import { findSource, type InstalledSource } from "../sources/registry"

const FALLBACK: SourceLanguage = "ja"

export function languagesOfSource({ language, settingsSpec, stored }: InstalledSource): string[] {
  if (language) return [language]
  const chosen: unknown = stored.settings?.languages
  const codes: unknown[] = Array.isArray(chosen) && chosen.length ? chosen : settingsSpec?.defaultLanguages ?? []
  return codes.filter((code): code is string => typeof code === "string")
}

export function automaticLanguage(sourceKey: string): SourceLanguage {
  const source: InstalledSource | undefined = findSource(sourceKey)
  return (source && detectSourceLanguage(languagesOfSource(source))) ?? FALLBACK
}
