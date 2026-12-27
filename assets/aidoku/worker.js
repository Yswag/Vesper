// Aidoku 源執行器：在 module worker 裡跑 wasm 源。同步 XHR 經 /proxy 交給宿主發請求。

import { createLoadSource } from "./rt/runtime.bundle.js"
import { createCanvasImports, createHostImage, getHostImageData, releaseImageResources } from "./rt/canvas.js"

let currentStore = null
const canvasModule = {
  createCanvasImports(store) {
    currentStore = store
    return createCanvasImports(store)
  },
  createHostImage,
  getHostImageData,
}

const loadSource = createLoadSource(canvasModule)

let current = null
let currentSettings = {}
let currentSourceKey = ""
/** 載入期間源自己寫的值：buildSettings 重算後要補回去。 */
const pendingWrites = new Map()

const DEFAULT_TYPES = new Set([
  "select",
  "picker",
  "multi-select",
  "multi-single-select",
  "switch",
  "slider",
  "stepper",
  "segment",
  "text",
  "editable-list",
])

/** 從 settings.json 的 schema 抽預設值（group/page 往下掘）。 */
function extractDefaults(schema) {
  const defaults = {}
  if (!Array.isArray(schema)) return defaults
  const stack = [{ list: schema, index: 0, depth: 0 }]
  let visited = 0
  while (stack.length > 0 && visited < 1024) {
    const frame = stack[stack.length - 1]
    if (frame.index >= frame.list.length) {
      stack.pop()
      continue
    }
    const node = frame.list[frame.index++]
    visited += 1
    if (!node || typeof node !== "object") continue
    if (node.type === "group" || node.type === "page") {
      if (Array.isArray(node.items) && frame.depth < 8) {
        stack.push({ list: node.items, index: 0, depth: frame.depth + 1 })
      }
      continue
    }
    if (typeof node.type !== "string" || !DEFAULT_TYPES.has(node.type)) continue
    if (typeof node.key !== "string" || node.key.length === 0) continue
    if (node.default === undefined) continue
    defaults[node.key] = node.default
  }
  return defaults
}

/** 使用者值疊上去：只認真的有給值的 key（undefined 不能蓋掉預設）。 */
function applyUserSettings(settings, user) {
  if (!user || typeof user !== "object") return settings
  for (const key of Object.keys(user)) {
    if (user[key] !== undefined) settings[key] = user[key]
  }
  return settings
}

/** schema 預設 → 使用者值 → manifest 預設（只在 undefined 時補）。 */
function buildSettings(schema, manifest, user) {
  const settings = extractDefaults(schema)
  applyUserSettings(settings, user)
  applyManifestDefaults(settings, manifest)
  return settings
}

/** 源自己寫設定（`defaults.set`）：先改記憶體，再用同步 XHR 交給宿主寫 `installed.json`。 */
function writeSetting(key, value) {
  if (value === null) delete currentSettings[key]
  else currentSettings[key] = value
  pendingWrites.set(key, value)
  const persisted = persistableValue(value)
  if (persisted === undefined) {
    console.warn("[Aidoku] setting not persisted (unsupported value):", key)
    return
  }
  try {
    const xhr = new XMLHttpRequest()
    xhr.open("POST", "/settings", false)
    xhr.setRequestHeader("Content-Type", "application/json")
    xhr.send(JSON.stringify({ sourceKey: currentSourceKey, key, value: persisted }))
  } catch (error) {
    console.warn("[Aidoku] persist setting failed:", error && error.message)
  }
}

/** 只落地 JSON 能表示的型別；`Data`（Uint8Array）先不支援。 */
function persistableValue(value) {
  if (value === null) return null
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value
  if (Array.isArray(value) && value.every(item => typeof item === "string")) return value
  return undefined
}

/**
 * 宿主自己加的標頭，源不該看到：
 * - `X-Nemu-Final-Url`：重新導向後的真實位址，已經放進回應的 `url`。
 * - `X-Nemu-Set-Cookie`：打包的 Set-Cookie（XHR 讀不到原本那個標頭）。
 *   cookie 由宿主收進 jar、下一個請求自動帶上（連多筆也收），源不必也不該自己管。
 * - `Set-Cookie`：就算哪天宿主不再過濾，也照瀏覽器的 XHR 不給。
 */
const INTERNAL_HEADERS = new Set(["x-nemu-final-url", "x-nemu-set-cookie", "set-cookie"])

/** XHR 的回應標頭（Name: value 逐行）→ 源看得到的那一份。 */
export function sourceHeaders(raw) {
  const headers = {}
  for (const line of String(raw || "").split(/\r?\n/)) {
    const index = line.indexOf(":")
    if (index <= 0) continue
    const name = line.slice(0, index).trim().toLowerCase()
    if (INTERNAL_HEADERS.has(name)) continue
    headers[name] = line.slice(index + 1).trim()
  }
  return headers
}

/** 已經是個物件（`/proxy-batch` 的 meta）→ 同樣濾掉內部標頭。 */
export function sourceHeadersOf(map) {
  const headers = {}
  for (const [name, value] of Object.entries(map || {})) {
    const lower = String(name).toLowerCase()
    if (INTERNAL_HEADERS.has(lower)) continue
    headers[lower] = String(value)
  }
  return headers
}

function headerValue(map, name) {
  if (!map || typeof map !== "object") return ""
  const lower = String(name).toLowerCase()
  for (const [key, value] of Object.entries(map)) {
    if (String(key).toLowerCase() === lower) return String(value)
  }
  return ""
}

/** `send_all` 預取回來的回應：同一份請求（JSON 完全相同）後續 `request()` 直接拿，不對就照常送。 */
const prefetched = new Map()

function prefetchKey(request) {
  return JSON.stringify([request.url, request.method || "GET", request.headers || {}, request.body == null ? null : request.body])
}

const httpBridge = {
  /** 一次同步 XHR 把整批交給宿主平行送。回應：4 byte LE meta 長度 + meta JSON + 各 body 依序接起來。 */
  prefetch(requests) {
    prefetched.clear()
    try {
      const xhr = new XMLHttpRequest()
      xhr.open("POST", "/proxy-batch", false)
      xhr.responseType = "arraybuffer"
      xhr.setRequestHeader("Content-Type", "application/json")
      xhr.send(JSON.stringify({ sourceKey: currentSourceKey, engine: "aidoku", requests }))
      if (xhr.status !== 200 || !xhr.response) return
      const buffer = xhr.response
      const metaLength = new DataView(buffer).getUint32(0, true)
      const meta = JSON.parse(new TextDecoder("utf-8").decode(new Uint8Array(buffer, 4, metaLength)))
      let offset = 4 + metaLength
      meta.forEach((entry, index) => {
        if (!entry || entry.error) return
        const bytes = new Uint8Array(buffer.slice(offset, offset + entry.length))
        offset += entry.length
        prefetched.set(prefetchKey(requests[index]), {
          status: entry.status,
          headers: sourceHeadersOf(entry.headers),
          body: new TextDecoder("utf-8").decode(bytes),
          bytes,
          url: headerValue(entry.headers, "x-nemu-final-url") || requests[index].url,
        })
      })
    } catch (error) {
      prefetched.clear()
      console.warn("[Aidoku] prefetch failed:", error && error.message)
    }
  },
  request(request) {
    const key = prefetchKey(request)
    const hit = prefetched.get(key)
    if (hit) {
      prefetched.delete(key)
      return hit
    }
    const xhr = new XMLHttpRequest()
    xhr.open("POST", "/proxy", false)
    xhr.responseType = "arraybuffer"
    xhr.setRequestHeader("Content-Type", "application/json")
    xhr.send(
      JSON.stringify({
        sourceKey: currentSourceKey,
        engine: "aidoku",
        url: request.url,
        method: request.method || "GET",
        headers: request.headers || {},
        body: request.body == null ? null : request.body,
      })
    )
    const buffer = xhr.response
    const bytes = buffer ? new Uint8Array(buffer) : null
    return {
      status: xhr.status,
      headers: sourceHeaders(xhr.getAllResponseHeaders()),
      body: bytes ? new TextDecoder("utf-8").decode(bytes) : "",
      bytes,
      url: xhr.getResponseHeader("X-Nemu-Final-Url") || request.url,
    }
  },
}

function applyManifestDefaults(settings, manifest) {
  const config = manifest && manifest.config ? manifest.config : {}
  const info = manifest && manifest.info ? manifest.info : {}
  if (config.allowsBaseUrlSelect && Array.isArray(info.urls) && info.urls.length > 0 && settings.url === undefined) {
    settings.url = info.urls[0]
  }
  // 語言預設照 Aidoku：標了 isDefault 的優先，否則只取第一個；single 只留一個。
  const languages = Array.isArray(manifest && manifest.languages)
    ? manifest.languages
    : Array.isArray(info.languages)
      ? info.languages
      : []
  if (languages.length > 0 && settings.languages === undefined) {
    const codes = languages
      .map(entry => (typeof entry === "string" ? entry : entry && typeof entry.code === "string" ? entry.code : ""))
      .filter(code => code.length > 0)
    const marked = languages
      .filter(entry => entry && typeof entry === "object" && entry.isDefault === true)
      .map(entry => entry.code)
      .filter(code => typeof code === "string" && code.length > 0)
    const defaults = marked.length > 0 ? marked : codes.slice(0, 1)
    const selectType = config.languageSelectType || (manifest && manifest.languageSelectType)
    settings.languages = selectType === "single" ? defaults.slice(0, 1) : defaults
  }
}

async function handle(message) {
  if (message.type === "selftest") {
    const response = httpBridge.request({ url: "https://example.com/", method: "GET", headers: {}, body: null })
    return { status: response.status, length: (response.body || "").length }
  }

  if (message.type === "load") {
    if (currentStore) {
      releaseImageResources(currentStore)
      currentStore = null
    }
    if (current && typeof current.dispose === "function") current.dispose()
    current = null
    currentSourceKey = typeof message.sourceKey === "string" ? message.sourceKey : ""
    pendingWrites.clear()
    // 兩種輸入：`.aix` 原檔（bytes），或已解開的檔案（components）。
    const input = message.components
      ? {
          manifest: message.components.manifest,
          settingsJson: message.components.settingsJson,
          wasmBytes: new Uint8Array(message.components.wasmBytes),
        }
      : new Uint8Array(message.bytes)
    const user = message.settings || {}
    // 先墊一份：載入期間源就可能讀設定（正式載入後會用真正解析出來的 schema 重算）。
    if (message.components) {
      currentSettings = buildSettings(message.components.settingsJson, message.components.manifest, user)
    }
    const source = await loadSource(input, message.sourceKey, {
      httpBridge,
      settingsGetter: (key) => currentSettings[key],
      settingsSetter: writeSetting,
    }).catch(error => {
      if (currentStore) {
        releaseImageResources(currentStore)
        currentStore.destroy()
        currentStore = null
      }
      throw error
    })
    current = source
    currentSettings = buildSettings(source.settingsJson, source.manifest, user)
    // 載入期間寫的值蓋回去（buildSettings 是重新算一份，不會保留 setter 的修改）。
    for (const [key, value] of pendingWrites) {
      if (value === null) delete currentSettings[key]
      else currentSettings[key] = value
    }
    pendingWrites.clear()
    return { manifest: source.manifest, settingsJson: source.settingsJson ?? null, defaults: currentSettings, hasHome: source.hasHome === true }
  }

  // 唯讀：驗證「使用者值真的進到源看到的設定裡」用（探針）。
  if (message.type === "settingsSnapshot") {
    return { ...currentSettings }
  }

  // 設定完成通知（例如 oauth 登入）：源沒匯出就是 no-op。
  if (message.type === "notification") {
    if (!current || typeof current.handleNotification !== "function") return null
    await current.handleNotification(String(message.name || ""))
    return null
  }

  if (message.type === "initialize") {
    if (!current) throw new Error("source not loaded")
    current.initialize()
    return true
  }

  // 源有沒有 `process_page_image`／`process_cover_image`：有就代表這類圖要解密／解拼。
  if (message.type === "hasImageProcessor") {
    return { page: Boolean(current?.hasImageProcessor), cover: Boolean(current?.hasCoverImageProcessor) }
  }

  // 頁面圖位元組走 loopback HTTP（worker 裡是 async fetch，主執行緒不會被凍住）。
  if (message.type === "processPageImage") {
    if (!current) throw new Error("source not loaded")
    const meta = message.request || {}
    const cover = meta.cover === true
    if (cover ? !current.hasCoverImageProcessor : !current.hasImageProcessor) {
      throw new Error(cover ? "source has no process_cover_image" : "source has no process_page_image")
    }
    const store = currentStore
    const token = encodeURIComponent(String(message.token || ""))
    try {
      const input = await fetch(`/job/${token}`)
      if (!input.ok) throw new Error(`job fetch failed: ${input.status}`)
      const bytes = new Uint8Array(await input.arrayBuffer())

      const url = String(meta.url || "")
      const headers = meta.headers || {}
      const status = Number(meta.status || 200)
      const responseHeaders = meta.responseHeaders || {}
      const processed = cover
        ? await current.processCoverImage(bytes, url, headers, status, responseHeaders)
        : await current.processPageImage(
            bytes,
            meta.context && typeof meta.context === "object" ? meta.context : null,
            url,
            headers,
            status,
            responseHeaders
          )
      if (!processed) throw new Error(cover ? "process_cover_image returned no image" : "process_page_image returned no image")

      const output = await fetch(`/result/${token}`, { method: "POST", body: processed })
      if (!output.ok) throw new Error(`result post failed: ${output.status}`)
      return true
    } finally {
      if (store) releaseImageResources(store)
    }
  }

  if (message.type === "call") {
    if (!current) throw new Error("source not loaded")
    const method = current[message.method]
    if (typeof method !== "function") throw new Error("unknown method: " + message.method)
    return await method.apply(current, message.args || [])
  }

  throw new Error("unknown message: " + message.type)
}

self.onmessage = (event) => {
  const message = event.data
  handle(message).then(
    (value) => self.postMessage({ id: message.id, ok: true, value }),
    (error) => self.postMessage({ id: message.id, ok: false, error: String((error && error.message) || error) })
  )
}
