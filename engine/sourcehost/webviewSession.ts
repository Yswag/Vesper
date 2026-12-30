import { Convert } from "../convert"
import { bareHost, hostOf } from "../cookies"
import { log } from "../log"
import { delay, timerAfter, type TimerHandle } from "../timers"
import {
  mergeJar,
  PageCookies,
  parseDetailedCookies,
  withoutOverridden,
  type DetailedCookie,
} from "./webviewCookies"
import {
  BLOCK_IMAGE_RULES,
  blockNetworkRules,
  declaredCharset,
  externalScripts,
  parseResponse,
  replaceScripts,
  type InterceptedResponse,
} from "./webviewHtml"

type HeaderPair = [string, string]

interface PageEvent {
  type: string
  [field: string]: unknown
}

const WAIT_CAP_MS = 5_000
const COOKIE_POLL_MS = 250
const SLOT_WAIT_MS = 30_000
const DISPOSE_DELAY_MS = 300
const NETWORK_RULES = "vesper-network"
const IMAGE_RULES = "vesper-images"
const PAGE_ACCEPT = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"
const PAGE_EVENTS: WebViewEventType[] = ["commit", "loadFinish", "loadError", "webContentProcessTerminated"]

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error ?? "")
}

function onMain(): Promise<void> {
  return new Promise<void>(resolve => {
    try {
      Thread.runInMain(() => resolve())
    } catch {
      resolve()
    }
  })
}

function isWebUrl(url: string | null | undefined): url is string {
  return typeof url === "string" && /^https?:\/\//i.test(url)
}

function withoutFragment(url: string): string {
  return url.split("#")[0]
}

function headerPairs(raw: unknown): HeaderPair[] {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((pair): pair is unknown[] => Array.isArray(pair) && pair.length >= 2)
    .map(pair => [String(pair[0]), String(pair[1])])
}

function isExpression(source: string): boolean {
  try {
    new Function(`return (${source}\n)`)
    return true
  } catch {
    return false
  }
}

function evaluationScript(source: string): string {
  const trimmed: string = source.trim().replace(/;+$/, "")
  const value: string = isExpression(trimmed) ? `(${trimmed}\n)` : `(0, eval)(${JSON.stringify(source)})`
  return `
    try {
      const value = ${value};
      const json = JSON.stringify(value === undefined ? null : value);
      return json === undefined ? "null" : json;
    } catch (error) {
      return "null";
    }
  `
}

class WebViewSession {
  private readonly controller = new WebViewController()
  private readonly cookies = new PageCookies(this.controller)
  private readonly requests = new Map<string, (response: InterceptedResponse | null) => void>()
  private events: PageEvent[] = []
  private pendingCookies: DetailedCookie[] = []
  private wake: (() => void) | null = null
  private work: Promise<void> = Promise.resolve()
  private navigation = 0
  private navigating = false
  private pageUrl = ""
  private nextRequest = 1
  private closed = false

  constructor(
    readonly id: string,
    readonly sourceKey: string,
    private readonly userAgent: string,
    private readonly blockImages: boolean,
    private readonly intercept: boolean,
    private jar: DetailedCookie[]
  ) {}

  async open(): Promise<void> {
    await this.controller.setSettings({
      inactiveSchedulingPolicy: "none",
      ...(this.userAgent ? { customUserAgent: this.userAgent } : {}),
    })
    if (this.blockImages) await this.controller.addContentRuleList({ id: IMAGE_RULES, rules: BLOCK_IMAGE_RULES })
    this.controller.onNavigationAction = action => this.decide(action)
    for (const type of PAGE_EVENTS) await this.controller.addEventListener(type, event => this.observe(event))
  }

  private emit(event: PageEvent): void {
    if (this.closed) return
    this.events.push(event)
    this.wake?.()
  }

  private serially<T>(task: () => Promise<T>): Promise<T> {
    const run = this.work.then(async () => {
      await onMain()
      return await task()
    })
    this.work = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  private async collectCookies(): Promise<void> {
    if (this.closed) return
    const changes = await this.cookies.takeChanges()
    if (changes.length === 0) return
    this.jar = mergeJar(this.jar, changes)
    this.pendingCookies = [...withoutOverridden(this.pendingCookies, changes), ...changes]
  }

  async receiveCookies(raw: unknown): Promise<void> {
    const changes = parseDetailedCookies(raw)
    if (changes.length === 0) return
    await this.serially(async () => {
      await this.collectCookies()
      if (this.closed) return
      this.pendingCookies = withoutOverridden(this.pendingCookies, changes)
      this.jar = mergeJar(this.jar, changes)
      await this.cookies.apply(changes)
    })
  }

  private ask(url: string, headers: HeaderPair[], isForMainFrame: boolean): Promise<InterceptedResponse | null> {
    const requestId: string = `${this.id}-${this.nextRequest++}`
    return new Promise<InterceptedResponse | null>(resolve => {
      this.requests.set(requestId, resolve)
      this.emit({ type: "request", requestId, url, method: "GET", headers, isForMainFrame })
    })
  }

  reply(requestId: string, response: InterceptedResponse | null): void {
    const resolve = this.requests.get(requestId)
    this.requests.delete(requestId)
    resolve?.(response)
  }

  load(request: Record<string, unknown>): void {
    const token: number = ++this.navigation
    const run: Promise<void> =
      typeof request.html === "string"
        ? this.showHtml(token, String(request.baseUrl ?? "about:blank"), request.html)
        : this.openUrl(token, String(request.url ?? ""), headerPairs(request.headers))
    run.catch(error => {
      if (this.isStale(token)) return
      log("warning", "mihon", `${this.sourceKey} 的隱藏網頁載入失敗`, error)
      this.fail(String(request.url ?? request.baseUrl ?? ""), messageOf(error))
    })
  }

  private isStale(token: number): boolean {
    return this.closed || token !== this.navigation
  }

  private fail(url: string, message: string): void {
    this.navigating = false
    this.emit({ type: "error", url, code: -1, message, isForMainFrame: true })
  }

  private async enter(url: string): Promise<void> {
    await this.serially(async () => {
      if (!this.closed) await this.cookies.enter(bareHost(hostOf(url)), this.jar)
    })
  }

  private async openUrl(token: number, url: string, headers: HeaderPair[]): Promise<void> {
    await this.enter(url)
    if (this.isStale(token)) return
    const response = this.intercept && isWebUrl(url) ? await this.ask(url, this.pageHeaders(headers), true) : null
    if (this.isStale(token)) return
    if (!response) {
      await this.start(token, url, () => this.controller.loadRequest({ url, headers: Object.fromEntries(headers) }))
      return
    }
    if (response.bodyBase64 === null) {
      this.fail(url, "net::ERR_FAILED")
      return
    }
    const bytes: Uint8Array = Convert.decodeBase64(response.bodyBase64)
    const mimeType: string = response.mimeType ?? "text/html"
    const encoding: string = response.encoding ?? declaredCharset(bytes) ?? "utf-8"
    if (/html/i.test(mimeType) && /^utf-?8$/i.test(encoding)) {
      await this.showHtml(token, url, new TextDecoder("utf-8").decode(bytes), false)
      return
    }
    const data = Data.fromArrayBuffer(bytes.slice().buffer as ArrayBuffer)
    if (!data) throw new Error("empty page data")
    await this.start(token, url, () => this.controller.loadData(data, mimeType, encoding, url))
  }

  private pageHeaders(headers: HeaderPair[]): HeaderPair[] {
    const given = new Set<string>(headers.map(([name]) => name.toLowerCase()))
    const defaults: HeaderPair[] = [["Accept", PAGE_ACCEPT]]
    if (this.userAgent) defaults.push(["User-Agent", this.userAgent])
    return [...headers, ...defaults.filter(([name]) => !given.has(name.toLowerCase()))]
  }

  private async showHtml(token: number, url: string, html: string, isolate: boolean = true): Promise<void> {
    await this.enter(url)
    const answers = new Map<string, InterceptedResponse | null>()
    if (this.intercept && isWebUrl(url)) {
      const headers: HeaderPair[] = [["Accept", "*/*"], ["Referer", url]]
      if (this.userAgent) headers.push(["User-Agent", this.userAgent])
      await Promise.all(
        externalScripts(html, url).map(async script => {
          answers.set(script, await this.ask(script, headers, false))
        })
      )
    }
    if (this.isStale(token)) return
    const handled: boolean = [...answers.values()].some(answer => answer !== null)
    const rules =
      isolate && handled ? blockNetworkRules([...answers].filter(([, answer]) => !answer).map(([script]) => script)) : null
    const page: string = replaceScripts(html, url, answers)
    await this.start(token, url, () => this.controller.loadHTML(page, url), rules)
  }

  private async start(
    token: number,
    url: string,
    load: () => Promise<boolean>,
    rules: Array<Record<string, unknown>> | null = null
  ): Promise<void> {
    await this.serially(async () => {
      if (this.isStale(token)) return
      if (rules) await this.controller.addContentRuleList({ id: NETWORK_RULES, rules })
      else await this.controller.removeContentRuleList(NETWORK_RULES).catch(() => undefined)
      if (this.isStale(token)) return
      this.pageUrl = url
      this.navigating = true
      void load().catch(error => {
        if (!this.isStale(token)) this.fail(url, messageOf(error))
      })
    })
  }

  private decide(action: WebViewNavigationAction): WebViewNavigationPolicy {
    const url = action.url
    if (this.closed || this.navigating || !this.intercept) return "allow"
    if (action.isMainFrame === false || action.method.toUpperCase() !== "GET" || !isWebUrl(url)) return "allow"
    const isReload: boolean = action.navigationType === "reload"
    if (!isReload && url.includes("#") && withoutFragment(url) === withoutFragment(this.pageUrl)) return "allow"
    this.load({ url })
    return "cancel"
  }

  private observe(event: WebViewEvent): void {
    if (this.closed || !event.isMainFrame) return
    if (event.type === "webContentProcessTerminated") {
      this.emit({ type: "gone", didCrash: true })
      return
    }
    const url: string = isWebUrl(event.state.url) ? event.state.url : this.pageUrl
    if (event.type === "loadError") {
      const reason: string = `${event.error?.code ?? ""} ${event.error?.message ?? ""}`.trim()
      if (/cancel|-999|interrupt/i.test(reason)) return
      this.fail(url, reason)
      return
    }
    this.navigating = false
    if (event.type === "commit") {
      this.pageUrl = url
      this.emit({ type: "pageStarted", url })
      return
    }
    this.emit({ type: "pageFinished", url })
  }

  evaluate(callId: unknown, source: string): void {
    const script: string = evaluationScript(source)
    void onMain()
      .then(() => (this.closed ? "null" : this.controller.evaluateJavaScript<string>(script)))
      .catch(() => "null")
      .then(json => this.emit({ type: "evalResult", callId, json: typeof json === "string" ? json : "null" }))
  }

  async wait(timeoutMs: number): Promise<PageEvent[]> {
    const deadline: number = Date.now() + Math.min(Math.max(0, timeoutMs), WAIT_CAP_MS)
    for (;;) {
      await this.serially(() => this.collectCookies())
      if (this.closed) throw new Error("page closed")
      if (this.events.length > 0 || this.pendingCookies.length > 0) return this.takeEvents()
      const left: number = deadline - Date.now()
      if (left <= 0) return []
      await this.nextEvent(Math.min(left, COOKIE_POLL_MS))
    }
  }

  private takeEvents(): PageEvent[] {
    const events = this.events
    const cookies = this.pendingCookies
    this.events = []
    this.pendingCookies = []
    return cookies.length > 0 ? [{ type: "cookies", cookies }, ...events] : events
  }

  private nextEvent(ms: number): Promise<void> {
    if (this.closed || this.events.length > 0) return Promise.resolve()
    return new Promise<void>(resolve => {
      let timer: TimerHandle | null = null
      const finish = (): void => {
        this.wake = null
        timer?.cancel()
        resolve()
      }
      this.wake = finish
      timer = timerAfter(finish, ms)
      if (timer === null) finish()
    })
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    this.wake?.()
    for (const resolve of [...this.requests.values()]) resolve(null)
    this.requests.clear()
    await this.work
    await onMain()
    try {
      this.controller.onNavigationAction = undefined
      await this.controller.stopLoading()
      await this.controller.loadHTML("<html></html>", "about:blank")
      await delay(DISPOSE_DELAY_MS)
      await onMain()
    } catch (error) {
      log("warning", "mihon", `${this.sourceKey} 的隱藏網頁沒有正常停下`, error)
    } finally {
      try {
        this.controller.dispose()
      } catch {
      }
    }
  }
}

interface SlotWaiter {
  sourceKey: string
  settle: (granted: boolean) => void
}

const sessions = new Map<string, WebViewSession>()
const slotQueue: SlotWaiter[] = []
let slotOwner: string | null = null
let slotHolders = 0
let nextSession = 1

interface Usage {
  spentMs: number
  openedAt: number
  open: number
}

const usages = new Map<string, Usage>()

function usageOf(sourceKey: string): Usage {
  const existing = usages.get(sourceKey)
  if (existing) return existing
  const created: Usage = { spentMs: 0, openedAt: 0, open: 0 }
  usages.set(sourceKey, created)
  return created
}

function beginUsage(sourceKey: string): void {
  const usage = usageOf(sourceKey)
  if (usage.open === 0) usage.openedAt = Date.now()
  usage.open += 1
}

function endUsage(sourceKey: string): void {
  const usage = usageOf(sourceKey)
  usage.open = Math.max(0, usage.open - 1)
  if (usage.open === 0) usage.spentMs += Date.now() - usage.openedAt
}

export function webViewTime(sourceKey: string): number {
  const usage = usages.get(sourceKey)
  if (!usage) return 0
  return usage.spentMs + (usage.open > 0 ? Date.now() - usage.openedAt : 0)
}

export function openWebViews(sourceKey?: string): number {
  let count = 0
  for (const session of sessions.values()) if (sourceKey === undefined || session.sourceKey === sourceKey) count += 1
  return count
}

function acquireSlot(sourceKey: string): Promise<boolean> {
  if (slotOwner === null || slotOwner === sourceKey) {
    slotOwner = sourceKey
    slotHolders += 1
    return Promise.resolve(true)
  }
  return new Promise<boolean>(resolve => {
    let timer: TimerHandle | null = null
    const waiter: SlotWaiter = {
      sourceKey,
      settle: granted => {
        timer?.cancel()
        const index = slotQueue.indexOf(waiter)
        if (index >= 0) slotQueue.splice(index, 1)
        resolve(granted)
      },
    }
    slotQueue.push(waiter)
    timer = timerAfter(() => waiter.settle(false), SLOT_WAIT_MS)
    if (timer === null) waiter.settle(false)
  })
}

function releaseSlot(): void {
  slotHolders = Math.max(0, slotHolders - 1)
  if (slotHolders > 0) return
  slotOwner = null
  const next = slotQueue[0]
  if (!next) return
  slotOwner = next.sourceKey
  slotHolders = 1
  next.settle(true)
}

async function createSession(sourceKey: string, request: Record<string, unknown>): Promise<WebViewSession> {
  beginUsage(sourceKey)
  let granted = false
  try {
    granted = await acquireSlot(sourceKey)
    if (!granted) throw new Error("another page is still open")
    await onMain()
    const session = new WebViewSession(
      `web-${nextSession++}`,
      sourceKey,
      typeof request.userAgent === "string" ? request.userAgent : "",
      request.blockImages === true,
      request.intercept === true,
      parseDetailedCookies(request.cookies)
    )
    sessions.set(session.id, session)
    try {
      await session.open()
    } catch (error) {
      sessions.delete(session.id)
      await session.close()
      throw error
    }
    return session
  } catch (error) {
    if (granted) releaseSlot()
    endUsage(sourceKey)
    throw error
  }
}

function closeSession(session: WebViewSession): Promise<void> {
  if (!sessions.delete(session.id)) return Promise.resolve()
  endUsage(session.sourceKey)
  return session.close().finally(releaseSlot)
}

export async function closeWebViews(sourceKey?: string): Promise<void> {
  const matches = (key: string): boolean => sourceKey === undefined || key === sourceKey
  for (const waiter of slotQueue.filter(item => matches(item.sourceKey))) waiter.settle(false)
  await Promise.all([...sessions.values()].filter(session => matches(session.sourceKey)).map(closeSession))
}

async function perform(sourceKey: string, request: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (request.op === "create") return { id: (await createSession(sourceKey, request)).id }
  const session = sessions.get(String(request.id ?? ""))
  if (request.op === "destroy") {
    if (session) void closeSession(session)
    return {}
  }
  if (!session || session.sourceKey !== sourceKey) throw new Error("page not found")
  if (request.op === "wait") return { events: await session.wait(Number(request.timeoutMs) || 0) }
  await session.receiveCookies(request.cookies)
  switch (request.op) {
    case "load":
      session.load(request)
      return {}
    case "eval":
      session.evaluate(request.callId, String(request.script ?? ""))
      return {}
    case "reply":
      session.reply(String(request.requestId ?? ""), parseResponse(request.response))
      return {}
    default:
      throw new Error(`unknown operation ${String(request.op)}`)
  }
}

export async function handleWebViewRequest(
  sourceKey: string,
  request: Record<string, unknown>
): Promise<Record<string, unknown>> {
  try {
    return await perform(sourceKey, request)
  } catch (error) {
    log("warning", "mihon", `${sourceKey} 的隱藏網頁 ${String(request.op)} 失敗`, error)
    return { error: messageOf(error) || "page operation failed" }
  }
}
