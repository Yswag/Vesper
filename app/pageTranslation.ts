import type { ChapterSession } from "./comic"
import { createEmitter, type Emitter } from "../engine/emitter"
import { log } from "../engine/log"
import { hasPro } from "../engine/pro"
import {
  disposeTranslateEngine,
  ModelsMissingError,
  translateModels,
  translatePage,
  type ModelState,
  type ModelStore,
  type TranslatedPage,
  type TranslateRequest,
  type TranslationBackend,
} from "../engine/translate/index"
import { getLocale, type LocaleId } from "../i18n"
import { isTranslateEnabled, setTranslateEnabled, type ReaderScope } from "../library/readerSettings"

export type TranslationStatus =
  | { kind: "off" }
  | { kind: "on" }
  | { kind: "downloading"; progress: number }
  | { kind: "failed" }

export interface PageTranslations {
  status(): TranslationStatus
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
  backend: TranslationBackend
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

type Entry = { kind: "done"; page: TranslatedPage } | { kind: "failed" }

const MEMORY_HEADROOM_BYTES: number = 200 * 1024 * 1024
const MEMORY_RETRY_MS = 3000

export function createPageTranslations({
  scope,
  backend,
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
  let used: boolean = false
  let disposed: boolean = false
  let running: boolean = false
  let wanted: Target[] = []
  let memoryTimer: number | null = null

  const keyOf = (index: number): string => `${target()}|${index}`
  const entryOf = ({ session, index }: Target): Entry | undefined => entries.get(session)?.get(keyOf(index))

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
    if (disposed || !enabled || models.state().kind !== "ready") return null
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
    const locale: LocaleId = target()
    const isCancelled = (): boolean =>
      disposed ||
      !enabled ||
      target() !== locale ||
      !wanted.some(other => other.session === session && other.index === index)
    used = true
    const started: number = Date.now()
    try {
      const { sourceKey, comicId, epId } = session.ref
      const page: TranslatedPage | null = await translate({
        page: { sourceKey, comicId, epId, imageKey: session.imageKey(index) },
        loadImage: async () => {
          const data: Data | null = Data.fromUint8Array(await session.pageImage(index))
          if (!data) throw new Error(`第 ${index + 1} 頁無法轉成 Data`)
          return data
        },
        target: locale,
        backend,
        isCancelled,
      })
      if (page && target() === locale) {
        log("debug", "translate", `第 ${index + 1} 頁譯好 ${page.blocks.length} 塊 ${Date.now() - started}ms`)
        record(item, { kind: "done", page })
      } else if (!isCancelled()) record(item, { kind: "failed" })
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
    const ready: boolean = await models.download()
    if (!ready && models.state().kind === "missing" && !disposed) disable()
  }

  function begin(): void {
    changes.emit()
    if (models.state().kind === "ready") void pump()
    else void downloadModels()
  }

  function disable(): void {
    enabled = false
    setTranslateEnabled(scope, false)
    changes.emit()
  }

  const unsubscribeModels: () => void = models.subscribe(() => {
    if (!enabled) return
    changes.emit()
    void pump()
  })

  return {
    status(): TranslationStatus {
      if (!enabled) return { kind: "off" }
      const state: ModelState = models.state()
      if (state.kind === "downloading") return { kind: "downloading", progress: state.bytes / state.total }
      if (state.kind !== "ready") return { kind: "failed" }
      return wanted.length > 0 && entryOf(wanted[0])?.kind === "failed" ? { kind: "failed" } : { kind: "on" }
    },
    pageOf(session: ChapterSession, index: number): TranslatedPage | null {
      const entry: Entry | undefined = enabled ? entryOf({ session, index }) : undefined
      return entry?.kind === "done" ? entry.page : null
    },
    subscribe: changes.subscribe,
    enable(): void {
      if (enabled || !allowed) return
      enabled = true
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
      if (!enabled) return
      changes.emit()
      void pump()
    },
    refresh(): void {
      if (!enabled) return
      changes.emit()
      void pump()
    },
    dispose(): void {
      if (disposed) return
      disposed = true
      wanted = []
      unsubscribeModels()
      if (memoryTimer !== null) clearTimeout(memoryTimer)
      if (used) void release().catch((error: unknown) => log("warning", "translate", "釋放翻譯引擎失敗", error))
    },
  }
}
