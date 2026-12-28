import { type Cookie, setCookies } from "./cookies"
import { isCloudflareChallenge } from "./cloudflareDetect"
import { log } from "./log"
import { timerAfter, type TimerHandle } from "./timers"
import { t } from "../i18n"

export { isCloudflareChallenge }

let sourceNameLookup: ((key: string) => string | undefined) | null = null

export function setCloudflareSourceNameLookup(lookup: ((key: string) => string | undefined) | null): void {
  sourceNameLookup = lookup
}

const CF_TIMEOUT_MS = 45000
const INITIAL_OFFSCREEN_WAIT_MS = 2500
const POLL_INTERVAL_MS = 1000

export interface CloudflareSolveOptions {
  hostJarNames?: readonly string[]
  timeoutMs?: number
}

interface SolverWaiter {
  sourceKey: string
  url: string
  hostJarNames?: readonly string[]
}

interface ActiveSolver {
  promise: Promise<Cookie[]>
  waiters: SolverWaiter[]
}

const activeSolvers = new Map<string, ActiveSolver>()

function originOf(url: string): string {
  const m = /^https?:\/\/[^/]+/i.exec(url)
  return m ? m[0].toLowerCase() : url
}

function solverKey(origin: string, userAgent: string): string {
  return `${origin}\n${userAgent}`
}

export async function solveCloudflare(
  sourceKey: string,
  url: string,
  userAgent: string,
  options: CloudflareSolveOptions = {}
): Promise<Cookie[]> {
  const origin = originOf(url)
  const key = solverKey(origin, userAgent)
  const waiter: SolverWaiter = { sourceKey, url, hostJarNames: options.hostJarNames }
  const existing = activeSolvers.get(key)
  if (existing) {
    log("info", "cf", `同網域 (${origin}) 與同 UA 已有過盾任務進行中，排隊等待結果`)
    existing.waiters.push(waiter)
    return existing.promise
  }

  const timeoutMs = options.timeoutMs ?? CF_TIMEOUT_MS
  const waiters: SolverWaiter[] = [waiter]

  const task = (async (): Promise<Cookie[]> => {
    log("info", "cf", `開始處理 Cloudflare 驗證: ${origin}`, { sourceKey, url })
    const controller = new WebViewController()
    controller.setCustomUserAgent(userAgent)

    let isPresented = false
    let settled = false
    let closed = false
    let wake: (() => void) | null = null
    const startedAt = Date.now()

    const waitTick = (ms: number): Promise<void> => {
      if (closed) return Promise.resolve()
      return new Promise<void>((resolve, reject) => {
        const timer: TimerHandle | null = timerAfter(() => {
          wake = null
          resolve()
        }, ms)
        if (timer === null) {
          reject(new Error("無法建立過盾計時器"))
          return
        }
        wake = () => {
          wake = null
          clearTimeout(timer)
          resolve()
        }
      })
    }

    try {
      try {
        const oldCookies = await controller.getCookies(`${origin}/`).catch(() => [] as Cookie[])
        const toDelete = oldCookies.filter(c => c.name === "cf_clearance" || c.name.startsWith("cf_chl"))
        if (toDelete.length > 0) {
          log("info", "cf", `清理 ${toDelete.length} 個殘留的 Cloudflare Cookie: ${origin}`)
          for (const c of toDelete) {
            await controller.deleteCookie(c).catch(() => false)
          }
        }
      } catch (err) {
        log("warning", "cf", `預清理 CF Cookie 失敗（繼續嘗試導航）: ${origin}`, { error: String(err) })
      }

      await controller.loadURL(url)

      const checkScript = `return (function() {
        try {
          var title = document.title || '';
          if (/Just a moment|Attention Required|请稍候/i.test(title)) return false;
          var body = document.body;
          if (!body || body.innerHTML.length < 512) return false;
          return true;
        } catch (e) {
          return false;
        }
      })()`

      while (Date.now() - startedAt < timeoutMs) {
        await waitTick(POLL_INTERVAL_MS)
        const lastCheck = closed

        if (!isPresented && Date.now() - startedAt >= INITIAL_OFFSCREEN_WAIT_MS) {
          log("info", "cf", `離屏等待未放行，彈出驗證視窗供用戶操作: ${origin}`)
          isPresented = true
          const sourceName = sourceNameLookup?.(sourceKey) || sourceKey
          const title = t("sources.verificationTitle", { name: sourceName })
          Promise.resolve(
            controller.present({
              fullscreen: true,
              navigationTitle: title,
            })
          )
            .catch(err => log("warning", "cf", `驗證視窗異常: ${origin}`, err))
            .then(() => {
              if (settled) return
              closed = true
              wake?.()
            })
        }

        const domReady = await controller.evaluateJavaScript<boolean>(checkScript).catch(() => false)
        const cookies = domReady ? await controller.getCookies(url).catch(() => [] as Cookie[]) : []
        const hasClearance = cookies.some(c => c.name === "cf_clearance")

        if (hasClearance) {
          log("info", "cf", `Cloudflare 驗證通過 (${Date.now() - startedAt}ms)`, {
            sourceKey,
            cookiesCount: cookies.length,
          })

          for (const target of waiters) {
            const picked = target.hostJarNames
              ? cookies.filter(c => target.hostJarNames!.includes(c.name))
              : cookies
            setCookies(target.sourceKey, target.url, picked)
          }

          settled = true
          if (isPresented && !closed) {
            controller.dismiss()
          }
          return cookies
        }
        if (lastCheck) throw new Error(t("sources.verificationClosed"))
      }

      throw new Error(t("sources.verificationTimeout", { seconds: Math.round(timeoutMs / 1000) }))
    } catch (e) {
      settled = true
      if (isPresented && !closed) {
        controller.dismiss()
      }
      log("error", "cf", `Cloudflare 驗證失敗: ${origin}`, {
        error: e instanceof Error ? e.message : String(e),
      })
      throw e
    } finally {
      controller.dispose()
      activeSolvers.delete(key)
    }
  })()

  activeSolvers.set(key, { promise: task, waiters })
  return task
}
