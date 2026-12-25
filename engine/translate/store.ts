import type { LocaleId } from "../../i18n"
import { appDataRoot, ensureDir, exists, join, remove } from "../fs"
import { log } from "../log"
import type { SourceLanguage } from "./language"
import type { RecognizedPage } from "./layout"
import { MODEL_VERSION } from "./models"
import type { PageSegment } from "./segments"

export interface PageKey {
  sourceKey: string
  comicId: string
  epId: string
  imageKey: string
  language: SourceLanguage
  segment: PageSegment
}

export interface StoredTranslation {
  source: string[]
  texts: string[]
}

export interface ResultStore {
  recognition(page: PageKey): Promise<RecognizedPage | null>
  saveRecognition(page: PageKey, result: RecognizedPage): Promise<void>
  translation(page: PageKey, backend: string, target: LocaleId): Promise<StoredTranslation | null>
  saveTranslation(page: PageKey, backend: string, target: LocaleId, result: StoredTranslation): Promise<void>
  usage(): Promise<number>
  clear(): void
}

export interface ResultStoreOptions {
  path?: string
  maxBytes?: number
}

const RECOGNIZER_VERSION = 3
const MAX_BYTES: number = 20 * 1024 * 1024
const TRIM_RATIO = 0.8

const CREATE_TABLE =
  "CREATE TABLE IF NOT EXISTS results (key TEXT PRIMARY KEY, body TEXT NOT NULL, bytes INTEGER NOT NULL, used_at INTEGER NOT NULL)"
const TRIM = `DELETE FROM results WHERE key IN (
  SELECT key FROM (SELECT key, SUM(bytes) OVER (ORDER BY used_at DESC, key) AS running FROM results) WHERE running > ?
)`

export function recognitionKey(page: PageKey): string {
  return JSON.stringify([
    "recognition",
    page.sourceKey,
    page.comicId,
    page.epId,
    page.imageKey,
    page.language,
    page.segment.id,
    MODEL_VERSION,
    RECOGNIZER_VERSION,
  ])
}

export function translationKey(page: PageKey, backend: string, target: LocaleId): string {
  return JSON.stringify(["translation", recognitionKey(page), backend, target])
}

export function createResultStore({
  path = join(appDataRoot(), "cache", "translate.sqlite"),
  maxBytes = MAX_BYTES,
}: ResultStoreOptions = {}): ResultStore {
  let ready: Promise<SQLite.Database> | null = null
  let lastUse: number = 0

  function database(): Promise<SQLite.Database> {
    ready ??= (async () => {
      ensureDir(path.replace(/\/[^/]*$/, ""))
      const opened: SQLite.Database = SQLite.open(path)
      await opened.execute(CREATE_TABLE)
      return opened
    })()
    ready.catch(() => {
      ready = null
    })
    return ready
  }

  function nextUse(): number {
    lastUse = Math.max(Date.now(), lastUse + 1)
    return lastUse
  }

  async function storedBytes(db: SQLite.Database): Promise<number> {
    const [usage] = await db.fetchAll<{ total: number | null }>("SELECT SUM(bytes) AS total FROM results")
    return usage?.total ?? 0
  }

  async function read<T>(key: string): Promise<T | null> {
    try {
      const db: SQLite.Database = await database()
      const rows = await db.fetchAll<{ body: string }>("SELECT body FROM results WHERE key = ?", [key])
      if (!rows.length) return null
      const value = JSON.parse(rows[0].body) as T
      await db.execute("UPDATE results SET used_at = ? WHERE key = ?", [nextUse(), key])
      return value
    } catch (error: unknown) {
      log("warning", "translate", "讀取翻譯存檔失敗", error)
      return null
    }
  }

  async function write(key: string, value: unknown): Promise<void> {
    try {
      const db: SQLite.Database = await database()
      const body: string = JSON.stringify(value)
      const bytes: number = new TextEncoder().encode(key + body).byteLength
      await db.execute("INSERT OR REPLACE INTO results (key, body, bytes, used_at) VALUES (?, ?, ?, ?)", [
        key,
        body,
        bytes,
        nextUse(),
      ])
      if ((await storedBytes(db)) > maxBytes) await db.execute(TRIM, [Math.floor(maxBytes * TRIM_RATIO)])
    } catch (error: unknown) {
      log("warning", "translate", "寫入翻譯存檔失敗", error)
    }
  }

  return {
    recognition: page => read<RecognizedPage>(recognitionKey(page)),
    saveRecognition: (page, result) => write(recognitionKey(page), result),
    translation: (page, backend, target) => read<StoredTranslation>(translationKey(page, backend, target)),
    saveTranslation: (page, backend, target, result) => write(translationKey(page, backend, target), result),
    async usage(): Promise<number> {
      if (!exists(path)) return 0
      try {
        return await storedBytes(await database())
      } catch (error: unknown) {
        log("warning", "translate", "讀不到翻譯存檔大小", error)
        return 0
      }
    },
    clear(): void {
      ready = null
      for (const suffix of ["", "-journal", "-wal", "-shm"]) {
        if (exists(path + suffix)) remove(path + suffix)
      }
    },
  }
}

export const translateResults: ResultStore = createResultStore()
