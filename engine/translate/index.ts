import { translateModels } from "./models"
import type { PagePipeline, TranslatedPage, TranslateRequest } from "./pipeline"

export { onPageAbove, seamArea, segmentArea } from "./areas"
export { AiTranslationError } from "./errors"
export { detectSourceLanguage, isSourceLanguage, SOURCE_LANGUAGES } from "./language"
export { ModelsMissingError, translateModels } from "./models"
export { segmentPage } from "./segments"
export type { MeasureText } from "./horizontal"
export type { PageArea, PageEdges } from "./areas"
export type { SourceLanguage } from "./language"
export type { DownloadProgress, ModelState, ModelStore } from "./models"
export type { TranslatedPage, TranslateRequest } from "./pipeline"
export type { BlockPlacement, PlacementFrame, TranslatedBlock } from "./placement"
export type { PageSegment } from "./segments"
export type { PageKey } from "./store"
export type { AiModel, TranslationBackend } from "./translators"

let loading: Promise<PagePipeline> | null = null

function loadPipeline(): Promise<PagePipeline> {
  loading ??= import("./pipeline").then(
    module => module.createPagePipeline(),
    (error: unknown) => {
      loading = null
      throw error
    }
  )
  return loading
}

export async function translatePage(request: TranslateRequest): Promise<TranslatedPage | null> {
  const pipeline: PagePipeline = await loadPipeline()
  return pipeline.translatePage(request)
}

export async function disposeTranslateEngine(): Promise<void> {
  const pipeline: PagePipeline | null = await (loading?.catch(() => null) ?? null)
  await pipeline?.dispose()
}

export async function removeTranslateModels(): Promise<void> {
  await disposeTranslateEngine()
  await translateModels.remove()
}

export async function translateResultBytes(): Promise<number> {
  const { translateResults } = await import("./store")
  return translateResults.usage()
}

export async function clearTranslateResults(): Promise<void> {
  const { translateResults } = await import("./store")
  translateResults.clear()
}
