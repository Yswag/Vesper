import {
  appDataRoot,
  fileAccess,
  hasFileAccess,
  join,
  jsonFile,
  readText,
  remove,
  writeText,
  type JsonWrite,
} from "../engine/fs"
import { kv } from "../engine/storage"

const KV_META_KEY = "venera:sourceMeta"
const KV_CODE_PREFIX = "venera:sourceCode:"
const KV_ENABLED_PREFIX = "venera:sourceEnabled:"

export interface StoredSource {
  key: string
  kind?: "venera" | "aidoku" | "mihon"
  name: string
  version: string
  minAppVersion: string
  homeUrl: string
  iconUrl?: string
  origin: string | null
  installedAt: number
  updatedAt: number
  enabled: boolean
  settings?: Record<string, unknown>
  loggedIn?: boolean
  accountName?: string
}

interface SourceIndex {
  version: number
  sources: StoredSource[]
}

const INDEX_VERSION = 1

function sourcesDir(): string {
  return join(appDataRoot(), "sources")
}

function indexPath(): string {
  return join(sourcesDir(), "index.json")
}

function codePath(key: string): string {
  return join(sourcesDir(), `${safeFileName(key)}.js`)
}

function safeFileName(key: string): string {
  return key.replace(/[^\w.-]/g, "_")
}


const indexFile = jsonFile<SourceIndex>({
  path: indexPath,
  isValid: (value): value is SourceIndex => Array.isArray((value as SourceIndex | null)?.sources),
  indent: 2,
})

function readIndex(): { list: StoredSource[]; error?: string } {
  const disk = indexFile.read()
  switch (disk.state) {
    case "ok":
      return { list: disk.value.sources.filter(entry => entry && typeof entry.key === "string") }
    case "missing":
      return { list: migrateFromKv() }
    case "damaged":
      return { list: [] }
    case "unreadable":
      return { list: [], error: disk.message }
  }
}

function writeIndex(list: StoredSource[]): JsonWrite {
  return indexFile.write({ version: INDEX_VERSION, sources: list })
}

function migrateFromKv(): StoredSource[] {
  const legacy = kv.get(KV_META_KEY)
  if (!Array.isArray(legacy) || legacy.length === 0) {
    writeIndex([])
    return []
  }
  const list: StoredSource[] = []
  for (const entry of legacy as Array<Omit<StoredSource, "enabled">>) {
    const code = kv.get(KV_CODE_PREFIX + entry.key)
    if (typeof code === "string") writeText(codePath(entry.key), code)
    list.push({ ...entry, enabled: kv.get(KV_ENABLED_PREFIX + entry.key) !== false })
  }
  writeIndex(list)
  return list
}


function kvReadIndex(): StoredSource[] {
  const raw = kv.get(KV_META_KEY)
  if (!Array.isArray(raw)) return []
  return (raw as Array<Omit<StoredSource, "enabled">>).map(entry => ({
    ...entry,
    enabled: kv.get(KV_ENABLED_PREFIX + entry.key) !== false,
  }))
}

function kvWriteIndex(list: StoredSource[]) {
  kv.set(
    KV_META_KEY,
    list.map(({ enabled: _enabled, ...rest }) => rest)
  )
}

function useFiles(): boolean {
  return hasFileAccess()
}

export function storageMode(): "files" | "kv" | "unknown" {
  const access = fileAccess()
  if (access === null) return "unknown"
  return access ? "files" : "kv"
}


export function listSources(): StoredSource[] {
  return useFiles() ? readIndex().list : kvReadIndex()
}

export function getSource(key: string): StoredSource | undefined {
  return listSources().find(entry => entry.key === key)
}

export function getSourceCode(key: string): string | null {
  if (!useFiles()) {
    const code = kv.get(KV_CODE_PREFIX + key)
    return typeof code === "string" ? code : null
  }
  return readText(codePath(key))
}

export function hasSource(key: string): boolean {
  return getSource(key) !== undefined
}

export function saveSource(
  meta: Omit<StoredSource, "installedAt" | "updatedAt" | "enabled">,
  code: string
): StoredSource {
  const now = Date.now()
  const { list, error } = useFiles() ? readIndex() : { list: kvReadIndex(), error: undefined }
  if (error !== undefined) throw new Error(error)
  const index = list.findIndex(entry => entry.key === meta.key)
  const next: StoredSource = {
    ...meta,
    enabled: index >= 0 ? list[index].enabled : true,
    settings: meta.settings ?? (index >= 0 ? list[index].settings : undefined) ?? {},
    installedAt: index >= 0 ? list[index].installedAt : now,
    updatedAt: now,
  }
  if (index >= 0) list[index] = next
  else list.push(next)

  if (useFiles()) {
    if (!writeText(codePath(meta.key), code)) throw new Error(`${meta.key}.js`)
    const result = writeIndex(list)
    if (!result.ok) throw new Error(result.message)
  } else {
    kv.set(KV_CODE_PREFIX + meta.key, code)
    kvWriteIndex(list)
  }
  return next
}

export function removeSource(key: string) {
  const installed = listSources()
  const list = installed.filter(entry => entry.key !== key)
  if (useFiles()) {
    if (list.length === installed.length) return
    if (writeIndex(list).ok) remove(codePath(key))
  } else {
    kv.remove(KV_CODE_PREFIX + key)
    kvWriteIndex(list)
  }
}

export function isEnabled(key: string): boolean {
  return getSource(key)?.enabled !== false
}

function writeIndexOrKv(list: StoredSource[]): boolean {
  if (useFiles()) return writeIndex(list).ok
  kvWriteIndex(list)
  return true
}

export function setAccount(key: string, account: { loggedIn: boolean; accountName?: string }) {
  const list = listSources()
  const index = list.findIndex(entry => entry.key === key)
  if (index < 0) return
  list[index] = {
    ...list[index],
    loggedIn: account.loggedIn,
    accountName: account.accountName ?? (account.loggedIn ? list[index].accountName : undefined),
    updatedAt: Date.now(),
  }
  writeIndexOrKv(list)
}

export function updateSettings(key: string, settings: Record<string, unknown>) {
  const list = listSources()
  const index = list.findIndex(entry => entry.key === key)
  if (index < 0) return
  list[index] = { ...list[index], settings, updatedAt: Date.now() }
  writeIndexOrKv(list)
}

export function setEnabled(key: string, enabled: boolean) {
  const list = listSources()
  const index = list.findIndex(entry => entry.key === key)
  if (index < 0) return
  list[index] = { ...list[index], enabled, updatedAt: Date.now() }
  writeIndexOrKv(list)
}

export function reorderSources(keys: string[]): boolean {
  const list = listSources()
  const byKey = new Map(list.map(entry => [entry.key, entry]))
  const ordered: StoredSource[] = []
  for (const key of keys) {
    const entry = byKey.get(key)
    if (!entry) continue
    ordered.push(entry)
    byKey.delete(key)
  }
  for (const entry of list) {
    if (byKey.has(entry.key)) ordered.push(entry)
  }
  if (ordered.length !== list.length) return false
  if (!ordered.some((entry, index) => entry.key !== list[index].key)) return false
  return writeIndexOrKv(ordered)
}

export function conflictingKeys(keys: string[]): string[] {
  const installed = new Set(listSources().map(entry => entry.key))
  return keys.filter(key => installed.has(key))
}
