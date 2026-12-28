import { Script } from "scripting"

import { join } from "../fs"
import { log } from "../log"
import { ortRuntimeFiles } from "../ortRuntime"
import { ProRequiredError, requirePro } from "../pro"
import { timerEvery, type TimerHandle } from "../timers"
import type { SourceLanguage } from "./language"
import type { RecognizedPage, VerticalRange } from "./layout"
import { ModelsMissingError, type ModelRole, type ModelStore } from "./models"

export interface ImagePiece extends VerticalRange {
  image: Data
}

export interface RecognizeRequest {
  pieces: ImagePiece[]
  language: SourceLanguage
  isCancelled?: () => boolean
}

export interface PageRecognizer {
  recognize(request: RecognizeRequest): Promise<RecognizedPage | null>
  dispose(): Promise<void>
}

export interface PageRecognizerOptions {
  models: ModelStore
  requireAccess?: () => void
}

interface Asset {
  route: string
  path: string
  type: string
  gzip?: boolean
}

interface Session {
  dictionary: string
  server: HttpServer
  view: WebViewController
}

const PIECE_ROUTES: string[] = ["/piece/0", "/piece/1"]
const CANCEL_POLL_MS = 100
const DICTIONARIES: Record<SourceLanguage, string> = { ja: "dict.txt", en: "dict.txt", ko: "dict-ko.txt" }

function assetsOf(models: Record<ModelRole, string>, dictionary: string): Asset[] {
  const own: string = join(Script.directory, "assets/translate")
  return [
    { route: "/", path: join(own, "ocr.html"), type: "text/html; charset=utf-8" },
    { route: "/dict.txt", path: join(own, dictionary), type: "text/plain; charset=utf-8" },
    ...ortRuntimeFiles().map((file): Asset => ({ ...file, gzip: true })),
    ...Object.entries(models).map(([role, path]): Asset => ({
      route: `/models/${role}`,
      path,
      type: "application/octet-stream",
    })),
  ]
}

function respond(body: Data, type: string, gzip: boolean = false): HttpResponse {
  return HttpResponse.raw(200, "OK", {
    headers: {
      "Content-Type": type,
      "Cache-Control": "no-store",
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Embedder-Policy": "require-corp",
      "Cross-Origin-Resource-Policy": "same-origin",
      ...(gzip ? { "Content-Encoding": "gzip" } : {}),
    },
    body,
  })
}

function isPermanent(error: unknown): boolean {
  return error instanceof ProRequiredError || error instanceof ModelsMissingError
}

export function createPageRecognizer({
  models,
  requireAccess = () => requirePro("translate"),
}: PageRecognizerOptions): PageRecognizer {
  let session: Session | null = null
  let activeImages: Data[] = []
  let requestId: number = 0
  let queue: Promise<unknown> = Promise.resolve()

  function enqueue<T>(work: () => Promise<T>): Promise<T> {
    const task: Promise<T> = queue.then(work)
    queue = task.catch(() => undefined)
    return task
  }

  function close(): void {
    const closing: Session | null = session
    session = null
    if (!closing) return
    try {
      closing.view.dispose()
    } catch (error: unknown) {
      log("warning", "translate", "關閉辨識網頁失敗", error)
    }
    try {
      closing.server.stop()
    } catch (error: unknown) {
      log("warning", "translate", "關閉辨識伺服器失敗", error)
    }
  }

  async function open(language: SourceLanguage): Promise<Session> {
    requireAccess()
    const dictionary: string = DICTIONARIES[language]
    const assets: Asset[] = assetsOf(models.verifiedPaths(language), dictionary)
    const server: HttpServer = new HttpServer()
    for (const asset of assets) {
      server.registerHandler(asset.route, () => respond(FileManager.readAsDataSync(asset.path), asset.type, asset.gzip))
    }
    PIECE_ROUTES.forEach((route, at) =>
      server.registerHandler(route, () =>
        activeImages[at] ? respond(activeImages[at], "application/octet-stream") : HttpResponse.notFound()
      )
    )
    const failure: string | null | undefined = server.start({ port: 0 })
    if (failure) throw new Error(`HttpServer start failed: ${failure}`)
    const view: WebViewController = new WebViewController({ ephemeral: true })
    session = { dictionary, server, view }
    await view.loadURL(`http://127.0.0.1:${server.port}/`)
    await view.waitForLoad()
    await view.evaluateJavaScript("return window.initEngine()")
    return session
  }

  async function run(
    { pieces, language }: RecognizeRequest,
    isCancelled: () => boolean
  ): Promise<RecognizedPage | null> {
    if (session?.dictionary !== DICTIONARIES[language]) close()
    const { view } = session ?? (await open(language))
    if (isCancelled()) return null
    activeImages = pieces.map(piece => piece.image)
    requestId++
    let cancelSent: boolean = false
    const poll: TimerHandle | null = timerEvery(() => {
      if (cancelSent || !isCancelled()) return
      cancelSent = true
      void view.evaluateJavaScript("window.cancelRun = true; return true").catch(() => undefined)
    }, CANCEL_POLL_MS)
    try {
      const sources = pieces.map(({ top, bottom }, at) => ({ url: `${PIECE_ROUTES[at]}?${requestId}`, top, bottom }))
      const raw: string = await view.evaluateJavaScript(
        `return window.recognizePage(${JSON.stringify(sources)}, ${language === "ja"})`
      )
      return JSON.parse(raw) as RecognizedPage | null
    } finally {
      if (poll !== null) poll.cancel()
      activeImages = []
    }
  }

  return {
    recognize(request: RecognizeRequest): Promise<RecognizedPage | null> {
      const isCancelled = (): boolean => request.isCancelled?.() ?? false
      return enqueue(async () => {
        if (isCancelled()) return null
        try {
          return await run(request, isCancelled)
        } catch (error: unknown) {
          close()
          if (isPermanent(error)) throw error
          if (isCancelled()) return null
          log("warning", "translate", "辨識出錯，重建引擎再試", error)
        }
        try {
          return await run(request, isCancelled)
        } catch (error: unknown) {
          close()
          throw error
        }
      })
    },
    dispose(): Promise<void> {
      return enqueue(async () => close())
    },
  }
}
