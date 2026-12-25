import { Button, HStack, Image, Menu, Rectangle, Section, Spacer, Text, useEffect, useState } from "scripting"

import {
  getTranslateSetting,
  setTranslateSetting,
  subscribeTranslateSetting,
  type TranslateSetting,
} from "../app/translateSetting"
import { useSubscription } from "../app/useSubscription"
import { fill } from "../design/tokens"
import { log } from "../engine/log"
import type { AiModel } from "../engine/translate/index"
import { subscribe as subscribeLocale, t } from "../i18n"

const rowStyle = { listRowBackground: <Rectangle fill={fill.chip} />, listRowSeparator: "hidden" } as const

function ValueLabel({ text, symbol }: { text: string; symbol: string }) {
  return (
    <HStack spacing={4} alignment="center">
      <Text foregroundStyle="secondaryLabel" lineLimit={1} truncationMode="middle">
        {text}
      </Text>
      <Image systemName={symbol} font="caption2" fontWeight="semibold" foregroundStyle="tertiaryLabel" />
    </HStack>
  )
}

function isConfigured(model: AiModel, providers: Assistant.ProviderInfo[]): boolean {
  return providers.some(provider => provider.providerID === model.providerID)
}

function shortName(modelId: string): string {
  return modelId.split("/").pop() || modelId
}

export function TranslateEngineSection() {
  useSubscription(subscribeTranslateSetting, subscribeLocale)
  const [providers, setProviders] = useState<Assistant.ProviderInfo[] | null>(null)
  const { engine, model }: TranslateSetting = getTranslateSetting()

  useEffect(() => {
    if (!Assistant.isAvailable) {
      setProviders([])
      return
    }
    void Assistant.getProviders().then(setProviders, (error: unknown) => {
      log("warning", "translate", "讀不到 AI 帳號清單", error)
    })
  }, [])

  const missing: boolean = model !== null && providers !== null && !isConfigured(model, providers)

  async function chooseModel(): Promise<void> {
    try {
      const choice = await Assistant.presentModelPicker(model && !missing ? model : undefined)
      if (!choice) return
      setTranslateSetting({ engine: "ai", model: { providerID: choice.providerID, modelId: choice.modelId } })
    } catch (error: unknown) {
      log("warning", "translate", "開啟模型選單失敗", error)
    }
  }

  function chooseAi(): void {
    if (model && !missing) setTranslateSetting({ engine: "ai", model })
    else void chooseModel()
  }

  return (
    <Section>
      <HStack spacing={12} alignment="center" {...rowStyle}>
        <Text foregroundStyle="label">{t("reader.translateEngine")}</Text>
        <Spacer />
        <Menu
          accessibilityLabel={t("reader.translateEngine")}
          label={
            <ValueLabel
              text={engine === "ai" ? t("reader.translateEngineAi") : t("reader.translateEngineSystem")}
              symbol="chevron.up.chevron.down"
            />
          }
        >
          <Button
            title={t("reader.translateEngineSystem")}
            systemImage={engine === "system" ? "checkmark" : undefined}
            action={() => setTranslateSetting({ engine: "system", model })}
          />
          <Button
            title={t("reader.translateEngineAi")}
            systemImage={engine === "ai" ? "checkmark" : undefined}
            disabled={providers?.length === 0}
            action={chooseAi}
          />
        </Menu>
      </HStack>
      {engine === "ai" && model ? (
        <Button buttonStyle="plain" action={() => void chooseModel()} {...rowStyle}>
          <HStack spacing={12} alignment="center" contentShape="rect">
            <Text foregroundStyle="label">{t("reader.translateModel")}</Text>
            <Spacer />
            <ValueLabel text={missing ? t("reader.translateModelMissing") : shortName(model.modelId)} symbol="chevron.right" />
          </HStack>
        </Button>
      ) : null}
    </Section>
  )
}
