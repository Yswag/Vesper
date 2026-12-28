import type { ChapterSession } from "./comic"
import { createEmitter, type Emitter } from "../engine/emitter"
import { log } from "../engine/log"
import { hasPro } from "../engine/pro"
import { timerAfter, type TimerHandle } from "../engine/timers"
import {
  AiTranslationError,
  disposeTranslateEngine,
  ModelsMissingError,
  onPageAbove,
  seamArea,
  segmentArea,
  segmentPage,
  translateModels,
  translatePage,
  type AiModel,
  type ModelState,
  type ModelStore,
  type PageArea,
  type PageEdges,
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

export type ReadingFlow = "page" | "row" | "strip"

export interface LanguageChoice {
  chosen: SourceLanguage | null
  automatic: SourceLanguage
}

export interface PageTranslations {
  status(): TranslationStatus
  language(): LanguageChoice
  chooseLanguage(language: SourceLanguage | null): void
  pagesOf(session: ChapterSession, index: number): TranslatedPage[]
  subscribe(listener: () => void): () => void
  enable(): void
  disable(): void
  retry(): void
  cancelDownload(): void
  focus(session: ChapterSession | undefined, index: number, flow: ReadingFlow): void
  setVisible(session: ChapterSession, index: number, segmentId: string, visible: boolean): void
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
  area: PageArea | null
}

interface Focus {
  session: ChapterSession
  index: number
  flow: ReadingFlow
}

type Entry = { kind: "done"; page: TranslatedPage; fallbackIn: number | null } | { kind: "failed" }

const MEMORY_HEADROOM_BYTES: number = 200 * 1024 * 1024
const MEMORY_RETRY_MS = 3000
const AHEAD_WIDTHS = 3
const UNKNOWN_WIDTHS = 1.5

function isSame(a: Target, b: Target): boolean {
  return a.session === b.session && a.index === b.index && a.area?.id === b.area?.id
}

function widthsOf({ area }: Target): number {
  return area?.kind === "segment" ? area.segment.widths : UNKNOWN_WIDTHS
}

function imagePagesOf({ index, area }: Target): number[] {
  return area?.kind === "seam" ? [index, index + 1] : [index]
}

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
  let focused: Focus | null = null
  const visible: Map<ChapterSession, Set<string>> = new Map()
  let memoryTimer: TimerHandle | null = null
  let attempt: number = 0
  let aiDown: boolean = false
  let notified: boolean = false
  let abandonable: { isCancelled: () => boolean; abandon: () => void } | null = null

  const engineKey = (): string => JSON.stringify(aiModel())
  const language = (): SourceLanguage => chosen ?? automatic
  const modelState = (): ModelState => models.state(language())
  const joinsPages = (): boolean => focused?.flow === "strip" && language() !== "ja"
  const keyOf = ({ index, area }: Target): string =>
    [language(), target(), engineKey(), joinsPages(), index, area?.id ?? ""].join("|")

  function targetsOf(session: ChapterSession, index: number): Target[] {
    if (index >= session.pageCount) return []
    const aspect: number | null = session.aspectOf(index)
    if (!aspect) return [{ session, index, area: null }]
    const joins: boolean = joinsPages()
    const seams: PageEdges = { top: joins && index > 0, bottom: joins && index < session.pageCount - 1 }
    return segmentPage(aspect).map(segment => ({ session, index, area: segmentArea(segment, 1 / aspect, seams) }))
  }

  function donePage(item: Target | undefined): TranslatedPage | null {
    const entry: Entry | undefined = item && entryOf(item)
    return entry?.kind === "done" ? entry.page : null
  }

  function seamBelow(session: ChapterSession, index: number): Target | null {
    if (!joinsPages() || index < 0 || index + 1 >= session.pageCount) return null
    const upperAspect: number | null = session.aspectOf(index)
    const lowerAspect: number | null = session.aspectOf(index + 1)
    if (!upperAspect || !lowerAspect) return null
    const upper: Target[] = targetsOf(session, index)
    const lower: Target[] = targetsOf(session, index + 1)
    const above: TranslatedPage | null = donePage(upper[upper.length - 1])
    const below: TranslatedPage | null = donePage(lower[0])
    if (!above || !below || !(above.touches.bottom || below.touches.top)) return null
    const heights: [number, number] = [1 / upperAspect, 1 / lowerAspect]
    const avoid = [...above.blocks, ...below.blocks.map(block => onPageAbove(block, ...heights))].map(block => block.box)
    return { session, index, area: seamArea(...heights, avoid) }
  }

  function seamsAround(items: Target[]): Target[] {
    return items
      .flatMap(({ session, index }) => [seamBelow(session, index - 1), seamBelow(session, index)])
      .filter((item): item is Target => item !== null)
  }

  function visibleIn(session: ChapterSession, firstPage: number): Target[] {
    const ids: Set<string> = visible.get(session) ?? new Set()
    const pages: Set<number> = new Set([...ids].map(id => Number(id.split("|")[0])))
    return [...pages]
      .filter(page => page >= firstPage)
      .sort((a, b) => a - b)
      .flatMap(page => targetsOf(session, page))
      .filter(item => item.area && ids.has(`${item.index}|${item.area.id}`))
  }

  function visibleTargets({ session, index }: Focus): Target[] {
    const others: ChapterSession[] = [...visible.keys()].filter(other => other !== session)
    return [...visibleIn(session, index), ...others.flatMap(other => visibleIn(other, 0))]
  }

  function wantedTargets(): Target[] {
    if (!focused) return []
    const { index, flow } = focused
    if (flow === "page") return [...targetsOf(focused.session, index), ...targetsOf(focused.session, index + 1)]
    const seen: Target[] = visibleTargets(focused)
    const current: Target[] = seen.length ? seen : targetsOf(focused.session, index)
    const last: Target | undefined = current[current.length - 1]
    if (!last) return []
    const { session } = last
    const upcoming: Target[] = []
    let ahead: number = 0
    for (let page: number = last.index; page < session.pageCount && ahead < AHEAD_WIDTHS; page++) {
      const items: Target[] = targetsOf(session, page)
      const from: number = page === last.index ? items.findIndex(item => isSame(item, last)) + 1 : 0
      for (const item of items.slice(from)) {
        if (ahead >= AHEAD_WIDTHS) break
        upcoming.push(item)
        ahead += widthsOf(item)
      }
    }
    return [...current, ...seamsAround(current), ...upcoming, ...seamsAround(upcoming)]
  }

  function entryOf(item: Target): Entry | undefined {
    const entry: Entry | undefined = entries.get(item.session)?.get(keyOf(item))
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

  function record(item: Target, entry: Entry, key: string = keyOf(item)): void {
    const known: Map<string, Entry> = entries.get(item.session) ?? new Map()
    known.set(key, entry)
    entries.set(item.session, known)
    changes.emit()
  }

  function waitForMemory(): void {
    if (memoryTimer !== null) return
    memoryTimer = timerAfter(() => {
      memoryTimer = null
      void pump()
    }, MEMORY_RETRY_MS)
  }

  function nextTarget(): Target | null {
    if (disposed || !enabled || modelState().kind !== "ready") return null
    const next: Target | undefined = wantedTargets().find(item => !entryOf(item))
    if (!next) return null
    if (availableMemory() < MEMORY_HEADROOM_BYTES) {
      waitForMemory()
      return null
    }
    return next
  }

  async function loadImage(session: ChapterSession, index: number): Promise<Data> {
    const data: Data | null = Data.fromUint8Array(await session.pageImage(index))
    if (!data) throw new Error(`第 ${index + 1} 頁無法轉成 Data`)
    return data
  }

  async function measure(item: Target): Promise<void> {
    const key: string = keyOf(item)
    try {
      await item.session.loadPage(item.index)
    } catch (error: unknown) {
      log("debug", "translate", `第 ${item.index + 1} 頁讀不到比例`, error)
    }
    if (!item.session.aspectOf(item.index)) record(item, { kind: "failed" }, key)
  }

  async function run(item: Target): Promise<void> {
    const { session, index, area } = item
    if (!area) return measure(item)
    const pages: number[] = imagePagesOf(item)
    const from: SourceLanguage = language()
    const locale: LocaleId = target()
    const key: string = keyOf(item)
    const model: AiModel | null = aiDown ? null : aiModel()
    const startedIn: number = attempt
    const isCancelled = (): boolean =>
      disposed ||
      !enabled ||
      attempt !== startedIn ||
      keyOf(item) !== key ||
      !wantedTargets().some(other => isSame(other, item))
    used = true
    const started: number = Date.now()
    const { sourceKey, comicId, epId } = session.ref
    const request = (backend: TranslationBackend): Promise<TranslatedPage | null> =>
      translate({
        page: { sourceKey, comicId, epId, imageKey: pages.map(page => session.imageKey(page)).join("\n"), language: from },
        area,
        loadImages: () => Promise.all(pages.map(page => loadImage(session, page))),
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
      log("debug", "translate", `第 ${index + 1} 頁 ${area.id} 譯好 ${page.blocks.length} 塊 ${Date.now() - started}ms`)
      const fellBack: boolean = failure !== null || (aiDown && aiModel() !== null)
      record(item, { kind: "done", page, fallbackIn: fellBack ? startedIn : null }, key)
    } catch (error: unknown) {
      if (error instanceof ModelsMissingError || isCancelled()) return
      log("warning", "translate", `第 ${index + 1} 頁翻譯失敗`, error)
      record(item, { kind: "failed" }, key)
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

  function status(): TranslationStatus {
    if (!enabled) return { kind: "off" }
    const state: ModelState = modelState()
    if (state.kind === "downloading") return { kind: "downloading", progress: state.bytes / state.total }
    if (state.kind === "missing") return { kind: "off" }
    if (state.kind === "failed") return { kind: "failed" }
    const [current] = wantedTargets()
    return current && entryOf(current)?.kind === "failed" ? { kind: "failed" } : { kind: "on" }
  }

  function moveTo(change: () => void): void {
    const before: TranslationStatus["kind"] = status().kind
    change()
    abandonStale()
    if (!enabled) return
    if (status().kind !== before) changes.emit()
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
    status,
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
    pagesOf(session: ChapterSession, index: number): TranslatedPage[] {
      if (!enabled) return []
      const own: (TranslatedPage | null)[] = targetsOf(session, index).map(donePage)
      const next: TranslatedPage | null = donePage(seamBelow(session, index) ?? undefined)
      const previous: TranslatedPage | null = donePage(seamBelow(session, index - 1) ?? undefined)?.below ?? null
      return [previous, ...own, next].filter((page): page is TranslatedPage => page !== null)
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
      for (const item of wantedTargets()) {
        if (entryOf(item)?.kind === "failed") entries.get(item.session)?.delete(keyOf(item))
      }
      begin()
    },
    cancelDownload: models.cancel,
    focus(session: ChapterSession | undefined, index: number, flow: ReadingFlow): void {
      moveTo(() => {
        focused = session ? { session, index, flow } : null
      })
    },
    setVisible(session: ChapterSession, index: number, segmentId: string, isVisible: boolean): void {
      const ids: Set<string> = visible.get(session) ?? new Set()
      const id: string = `${index}|${segmentId}`
      if (ids.has(id) === isVisible) return
      moveTo(() => {
        if (isVisible) ids.add(id)
        else ids.delete(id)
        if (ids.size) visible.set(session, ids)
        else visible.delete(session)
      })
    },
    refresh,
    dispose(): void {
      if (disposed) return
      disposed = true
      focused = null
      visible.clear()
      abandonStale()
      unsubscribeModels()
      unsubscribeEngine()
      if (memoryTimer !== null) memoryTimer.cancel()
      if (used) void release().catch((error: unknown) => log("warning", "translate", "釋放翻譯引擎失敗", error))
    },
  }
}
