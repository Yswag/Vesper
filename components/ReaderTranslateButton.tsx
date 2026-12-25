import { Button, Circle, HStack, Image, Menu, ZStack, useEffect, useState } from "scripting"

import type { PageTranslations, TranslationStatus } from "../app/pageTranslation"
import { useTint } from "../app/theme"
import { fill } from "../design/tokens"
import { formatBytes } from "../engine/format"
import { hasPro } from "../engine/pro"
import { translateModels } from "../engine/translate/index"
import { t } from "../i18n"

const HIT_SIZE = 44
const RING_SIZE = 18
const RING_WIDTH = 2.5

function ButtonIcon({ systemName, active = false }: { systemName: string; active?: boolean }) {
  const tint = useTint()
  return (
    <Image
      frame={{ width: HIT_SIZE, height: HIT_SIZE }}
      systemName={systemName}
      font="subheadline"
      fontWeight="medium"
      foregroundStyle={active ? tint.tint : "label"}
    />
  )
}

function ProgressRing({ progress }: { progress: number }) {
  const tint = useTint()
  const strokeStyle = { lineWidth: RING_WIDTH, lineCap: "round" } as const
  return (
    <ZStack frame={{ width: HIT_SIZE, height: HIT_SIZE }} contentShape="rect">
      <Circle frame={{ width: RING_SIZE, height: RING_SIZE }} stroke={{ shapeStyle: fill.chip, strokeStyle }} />
      <Circle
        frame={{ width: RING_SIZE, height: RING_SIZE }}
        trim={{ from: 0, to: Math.max(0.02, Math.min(progress, 1)) }}
        stroke={{ shapeStyle: tint.tint, strokeStyle }}
        rotationEffect={-90}
      />
    </ZStack>
  )
}

async function confirmEnable(): Promise<boolean> {
  if (!hasPro()) {
    await Dialog.alert({ message: t("reader.translateRequiresPro") })
    return false
  }
  if (translateModels.state().kind === "ready") return true
  return await Dialog.confirm({
    title: t("reader.translateDownloadTitle"),
    message: t("reader.translateDownloadSize", { size: formatBytes(translateModels.totalBytes) }),
    confirmLabel: t("reader.translateDownload"),
    cancelLabel: t("common.cancel"),
  })
}

export function ReaderTranslateButton({ translations }: { translations: PageTranslations }) {
  const [status, setStatus] = useState<TranslationStatus>(() => translations.status())
  useEffect(() => {
    const sync = (): void => setStatus(translations.status())
    sync()
    return translations.subscribe(sync)
  }, [translations])

  if (status.kind === "downloading") {
    return (
      <Menu
        label={<HStack><ProgressRing progress={status.progress} /></HStack>}
        accessibilityLabel={t("reader.translateDownloading")}
      >
        <Button title={t("reader.translateCancelDownload")} systemImage="xmark" action={translations.cancelDownload} />
      </Menu>
    )
  }

  if (status.kind === "failed") {
    return (
      <Menu
        label={<HStack><ButtonIcon systemName="exclamationmark.bubble" /></HStack>}
        accessibilityLabel={t("reader.translateFailed")}
      >
        <Button title={t("common.retry")} systemImage="arrow.clockwise" action={translations.retry} />
        <Button title={t("reader.translateOff")} systemImage="character.bubble" action={translations.disable} />
      </Menu>
    )
  }

  const on: boolean = status.kind === "on"
  const toggle = async (): Promise<void> => {
    if (on) translations.disable()
    else if (await confirmEnable()) translations.enable()
  }
  return (
    <Button
      buttonStyle="plain"
      accessibilityLabel={on ? t("reader.translateOff") : t("reader.translate")}
      action={() => void toggle()}
    >
      <ButtonIcon systemName={on ? "character.bubble.fill" : "character.bubble"} active={on} />
    </Button>
  )
}
