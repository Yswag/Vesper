import { Script } from "scripting"

import { log } from "./log"

let granted: boolean | null = null

export async function ensureFileAccess(): Promise<boolean> {
  if (granted !== null) return granted
  try {
    const result = await Script.requestAccess(["fileSystem"])
    granted = result.includes("fileSystem")
    log(granted ? "info" : "warning", "fs", granted ? "已取得檔案存取" : "檔案存取被拒絕")
  } catch (error) {
    granted = false
    log("error", "fs", "要求檔案存取失敗", error)
  }
  return granted
}

export function fileAccess(): boolean | null {
  return granted
}

export function hasFileAccess(): boolean {
  return granted === true
}

export function appDataRoot(): string {
  return FileManager.documentsDirectory + "/Vesper"
}

export function join(...parts: string[]): string {
  return parts.join("/").replace(/\/{2,}/g, "/")
}

export function exists(path: string): boolean {
  try {
    return FileManager.existsSync(path)
  } catch {
    return false
  }
}

export function ensureDir(path: string) {
  try {
    FileManager.createDirectorySync(path, true)
  } catch {
  }
}

export function readText(path: string): string | null {
  try {
    return FileManager.readAsStringSync(path)
  } catch {
    return null
  }
}

export function readBytes(path: string): Uint8Array | null {
  try {
    const raw = FileManager.readAsBytesSync(path) as unknown
    if (raw instanceof Uint8Array) return raw
    if (raw instanceof ArrayBuffer) return new Uint8Array(raw)
    const data = raw as { toArrayBuffer?: () => ArrayBuffer } | null
    const toBuffer = data?.toArrayBuffer
    return typeof toBuffer === "function" ? new Uint8Array(toBuffer.call(data)) : null
  } catch {
    return null
  }
}

export function writeBytes(path: string, bytes: Uint8Array | ArrayBuffer): boolean {
  try {
    ensureDir(path.replace(/\/[^/]*$/, ""))
    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
    FileManager.writeAsBytesSync(path, u8)
    return true
  } catch {
    return false
  }
}

export function writeText(path: string, contents: string): boolean {
  try {
    ensureDir(path.replace(/\/[^/]*$/, ""))
    FileManager.writeAsStringSync(path, contents)
    return true
  } catch {
    return false
  }
}

export type JsonRead<T> =
  | { state: "ok"; value: T }
  | { state: "missing" }
  | { state: "damaged" }
  | { state: "unreadable"; message: string }

export type JsonWrite = { ok: true } | { ok: false; reason: "unreadable" | "failed"; message: string }

export interface JsonFile<T> {
  read(): JsonRead<T>
  write(value: T): JsonWrite
}

export interface JsonFileOptions<T> {
  path: () => string
  isValid: (value: unknown) => value is T
  indent?: number
}

type RawRead = { state: "text"; raw: string } | Exclude<JsonRead<never>, { state: "ok" }>

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function parentOf(path: string): string {
  return path.replace(/\/[^/]*$/, "")
}

function isMissing(path: string): boolean {
  if (exists(path)) return false
  const parent = parentOf(path)
  if (!parent || parent === path) return false
  try {
    return !FileManager.readDirectorySync(parent).includes(path.slice(parent.length + 1))
  } catch {
    return isMissing(parent)
  }
}

function readRaw(path: string): RawRead {
  try {
    return { state: "text", raw: FileManager.readAsStringSync(path) }
  } catch (error) {
    if (isMissing(path)) return { state: "missing" }
    if (readBytes(path) !== null) return { state: "damaged" }
    return { state: "unreadable", message: messageOf(error) }
  }
}

export function isJsonObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

export function jsonFile<T>(options: JsonFileOptions<T>): JsonFile<T> {
  let known: { raw: string; value?: T } | null = null

  function parse(raw: string): T | undefined {
    if (known?.raw === raw && known.value !== undefined) return known.value
    try {
      const value: unknown = JSON.parse(raw)
      if (!options.isValid(value)) return undefined
      known = { raw, value }
      return value
    } catch {
      return undefined
    }
  }

  function read(): JsonRead<T> {
    const disk = readRaw(options.path())
    if (disk.state !== "text") return disk
    const value = parse(disk.raw)
    return value === undefined ? { state: "damaged" } : { state: "ok", value }
  }

  function write(value: T): JsonWrite {
    const path = options.path()
    const disk = readRaw(path)
    if (disk.state === "unreadable") {
      log("error", "fs", `讀不到 ${path}，不寫入`, disk.message)
      return { ok: false, reason: "unreadable", message: disk.message }
    }
    try {
      ensureDir(parentOf(path))
      const damaged =
        disk.state === "damaged" ||
        (disk.state === "text" && disk.raw !== known?.raw && parse(disk.raw) === undefined)
      if (damaged) {
        const backup = `${path}.corrupt-${Date.now()}`
        FileManager.copyFileSync(path, backup)
        log("warning", "fs", `${path} 已損壞，原內容備份到 ${backup}`)
      }
      const raw = JSON.stringify(value, null, options.indent)
      FileManager.writeAsStringSync(path, raw)
      known = { raw }
      return { ok: true }
    } catch (error) {
      const message = messageOf(error)
      log("error", "fs", `寫入 ${path} 失敗`, message)
      return { ok: false, reason: "failed", message }
    }
  }

  return { read, write }
}

export function remove(path: string): boolean {
  try {
    FileManager.removeSync(path)
    return true
  } catch {
    return false
  }
}

export function listDir(path: string): string[] {
  try {
    return FileManager.readDirectorySync(path)
  } catch {
    return []
  }
}
