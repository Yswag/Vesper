import { Divider, useEffect, useState } from "scripting"

import { useSubscription } from "../../app/useSubscription"
import { CardGroup } from "../../design/layout"
import { IconRow, rowSeparatorInset } from "../../design/rows"
import { toneText } from "../../design/tokens"
import { formatBytes } from "../../engine/format"
import {
  clearTranslateResults,
  removeTranslateModels,
  translateModels,
  translateResultBytes,
  type DownloadProgress,
} from "../../engine/translate/index"
import { subscribe as subscribeLocale, t } from "../../i18n"

function modelDetail(): string {
  const progress: DownloadProgress | null = translateModels.downloading()
  if (progress) return `${formatBytes(progress.bytes)} / ${formatBytes(progress.total)}`
  const installed: number = translateModels.installedBytes()
  return installed > 0 ? formatBytes(installed) : t("settings.cache.translateModelsMissing")
}

export function TranslateStorageGroup() {
  const refresh = useSubscription(translateModels.subscribe, subscribeLocale)
  const [resultBytes, setResultBytes] = useState<number | null>(null)
  const removable: boolean = translateModels.downloading() !== null || translateModels.installedBytes() > 0

  useEffect(() => {
    void translateResultBytes().then(setResultBytes)
  }, [])

  async function handleRemoveModels(): Promise<void> {
    const confirmed: boolean = await Dialog.confirm({
      title: t("settings.cache.removeTranslateModelsTitle"),
      message: t("settings.cache.removeTranslateModelsMessage"),
      confirmLabel: t("common.delete"),
    })
    if (!confirmed) return
    await removeTranslateModels()
    refresh()
  }

  async function handleClearResults(): Promise<void> {
    const confirmed: boolean = await Dialog.confirm({
      title: t("settings.cache.clearTranslationsTitle"),
      message: t("settings.cache.clearTranslationsMessage"),
      confirmLabel: t("common.clear"),
    })
    if (!confirmed) return
    await clearTranslateResults()
    setResultBytes(await translateResultBytes())
  }

  return (
    <CardGroup title={t("settings.cache.translateGroup")}>
      <IconRow icon="character.bubble" title={t("settings.cache.translateModels")} detail={modelDetail()} />
      <Divider padding={{ leading: rowSeparatorInset }} />
      <IconRow
        icon="text.bubble"
        title={t("settings.cache.translations")}
        detail={resultBytes === null ? t("settings.cache.calculating") : formatBytes(resultBytes)}
      />
      {removable ? <Divider padding={{ leading: rowSeparatorInset }} /> : null}
      {removable ? (
        <IconRow
          icon="trash"
          iconColor={toneText.danger}
          title={t("settings.cache.removeTranslateModels")}
          titleColor={toneText.danger}
          onTap={() => void handleRemoveModels()}
        />
      ) : null}
      {resultBytes ? <Divider padding={{ leading: rowSeparatorInset }} /> : null}
      {resultBytes ? (
        <IconRow
          icon="trash"
          iconColor={toneText.danger}
          title={t("settings.cache.clearTranslations")}
          titleColor={toneText.danger}
          onTap={() => void handleClearResults()}
        />
      ) : null}
    </CardGroup>
  )
}
