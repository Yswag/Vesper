import type { LocaleId } from "../../i18n"
import { log } from "../log"
import { blocksInArea, onPageBelow, piecesOf, type PageArea, type PageEdges } from "./areas"
import type { MeasureText } from "./horizontal"
import { speechBlocks, type RecognizedPage } from "./layout"
import { translateModels } from "./models"
import { placeBlocks, type BlockPlacement, type PlacementFrame, type TranslatedBlock } from "./placement"
import { createPageRecognizer, type ImagePiece, type PageRecognizer } from "./recognizer"
import { translateResults, translationKey, type PageKey, type ResultStore, type StoredTranslation } from "./store"
import { createTranslator, type PageTranslator, type TranslationBackend } from "./translators"

export interface TranslatedPage {
  target: LocaleId
  blocks: TranslatedBlock[]
  touches: PageEdges
  below: TranslatedPage | null
  place(frame: PlacementFrame, measure?: MeasureText): BlockPlacement[]
}

export interface TranslateRequest {
  page: Omit<PageKey, "areaId">
  area: PageArea
  loadImages: () => Promise<Data[]>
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

const NO_EDGES: PageEdges = { top: false, bottom: false }

function translatedPage(
  blocks: TranslatedBlock[],
  target: LocaleId,
  touches: PageEdges = NO_EDGES,
  below: TranslatedPage | null = null
): TranslatedPage {
  return { target, blocks, touches, below, place: (frame, measure) => placeBlocks(blocks, frame, target, measure) }
}

function keyOf({ page, area }: TranslateRequest): PageKey {
  return { ...page, areaId: area.id }
}

function matches(stored: StoredTranslation, source: string[]): boolean {
  return stored.texts.length === source.length && JSON.stringify(stored.source) === JSON.stringify(source)
}

async function loadPieces(area: PageArea, loadImages: () => Promise<Data[]>): Promise<ImagePiece[]> {
  const images: Data[] = await loadImages()
  return piecesOf(area).map((range, at) => ({ ...range, image: images[at] }))
}

export function createPagePipeline({
  recognizer = createPageRecognizer({ models: translateModels }),
  store = translateResults,
  translatorOf = createTranslator,
}: PagePipelineOptions = {}): PagePipeline {
  const translating: Map<string, Promise<string[]>> = new Map()
  let recognizing: Promise<unknown> = Promise.resolve()

  function recognize(request: TranslateRequest): Promise<RecognizedPage | null> {
    const { area, loadImages, isCancelled } = request
    const page: PageKey = keyOf(request)
    const task: Promise<RecognizedPage | null> = recognizing.then(async () => {
      if (isCancelled?.()) return null
      const stored: RecognizedPage | null = await store.recognition(page)
      if (stored) return stored
      const started: number = Date.now()
      const result: RecognizedPage | null = await recognizer.recognize({
        pieces: await loadPieces(area, loadImages),
        language: page.language,
        isCancelled,
      })
      log("debug", "translate", `辨識 ${Date.now() - started}ms`)
      if (result) await store.saveRecognition(page, result)
      return result
    })
    recognizing = task.catch(() => undefined)
    return task
  }

  async function translate(request: TranslateRequest, source: string[]): Promise<string[]> {
    const { target, backend } = request
    const page: PageKey = keyOf(request)
    const translator: PageTranslator = translatorOf(backend)
    const stored: StoredTranslation | null = await store.translation(page, translator.id, target)
    if (stored && matches(stored, source)) return stored.texts

    const key: string = JSON.stringify([translationKey(page, translator.id, target), source])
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
      const { target, area } = request
      const { language } = request.page
      if (language === target) return translatedPage([], target)
      const recognized: RecognizedPage | null = await recognize(request)
      if (!recognized || request.isCancelled?.()) return null
      const { blocks, touches } = blocksInArea(speechBlocks(recognized, language), area)
      if (!blocks.length) return translatedPage([], target, touches)
      const texts: string[] = await translate(request, blocks.map(block => block.text))
      if (request.isCancelled?.()) return null
      const translated: TranslatedBlock[] = blocks.map((block, at) => ({ ...block, translated: texts[at] }))
      if (area.kind === "segment") return translatedPage(translated, target, touches)
      const lower: TranslatedBlock[] = translated.map(block => onPageBelow(block, area.upperWidths, area.lowerWidths))
      return translatedPage(translated, target, touches, translatedPage(lower, target))
    },
    dispose: () => recognizer.dispose(),
  }
}
