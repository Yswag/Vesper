import { createEmitter } from "../engine/emitter"
import { appDataRoot, hasFileAccess, join, jsonFile } from "../engine/fs"
import { log } from "../engine/log"
import { kv } from "../engine/storage"

import type { CatalogEntry } from "./catalog"

const KV_KEY = "venera:repositories"
const INDEX_VERSION = 1

export type RepositoryKind = "venera" | "aidoku-index" | "mihon-index"

export interface RepositoryMeta {
  badgeLabel?: string
  signingKey?: string
  website?: string
  discord?: string
}

export interface StoredRepository {
  url: string
  kind?: RepositoryKind
  name: string
  addedAt: number
  fetchedAt: number
  entries: CatalogEntry[]
  meta?: RepositoryMeta
  error?: string
}

export function repositoryKey(url: string): string {
  return url
    .trim()
    .toLowerCase()
    .replace(/^(https?:\/\/raw\.githubusercontent\.com\/[^/]+\/[^/]+\/)refs\/heads\//, "$1")
    .replace(/\/(index(\.min)?\.json|index\.pb|repo\.json)$/, "")
    .replace(/\/+$/, "")
}

export function isFromRepository(origin: string | null, repositoryUrl: string): boolean {
  return origin !== null && repositoryKey(origin) === repositoryKey(repositoryUrl)
}

interface RepositoryFile {
  version: number
  repositories: StoredRepository[]
}

function storeDir(): string {
  return join(appDataRoot(), "sources")
}

function indexPath(): string {
  return join(storeDir(), "repositories.json")
}

function isValid(entry: unknown): entry is StoredRepository {
  return Boolean(entry) && typeof (entry as StoredRepository).url === "string"
}

export function isCustomRepositoryName(repository: StoredRepository): boolean {
  return repository.name !== repositoryNameFor(repository.url)
}

function mergeDuplicates(list: StoredRepository[]): StoredRepository[] {
  const merged = new Map<string, StoredRepository>()
  for (const entry of list) {
    const key = repositoryKey(entry.url)
    const existing = merged.get(key)
    if (!existing) {
      merged.set(key, entry)
      continue
    }
    const base = entry.fetchedAt > existing.fetchedAt ? entry : existing
    const other = base === entry ? existing : entry
    const name = isCustomRepositoryName(base)
      ? base.name
      : isCustomRepositoryName(other)
        ? other.name
        : base.name
    const combined: StoredRepository = {
      ...base,
      name,
      addedAt: Math.min(existing.addedAt ?? entry.addedAt, entry.addedAt ?? existing.addedAt),
    }
    if (combined.meta === undefined && other.meta !== undefined) combined.meta = other.meta
    if (combined.kind === undefined && other.kind !== undefined) combined.kind = other.kind
    merged.set(key, combined)
  }
  return [...merged.values()]
}

export function kindOf(repository: StoredRepository): RepositoryKind {
  if (repository.kind === "aidoku-index") return "aidoku-index"
  if (repository.kind === "mihon-index") return "mihon-index"
  return "venera"
}


const repositoryFile = jsonFile<RepositoryFile>({
  path: indexPath,
  isValid: (value): value is RepositoryFile => Array.isArray((value as RepositoryFile | null)?.repositories),
  indent: 2,
})

function readAll(): { list: StoredRepository[]; error?: string } {
  if (!hasFileAccess()) {
    const raw = kv.get(KV_KEY)
    const stored: StoredRepository[] = Array.isArray(raw) ? raw.filter(isValid) : []
    const list = mergeDuplicates(stored)
    if (list.length !== stored.length) kv.set(KV_KEY, list)
    return { list }
  }
  const disk = repositoryFile.read()
  if (disk.state === "ok") {
    const stored = disk.value.repositories.filter(isValid)
    const list = mergeDuplicates(stored)
    if (list.length !== stored.length) {
      const failure = writeAll(list)
      if (failure !== undefined) log("warning", "sources", "合併重複倉庫後寫入失敗", failure)
    }
    return { list }
  }
  return { list: [], error: disk.state === "unreadable" ? disk.message : undefined }
}

function writeAll(list: StoredRepository[]): string | undefined {
  if (hasFileAccess()) {
    const result = repositoryFile.write({ version: INDEX_VERSION, repositories: list })
    return result.ok ? undefined : result.message
  }
  kv.set(KV_KEY, list)
  return undefined
}


const bus = createEmitter()

export const subscribeRepositories = bus.subscribe


export function listRepositories(): StoredRepository[] {
  return readAll().list
}

export function getRepository(url: string): StoredRepository | undefined {
  const key = repositoryKey(url)
  return readAll().list.find(entry => repositoryKey(entry.url) === key)
}

export function saveRepository(repository: StoredRepository) {
  const { list, error } = readAll()
  if (error !== undefined) throw new Error(error)
  const key = repositoryKey(repository.url)
  const index = list.findIndex(entry => repositoryKey(entry.url) === key)
  if (index >= 0) list[index] = repository
  else list.push(repository)
  const failure = writeAll(list)
  if (failure !== undefined) throw new Error(failure)
  bus.emit()
}

export function removeRepository(url: string) {
  const { list, error } = readAll()
  if (error !== undefined) return
  const key = repositoryKey(url)
  if (writeAll(list.filter(entry => repositoryKey(entry.url) !== key)) === undefined) bus.emit()
}

export function repositoryNameFor(url: string): string {
  const clean = url.replace(/[?#].*$/, "")
  const match = clean.match(/^(?:https?:\/\/)?([^/]+)(?:\/(.*))?$/i)
  if (!match) return url
  const host = match[1]
  const parts = (match[2] ?? "").split("/").filter(Boolean)
  const dirs = parts.slice(0, -1)
  const isGithub = /(^|\.)(githubusercontent|github)\.com$/i.test(host)
  if (isGithub && dirs.length >= 2) return `${dirs[0]}/${dirs[1]}`
  if (/(^|\.)jsdelivr\.net$/i.test(host) && dirs[0] === "gh" && dirs.length >= 3) {
    return `${dirs[1]}/${dirs[2].split("@")[0]}`
  }
  if (dirs.length >= 1) return `${host}/${dirs[0]}`
  return host
}
