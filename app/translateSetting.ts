import { createEmitter, type Emitter } from "../engine/emitter"
import { kv } from "../engine/storage"
import type { AiModel } from "../engine/translate/index"

export type TranslateEngine = "system" | "ai"

export interface TranslateSetting {
  engine: TranslateEngine
  model: AiModel | null
}

const KEY = "vesper:translate:engine"
const changes: Emitter = createEmitter()

export const subscribeTranslateSetting = changes.subscribe

function readModel(raw: unknown): AiModel | null {
  if (!raw || typeof raw !== "object") return null
  const { providerID, modelId } = raw as Partial<AiModel>
  return typeof providerID === "string" && typeof modelId === "string" ? { providerID, modelId } : null
}

export function getTranslateSetting(): TranslateSetting {
  const raw = kv.get(KEY) as Partial<TranslateSetting> | null | undefined
  const model: AiModel | null = readModel(raw?.model)
  return { engine: raw?.engine === "ai" && model ? "ai" : "system", model }
}

export function setTranslateSetting(setting: TranslateSetting): void {
  const { engine, model } = setting
  kv.set(KEY, {
    engine,
    ...(model ? { model: { providerID: model.providerID, modelId: model.modelId } } : {}),
  })
  changes.emit()
}

export function activeAiModel(): AiModel | null {
  const { engine, model } = getTranslateSetting()
  return engine === "ai" ? model : null
}
