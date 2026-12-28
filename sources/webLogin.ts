import type { Cookie } from "../engine/convert-types"
import { bareHost, domainMatchesHost, getCookies, hostOf, setCookies } from "../engine/cookies"
import { writeSourceData } from "../engine/host"
import { log } from "../engine/log"
import { timerAfter, type TimerHandle } from "../engine/timers"
import { t } from "../i18n"

export interface WebLoginSpec {
  url: string
  checkStatus?: (url: string, title: string) => unknown
  onLoginSuccess?: () => unknown
}

export interface WebLoginResult {
  outcome: "success" | "manual" | "cancelled"
  cookies: number
  checkCalls: number
}

const POLL_MS = 800
const LOAD_TIMEOUT_MS = 20000
const CALLBACK_TIMEOUT_MS = 10000

let running = false

function withTimeout<T>(task: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const expire = (): void => reject(new Error(t("sources.login.timeout", { subject: what, seconds: ms / 1000 })))
    const timer = timerAfter(expire, ms)
    if (timer === null) {
      task.catch(() => {})
      expire()
      return
    }
    task.then(
      value => {
        timer.cancel()
        resolve(value)
      },
      error => {
        timer.cancel()
        reject(error)
      }
    )
  })
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}


function toBrowserCookie(cookie: Cookie, host: string) {
  return {
    name: cookie.name,
    value: cookie.value,
    domain: cookie.domain === host ? cookie.domain : `.${cookie.domain}`,
    path: "/",
    isSecure: false,
    isHTTPOnly: false,
    isSessionOnly: true,
    expiresDate: null,
  }
}

export async function seedCookies(controller: WebViewController, sourceKey: string, url: string): Promise<number> {
  const host = bareHost(hostOf(url))
  let count = 0
  for (const cookie of getCookies(sourceKey, url)) {
    try {
      if (await controller.setCookie(toBrowserCookie(cookie, host))) count++
    } catch (error) {
      log("warning", "account", `${sourceKey} 播種 cookie 失敗：${cookie.name}`, error)
    }
  }
  return count
}

export async function harvestCookies(
  controller: WebViewController,
  urls: string[],
  seeded: readonly Cookie[] = []
): Promise<Cookie[]> {
  const hosts = urls.map(hostOf).filter(Boolean)
  const all = await controller.getAllCookies()
  const out: Cookie[] = []
  const at = new Map<string, number>()
  for (const raw of all ?? []) {
    const name = raw?.name
    if (!name) continue
    const domain = bareHost(raw.domain || "")
    if (hosts.length > 0 && !hosts.some(host => domainMatchesHost(domain, host))) continue
    const cookie: Cookie = { name, value: raw.value ?? "", domain }
    const id = `${name}\u0000${domain}`
    const index = at.get(id)
    if (index !== undefined) {
      const stale = seeded.some(old => old.name === name && old.domain === domain && old.value === cookie.value)
      if (!stale) out[index] = cookie
      continue
    }
    at.set(id, out.length)
    out.push(cookie)
  }
  return out
}

export async function dumpLocalStorage(controller: WebViewController, keys?: string[]): Promise<Record<string, string>> {
  try {
    const script =
      keys && keys.length > 0
        ? `return (() => { try { const o = {}; const keys = ${JSON.stringify(keys)}; for (let i = 0; i < keys.length; i++) { const k = keys[i]; const v = localStorage.getItem(k); if (v) o[k] = String(v); } return JSON.stringify(o); } catch (e) { return ''; } })()`
        : "return (() => { try { const o = {}; for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k != null) o[k] = String(localStorage.getItem(k)); } return JSON.stringify(o); } catch (e) { return ''; } })()"
    const json = await controller.evaluateJavaScript<string>(script)
    if (!json) return {}
    const parsed = JSON.parse(json) as unknown
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {}
    const out: Record<string, string> = {}
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) out[key] = String(value)
    return out
  } catch {
    return {}
  }
}


export async function runWebLogin(params: {
  sourceKey: string
  sourceName: string
  spec: WebLoginSpec
}): Promise<WebLoginResult> {
  if (running) throw new Error(t("sources.login.windowBusy"))
  running = true

  const { sourceKey, sourceName, spec } = params
  const controller = new WebViewController({ ephemeral: true })
  const previous = getCookies(sourceKey, spec.url)

  let timer: TimerHandle | null = null
  let polling = false
  let handlingSuccess = false
  let checkCalls = 0
  let lastUrl: string | null = null
  let lastTitle: string | null = null
  let warnedThrow = false
  let warnedNonBool = false
  let result: WebLoginResult | null = null
  let captured: string[] = []
  let successTask: Promise<void> | null = null

  function stopPolling() {
    polling = false
    if (timer !== null) {
      timer.cancel()
      timer = null
    }
  }

  function schedule() {
    if (!polling || handlingSuccess) return
    const next = timerAfter(() => {
      timer = null
      void tick()
    }, POLL_MS)
    if (next === null) {
      polling = false
      return
    }
    timer = next
  }

  function isLoggedIn(url: string, title: string): boolean {
    const fn = spec.checkStatus
    if (typeof fn !== "function") return false
    try {
      const value = fn(url, title)
      if (value === true) return true
      if (!warnedNonBool && value !== false && value != null) {
        warnedNonBool = true
        const hint = typeof (value as { then?: unknown }).then === "function" ? "（checkStatus 應該是同步函式）" : ""
        log("warning", "account", `${sourceKey} 的 checkStatus 回傳非布林值，當作未登入${hint}`, value)
      }
      return false
    } catch (error) {
      if (!warnedThrow) {
        warnedThrow = true
        log("warning", "account", `${sourceKey} 的 checkStatus 拋錯，當作未登入`, error)
      }
      return false
    }
  }

  async function finishSuccess(url: string) {
    const storage = await dumpLocalStorage(controller)
    if (Object.keys(storage).length > 0) writeSourceData(sourceKey, "_localStorage", storage)
    const cookies = await harvestCookies(controller, [url, spec.url], previous)
    captured = cookies.map(cookie => cookie.name)
    setCookies(sourceKey, url, cookies)
    if (typeof spec.onLoginSuccess === "function") {
      try {
        await withTimeout(Promise.resolve(spec.onLoginSuccess()), CALLBACK_TIMEOUT_MS, t("sources.login.callback"))
      } catch (error) {
        log("warning", "account", `${sourceKey} 的 onLoginSuccess() 失敗（登入仍算成功）`, error)
      }
    }
    result = { outcome: "success", cookies: cookies.length, checkCalls }
    stopPolling()
    controller.dismiss()
  }

  async function tick() {
    if (!polling || handlingSuccess) return
    let url = lastUrl
    let title = lastTitle
    try {
      const value = await controller.evaluateJavaScript<string>("return location.href")
      if (typeof value === "string" && value) url = value
    } catch {
    }
    try {
      const value = await controller.evaluateJavaScript<string>("return document.title")
      if (typeof value === "string") title = value
    } catch {
    }
    if (!polling || handlingSuccess) return
    if (url && (url !== lastUrl || title !== lastTitle)) {
      lastUrl = url
      lastTitle = title
      checkCalls++
      if (isLoggedIn(url, title ?? "")) {
        handlingSuccess = true
        stopPolling()
        successTask = finishSuccess(url)
        await successTask
        return
      }
    }
    schedule()
  }

  let closedResolve: () => void = () => {}
  const closed = new Promise<void>(resolve => {
    closedResolve = resolve
  })

  try {
    const seeded = await seedCookies(controller, sourceKey, spec.url)

    void controller
      .present({ navigationTitle: t("sources.login.windowTitle", { name: sourceName }) })
      .catch(error => log("warning", "account", "瀏覽器登入視窗異常", error))
      .then(() => closedResolve())

    try {
      await withTimeout(
        (async () => {
          await controller.loadURL(spec.url)
          await controller.waitForLoad()
        })(),
        LOAD_TIMEOUT_MS,
        t("sources.login.pageLoading")
      )
    } catch (error) {
      stopPolling()
      controller.dismiss()
      await closed
      throw new Error(t("sources.login.pageLoadFailed", { message: messageOf(error) }))
    }

    polling = true
    schedule()
    await closed
    stopPolling()

    if (successTask) {
      await successTask
    } else {
      const cookies = await harvestCookies(controller, [lastUrl ?? spec.url, spec.url], previous)
      if (cookies.length === 0) {
        result = { outcome: "cancelled", cookies: 0, checkCalls }
      } else {
        const confirmed = await Dialog.confirm({
          title: t("sources.login.incompleteTitle"),
          message: t("sources.login.incompleteMessage", { count: cookies.length }),
          confirmLabel: t("sources.login.saveCookies"),
        })
        if (confirmed) {
          setCookies(sourceKey, lastUrl ?? spec.url, cookies)
          captured = cookies.map(cookie => cookie.name)
          result = { outcome: "manual", cookies: cookies.length, checkCalls }
        } else {
          result = { outcome: "cancelled", cookies: 0, checkCalls }
        }
      }
    }

    if (!result) result = { outcome: "cancelled", cookies: 0, checkCalls }

    log(
      "info",
      "account",
      `${sourceKey} 瀏覽器登入：${result.outcome}（cookie ${result.cookies} 個，checkStatus 問了 ${result.checkCalls} 次，播種 ${seeded} 個）`,
      { cookies: captured, ua: controller.getCustomUserAgent() || "（預設）" }
    )
    return result
  } finally {
    stopPolling()
    running = false
    try {
      controller.dispose()
    } catch {
    }
  }
}
