import type { Cookie as StoredCookie } from "scripting"

import { bareHost, domainMatchesHost } from "../cookies"

export interface DetailedCookie {
  name: string
  value: string
  domain: string
  hostOnly: boolean
  path: string
  secure: boolean
  httpOnly: boolean
  expires: number | null
}

export type CookieStore = Pick<WebViewController, "getAllCookies" | "setCookie" | "deleteCookie">

function cookieKey(cookie: DetailedCookie): string {
  return JSON.stringify([cookie.name, cookie.domain, cookie.hostOnly, cookie.path])
}

function sameContent(left: DetailedCookie, right: DetailedCookie): boolean {
  return (
    left.value === right.value &&
    left.secure === right.secure &&
    left.httpOnly === right.httpOnly &&
    left.expires === right.expires
  )
}

function matchesHost(cookie: DetailedCookie, host: string): boolean {
  return cookie.hostOnly ? cookie.domain === host : domainMatchesHost(cookie.domain, host)
}

function isDeletion(cookie: DetailedCookie): boolean {
  return cookie.expires !== null && cookie.expires * 1000 <= Date.now()
}

export function parseDetailedCookies(raw: unknown): DetailedCookie[] {
  if (!Array.isArray(raw)) return []
  const out: DetailedCookie[] = []
  for (const item of raw as Array<Record<string, unknown>>) {
    const name: string = typeof item?.name === "string" ? item.name : ""
    const domain: string = bareHost(typeof item?.domain === "string" ? item.domain : "")
    if (!name || !domain) continue
    out.push({
      name,
      value: typeof item.value === "string" ? item.value : "",
      domain,
      hostOnly: item.hostOnly === true,
      path: typeof item.path === "string" && item.path.startsWith("/") ? item.path : "/",
      secure: item.secure === true,
      httpOnly: item.httpOnly === true,
      expires: typeof item.expires === "number" ? item.expires : null,
    })
  }
  return out
}

function fromStored(cookie: StoredCookie): DetailedCookie {
  const expiresAt: number = cookie.expiresDate ? new Date(cookie.expiresDate).getTime() : Number.NaN
  return {
    name: cookie.name,
    value: cookie.value,
    domain: bareHost(cookie.domain),
    hostOnly: !cookie.domain.startsWith("."),
    path: cookie.path || "/",
    secure: cookie.isSecure,
    httpOnly: cookie.isHTTPOnly,
    expires: !cookie.isSessionOnly && Number.isFinite(expiresAt) ? Math.floor(expiresAt / 1000) : null,
  }
}

function storedDomain(cookie: DetailedCookie): string {
  return cookie.hostOnly ? cookie.domain : `.${cookie.domain}`
}

async function write(store: CookieStore, cookie: DetailedCookie): Promise<void> {
  await store.setCookie({
    name: cookie.name,
    value: cookie.value,
    domain: storedDomain(cookie),
    path: cookie.path,
    isSecure: cookie.secure,
    isHTTPOnly: cookie.httpOnly,
    isSessionOnly: cookie.expires === null,
    expiresDate: cookie.expires === null ? null : new Date(cookie.expires * 1000),
  })
}

async function erase(store: CookieStore, cookie: DetailedCookie): Promise<void> {
  await store.deleteCookie({ name: cookie.name, domain: storedDomain(cookie), path: cookie.path })
}

export class PageCookies {
  private readonly hosts = new Set<string>()
  private baseline = new Map<string, DetailedCookie>()

  constructor(private readonly store: CookieStore) {}

  private async snapshot(): Promise<Map<string, DetailedCookie>> {
    const out = new Map<string, DetailedCookie>()
    for (const stored of await this.store.getAllCookies()) {
      const cookie: DetailedCookie = fromStored(stored)
      if ([...this.hosts].some(host => matchesHost(cookie, host))) out.set(cookieKey(cookie), cookie)
    }
    return out
  }

  async enter(host: string, jar: readonly DetailedCookie[]): Promise<void> {
    if (!host || this.hosts.has(host)) return
    this.hosts.add(host)
    const wanted = new Set<string>(jar.map(cookieKey))
    const current = await this.snapshot()
    for (const [key, cookie] of current) {
      if (matchesHost(cookie, host) && !wanted.has(key)) await erase(this.store, cookie)
    }
    for (const cookie of jar) {
      if (isDeletion(cookie)) continue
      const existing = current.get(cookieKey(cookie))
      if (!existing || !sameContent(existing, cookie)) await write(this.store, cookie)
    }
    this.baseline = await this.snapshot()
  }

  async apply(changes: readonly DetailedCookie[]): Promise<void> {
    if (changes.length === 0) return
    for (const cookie of changes) {
      if (isDeletion(cookie)) await erase(this.store, cookie)
      else await write(this.store, cookie)
    }
    this.baseline = await this.snapshot()
  }

  async takeChanges(): Promise<DetailedCookie[]> {
    if (this.hosts.size === 0) return []
    const before = this.baseline
    const after = await this.snapshot()
    this.baseline = after
    const out: DetailedCookie[] = []
    for (const [key, cookie] of before) {
      if (!after.has(key)) out.push({ ...cookie, value: "", expires: 0 })
    }
    for (const [key, cookie] of after) {
      const old = before.get(key)
      if (!old || !sameContent(old, cookie)) out.push(cookie)
    }
    return out
  }
}

export function mergeJar(jar: readonly DetailedCookie[], changes: readonly DetailedCookie[]): DetailedCookie[] {
  const out = new Map<string, DetailedCookie>(jar.map(cookie => [cookieKey(cookie), cookie]))
  for (const cookie of changes) {
    if (isDeletion(cookie)) out.delete(cookieKey(cookie))
    else out.set(cookieKey(cookie), cookie)
  }
  return [...out.values()]
}

export function withoutOverridden(
  pending: readonly DetailedCookie[],
  changes: readonly DetailedCookie[]
): DetailedCookie[] {
  const overridden = new Set<string>(changes.map(cookieKey))
  return pending.filter(cookie => !overridden.has(cookieKey(cookie)))
}
