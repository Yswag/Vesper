export interface InterceptedResponse {
  status: number
  mimeType: string | null
  encoding: string | null
  bodyBase64: string | null
}

const SCRIPT_TAG = /<script\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi
const SRC_ATTRIBUTE = /(\ssrc\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i
const MODULE_TYPE = /\stype\s*=\s*["']?module\b/i
const LOAD_CHECKS = /\s(?:integrity|crossorigin)(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))?/gi
const FAILED_SCRIPT = "vesper-failed:script"

export function parseResponse(raw: unknown): InterceptedResponse | null {
  if (!raw || typeof raw !== "object") return null
  const value = raw as Record<string, unknown>
  return {
    status: typeof value.status === "number" ? value.status : 200,
    mimeType: typeof value.mimeType === "string" && value.mimeType ? value.mimeType : null,
    encoding: typeof value.encoding === "string" && value.encoding ? value.encoding : null,
    bodyBase64: typeof value.bodyBase64 === "string" ? value.bodyBase64 : null,
  }
}

function scriptUrl(tag: string, pageUrl: string): string | null {
  if (MODULE_TYPE.test(tag)) return null
  const match = SRC_ATTRIBUTE.exec(tag)
  const source: string = (match?.[2] ?? match?.[3] ?? match?.[4] ?? "").replace(/&amp;/gi, "&").trim()
  if (!source) return null
  try {
    const url: string = new URL(source, pageUrl).href
    return /^https?:/i.test(url) ? url : null
  } catch {
    return null
  }
}

export function externalScripts(html: string, pageUrl: string): string[] {
  const urls = new Set<string>()
  for (const [tag] of html.matchAll(SCRIPT_TAG)) {
    const url = scriptUrl(tag, pageUrl)
    if (url) urls.add(url)
  }
  return [...urls]
}

function scriptSource(response: InterceptedResponse): string {
  if (response.bodyBase64 === null || response.status >= 400) return FAILED_SCRIPT
  const charset: string = response.encoding ? `;charset=${response.encoding}` : ""
  return `data:text/javascript${charset};base64,${response.bodyBase64}`
}

export function replaceScripts(
  html: string,
  pageUrl: string,
  answers: ReadonlyMap<string, InterceptedResponse | null>
): string {
  return html.replace(SCRIPT_TAG, tag => {
    const url = scriptUrl(tag, pageUrl)
    const response = url ? answers.get(url) : null
    if (!response) return tag
    return tag
      .replace(LOAD_CHECKS, "")
      .replace(SRC_ATTRIBUTE, (_match: string, name: string) => `${name}"${scriptSource(response)}"`)
  })
}

export function declaredCharset(bytes: Uint8Array): string | null {
  let head = ""
  for (const byte of bytes.subarray(0, 2048)) head += String.fromCharCode(byte)
  return /<meta\b[^>]*\bcharset\s*=\s*["']?([\w-]+)/i.exec(head)?.[1] ?? null
}

function escapeFilter(url: string): string {
  return url.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")
}

export function blockNetworkRules(allowed: readonly string[]): Array<Record<string, unknown>> {
  return [
    { trigger: { "url-filter": "^https?://" }, action: { type: "block" } },
    ...allowed.map(url => ({
      trigger: { "url-filter": `^${escapeFilter(url)}$` },
      action: { type: "ignore-previous-rules" },
    })),
  ]
}

export const BLOCK_IMAGE_RULES: Array<Record<string, unknown>> = [
  { trigger: { "url-filter": "^https?://", "resource-type": ["image"] }, action: { type: "block" } },
]
