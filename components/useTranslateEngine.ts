import { useEffect, useState } from "scripting"

import {
  getTranslateSetting,
  setTranslateSetting,
  subscribeTranslateSetting,
  type TranslateEngine,
} from "../app/translateSetting"
import { useSubscription } from "../app/useSubscription"
import { log } from "../engine/log"
import { hasPro } from "../engine/pro"

export interface TranslateEngineControl {
  engine: TranslateEngine
  modelName: string | null
  modelMissing: boolean
  aiAvailable: boolean
  aiNeedsModel: boolean
  chooseSystem: () => void
  chooseAi: () => void
  chooseModel: () => void
}

function shortName(modelId: string): string {
  return modelId.split("/").pop() || modelId
}

export function useTranslateEngine(): TranslateEngineControl {
  useSubscription(subscribeTranslateSetting)
  const [accounts, setAccounts] = useState<string[] | null>(null)
  const { engine, model } = getTranslateSetting()
  const modelMissing: boolean = model !== null && accounts !== null && !accounts.includes(model.providerID)

  useEffect(() => {
    if (!hasPro()) return
    if (!Assistant.isAvailable) {
      setAccounts([])
      return
    }
    void Assistant.getProviders().then(
      providers => setAccounts(providers.map(provider => provider.providerID)),
      (error: unknown) => log("warning", "translate", "讀不到 AI 帳號清單", error)
    )
  }, [])

  async function pickModel(): Promise<void> {
    try {
      const choice = await Assistant.presentModelPicker(model && !modelMissing ? model : undefined)
      if (!choice) return
      setTranslateSetting({ engine: "ai", model: { providerID: choice.providerID, modelId: choice.modelId } })
    } catch (error: unknown) {
      log("warning", "translate", "開啟模型選單失敗", error)
    }
  }

  return {
    engine,
    modelName: model ? shortName(model.modelId) : null,
    modelMissing,
    aiAvailable: accounts?.length !== 0,
    aiNeedsModel: model === null || modelMissing,
    chooseSystem: () => setTranslateSetting({ engine: "system", model }),
    chooseAi: () => {
      if (model && !modelMissing) setTranslateSetting({ engine: "ai", model })
      else void pickModel()
    },
    chooseModel: () => void pickModel(),
  }
}
