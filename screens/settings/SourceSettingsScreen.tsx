import { Divider, Text, VStack, useEffect, useState } from "scripting"
import { CardGroup, PageScroll } from "../../design/layout"
import { FieldRow, IconRow, OptionRow, ToggleRow, rowSeparatorInset } from "../../design/rows"
import { EmptyState, NoticeBanner, statusTone, type StatusNotice } from "../../design/status"
import { SkeletonCardGroups } from "../../design/skeleton"
import { toneText } from "../../design/tokens"
import { hostFeedbackCount } from "../../app/hostUI"
import { useTint } from "../../app/theme"
import type { SettingSpec } from "../../engine/loader"
import { useSubscription } from "../../app/useSubscription"
import { subscribe as subscribeLocale, t } from "../../i18n"
import {
  findSource,
  reloadRegistry,
  resetSourceSetting,
  runSourceSettingCallback,
  updateSourceSetting,
  type InstalledSource,
} from "../../sources/registry"

const SPEC_STYLE: Record<string, { icon: string }> = {
  input: { icon: "character.cursor.ibeam" },
  select: { icon: "list.bullet" },
  switch: { icon: "switch.2" },
  callback: { icon: "bolt" },
}

function specStyle(type: string): { icon: string } {
  return SPEC_STYLE[type] ?? SPEC_STYLE.input
}

export function settingValue(spec: SettingSpec | undefined, value: unknown): unknown {
  if (spec?.type === "switch") return value === true
  return String(value).trim()
}

export function SourceSettingsScreen({ sourceKey }: { sourceKey: string }) {
  useSubscription(subscribeLocale)
  const [source, setSource] = useState<InstalledSource | undefined>(undefined)
  const [loaded, setLoaded] = useState(false)
  const [draft, setDraft] = useState<Record<string, string>>({})
  const [status, setStatus] = useState<StatusNotice | null>(null)
  const [runningId, setRunningId] = useState<string | null>(null)

  useEffect(() => {
    reloadRegistry()
    setSource(findSource(sourceKey))
    setDraft({})
    setStatus(null)
    setLoaded(true)
  }, [sourceKey])

  const specs = source?.settingsSpecs ?? []

  function validate(spec: SettingSpec, raw: string): string | null {
    if (!spec.validator) return null
    try {
      return new RegExp(spec.validator).test(raw) ? null : t("settings.sourceSettings.formatMismatch")
    } catch {
      return null
    }
  }

  function refresh() {
    setSource(findSource(sourceKey))
  }

  function apply(id: string, value: unknown) {
    const spec = specs.find(item => item.id === id)
    const next = settingValue(spec, value)
    if (spec && typeof next === "string") {
      const error = validate(spec, next)
      if (error) {
        setStatus({
          kind: "error",
          text: t("settings.sourceSettings.invalidValue", { title: spec.title, error }),
        })
        return
      }
    }
    updateSourceSetting(sourceKey, id, next)
    setDraft(current => {
      const copy = { ...current }
      delete copy[id]
      return copy
    })
    refresh()
    setStatus({ kind: "ready", text: t("settings.sourceSettings.saved") })
  }

  function reset(id: string) {
    resetSourceSetting(sourceKey, id)
    setDraft(current => {
      const next = { ...current }
      delete next[id]
      return next
    })
    refresh()
    setStatus({ kind: "ready", text: t("settings.sourceSettings.resetDone") })
  }

  async function runCallback(id: string, label: string) {
    setRunningId(id)
    setStatus({ kind: "loading", text: t("common.inProgress", { label }) })
    const before = hostFeedbackCount()
    try {
      await runSourceSettingCallback(sourceKey, id)
      setStatus(hostFeedbackCount() > before ? null : { kind: "ready", text: t("settings.shared.done", { label }) })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      setStatus(hostFeedbackCount() > before ? null : { kind: "error", text: t("common.failed", { message }) })
    } finally {
      setRunningId(null)
    }
  }

  return (
    <SourceSettingsView
      loading={!loaded}
      specs={specs}
      values={source?.stored.settings ?? {}}
      draft={draft}
      status={status}
      runningId={runningId}
      onDraft={(id, value) => setDraft(current => ({ ...current, [id]: value }))}
      onApply={apply}
      onReset={reset}
      onRun={runCallback}
    />
  )
}

export interface SourceSettingsViewProps {
  loading?: boolean
  specs: SettingSpec[]
  values: Record<string, unknown>
  draft: Record<string, string>
  status: StatusNotice | null
  runningId: string | null
  onDraft: (id: string, value: string) => void
  onApply: (id: string, value: unknown) => void
  onReset: (id: string) => void
  onRun: (id: string, label: string) => void
}

export function SourceSettingsView({
  loading = false,
  specs,
  values,
  draft,
  status,
  runningId,
  onDraft,
  onApply,
  onReset,
  onRun,
}: SourceSettingsViewProps) {
  const hasCallback = specs.some(spec => spec.type === "callback")

  return (
    <PageScroll title={t("settings.sourceSettings.title")}>
      {status ? <NoticeBanner tone={statusTone(status.kind)} text={status.text} /> : null}

      {loading ? (
        <SkeletonCardGroups />
      ) : specs.length === 0 ? (
        <EmptyState variant="page" icon="slider.horizontal.3" title={t("settings.sourceSettings.empty")} />
      ) : (
        specs.map(spec => (
          <SpecCard
            key={spec.id}
            spec={spec}
            values={values}
            draft={draft}
            runningId={runningId}
            onDraft={onDraft}
            onApply={onApply}
            onReset={onReset}
            onRun={onRun}
          />
        ))
      )}

      {specs.length > 0 ? (
        <Text font="caption2" foregroundStyle="tertiaryLabel" padding={{ leading: 6, top: 2 }}>
          {t("settings.sourceSettings.footer", { n: specs.length })}
          {hasCallback ? t("settings.sourceSettings.footerCallback") : ""}
        </Text>
      ) : null}
    </PageScroll>
  )
}

function SpecCard({
  spec,
  values,
  draft,
  runningId,
  onDraft,
  onApply,
  onReset,
  onRun,
}: {
  spec: SettingSpec
  values: Record<string, unknown>
  draft: Record<string, string>
  runningId: string | null
  onDraft: (id: string, value: string) => void
  onApply: (id: string, value: unknown) => void
  onReset: (id: string) => void
  onRun: (id: string, label: string) => void
}) {
  const style = specStyle(spec.type)
  const tint = useTint()
  const stored = String(values[spec.id] ?? "")
  const current = draft[spec.id] ?? stored
  const dirty = draft[spec.id] !== undefined && draft[spec.id] !== stored

  if (spec.type === "select") {
    return (
      <CardGroup
        title={spec.title}
        footnote={spec.options.length === 0 ? t("settings.sourceSettings.noOptions") : undefined}
      >
        {spec.options.map((option, index) => (
          <VStack key={option.value} spacing={0}>
            {index > 0 ? <Divider padding={{ leading: 16 }} /> : null}
            <OptionRow
              title={option.text}
              checked={stored === option.value}
              onTap={() => onApply(spec.id, option.value)}
            />
          </VStack>
        ))}
      </CardGroup>
    )
  }

  if (spec.type === "switch") {
    const on = values[spec.id] === true
    return (
      <CardGroup title={spec.title}>
        <ToggleRow
          icon={style.icon}
          title={on ? t("settings.sourceSettings.on") : t("settings.sourceSettings.off")}
          value={on}
          onChanged={next => onApply(spec.id, next)}
        />
      </CardGroup>
    )
  }

  if (spec.type === "callback") {
    const label = spec.buttonText ?? t("settings.sourceSettings.run")
    const isRunning = runningId === spec.id
    const isAnyRunning = runningId !== null
    return (
      <CardGroup title={spec.title}>
        <IconRow
          icon={style.icon}
          title={isRunning ? t("settings.shared.running") : label}
          titleColor={isRunning ? "secondaryLabel" : "label"}
          onTap={isAnyRunning ? undefined : () => onRun(spec.id, label)}
        />
      </CardGroup>
    )
  }

  const fallback = typeof spec.default === "string" && spec.default.length > 0 ? spec.default : undefined
  return (
    <CardGroup
      title={spec.title}
      footnote={
        fallback && fallback !== stored
          ? t("settings.sourceSettings.defaultValue", { value: fallback })
          : undefined
      }
    >
      <FieldRow
        icon={style.icon}
        value={current}
        prompt={t("settings.sourceSettings.prompt")}
        onChanged={next => onDraft(spec.id, next)}
      />

      <Divider padding={{ leading: rowSeparatorInset }} />
      <IconRow
        icon="square.and.arrow.down"
        iconColor={dirty ? tint.tint : "secondaryLabel"}
        title={t("common.save")}
        titleColor={dirty ? tint.tint : "secondaryLabel"}
        detail={dirty ? t("settings.sourceSettings.unsaved") : undefined}
        detailColor={toneText.warning}
        onTap={() => onApply(spec.id, current)}
      />

      {spec.default !== undefined ? (
        <>
          <Divider padding={{ leading: rowSeparatorInset }} />
          <IconRow
            icon="arrow.counterclockwise"
            title={t("settings.sourceSettings.restoreDefault")}
            onTap={() => onReset(spec.id)}
          />
        </>
      ) : null}
    </CardGroup>
  )
}
