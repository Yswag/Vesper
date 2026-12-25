import { Button, Circle, Divider, HStack, Image, Menu, ZStack, useEffect, useState } from "scripting"

import type { LanguageChoice, PageTranslations, TranslationStatus } from "../app/pageTranslation"
import { useTint } from "../app/theme"
import { fill } from "../design/tokens"
import { formatBytes } from "../engine/format"
import { hasPro } from "../engine/pro"
import { SOURCE_LANGUAGES, translateModels, type SourceLanguage } from "../engine/translate/index"
import { getLocale, t } from "../i18n"
import { useTranslateEngine, type TranslateEngineControl } from "./useTranslateEngine"

const HIT_SIZE = 44
const RING_SIZE = 18
const RING_WIDTH = 2.5

const ICONS = {
  off: "character.bubble",
  on: "character.bubble.fill",
  failed: "exclamationmark.bubble",
} as const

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

function StatusIcon({ status }: { status: TranslationStatus }) {
  const tint = useTint()
  if (status.kind === "downloading") return <ProgressRing progress={status.progress} />
  return (
    <Image
      frame={{ width: HIT_SIZE, height: HIT_SIZE }}
      systemName={ICONS[status.kind]}
      font="subheadline"
      fontWeight="medium"
      foregroundStyle={status.kind === "on" ? tint.tint : "label"}
    />
  )
}

function statusLabel({ kind }: TranslationStatus): string {
  if (kind === "downloading") return t("reader.translateDownloading")
  return kind === "failed" ? t("reader.translateFailed") : t("reader.translate")
}

function languageName(language: SourceLanguage): string {
  return new Intl.DisplayNames([getLocale()], { type: "language" }).of(language) ?? language
}

const isReady = (language: SourceLanguage): boolean => translateModels.state(language).kind === "ready"

async function confirmDownload(language: SourceLanguage): Promise<boolean> {
  if (isReady(language)) return true
  return await Dialog.confirm({
    title: t("reader.translateDownloadTitle"),
    message: t("reader.translateDownloadSize", { size: formatBytes(translateModels.missingBytes(language)) }),
    confirmLabel: t("reader.translateDownload"),
    cancelLabel: t("common.cancel"),
  })
}

async function confirmEnable(language: SourceLanguage): Promise<boolean> {
  if (hasPro()) return await confirmDownload(language)
  await Dialog.alert({ message: t("reader.translateRequiresPro") })
  return false
}

const dismissWhen = (dismisses: boolean): "automatic" | "disabled" => (dismisses ? "automatic" : "disabled")
const checkmark = (checked: boolean): string | undefined => (checked ? "checkmark" : undefined)

function LanguageMenu({ choice, asksFirst, onChoose }: {
  choice: LanguageChoice
  asksFirst: (language: SourceLanguage) => boolean
  onChoose: (language: SourceLanguage | null) => void
}) {
  const { chosen, automatic } = choice
  return (
    <Menu title={t("reader.translateSource", { name: languageName(chosen ?? automatic) })}>
      <Button
        title={t("reader.translateSourceAuto", { name: languageName(automatic) })}
        systemImage={checkmark(chosen === null)}
        menuActionDismissBehavior={dismissWhen(asksFirst(automatic))}
        action={() => onChoose(null)}
      />
      {SOURCE_LANGUAGES.map(language => (
        <Button
          key={language}
          title={languageName(language)}
          systemImage={checkmark(chosen === language)}
          menuActionDismissBehavior={dismissWhen(asksFirst(language))}
          action={() => onChoose(language)}
        />
      ))}
    </Menu>
  )
}

interface View {
  status: TranslationStatus
  choice: LanguageChoice
}

function sameView(a: View, b: View): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

export function ReaderTranslateButton({ translations }: { translations: PageTranslations }) {
  const read = (): View => ({ status: translations.status(), choice: translations.language() })
  const [{ status, choice }, setView] = useState<View>(read)
  const control: TranslateEngineControl = useTranslateEngine()
  useEffect(() => {
    const sync = (): void => {
      const next: View = read()
      setView(previous => (sameView(previous, next) ? previous : next))
    }
    sync()
    return translations.subscribe(sync)
  }, [translations])

  const off: boolean = status.kind === "off"
  const ai: boolean = control.engine === "ai"
  const language: SourceLanguage = choice.chosen ?? choice.automatic
  const asksFirst: boolean = off && (!hasPro() || !isReady(language))
  const needsDownload = (next: SourceLanguage): boolean => !off && next !== language && !isReady(next)
  const toggle = async (): Promise<void> => {
    if (!off) translations.disable()
    else if (await confirmEnable(language)) translations.enable()
  }
  const chooseLanguage = async (next: SourceLanguage | null): Promise<void> => {
    const wanted: SourceLanguage = next ?? choice.automatic
    const downloads: boolean = needsDownload(wanted)
    if (downloads && !(await confirmDownload(wanted))) return
    translations.chooseLanguage(next)
    if (downloads) translations.enable()
  }

  return (
    <Menu label={<HStack><StatusIcon status={status} /></HStack>} accessibilityLabel={statusLabel(status)}>
      {status.kind === "failed" ? (
        <Button title={t("common.retry")} systemImage="arrow.clockwise" action={translations.retry} />
      ) : null}
      {status.kind === "downloading" ? (
        <Button title={t("reader.translateCancelDownload")} systemImage="xmark" action={translations.cancelDownload} />
      ) : (
        <Button
          title={t("reader.translateLive")}
          systemImage={checkmark(!off)}
          menuActionDismissBehavior={dismissWhen(asksFirst)}
          action={() => void toggle()}
        />
      )}
      {hasPro() ? (
        <LanguageMenu choice={choice} asksFirst={needsDownload} onChoose={next => void chooseLanguage(next)} />
      ) : null}
      {hasPro() ? <Divider /> : null}
      {hasPro() ? (
        <Button
          title={t("reader.translateEngineSystem")}
          systemImage={checkmark(!ai)}
          menuActionDismissBehavior="disabled"
          action={control.chooseSystem}
        />
      ) : null}
      {hasPro() ? (
        <Button
          title={t("reader.translateEngineAi")}
          systemImage={checkmark(ai)}
          disabled={!control.aiAvailable}
          menuActionDismissBehavior={dismissWhen(control.aiNeedsModel)}
          action={control.chooseAi}
        />
      ) : null}
      {hasPro() && ai ? <Divider /> : null}
      {hasPro() && ai && control.modelName ? (
        <Button
          title={
            control.modelMissing
              ? t("reader.translateModelMissing")
              : t("reader.translateModel", { name: control.modelName })
          }
          action={control.chooseModel}
        />
      ) : null}
    </Menu>
  )
}
