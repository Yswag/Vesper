import { createEmitter, type Emitter } from "../emitter"
import { appDataRoot, ensureDir, exists, join, remove } from "../fs"
import { log } from "../log"
import { timerEvery, type TimerHandle } from "../timers"
import type { SourceLanguage } from "./language"

export type ModelRole = "regions" | "lines" | "text"

export interface ModelFile {
  role: ModelRole
  languages?: SourceLanguage[]
  name: string
  bytes: number
  sha256: string
}

export interface DownloadProgress {
  bytes: number
  total: number
}

export type ModelState =
  | { kind: "missing" }
  | ({ kind: "downloading" } & DownloadProgress)
  | { kind: "ready" }
  | { kind: "failed"; message: string }

export interface ModelStore {
  missingBytes(language: SourceLanguage): number
  installedBytes(): number
  state(language: SourceLanguage): ModelState
  downloading(): DownloadProgress | null
  subscribe(listener: () => void): () => void
  download(language: SourceLanguage): Promise<boolean>
  cancel(): void
  remove(): Promise<void>
  verifiedPaths(language: SourceLanguage): Record<ModelRole, string>
}

export interface ModelStoreOptions {
  directory: string
  baseURL: string
  files: ModelFile[]
  queueIdentifier: string
}

interface DownloadJob extends DownloadProgress {
  language: SourceLanguage
  cancelled: boolean
  queue: DownloadManager.Queue | null
  done: Promise<boolean>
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
    languages: ["ja", "en"],
    name: "manga_rec_v0.2.onnx",
    bytes: 21_167_540,
    sha256: "de12c84c63e62c80339e882e675983d886670dcb6f0147e1ed041afd6fa81888",
  },
  {
    role: "text",
    languages: ["ko"],
    name: "qota_ocr_int8.onnx",
    bytes: 15_330_687,
    sha256: "60f566fd5278cef46f22d8a732926f790dae66f6748b2342b28403dfb6a1b38a",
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
  const verified: Set<string> = new Set()
  const present: Set<string> = new Set()
  let failure: { language: SourceLanguage; message: string } | null = null
  let active: DownloadJob | null = null

  const pathOf = (file: ModelFile): string => join(directory, file.name)
  const isOnDisk = (file: ModelFile): boolean => sizeOf(pathOf(file)) === file.bytes
  const isPresent = (file: ModelFile): boolean => {
    if (!present.has(file.name) && isOnDisk(file)) present.add(file.name)
    return present.has(file.name)
  }
  const filesFor = (language: SourceLanguage): ModelFile[] =>
    files.filter(file => !file.languages || file.languages.includes(language))
  const missingFor = (language: SourceLanguage): ModelFile[] => filesFor(language).filter(file => !isPresent(file))
  const missingBytes = (language: SourceLanguage): number =>
    missingFor(language).reduce((sum, file) => sum + file.bytes, 0)

  async function fetchFile(job: DownloadJob, queue: DownloadManager.Queue, file: ModelFile): Promise<void> {
    const before: number = job.bytes
    const target: string = pathOf(file)
    const temp: string = `${target}.part`
    remove(temp)
    const task: DownloadManager.Task = await queue.download({
      url: `${baseURL}/${file.name}`,
      destination: temp,
      checksum: { algorithm: "sha256", checksum: file.sha256 },
    })
    task.onProgress = ({ completedBytes }) => {
      job.bytes = before + completedBytes
    }
    const resumer: TimerHandle | null = timerEvery(() => {
      if (!job.cancelled) void resumeIfSuspended(task)
    }, RESUME_INTERVAL_MS)
    try {
      if (job.cancelled) await task.cancel()
      await task.waitUntilFinished()
      const size: number = sizeOf(temp)
      if (size !== file.bytes) throw new Error(`${file.name} 大小不符：預期 ${file.bytes}，實際 ${size}`)
      remove(target)
      FileManager.renameSync(temp, target)
      verified.add(file.name)
      job.bytes = before + file.bytes
    } finally {
      if (resumer !== null) resumer.cancel()
      task.onProgress = null
      remove(temp)
    }
  }

  async function run(job: DownloadJob, previous: Promise<boolean> | undefined): Promise<boolean> {
    await previous
    if (job.cancelled) return false
    failure = null
    job.total = missingBytes(job.language)
    const ticker: TimerHandle | null = timerEvery(changes.emit, PROGRESS_INTERVAL_MS)
    try {
      ensureDir(directory)
      const queue: DownloadManager.Queue = await DownloadManager.open({
        identifier: queueIdentifier,
        mode: "foreground",
        maxConcurrentTasks: 1,
        allowsCellularAccess: true,
      })
      job.queue = queue
      await discardTasks(queue)
      for (const file of missingFor(job.language)) {
        if (job.cancelled) return false
        await fetchFile(job, queue, file)
      }
      return true
    } catch (error: unknown) {
      if (job.cancelled) return false
      failure = { language: job.language, message: error instanceof Error ? error.message : String(error) }
      log("warning", "translate", "模型下載失敗", error)
      return false
    } finally {
      if (ticker !== null) ticker.cancel()
      if (job.queue) {
        await discardTasks(job.queue).catch((error: unknown) => log("warning", "translate", "下載佇列清理失敗", error))
        job.queue.dispose()
        job.queue = null
      }
    }
  }

  function cancel(): void {
    if (!active || active.cancelled) return
    active.cancelled = true
    void active.queue?.cancelAll().catch((error: unknown) => log("warning", "translate", "取消下載失敗", error))
  }

  function downloading(): DownloadProgress | null {
    return active && !active.cancelled ? { bytes: active.bytes, total: active.total } : null
  }

  return {
    missingBytes,
    installedBytes: () => files.reduce((sum, file) => sum + Math.max(0, sizeOf(pathOf(file))), 0),
    state(language: SourceLanguage): ModelState {
      if (filesFor(language).every(isPresent)) return { kind: "ready" }
      const progress: DownloadProgress | null = active?.language === language ? downloading() : null
      if (progress) return { kind: "downloading", ...progress }
      return failure?.language === language ? { kind: "failed", message: failure.message } : { kind: "missing" }
    },
    downloading,
    subscribe: changes.subscribe,
    download(language: SourceLanguage): Promise<boolean> {
      if (active?.language === language && !active.cancelled) return active.done
      cancel()
      const previous: Promise<boolean> | undefined = active?.done
      const job: DownloadJob = {
        language,
        bytes: 0,
        total: missingBytes(language),
        cancelled: false,
        queue: null,
        done: Promise.resolve(false),
      }
      active = job
      job.done = run(job, previous).finally(() => {
        if (active === job) active = null
        changes.emit()
      })
      changes.emit()
      return job.done
    },
    cancel,
    async remove(): Promise<void> {
      cancel()
      await active?.done
      verified.clear()
      present.clear()
      failure = null
      remove(directory)
      changes.emit()
    },
    verifiedPaths(language: SourceLanguage): Record<ModelRole, string> {
      const needed: ModelFile[] = filesFor(language)
      const damaged: ModelFile[] = needed.filter(file => {
        if (!isOnDisk(file)) return true
        if (verified.has(file.name)) return false
        if (digestOf(pathOf(file)) !== file.sha256) return true
        verified.add(file.name)
        return false
      })
      if (damaged.length) {
        for (const file of damaged) {
          verified.delete(file.name)
          present.delete(file.name)
          remove(pathOf(file))
        }
        changes.emit()
        throw new ModelsMissingError()
      }
      return Object.fromEntries(needed.map(file => [file.role, pathOf(file)])) as Record<ModelRole, string>
    },
  }
}

export const translateModels: ModelStore = createModelStore({
  directory: join(appDataRoot(), "models", MODEL_VERSION),
  baseURL: MODEL_BASE_URL,
  files: MODEL_FILES,
  queueIdentifier: "vesper-ocr-models",
})
