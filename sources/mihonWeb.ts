import { bareHost, hostOf } from "../engine/cookies"
import { log } from "../engine/log"
import { mihonUserAgent } from "../engine/mihon/network"

import { clearCookiesFor, headersOf, refOf, replaceSiteCookies, siteCookies } from "./mihon"
import { scopeMatches, scopeOfDomain, type JarCookie } from "./mihonCookies"
import type { InstalledSource } from "./registry"

export interface WebCookie {
  name: string
  value: string
  domain: string
}

export interface MihonWebSession {
  sourceKey: string
  apkKey: string
  url: string
  host: string
  userAgent: string
  headers: Record<string, string>
  cookies: WebCookie[]
}

const UNSAFE_HEADERS = new Set([
  "content-length",
  "host",
  "trailer",
  "te",
  "upgrade",
  "cookie2",
  "keep-alive",
  "transfer-encoding",
  "set-cookie",
  "origin",
])

function isSafeHeader(name: string, value: string): boolean {
  const lower = name.toLowerCase()
  if (UNSAFE_HEADERS.has(lower) || lower.startsWith("proxy-")) return false
  return !(lower === "connection" && value.toLowerCase() === "upgrade")
}

export function webViewHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {}
  const seen = new Set<string>()
  for (const [name, value] of Object.entries(headers)) {
    const lower = name.toLowerCase()
    if (lower === "user-agent" || seen.has(lower) || !isSafeHeader(name, value)) continue
    seen.add(lower)
    out[name] = value
  }
  return out
}

function userAgentOf(headers: Record<string, string>): string {
  for (const [name, value] of Object.entries(headers)) {
    if (name.toLowerCase() === "user-agent" && value.trim()) return value
  }
  return mihonUserAgent()
}

export function sameHost(url: string, host: string): boolean {
  return Boolean(host) && bareHost(hostOf(url)) === host
}

function toWebCookie(cookie: JarCookie): WebCookie {
  return { name: cookie.name, value: cookie.value, domain: cookie.scope }
}

function toJarCookie(cookie: WebCookie): JarCookie {
  return { scope: scopeOfDomain(cookie.domain), name: cookie.name, value: cookie.value }
}

export async function openWebSession(source: InstalledSource): Promise<MihonWebSession> {
  const ref = refOf(source)
  let headers: Record<string, string> = {}
  try {
    headers = await headersOf(source)
  } catch (failure) {
    log("warning", "mihon", `${ref.sourceKey} 的 headers 問不到，網頁不帶源的 headers`, failure)
  }
  const cookies = await siteCookies(ref.apkKey, ref.baseUrl)
  return {
    sourceKey: ref.sourceKey,
    apkKey: ref.apkKey,
    url: ref.baseUrl,
    host: bareHost(hostOf(ref.baseUrl)),
    userAgent: userAgentOf(headers),
    headers: webViewHeaders(headers),
    cookies: cookies.map(toWebCookie),
  }
}

export async function closeWebSession(session: MihonWebSession, cookies: readonly WebCookie[]): Promise<void> {
  const entries = cookies.map(toJarCookie).filter(cookie => cookie.scope && cookie.name)
  await replaceSiteCookies(session.apkKey, session.url, entries)
}

type StoredCookie = Awaited<ReturnType<WebViewController["getAllCookies"]>>[number]

function cookieId(cookie: StoredCookie): string {
  return JSON.stringify([cookie.name, cookie.domain, cookie.path, cookie.value])
}

function cookiesToKeep(
  cookies: readonly StoredCookie[],
  baseline: ReadonlySet<string>,
  host: string
): StoredCookie[] {
  const changed = cookies.filter(cookie => !baseline.has(cookieId(cookie)))
  const unchanged = cookies.filter(
    cookie => baseline.has(cookieId(cookie)) && scopeMatches(scopeOfDomain(cookie.domain), host)
  )
  return [...unchanged, ...changed]
}

const CLEAR_STORAGE_SCRIPT = `
  try { localStorage.clear() } catch (error) {}
  try { sessionStorage.clear() } catch (error) {}
  try {
    for (const database of await indexedDB.databases()) if (database.name) indexedDB.deleteDatabase(database.name)
  } catch (error) {}
  return true
`

function isWebUrl(url: string | null | undefined): url is string {
  return typeof url === "string" && /^https?:\/\//i.test(url)
}

export class MihonWebView {
  private session: MihonWebSession | null = null
  private closed = false
  private closing: Promise<void> | null = null
  private baseline: ReadonlySet<string> | null = null
  private readonly pending = new Set<string>()

  constructor(readonly controller: WebViewController) {
    controller.onNavigationAction = action => this.decide(action)
  }

  get homeUrl(): string {
    return this.session?.url ?? ""
  }

  currentUrl(): string {
    if (this.closed) return ""
    const url = this.controller.url
    return isWebUrl(url) ? url : this.homeUrl
  }

  async start(source: InstalledSource): Promise<void> {
    if (this.closed) return
    let session: MihonWebSession
    try {
      session = await openWebSession(source)
    } catch (failure) {
      if (this.closed) return
      throw failure
    }
    if (this.closed) return
    try {
      await this.controller.setSettings({ customUserAgent: session.userAgent })
      if (this.closed) return
      const existing = await this.controller.getAllCookies()
      for (const cookie of session.cookies) {
        const same = existing.filter(item => item.name === cookie.name && scopeOfDomain(item.domain) === cookie.domain)
        for (const item of same) {
          if (item.value === cookie.value) continue
          if (this.closed) return
          await this.controller.deleteCookie({ name: item.name, domain: item.domain, path: item.path })
        }
        if (same.some(item => item.value === cookie.value)) continue
        if (this.closed) return
        await this.controller.setCookie({
          name: cookie.name,
          value: cookie.value,
          domain: cookie.domain,
          path: "/",
          isSecure: false,
          isHTTPOnly: false,
          isSessionOnly: true,
        })
      }
      if (this.closed) return
      if (!this.baseline) {
        const seeded = await this.controller.getAllCookies()
        if (this.closed) return
        this.baseline = new Set(seeded.map(cookieId))
      }
      this.session = session
      await this.load(session.url)
    } catch (failure) {
      if (this.closed) return
      throw failure
    }
  }

  private headersFor(url: string): Record<string, string> {
    const session = this.session
    return session && sameHost(url, session.host) ? session.headers : {}
  }

  private async load(url: string): Promise<boolean> {
    if (this.closed) return false
    const headers = this.headersFor(url)
    if (Object.keys(headers).length > 0) this.pending.add(url)
    return await this.controller.loadRequest({ url, headers })
  }

  private decide(action: WebViewNavigationAction): WebViewNavigationPolicy {
    const url = action.url
    if (this.closed) return "allow"
    if (action.isMainFrame === false || action.method.toUpperCase() !== "GET" || !isWebUrl(url)) return "allow"
    if (this.pending.delete(url)) return "allow"
    if (Object.keys(this.headersFor(url)).length === 0) return "allow"
    if (action.navigationType !== "linkActivated" && action.navigationType !== "other") return "allow"
    if (url === this.controller.url) return "allow"
    void this.load(url)
    return "cancel"
  }

  async clearCookies(url: string = this.currentUrl()): Promise<number> {
    const session = this.session
    if (this.closed || !session || !url) return 0
    try {
      if (isWebUrl(this.controller.url)) await this.controller.callAsyncJavaScript(CLEAR_STORAGE_SCRIPT)
      if (this.closed) return 0
      const cookies = await this.controller.getCookies(url)
      if (this.closed) return 0
      for (const cookie of cookies) {
        if (this.closed) return 0
        await this.controller.deleteCookie({ name: cookie.name, domain: cookie.domain, path: cookie.path })
      }
      if (this.closed) return 0
      return await clearCookiesFor(session.apkKey, url)
    } catch (failure) {
      if (this.closed) return 0
      throw failure
    }
  }

  finish(): Promise<void> {
    if (this.closing) return this.closing
    this.closed = true
    const session = this.session
    this.session = null
    this.pending.clear()
    this.controller.onNavigationAction = undefined
    this.closing = session ? this.flushSession(session) : Promise.resolve()
    return this.closing
  }

  private async flushSession(session: MihonWebSession): Promise<void> {
    const cookies = await this.controller.getAllCookies()
    await closeWebSession(session, cookiesToKeep(cookies, this.baseline ?? new Set<string>(), session.host))
  }
}
