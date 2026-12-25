import type { PagePipeline, TranslatedBlock, TranslateRequest } from "./pipeline"

export { ModelsMissingError, translateModels } from "./models"
export type { ModelState } from "./models"
export type { TranslatedBlock, TranslateRequest } from "./pipeline"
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

export async function translatePage(request: TranslateRequest): Promise<TranslatedBlock[] | null> {
  const pipeline: PagePipeline = await loadPipeline()
  return pipeline.translatePage(request)
}

export async function disposeTranslateEngine(): Promise<void> {
  const pipeline: PagePipeline | null = await (loading?.catch(() => null) ?? null)
  await pipeline?.dispose()
}
