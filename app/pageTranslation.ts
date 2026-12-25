import type { ChapterSession } from "./comic"
import { createEmitter, type Emitter } from "../engine/emitter"
import { log } from "../engine/log"
import { hasPro } from "../engine/pro"
import {
  AiTranslationError,
  disposeTranslateEngine,
  ModelsMissingError,
  translateModels,
  translatePage,
  type AiModel,
  type ModelState,
  type ModelStore,
  type SourceLanguage,
  type TranslatedPage,
  type TranslateRequest,
  type TranslationBackend,
} from "../engine/translate/index"
import { getLocale, type LocaleId } from "../i18n"
import {
  getTranslateLanguage,
  isTranslateEnabled,
  setTranslateEnabled,
  setTranslateLanguage,
  type ReaderScope,
} from "../library/readerSettings"
import { automaticLanguage } from "./comicLanguage"
import { activeAiModel, subscribeTranslateSetting } from "./translateSetting"

export type TranslationStatus =
  | { kind: "off" }
  | { kind: "on" }
  | { kind: "downloading"; progress: number }
  | { kind: "failed" }

export interface LanguageChoice {
  chosen: SourceLanguage | null
  automatic: SourceLanguage
}

export interface PageTranslations {
  status(): TranslationStatus
  language(): LanguageChoice
  chooseLanguage(language: SourceLanguage | null): void
  pageOf(session: ChapterSession, index: number): TranslatedPage | null
  subscribe(listener: () => void): () => void
  enable(): void
  disable(): void
  retry(): void
  cancelDownload(): void
  focus(session: ChapterSession | undefined, index: number): void
  refresh(): void
  dispose(): void
}

export interface PageTranslationsOptions {
  scope: ReaderScope
  host: Translation
  onFallback?: () => void
  aiModel?: () => AiModel | null
  subscribeEngine?: (listener: () => void) => () => void
  automatic?: SourceLanguage
  models?: ModelStore
  allowed?: boolean
  translate?: (request: TranslateRequest) => Promise<TranslatedPage | null>
  release?: () => Promise<void>
  target?: () => LocaleId
  availableMemory?: () => number
}

interface Target {
  session: ChapterSession
  index: number
}

type Entry = { kind: "done"; page: TranslatedPage; fallbackIn: number | null } | { kind: "failed" }

const MEMORY_HEADROOM_BYTES: number = 200 * 1024 * 1024
const MEMORY_RETRY_MS = 3000

export function createPageTranslations({
  scope,
  host,
  onFallback,
  aiModel = activeAiModel,
  subscribeEngine = subscribeTranslateSetting,
  automatic = automaticLanguage(scope.sourceKey),
  models = translateModels,
  allowed = hasPro(),
  translate = translatePage,
  release = disposeTranslateEngine,
  target = getLocale,
  availableMemory = () => Device.availableMemory,
}: PageTranslationsOptions): PageTranslations {
  const changes: Emitter = createEmitter()
  const entries: WeakMap<ChapterSession, Map<string, Entry>> = new WeakMap()
  let enabled: boolean = allowed && isTranslateEnabled(scope)
  let chosen: SourceLanguage | null = getTranslateLanguage(scope)
  let used: boolean = false
  let disposed: boolean = false
  let running: boolean = false
  let wanted: Target[] = []
  let memoryTimer: number | null = null
  let attempt: number = 0
  let aiDown: boolean = false
  let notified: boolean = false
  let abandonable: { isCancelled: () => boolean; abandon: () => void } | null = null

  const engineKey = (): string => JSON.stringify(aiModel())
  const language = (): SourceLanguage => chosen ?? automatic
  const modelState = (): ModelState => models.state(language())
  const keyOf = (index: number): string => `${language()}|${target()}|${engineKey()}|${index}`

  function entryOf({ session, index }: Target): Entry | undefined {
    const entry: Entry | undefined = entries.get(session)?.get(keyOf(index))
    const stale: boolean = entry?.kind === "done" && entry.fallbackIn !== null && entry.fallbackIn !== attempt
    return stale ? undefined : entry
  }

  function retryAi(): void {
    attempt++
    aiDown = false
    notified = false
  }

  function reportFallback(error: AiTranslationError): void {
    log("warning", "translate", "AI 翻譯失敗，改用系統翻譯", error)
    if (error.reason === "unavailable") aiDown = true
    if (notified) return
    notified = true
    onFallback?.()
  }

  function abandonStale(): void {
    if (abandonable?.isCancelled()) abandonable.abandon()
  }

  function record({ session, index }: Target, entry: Entry): void {
    const known: Map<string, Entry> = entries.get(session) ?? new Map()
    known.set(keyOf(index), entry)
    entries.set(session, known)
    changes.emit()
  }

  function waitForMemory(): void {
    memoryTimer ??= setTimeout(() => {
      memoryTimer = null
      void pump()
    }, MEMORY_RETRY_MS)
  }

  function nextTarget(): Target | null {
    if (disposed || !enabled || modelState().kind !== "ready") return null
    const next: Target | undefined = wanted.find(item => !entryOf(item))
    if (!next) return null
    if (availableMemory() < MEMORY_HEADROOM_BYTES) {
      waitForMemory()
      return null
    }
    return next
  }

  async function run(item: Target): Promise<void> {
    const { session, index } = item
    const from: SourceLanguage = language()
    const locale: LocaleId = target()
    const engine: string = engineKey()
    const model: AiModel | null = aiDown ? null : aiModel()
    const startedIn: number = attempt
    const isCancelled = (): boolean =>
      disposed ||
      !enabled ||
      language() !== from ||
      target() !== locale ||
      engineKey() !== engine ||
      attempt !== startedIn ||
      !wanted.some(other => other.session === session && other.index === index)
    used = true
    const started: number = Date.now()
    const { sourceKey, comicId, epId } = session.ref
    const request = (backend: TranslationBackend): Promise<TranslatedPage | null> =>
      translate({
        page: { sourceKey, comicId, epId, imageKey: session.imageKey(index), language: from },
        loadImage: async () => {
          const data: Data | null = Data.fromUint8Array(await session.pageImage(index))
          if (!data) throw new Error(`第 ${index + 1} 頁無法轉成 Data`)
          return data
        },
        target: locale,
        backend,
        isCancelled,
      })

    async function requestAi(chosen: AiModel): Promise<TranslatedPage | null | AiTranslationError> {
      const abandoned: Promise<null> = new Promise(resolve => {
        abandonable = { isCancelled, abandon: () => resolve(null) }
      })
      const answer = request({ kind: "ai", model: chosen }).catch((error: unknown) => {
        if (error instanceof AiTranslationError) return error
        throw error
      })
      try {
        return await Promise.race([answer, abandoned])
      } finally {
        abandonable = null
      }
    }

    try {
      const answer = model ? await requestAi(model) : await request({ kind: "system", host })
      if (isCancelled()) return
      const failure: AiTranslationError | null = answer instanceof AiTranslationError ? answer : null
      if (failure) reportFallback(failure)
      const page: TranslatedPage | null =
        answer instanceof AiTranslationError ? await request({ kind: "system", host }) : answer
      if (!page || isCancelled()) return
      log("debug", "translate", `第 ${index + 1} 頁譯好 ${page.blocks.length} 塊 ${Date.now() - started}ms`)
      const fellBack: boolean = failure !== null || (aiDown && aiModel() !== null)
      record(item, { kind: "done", page, fallbackIn: fellBack ? startedIn : null })
    } catch (error: unknown) {
      if (error instanceof ModelsMissingError || isCancelled()) return
      log("warning", "translate", `第 ${index + 1} 頁翻譯失敗`, error)
      record(item, { kind: "failed" })
    }
  }

  async function pump(): Promise<void> {
    if (running) return
    running = true
    try {
      for (let next: Target | null = nextTarget(); next; next = nextTarget()) await run(next)
    } finally {
      running = false
    }
  }

  async function downloadModels(): Promise<void> {
    const wantedLanguage: SourceLanguage = language()
    const ready: boolean = await models.download(wantedLanguage)
    if (ready || disposed || language() !== wantedLanguage) return
    if (modelState().kind === "missing") disable()
  }

  function begin(): void {
    changes.emit()
    if (modelState().kind === "ready") void pump()
    else void downloadModels()
  }

  function disable(): void {
    enabled = false
    setTranslateEnabled(scope, false)
    abandonStale()
    changes.emit()
  }

  function refresh(): void {
    abandonStale()
    if (!enabled) return
    changes.emit()
    void pump()
  }

  const unsubscribeModels: () => void = models.subscribe(() => {
    if (!enabled) return
    changes.emit()
    void pump()
  })
  const unsubscribeEngine: () => void = subscribeEngine(() => {
    retryAi()
    refresh()
  })

  return {
    status(): TranslationStatus {
      if (!enabled) return { kind: "off" }
      const state: ModelState = modelState()
      if (state.kind === "downloading") return { kind: "downloading", progress: state.bytes / state.total }
      if (state.kind === "missing") return { kind: "off" }
      if (state.kind === "failed") return { kind: "failed" }
      return wanted.length > 0 && entryOf(wanted[0])?.kind === "failed" ? { kind: "failed" } : { kind: "on" }
    },
    language: () => ({ chosen, automatic }),
    chooseLanguage(next: SourceLanguage | null): void {
      if (next === chosen) return
      const before: SourceLanguage = language()
      chosen = next
      setTranslateLanguage(scope, next)
      if (language() !== before) models.cancel()
      changes.emit()
      refresh()
    },
    pageOf(session: ChapterSession, index: number): TranslatedPage | null {
      const entry: Entry | undefined = enabled ? entryOf({ session, index }) : undefined
      return entry?.kind === "done" ? entry.page : null
    },
    subscribe: changes.subscribe,
    enable(): void {
      const { kind } = modelState()
      if (!allowed || (enabled && (kind === "ready" || kind === "downloading"))) return
      enabled = true
      retryAi()
      setTranslateEnabled(scope, true)
      begin()
    },
    disable,
    retry(): void {
      if (!enabled) return
      for (const item of wanted) {
        if (entryOf(item)?.kind === "failed") entries.get(item.session)?.delete(keyOf(item.index))
      }
      begin()
    },
    cancelDownload: models.cancel,
    focus(session: ChapterSession | undefined, index: number): void {
      wanted = session
        ? [index, index + 1].filter(at => at < session.pageCount).map(at => ({ session, index: at }))
        : []
      refresh()
    },
    refresh,
    dispose(): void {
      if (disposed) return
      disposed = true
      wanted = []
      abandonStale()
      unsubscribeModels()
      unsubscribeEngine()
      if (memoryTimer !== null) clearTimeout(memoryTimer)
      if (used) void release().catch((error: unknown) => log("warning", "translate", "釋放翻譯引擎失敗", error))
    },
  }
}
