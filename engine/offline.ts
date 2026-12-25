import type { AbortSignal } from "scripting"

import { Convert } from "./convert"
import { createEmitter } from "./emitter"
import { appDataRoot, ensureDir, exists, join, jsonFile, listDir, readBytes, remove, type JsonFile } from "./fs"
import { type SourceCallRetry } from "./images"
import type { PageCache } from "./pageimages"
import { log } from "./log"

export interface OfflineKey {
  sourceKey: string
  comicId: string
  epId: string
}

export interface OfflinePage {
  key: string
  bytes: number
}

export interface OfflineChapter {
  key: OfflineKey
  comicTitle?: string
  epTitle?: string
  cover?: string
  imageKeys: string[]
  pages: Record<string, OfflinePage>
  updatedAt: number
}

export type OfflineState = "none" | "partial" | "done"

export interface OfflineStatus {
  state: OfflineState
  completed: number
  total: number
  bytes: number
}


export function offlineRoot(): string {
  return join(appDataRoot(), "offline")
}

export function idOf(key: OfflineKey): string {
  return `${key.sourceKey}\n${key.comicId}\n${key.epId}`
}

function hashOf(value: string): string {
  return Convert.hexEncode(Convert.md5(Convert.encodeUtf8(value)))
}

const unidentifiedFolders = new Map<string, string>()

function folderOf(key: OfflineKey): string {
  const id = idOf(key)
  return join(offlineRoot(), unidentifiedFolders.get(id) ?? hashOf(id))
}

function pageFile(key: OfflineKey, index: number): string {
  return join(folderOf(key), `${index}.bin`)
}

function isManifest(value: unknown): value is Record<string, unknown> {
  return parseManifest(value) !== null
}

function manifestFile(folder: string): JsonFile<Record<string, unknown>> {
  return jsonFile({ path: () => join(folder, "manifest.json"), isValid: isManifest })
}

let index: Map<string, OfflineChapter> | null = null

function parsePages(raw: unknown): Record<string, OfflinePage> {
  const pages: Record<string, OfflinePage> = {}
  if (!raw || typeof raw !== "object") return pages
  for (const [slot, value] of Object.entries(raw as Record<string, any>)) {
    if (!/^\d+$/.test(slot) || !value || typeof value !== "object") continue
    pages[slot] = { key: String(value.key ?? ""), bytes: Number(value.bytes ?? 0) }
  }
  return pages
}

function parseManifest(raw: unknown): OfflineChapter | null {
  if (!raw || typeof raw !== "object") return null
  const item = raw as Record<string, any>
  if (item.sourceKey == null || item.comicId == null || item.epId == null) return null
  return {
    key: { sourceKey: String(item.sourceKey), comicId: String(item.comicId), epId: String(item.epId) },
    comicTitle: item.comicTitle != null ? String(item.comicTitle) : undefined,
    epTitle: item.epTitle != null ? String(item.epTitle) : undefined,
    cover: item.cover != null ? String(item.cover) : undefined,
    imageKeys: Array.isArray(item.imageKeys) ? item.imageKeys.map(String) : [],
    pages: parsePages(item.pages),
    updatedAt: typeof item.updatedAt === "number" ? item.updatedAt : 0,
  }
}

function loadIndex(): Map<string, OfflineChapter> {
  if (index) return index
  const map = new Map<string, OfflineChapter>()
  for (const name of listDir(offlineRoot())) {
    const chapter = readChapter(name)
    if (chapter) map.set(idOf(chapter.key), chapter)
  }
  index = map
  return map
}

function readChapter(name: string): OfflineChapter | null {
  const folder = join(offlineRoot(), name)
  const manifest = manifestFile(folder).read()
  if (manifest.state === "ok") return parseManifest(manifest.value)
  if (manifest.state === "unreadable") {
    log("warning", "offline", `讀不到離線紀錄：${name}`, manifest.message)
    return null
  }
  return recoverChapter(name, folder)
}

function recoverChapter(name: string, folder: string): OfflineChapter | null {
  const pages: Record<string, OfflinePage> = {}
  for (const entry of listDir(folder)) {
    const slot = /^(\d+)\.bin$/.exec(entry)?.[1]
    if (slot !== undefined) pages[slot] = { key: "", bytes: fileSize(join(folder, entry)) }
  }
  if (Object.keys(pages).length === 0) return null

  const bytes = readBytes(join(folder, "manifest.json"))
  const text = bytes ? new TextDecoder().decode(bytes) : ""
  const found: OfflineKey = {
    sourceKey: salvageField(text, "sourceKey") ?? "",
    comicId: salvageField(text, "comicId") ?? "",
    epId: salvageField(text, "epId") ?? "",
  }
  const updatedAt = modifiedAt(folder)
  if (hashOf(idOf(found)) !== name) {
    log("warning", "offline", `離線紀錄已損壞，認不出是哪一話：${name}`)
    const key: OfflineKey = { sourceKey: "", comicId: name, epId: name }
    unidentifiedFolders.set(idOf(key), name)
    return { key, imageKeys: [], pages, updatedAt }
  }
  log("warning", "offline", `離線紀錄已損壞，需要重新下載：${found.epId}`)
  return {
    key: found,
    comicTitle: salvageField(text, "comicTitle"),
    epTitle: salvageField(text, "epTitle"),
    cover: salvageField(text, "cover"),
    imageKeys: [],
    pages,
    updatedAt,
  }
}

function salvageField(text: string, field: string): string | undefined {
  const literal = new RegExp(`"${field}":("(?:[^"\\\\]|\\\\.)*")`).exec(text)?.[1]
  if (literal === undefined) return undefined
  try {
    return JSON.parse(literal) as string
  } catch {
    return undefined
  }
}

function fileSize(path: string): number {
  try {
    return FileManager.statSync(path).size
  } catch {
    return 0
  }
}

function modifiedAt(path: string): number {
  try {
    return FileManager.statSync(path).modificationDate
  } catch {
    return 0
  }
}


const bus = createEmitter({ debounceMs: 250 })

export const subscribeOffline = bus.subscribe


interface ChapterTally {
  completed: number
  bytes: number
  unwritten: number
}

const tallies = new WeakMap<OfflineChapter, ChapterTally>()

function tallyOf(chapter: OfflineChapter): ChapterTally {
  const cached = tallies.get(chapter)
  if (cached) return cached
  let completed = 0
  chapter.imageKeys.forEach((imageKey, at) => {
    const page = chapter.pages[String(at)]
    if (page && page.key === imageKey) completed++
  })
  let bytes = 0
  for (const page of Object.values(chapter.pages)) bytes += page.bytes
  const tally: ChapterTally = { completed, bytes, unwritten: 0 }
  tallies.set(chapter, tally)
  return tally
}

const MANIFEST_PAGES_PER_WRITE = 10


function writeChapter(chapter: OfflineChapter) {
  const result = manifestFile(folderOf(chapter.key)).write({
    sourceKey: chapter.key.sourceKey,
    comicId: chapter.key.comicId,
    epId: chapter.key.epId,
    comicTitle: chapter.comicTitle,
    epTitle: chapter.epTitle,
    cover: chapter.cover,
    imageKeys: chapter.imageKeys,
    pages: chapter.pages,
    updatedAt: chapter.updatedAt,
  })
  if (!result.ok) log("warning", "offline", `manifest 寫入失敗：${chapter.key.epId}`, result.message)
  loadIndex().set(idOf(chapter.key), chapter)
  const tally = tallies.get(chapter)
  if (tally) tally.unwritten = 0
}

export function beginChapter(
  key: OfflineKey,
  imageKeys: string[],
  meta: { comicTitle?: string; epTitle?: string; cover?: string } = {}
): OfflineChapter {
  const previous = chapterOf(key)
  const pages: Record<string, OfflinePage> = {}
  let kept = 0
  let bytes = 0
  if (previous) {
    for (const [slot, page] of Object.entries(previous.pages)) {
      const at = Number(slot)
      if (imageKeys[at] === page.key && exists(pageFile(key, at))) {
        pages[slot] = page
        kept++
        bytes += page.bytes
      } else remove(pageFile(key, at))
    }
  }
  const chapter: OfflineChapter = {
    key,
    comicTitle: meta.comicTitle,
    epTitle: meta.epTitle,
    cover: meta.cover,
    imageKeys: [...imageKeys],
    pages,
    updatedAt: Date.now(),
  }
  tallies.set(chapter, { completed: kept, bytes, unwritten: 0 })
  writeChapter(chapter)
  bus.emitDebounced()
  return chapter
}

export function savePage(chapter: OfflineChapter, index: number, imageKey: string, bytes: Uint8Array): void {
  ensureDir(folderOf(chapter.key))
  FileManager.writeAsBytesSync(pageFile(chapter.key, index), bytes)
  const slot = String(index)
  const tally = tallyOf(chapter)
  const previous = chapter.pages[slot]
  if (previous) {
    tally.bytes -= previous.bytes
    if (chapter.imageKeys[index] === previous.key) tally.completed--
  }
  chapter.pages[slot] = { key: imageKey, bytes: bytes.byteLength }
  tally.bytes += bytes.byteLength
  if (chapter.imageKeys[index] === imageKey) tally.completed++
  chapter.updatedAt = Date.now()

  loadIndex().set(idOf(chapter.key), chapter)
  tally.unwritten++
  if (tally.unwritten >= MANIFEST_PAGES_PER_WRITE) writeChapter(chapter)
  bus.emitDebounced()
}

export function flushChapter(chapter: OfflineChapter): void {
  writeChapter(chapter)
}

export function removeChapter(key: OfflineKey): void {
  const chapters = loadIndex()
  remove(folderOf(key))
  chapters.delete(idOf(key))
  unidentifiedFolders.delete(idOf(key))
  if (!hasOfflineChapters(key.sourceKey, key.comicId)) {
    removeChapterList(key.sourceKey, key.comicId)
    chapterLists.delete(comicGroupKey(key))
    chapterListsChanged++
  }
  bus.emitDebounced()
}


export function chapterOf(key: OfflineKey): OfflineChapter | null {
  return loadIndex().get(idOf(key)) ?? null
}

export function listChapters(): OfflineChapter[] {
  return [...loadIndex().values()].sort((a, b) => b.updatedAt - a.updatedAt)
}

export function comicGroupKey(key: { sourceKey: string; comicId: string }): string {
  return `${key.sourceKey}\n${key.comicId}`
}

export function comicCount(): number {
  const comics = new Set<string>()
  for (const chapter of loadIndex().values()) comics.add(comicGroupKey(chapter.key))
  return comics.size
}

export function statusOf(key: OfflineKey): OfflineStatus {
  const chapter = chapterOf(key)
  const total = chapter?.imageKeys.length ?? 0
  const tally = chapter ? tallyOf(chapter) : null
  const completed = tally?.completed ?? 0
  const bytes = tally?.bytes ?? 0
  const state: OfflineState = total > 0 && completed >= total ? "done" : completed > 0 ? "partial" : "none"
  return { state, completed, total, bytes }
}

export function isComplete(key: OfflineKey): boolean {
  return statusOf(key).state === "done"
}

export interface ReaderChapter {
  id: string
  title: string
  group?: string
  locked?: boolean
  scanlator?: string
}

export function chaptersForReader(sourceKey: string, comicId: string): ReaderChapter[] {
  return listChapters()
    .filter(chapter => chapter.key.sourceKey === sourceKey && chapter.key.comicId === comicId)
    .filter(chapter => statusOf(chapter.key).state === "done")
    .sort((a, b) => a.updatedAt - b.updatedAt)
    .map(chapter => ({ id: chapter.key.epId, title: chapter.epTitle ?? chapter.key.epId }))
}


export function hasOfflineChapters(sourceKey: string, comicId: string): boolean {
  const group = comicGroupKey({ sourceKey, comicId })
  for (const chapter of loadIndex().values()) if (comicGroupKey(chapter.key) === group) return true
  return false
}

function chapterListDir(): string {
  return join(appDataRoot(), "offline-chapters")
}

function chapterListFile(sourceKey: string, comicId: string): string {
  return join(chapterListDir(), `${hashOf(comicGroupKey({ sourceKey, comicId }))}.json`)
}

interface ChapterListPayload {
  updatedAt?: number
  order?: string
  chapters: unknown[]
}

function chapterListJson(path: string): JsonFile<ChapterListPayload> {
  return jsonFile<ChapterListPayload>({
    path: () => path,
    isValid: (value): value is ChapterListPayload =>
      Array.isArray((value as ChapterListPayload | null)?.chapters),
  })
}

function removeChapterList(sourceKey: string, comicId: string): void {
  const name = `${hashOf(comicGroupKey({ sourceKey, comicId }))}.json`
  for (const entry of listDir(chapterListDir())) {
    if (entry.startsWith(name)) remove(join(chapterListDir(), entry))
  }
}

const NO_LIST_FILE = -1

interface ChapterListCache {
  mtime: number
  chapters: ReaderChapter[] | null
}

const chapterLists = new Map<string, ChapterListCache>()

let chapterListsChanged = 0

export function chapterListsRevision(): number {
  return chapterListsChanged
}

let chapterListReads = 0

export function debugChapterListReads(): number {
  return chapterListReads
}

function chapterListMtime(path: string): number {
  try {
    const value = Number(FileManager.statSync(path).modificationDate ?? 0)
    return Number.isFinite(value) ? value : NO_LIST_FILE
  } catch {
    return NO_LIST_FILE
  }
}

function parseChapterList(payload: ChapterListPayload): ReaderChapter[] | null {
  if (payload.order !== CHAPTER_LIST_ORDER) return null
  const chapters: ReaderChapter[] = []
  for (const entry of payload.chapters as Array<Record<string, unknown> | null>) {
    if (!entry || typeof entry !== "object" || entry.id == null) continue
    chapters.push({
      id: String(entry.id),
      title: entry.title != null ? String(entry.title) : String(entry.id),
      group: entry.group != null ? String(entry.group) : undefined,
      locked: entry.locked === true ? true : undefined,
    })
  }
  return chapters
}

function readChapterList(path: string): ReaderChapter[] | null {
  chapterListReads++
  const disk = chapterListJson(path).read()
  return disk.state === "ok" ? parseChapterList(disk.value) : null
}

const CHAPTER_LIST_ORDER = "reading"

export function saveChapterList(sourceKey: string, comicId: string, chapters: ReaderChapter[]): void {
  const path = chapterListFile(sourceKey, comicId)
  const group = comicGroupKey({ sourceKey, comicId })
  const payload: ChapterListPayload = { updatedAt: Date.now(), order: CHAPTER_LIST_ORDER, chapters }
  chapterListsChanged++
  const result = chapterListJson(path).write(payload)
  if (!result.ok) {
    log("warning", "offline", `章節清單快取寫入失敗：${comicId}`, result.message)
    chapterLists.delete(group)
    return
  }
  chapterLists.set(group, { mtime: chapterListMtime(path), chapters: parseChapterList(payload) })
}

export function cacheChapterList(sourceKey: string, comicId: string, chapters: ReaderChapter[]): void {
  if (!hasOfflineChapters(sourceKey, comicId)) return
  saveChapterList(sourceKey, comicId, chapters)
}

export function cachedChapterList(sourceKey: string, comicId: string): ReaderChapter[] | null {
  const group = comicGroupKey({ sourceKey, comicId })
  const path = chapterListFile(sourceKey, comicId)
  const cached = chapterLists.get(group)
  let chapters: ReaderChapter[] | null
  if (cached && cached.mtime === chapterListMtime(path)) chapters = cached.chapters
  else {
    chapters = readChapterList(path)
    chapterLists.set(group, { mtime: chapterListMtime(path), chapters })
    if (cached) chapterListsChanged++
  }
  return chapters ? chapters.map(chapter => ({ ...chapter })) : null
}

export function mergeChapterList(
  list: ReaderChapter[] | null,
  sourceKey: string,
  comicId: string
): ReaderChapter[] {
  const downloaded = chaptersForReader(sourceKey, comicId)
  if (!list) return downloaded
  const known = new Set(list.map(chapter => chapter.id))
  return [...list, ...downloaded.filter(chapter => !known.has(chapter.id))]
}

export function offlinePagePath(key: OfflineKey, index: number, imageKey?: string): string | null {
  const page = chapterOf(key)?.pages[String(index)]
  if (!page) return null
  if (imageKey !== undefined && page.key !== imageKey) return null
  const path = pageFile(key, index)
  return exists(path) ? path : null
}

export function totalBytes(): number {
  let total = 0
  for (const chapter of loadIndex().values()) total += tallyOf(chapter).bytes
  return total
}


export interface ReaderImageRequest {
  sourceKey: string
  comicId: string
  epId: string
  pageIndex: number
  imageKey: string
  comicModule: unknown
  retry?: SourceCallRetry
}

export async function readerImageBytes(
  request: ReaderImageRequest,
  cache: PageCache,
  signal?: AbortSignal
): Promise<Uint8Array> {
  const key: OfflineKey = {
    sourceKey: request.sourceKey,
    comicId: request.comicId,
    epId: request.epId,
  }
  const offline = offlinePagePath(key, request.pageIndex, request.imageKey)
  if (offline) {
    const bytes = readBytes(offline)
    if (!bytes) throw new Error("讀不到離線圖片的位元組")
    return bytes
  }

  return cache.bytes(
    {
      sourceKey: request.sourceKey,
      imageKey: request.imageKey,
      comicId: request.comicId,
      epId: request.epId,
      comicModule: request.comicModule,
      retry: request.retry,
    },
    signal
  )
}


export function offlineImageKeys(key: OfflineKey): string[] | null {
  if (statusOf(key).state === "none") return null
  return [...(chapterOf(key)?.imageKeys ?? [])]
}

export async function readChapterImageKeys(
  key: OfflineKey,
  fetchFromSource: () => Promise<string[]>
): Promise<string[]> {
  const offline = offlineImageKeys(key)
  if (offline) return offline
  try {
    return await fetchFromSource()
  } catch (error) {
    const fallback = offlineImageKeys(key)
    if (fallback) return fallback
    throw error
  }
}
