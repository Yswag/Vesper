import type { LocaleId } from "../../i18n"
import { log } from "../log"
import type { MeasureText } from "./horizontal"
import { blocksOnPage, speechBlocks, type RecognizedPage, type SpeechBlock } from "./layout"
import { translateModels } from "./models"
import { placeBlocks, type BlockPlacement, type PlacementFrame, type TranslatedBlock } from "./placement"
import { createPageRecognizer, type PageRecognizer } from "./recognizer"
import { translateResults, translationKey, type PageKey, type ResultStore, type StoredTranslation } from "./store"
import { createTranslator, type PageTranslator, type TranslationBackend } from "./translators"

export interface TranslatedPage {
  target: LocaleId
  blocks: TranslatedBlock[]
  place(frame: PlacementFrame, measure?: MeasureText): BlockPlacement[]
}

export interface TranslateRequest {
  page: PageKey
  loadImage: () => Promise<Data>
  target: LocaleId
  backend: TranslationBackend
  isCancelled?: () => boolean
}

export interface PagePipeline {
  translatePage(request: TranslateRequest): Promise<TranslatedPage | null>
  dispose(): Promise<void>
}

export interface PagePipelineOptions {
  recognizer?: PageRecognizer
  store?: ResultStore
  translatorOf?: (backend: TranslationBackend) => PageTranslator
}

function translatedPage(blocks: TranslatedBlock[], target: LocaleId): TranslatedPage {
  return { target, blocks, place: (frame, measure) => placeBlocks(blocks, frame, target, measure) }
}

function matches(stored: StoredTranslation, source: string[]): boolean {
  return stored.texts.length === source.length && JSON.stringify(stored.source) === JSON.stringify(source)
}

export function createPagePipeline({
  recognizer = createPageRecognizer({ models: translateModels }),
  store = translateResults,
  translatorOf = createTranslator,
}: PagePipelineOptions = {}): PagePipeline {
  const translating: Map<string, Promise<string[]>> = new Map()
  let recognizing: Promise<unknown> = Promise.resolve()

  function recognize({ page, loadImage, isCancelled }: TranslateRequest): Promise<RecognizedPage | null> {
    const task: Promise<RecognizedPage | null> = recognizing.then(async () => {
      if (isCancelled?.()) return null
      const stored: RecognizedPage | null = await store.recognition(page)
      if (stored) return stored
      const started: number = Date.now()
      const result: RecognizedPage | null = await recognizer.recognize({
        image: await loadImage(),
        language: page.language,
        segment: page.segment,
        isCancelled,
      })
      log("debug", "translate", `辨識 ${Date.now() - started}ms`)
      if (result) await store.saveRecognition(page, result)
      return result
    })
    recognizing = task.catch(() => undefined)
    return task
  }

  async function translate({ page, target, backend }: TranslateRequest, source: string[]): Promise<string[]> {
    const translator: PageTranslator = translatorOf(backend)
    const stored: StoredTranslation | null = await store.translation(page, translator.id, target)
    if (stored && matches(stored, source)) return stored.texts

    const key: string = translationKey(page, translator.id, target)
    const pending: Promise<string[]> | undefined = translating.get(key)
    if (pending) return pending
    const task: Promise<string[]> = (async () => {
      const started: number = Date.now()
      const texts: string[] = await translator.translate(source, page.language, target)
      log("debug", "translate", `翻譯 ${source.length} 句 ${Date.now() - started}ms`)
      if (texts.length !== source.length) throw new Error("譯文數量與原文不符")
      await store.saveTranslation(page, translator.id, target, { source, texts })
      return texts
    })().finally(() => translating.delete(key))
    translating.set(key, task)
    return task
  }

  return {
    async translatePage(request: TranslateRequest): Promise<TranslatedPage | null> {
      const { language, segment } = request.page
      if (language === request.target) return translatedPage([], request.target)
      const recognized: RecognizedPage | null = await recognize(request)
      if (!recognized || request.isCancelled?.()) return null
      const blocks: SpeechBlock[] = blocksOnPage(speechBlocks(recognized, language), segment)
      if (!blocks.length) return translatedPage([], request.target)
      const texts: string[] = await translate(request, blocks.map(block => block.text))
      if (request.isCancelled?.()) return null
      return translatedPage(blocks.map((block, at) => ({ ...block, translated: texts[at] })), request.target)
    },
    dispose: () => recognizer.dispose(),
  }
}
