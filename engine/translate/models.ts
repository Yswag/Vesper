import { createEmitter, type Emitter } from "../emitter"
import { appDataRoot, ensureDir, exists, join, remove } from "../fs"
import { log } from "../log"

export type ModelRole = "regions" | "lines" | "text"

export interface ModelFile {
  role: ModelRole
  name: string
  bytes: number
  sha256: string
}

export type ModelState =
  | { kind: "missing" }
  | { kind: "downloading"; bytes: number; total: number }
  | { kind: "ready" }
  | { kind: "failed"; message: string }

export interface ModelStore {
  readonly totalBytes: number
  installedBytes(): number
  state(): ModelState
  subscribe(listener: () => void): () => void
  download(): Promise<boolean>
  cancel(): void
  remove(): Promise<void>
  verifiedPaths(): Record<ModelRole, string>
}

export interface ModelStoreOptions {
  directory: string
  baseURL: string
  files: ModelFile[]
  queueIdentifier: string
}

export class ModelsMissingError extends Error {
  constructor() {
    super("Translation models are not downloaded")
    this.name = "ModelsMissingError"
  }
}

export const MODEL_VERSION = "ocr-models-v1"

export const MODEL_FILES: ModelFile[] = [
  {
    role: "regions",
    name: "detector-v4-s_int8.onnx",
    bytes: 11_120_765,
    sha256: "5fe9e4f576e49d4e7e8b0e029d6d3cdc252abd4694113e1cae120e62c931ea79",
  },
  {
    role: "lines",
    name: "manga_det_v0.2.onnx",
    bytes: 1_816_954,
    sha256: "d132078c46e292b226fb5a2ca52a7612ad319262dfdf493e7d8e3be435295978",
  },
  {
    role: "text",
    name: "manga_rec_v0.2.onnx",
    bytes: 21_167_540,
    sha256: "de12c84c63e62c80339e882e675983d886670dcb6f0147e1ed041afd6fa81888",
  },
]

export const MODEL_BASE_URL: string = `https://github.com/Yswag/Vesper/releases/download/${MODEL_VERSION}`

const PROGRESS_INTERVAL_MS = 250
const RESUME_INTERVAL_MS = 2000

function sizeOf(path: string): number {
  if (!exists(path)) return -1
  try {
    return FileManager.statSync(path).size
  } catch {
    return -1
  }
}

function digestOf(path: string): string | null {
  try {
    return Crypto.sha256(FileManager.readAsDataSync(path)).toHexString().toLowerCase()
  } catch {
    return null
  }
}

async function resumeIfSuspended(task: DownloadManager.Task): Promise<void> {
  try {
    const { state } = await task.getSnapshot()
    if (state === "suspended") await task.resume()
  } catch (error: unknown) {
    log("debug", "translate", "續傳失敗，稍後再試", error)
  }
}

async function discardTasks(queue: DownloadManager.Queue): Promise<void> {
  await queue.cancelAll()
  await queue.removeAll({ deleteFile: true })
  await queue.clearCache().catch((error: unknown) => log("warning", "translate", "下載暫存清理失敗", error))
}

export function createModelStore(options: ModelStoreOptions): ModelStore {
  const { directory, baseURL, files, queueIdentifier } = options
  const changes: Emitter = createEmitter()
  const total: number = files.reduce((sum, file) => sum + file.bytes, 0)
  const verified: Set<ModelRole> = new Set()
  let progress: { bytes: number } | null = null
  let failure: string | null = null
  let cancelled: boolean = false
  let queue: DownloadManager.Queue | null = null
  let running: Promise<boolean> | null = null

  const pathOf = (file: ModelFile): string => join(directory, file.name)
  const isPresent = (file: ModelFile): boolean => sizeOf(pathOf(file)) === file.bytes

  async function fetchFile(active: DownloadManager.Queue, file: ModelFile, before: number): Promise<void> {
    const target: string = pathOf(file)
    const temp: string = `${target}.part`
    remove(temp)
    const task: DownloadManager.Task = await active.download({
      url: `${baseURL}/${file.name}`,
      destination: temp,
      checksum: { algorithm: "sha256", checksum: file.sha256 },
    })
    task.onProgress = ({ completedBytes }) => {
      if (progress) progress.bytes = before + completedBytes
    }
    const resumer: number = setInterval(() => {
      if (!cancelled) void resumeIfSuspended(task)
    }, RESUME_INTERVAL_MS)
    try {
      if (cancelled) await task.cancel()
      await task.waitUntilFinished()
      const size: number = sizeOf(temp)
      if (size !== file.bytes) throw new Error(`${file.name} 大小不符：預期 ${file.bytes}，實際 ${size}`)
      remove(target)
      FileManager.renameSync(temp, target)
      verified.add(file.role)
    } finally {
      clearInterval(resumer)
      task.onProgress = null
      remove(temp)
    }
  }

  async function run(): Promise<boolean> {
    failure = null
    cancelled = false
    const missing: ModelFile[] = files.filter(file => !isPresent(file))
    let done: number = total - missing.reduce((sum, file) => sum + file.bytes, 0)
    progress = { bytes: done }
    changes.emit()
    const ticker: number = setInterval(changes.emit, PROGRESS_INTERVAL_MS)
    try {
      ensureDir(directory)
      queue = await DownloadManager.open({
        identifier: queueIdentifier,
        mode: "foreground",
        maxConcurrentTasks: 1,
        allowsCellularAccess: true,
      })
      await discardTasks(queue)
      for (const file of missing) {
        if (cancelled) return false
        await fetchFile(queue, file, done)
        done += file.bytes
        progress = { bytes: done }
      }
      return true
    } catch (error: unknown) {
      if (cancelled) return false
      failure = error instanceof Error ? error.message : String(error)
      log("warning", "translate", "模型下載失敗", error)
      return false
    } finally {
      clearInterval(ticker)
      if (queue) {
        await discardTasks(queue).catch((error: unknown) => log("warning", "translate", "下載佇列清理失敗", error))
        queue.dispose()
        queue = null
      }
      progress = null
    }
  }

  function cancel(): void {
    if (!running) return
    cancelled = true
    void queue?.cancelAll().catch((error: unknown) => log("warning", "translate", "取消下載失敗", error))
  }

  return {
    totalBytes: total,
    installedBytes: () => files.reduce((sum, file) => sum + Math.max(0, sizeOf(pathOf(file))), 0),
    state(): ModelState {
      if (progress) return { kind: "downloading", bytes: progress.bytes, total }
      if (files.every(isPresent)) return { kind: "ready" }
      return failure === null ? { kind: "missing" } : { kind: "failed", message: failure }
    },
    subscribe: changes.subscribe,
    download(): Promise<boolean> {
      running ??= run().finally(() => {
        running = null
        changes.emit()
      })
      return running
    },
    cancel,
    async remove(): Promise<void> {
      cancel()
      await running
      verified.clear()
      failure = null
      remove(directory)
      changes.emit()
    },
    verifiedPaths(): Record<ModelRole, string> {
      const damaged: ModelFile[] = files.filter(file => {
        if (!isPresent(file)) return true
        if (verified.has(file.role)) return false
        if (digestOf(pathOf(file)) !== file.sha256) return true
        verified.add(file.role)
        return false
      })
      if (damaged.length) {
        for (const file of damaged) {
          verified.delete(file.role)
          remove(pathOf(file))
        }
        changes.emit()
        throw new ModelsMissingError()
      }
      return Object.fromEntries(files.map(file => [file.role, pathOf(file)])) as Record<ModelRole, string>
    },
  }
}

export const translateModels: ModelStore = createModelStore({
  directory: join(appDataRoot(), "models", MODEL_VERSION),
  baseURL: MODEL_BASE_URL,
  files: MODEL_FILES,
  queueIdentifier: "vesper-ocr-models",
})
