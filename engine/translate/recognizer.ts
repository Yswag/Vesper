import { Script } from "scripting"

import { join } from "../fs"
import { log } from "../log"
import { ProRequiredError, requirePro } from "../pro"
import type { RecognizedPage } from "./layout"
import { ModelsMissingError, type ModelRole, type ModelStore } from "./models"

export interface PageRecognizer {
  recognize(path: string, isCancelled?: () => boolean): Promise<RecognizedPage | null>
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
  server: HttpServer
  view: WebViewController
}

const PAGE_ROUTE = "/page"
const CANCEL_POLL_MS = 100

function assetsOf(models: Record<ModelRole, string>): Asset[] {
  const runtime: string = join(Script.directory, "assets/acnet")
  const own: string = join(Script.directory, "assets/translate")
  return [
    { route: "/", path: join(own, "ocr.html"), type: "text/html; charset=utf-8" },
    { route: "/dict.txt", path: join(own, "dict.txt"), type: "text/plain; charset=utf-8" },
    { route: "/ort.min.js", path: join(runtime, "ort.min.js.gz"), type: "text/javascript", gzip: true },
    { route: "/ort-wasm-simd-threaded.wasm", path: join(runtime, "ort-wasm-simd-threaded.wasm.gz"), type: "application/wasm", gzip: true },
    { route: "/ort-wasm-simd.wasm", path: join(runtime, "ort-wasm-simd.wasm.gz"), type: "application/wasm", gzip: true },
    ...Object.entries(models).map(([role, path]): Asset => ({
      route: `/models/${role}`,
      path,
      type: "application/octet-stream",
    })),
  ]
}

function respond(path: string, type: string, gzip: boolean = false): HttpResponse {
  return HttpResponse.raw(200, "OK", {
    headers: {
      "Content-Type": type,
      "Cache-Control": "no-store",
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Embedder-Policy": "require-corp",
      "Cross-Origin-Resource-Policy": "same-origin",
      ...(gzip ? { "Content-Encoding": "gzip" } : {}),
    },
    body: FileManager.readAsDataSync(path),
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
  let activePath: string | null = null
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
    closing?.view.dispose()
    closing?.server.stop()
  }

  async function open(): Promise<Session> {
    requireAccess()
    const assets: Asset[] = assetsOf(models.verifiedPaths())
    const server: HttpServer = new HttpServer()
    for (const asset of assets) {
      server.registerHandler(asset.route, () => respond(asset.path, asset.type, asset.gzip))
    }
    server.registerHandler(PAGE_ROUTE, () =>
      activePath ? respond(activePath, "application/octet-stream") : HttpResponse.notFound()
    )
    const failure: string | null | undefined = server.start({ port: 0 })
    if (failure) throw new Error(`HttpServer start failed: ${failure}`)
    const view: WebViewController = new WebViewController({ ephemeral: true })
    session = { server, view }
    await view.loadURL(`http://127.0.0.1:${server.port}/`)
    await view.waitForLoad()
    await view.evaluateJavaScript("return window.initEngine()")
    return session
  }

  async function run(path: string, isCancelled: () => boolean): Promise<RecognizedPage | null> {
    const { view } = session ?? (await open())
    if (isCancelled()) return null
    activePath = path
    let cancelSent: boolean = false
    const poll: number = setInterval(() => {
      if (cancelSent || !isCancelled()) return
      cancelSent = true
      void view.evaluateJavaScript("window.cancelRun = true; return true").catch(() => undefined)
    }, CANCEL_POLL_MS)
    try {
      const raw: string = await view.evaluateJavaScript(`return window.recognizePage("${PAGE_ROUTE}?${++requestId}")`)
      return JSON.parse(raw) as RecognizedPage | null
    } finally {
      clearInterval(poll)
      activePath = null
    }
  }

  return {
    recognize(path: string, isCancelled: () => boolean = () => false): Promise<RecognizedPage | null> {
      return enqueue(async () => {
        if (isCancelled()) return null
        try {
          return await run(path, isCancelled)
        } catch (error: unknown) {
          close()
          if (isPermanent(error)) throw error
          if (isCancelled()) return null
          log("warning", "translate", "辨識出錯，重建引擎再試", error)
        }
        try {
          return await run(path, isCancelled)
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
