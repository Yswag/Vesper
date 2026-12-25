import type { AbortSignal } from "scripting"

import { formatBytes } from "./format"
import { isAbortError } from "./http"
import { fetchProcessedImage, toCacheSpec, type ImageRequestSpec } from "./imagecache"
import { resolveImageRequest, type SourceCallRetry } from "./images"
import { log } from "./log"

const MAX_PAGES = 24
const MAX_BYTES = 30 * 1024 * 1024

function labelOf(url: string): string {
  return url.length > 40 ? "…" + url.slice(-40) : url
}

export interface PageImageRequest {
  sourceKey: string
  imageKey: string
  comicId: string
  epId: string
  comicModule: unknown
  retry?: SourceCallRetry
}

function identityOf(request: PageImageRequest): string {
  return JSON.stringify([request.sourceKey, request.comicId, request.epId, request.imageKey])
}

export interface PageCache {
  bytes(request: PageImageRequest, signal?: AbortSignal): Promise<Uint8Array>
  clear(): void
  dropBytes(): void
}

export function createPageCache(): PageCache {
  const pages = new Map<string, Uint8Array>()
  let bytesInCache = 0

  const resolved = new Map<string, ImageRequestSpec>()

  const inflight = new Map<string, Promise<Uint8Array>>()

  let bytesGeneration = 0
  let cacheGeneration = 0

  function take(key: string): Uint8Array | undefined {
    const hit = pages.get(key)
    if (!hit) return undefined
    pages.delete(key)
    pages.set(key, hit)
    return hit
  }

  function keep(key: string, bytes: Uint8Array): void {
    const existing = pages.get(key)
    if (existing) {
      pages.delete(key)
      bytesInCache -= existing.byteLength
    }
    pages.set(key, bytes)
    bytesInCache += bytes.byteLength
    while (pages.size > MAX_PAGES || bytesInCache > MAX_BYTES) {
      const oldest = pages.keys().next().value
      if (oldest === undefined) break
      const dropped = pages.get(oldest)
      pages.delete(oldest)
      bytesInCache -= dropped?.byteLength ?? 0
    }
  }

  function forget(key: string, task: Promise<Uint8Array>): void {
    if (inflight.get(key) === task) inflight.delete(key)
  }

  async function resolve(key: string, request: PageImageRequest): Promise<ImageRequestSpec> {
    const known = resolved.get(key)
    if (known) {
      log("debug", "image", `正文略過源解析（同一張圖已解析過）（${labelOf(known.url)}）`)
      return known
    }
    const at = cacheGeneration
    const spec = toCacheSpec(
      await resolveImageRequest(
        request.comicModule,
        request.imageKey,
        request.comicId,
        request.epId,
        request.retry
      )
    )
    if (at === cacheGeneration) resolved.set(key, spec)
    return spec
  }

  async function load(key: string, request: PageImageRequest, signal?: AbortSignal): Promise<Uint8Array> {
    const cacheAt = cacheGeneration
    const spec = await resolve(key, request)
    const bytesAt = bytesGeneration
    const started = Date.now()
    try {
      const bytes = await fetchProcessedImage(spec, request.sourceKey, signal)
      if (cacheAt === cacheGeneration && bytesAt === bytesGeneration) {
        keep(key, bytes)
      } else {
        log("debug", "image", `正文回來時已被清掉（不回寫）（${labelOf(spec.url)}）`)
      }
      log(
        "debug",
        "image",
        `正文冷抓 ${Date.now() - started}ms ${formatBytes(bytes.byteLength)}（${labelOf(spec.url)}）`
      )
      return bytes
    } catch (error) {
      if (!isAbortError(error) && resolved.get(key) === spec) resolved.delete(key)
      throw error
    }
  }

  return {
    async bytes(request, signal) {
      const key = identityOf(request)
      const hit = take(key)
      if (hit) {
        log("debug", "image", `正文命中記憶體 ${formatBytes(hit.byteLength)}（${labelOf(request.imageKey)}）`)
        return hit
      }

      const pending = inflight.get(key)
      if (pending) {
        log("debug", "image", `正文與進行中的請求共用（${labelOf(request.imageKey)}）`)
        return pending
      }

      const task = load(key, request, signal)
      inflight.set(key, task)
      task.then(
        () => forget(key, task),
        () => forget(key, task)
      )
      return task
    },

    clear() {
      cacheGeneration++
      pages.clear()
      bytesInCache = 0
      inflight.clear()
      resolved.clear()
    },

    dropBytes() {
      bytesGeneration++
      pages.clear()
      bytesInCache = 0
    },
  }
}
