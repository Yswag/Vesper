import { Divider, Navigation, NavigationLink, Text, VStack, useEffect, useRef, useState } from "scripting"

import { ThemedNavigationStack } from "../../app/theme"

import { useSubscription } from "../../app/useSubscription"
import { Card, CardGroup, PageScroll } from "../../design/layout"
import { ActionRow, FieldRow, IconRow, OptionRow, SelectRow, ToggleRow, rowSeparatorInset } from "../../design/rows"
import { EmptyState, NoticeBanner, statusTone, type StatusNotice } from "../../design/status"
import { SkeletonCardGroups } from "../../design/skeleton"
import { log } from "../../engine/log"
import { subscribe as subscribeLocale, t } from "../../i18n"
import * as mihon from "../../sources/mihon"
import {
  controlOf,
  countOf,
  detailOf,
  editableOf,
  multiStoredValue,
  multiValuesOf,
  optionsOf,
  sectionsOf,
  selectValueOf,
  summaryOf,
  switchValueOf,
  textValueOf,
  type MihonPreference,
  type MihonPreferenceValues,
} from "../../sources/mihonPrefs"
import { findSource, reloadRegistry, type InstalledSource } from "../../sources/registry"
import { MihonDialogSheet } from "./MihonDialogSheet"

const ICON: Record<string, string> = {
  select: "list.bullet",
  multi: "checklist",
  switch: "switch.2",
  text: "character.cursor.ibeam",
  action: "person.crop.circle",
  info: "info.circle",
  screen: "slider.horizontal.3",
  category: "folder",
}

type Apply = (key: string, value: unknown) => void

type Act = (node: MihonPreference) => void

interface PreferenceSession {
  source: InstalledSource | undefined
  open: boolean
  writing: boolean
  queue: Array<{ key: string; value: unknown }>
  values: MihonPreferenceValues
  confirmed: MihonPreferenceValues
}

function createSession(source: InstalledSource | undefined): PreferenceSession {
  return { source, open: true, writing: false, queue: [], values: {}, confirmed: {} }
}

export function MihonSettingsScreen({ sourceKey }: { sourceKey: string }) {
  useSubscription(subscribeLocale)
  const [source, setSource] = useState<InstalledSource | undefined>(undefined)
  const [loaded, setLoaded] = useState(false)
  const [nodes, setNodes] = useState<MihonPreference[] | null>(null)
  const [values, setValues] = useState<MihonPreferenceValues>({})
  const [status, setStatus] = useState<StatusNotice | null>(null)
  const [busy, setBusy] = useState(false)
  const sessionRef = useRef<PreferenceSession>(createSession(undefined))

  async function load(session: PreferenceSession) {
    if (!session.source || !session.open) return
    setStatus(null)
    setBusy(true)
    try {
      const result = await mihon.preferencesOf(session.source)
      if (!session.open) return
      session.values = result.values
      session.confirmed = result.values
      setNodes(result.nodes)
      setValues(result.values)
    } catch (error) {
      if (!session.open) return
      session.values = {}
      session.confirmed = {}
      setNodes([])
      setStatus({ kind: "error", text: error instanceof Error ? error.message : String(error) })
    } finally {
      if (session.open) {
        setBusy(false)
        setLoaded(true)
      }
    }
  }

  useEffect(() => {
    reloadRegistry()
    const current = findSource(sourceKey)
    const session = createSession(current)
    sessionRef.current = session
    setSource(current)
    setNodes(null)
    setValues({})
    setLoaded(false)
    if (current) void load(session)
    else setLoaded(true)
    return () => {
      session.open = false
    }
  }, [sourceKey])

  function pumpWrites(session: PreferenceSession): void {
    if (session.writing || !session.source) return
    const next = session.queue.shift()
    if (!next) return
    session.writing = true
    if (session.open) {
      setBusy(true)
      setStatus({ kind: "loading", text: t("settings.mihonSettings.saving") })
    }
    void mihon
      .setPreferenceValue(session.source, next.key, next.value)
      .then(stored => {
        session.confirmed = stored
        session.values = session.queue.reduce<MihonPreferenceValues>(
          (desired, pending) => ({ ...desired, [pending.key]: pending.value }),
          stored
        )
        session.writing = false
        if (session.open) setValues(session.values)
        if (session.queue.length > 0) {
          pumpWrites(session)
          return
        }
        if (!session.open) return
        setBusy(false)
        setStatus({ kind: "ready", text: t("settings.mihonSettings.saved") })
      })
      .catch((error: unknown) => {
        session.queue = []
        session.writing = false
        session.values = session.confirmed
        if (!session.open) {
          log("warning", "mihon", `${sourceKey} 的設定沒有存入`, error)
          return
        }
        setValues(session.confirmed)
        setBusy(false)
        setStatus({ kind: "error", text: error instanceof Error ? error.message : String(error) })
      })
  }

  const apply: Apply = (key, value) => {
    const session = sessionRef.current
    if (!session.source || !session.open) return
    session.values = { ...session.values, [key]: value }
    setValues(session.values)
    session.queue.push({ key, value })
    pumpWrites(session)
  }

  const act: Act = node => {
    const session = sessionRef.current
    const current = session.source
    if (!current || !session.open || busy || session.writing || !node.key) return
    setBusy(true)
    setStatus(null)
    void mihon
      .clickPreference(current, node.key)
      .then(async step => {
        if (!session.open) return
        let toasts = step.toasts
        if (step.dialog) {
          const dialog = step.dialog
          await Navigation.present({
            element: (
              <ThemedNavigationStack>
                <MihonDialogSheet source={current} initial={dialog} onToasts={next => (toasts = next)} />
              </ThemedNavigationStack>
            ),
            modalPresentationStyle: "pageSheet",
          })
          if (!session.open) return
        }
        setBusy(false)
        await load(session)
        if (!session.open) return
        if (toasts.length > 0) setStatus({ kind: "ready", text: toasts.join("\n") })
      })
      .catch((error: unknown) => {
        if (!session.open) return
        setBusy(false)
        setStatus({ kind: "error", text: error instanceof Error ? error.message : String(error) })
      })
  }

  const total = nodes ? countOf(nodes) : 0

  function content() {
    if (!loaded) return <SkeletonCardGroups />
    if (!source) {
      return (
        <EmptyState
          variant="page"
          icon="questionmark.circle"
          title={t("settings.sourceDetail.notFound")}
          detail={t("settings.sourceDetail.notFoundDetail")}
        />
      )
    }
    if (!nodes) return <SkeletonCardGroups />
    if (nodes.length === 0) {
      if (status?.kind === "error") {
        return (
          <Card>
            <ActionRow icon="arrow.clockwise" title={t("common.retry")} onTap={() => void load(sessionRef.current)} />
          </Card>
        )
      }
      return <EmptyState variant="page" icon="slider.horizontal.3" title={t("settings.mihonSettings.empty")} />
    }
    return (
      <>
        <PreferenceCards sourceKey={sourceKey} nodes={nodes} values={values} apply={apply} act={act} notice={status} />
        <Text font="caption2" foregroundStyle="tertiaryLabel" padding={{ leading: 6, top: 2 }}>
          {t("settings.mihonSettings.footer", { n: total })}
        </Text>
      </>
    )
  }

  return (
    <PageScroll title={t("settings.mihonSettings.title")}>
      {status ? <NoticeBanner tone={statusTone(status.kind)} text={status.text} /> : null}
      {content()}
    </PageScroll>
  )
}

function PreferenceCards({
  sourceKey,
  nodes,
  values,
  apply,
  act,
  notice,
}: {
  sourceKey: string
  nodes: MihonPreference[]
  values: MihonPreferenceValues
  apply: Apply
  act: Act
  notice: StatusNotice | null
}) {
  return (
    <>
      {sectionsOf(nodes).map((section, index) => (
        <CardGroup key={`${index}:${section.title}`} title={section.title || undefined}>
          {section.nodes.map((node, at) => (
            <VStack key={`${index}:${at}:${node.key ?? node.title ?? ""}`} spacing={0}>
              {at > 0 ? <Divider padding={{ leading: rowSeparatorInset }} /> : null}
              <PreferenceRow sourceKey={sourceKey} node={node} values={values} apply={apply} act={act} notice={notice} />
            </VStack>
          ))}
        </CardGroup>
      ))}
    </>
  )
}

function PreferenceRow({
  sourceKey,
  node,
  values,
  apply,
  act,
  notice,
}: {
  sourceKey: string
  node: MihonPreference
  values: MihonPreferenceValues
  apply: Apply
  act: Act
  notice: StatusNotice | null
}) {
  const control = controlOf(node)
  const icon = ICON[control] ?? ICON.info
  const subtitle = summaryOf(node, values)
  const editable = editableOf(node)

  const body = (() => {
    switch (control) {
      case "switch":
        return (
          <ToggleRow
            icon={icon}
            title={node.title ?? ""}
            subtitle={subtitle || undefined}
            value={switchValueOf(node, values)}
            onChanged={next => node.key && apply(node.key, next)}
          />
        )
      case "select": {
        const options = optionsOf(node)
        if (options.length === 0) return <IconRow icon={icon} title={node.title ?? ""} detail={subtitle || undefined} />
        return (
          <SelectRow
            icon={icon}
            title={node.title ?? ""}
            value={selectValueOf(node, values)}
            options={options.map(option => ({ value: option.value, text: option.label }))}
            onChanged={next => node.key && apply(node.key, next)}
          />
        )
      }
      case "text":
        return (
          <IconRow
            icon={icon}
            title={node.title ?? ""}
            detail={textValueOf(node, values) || subtitle || undefined}
            detailColor={textValueOf(node, values) ? "secondaryLabel" : "tertiaryLabel"}
            onTap={() => void promptText(node, values, value => node.key && apply(node.key, value))}
          />
        )
      case "action":
        return (
          <IconRow
            icon={icon}
            title={node.title ?? ""}
            detail={subtitle || undefined}
            detailColor="secondaryLabel"
            chevron
            onTap={() => act(node)}
          />
        )
      case "multi":
        return (
          <NavigationLink
            destination={
              <MihonMultiSelectScreen
                title={node.title ?? ""}
                node={node}
                selected={multiValuesOf(node, values)}
                notice={notice}
                onChange={next => node.key && apply(node.key, multiStoredValue(next))}
              />
            }
          >
            <IconRow
              icon={icon}
              title={node.title ?? ""}
              detail={t("settings.mihonSettings.selected", { n: multiValuesOf(node, values).length })}
              chevron
            />
          </NavigationLink>
        )
      case "screen":
        return (
          <NavigationLink
            destination={
              <MihonPreferenceSubScreen
                title={node.title ?? ""}
                sourceKey={sourceKey}
                nodes={node.children ?? []}
                values={values}
                apply={apply}
                act={act}
                notice={notice}
              />
            }
          >
            <IconRow icon={icon} title={node.title ?? ""} detail={subtitle || undefined} chevron />
          </NavigationLink>
        )
      default:
        return <IconRow icon={icon} title={node.title ?? ""} detail={subtitle || undefined} detailColor="secondaryLabel" />
    }
  })()

  if (!editable && control !== "info" && control !== "screen") {
    return (
      <VStack spacing={0} allowsHitTesting={false} opacity={0.45}>
        {body}
      </VStack>
    )
  }
  return body
}

function MihonPreferenceSubScreen({
  title,
  sourceKey,
  nodes,
  values,
  apply,
  act,
  notice,
}: {
  title: string
  sourceKey: string
  nodes: MihonPreference[]
  values: MihonPreferenceValues
  apply: Apply
  act: Act
  notice: StatusNotice | null
}) {
  return (
    <PageScroll title={title}>
      {notice ? <NoticeBanner tone={statusTone(notice.kind)} text={notice.text} /> : null}
      <PreferenceCards sourceKey={sourceKey} nodes={nodes} values={values} apply={apply} act={act} notice={notice} />
    </PageScroll>
  )
}

export function MihonMultiSelectScreen({
  title,
  node,
  selected,
  notice,
  onChange,
}: {
  title: string
  node: MihonPreference
  selected: string[]
  notice?: StatusNotice | null
  onChange: (values: string[]) => void
}) {
  useSubscription(subscribeLocale)
  const [picked, setPickedState] = useState<string[]>(selected)
  const pickedRef = useRef<string[]>(selected)
  const signature = selected.join("\u0000")
  useEffect(() => {
    pickedRef.current = selected
    setPickedState(selected)
  }, [signature])
  const options = optionsOf(node)

  function toggle(value: string) {
    const current = pickedRef.current
    const next = current.includes(value) ? current.filter(item => item !== value) : [...current, value]
    pickedRef.current = next
    setPickedState(next)
    onChange(next)
  }

  return (
    <PageScroll title={title}>
      {notice ? <NoticeBanner tone={statusTone(notice.kind)} text={notice.text} /> : null}
      <CardGroup title={title} footnote={summaryOf(node, {}) || undefined}>
        {options.map((option, index) => (
          <VStack key={option.value} spacing={0}>
            {index > 0 ? <Divider padding={{ leading: rowSeparatorInset }} /> : null}
            <OptionRow
              title={option.label}
              checked={picked.includes(option.value)}
              onTap={() => toggle(option.value)}
            />
          </VStack>
        ))}
      </CardGroup>
    </PageScroll>
  )
}

async function promptText(node: MihonPreference, values: MihonPreferenceValues, apply: (value: string) => void) {
  const text = await Dialog.prompt({
    title: node.title ?? "",
    message: summaryOf(node, values),
    defaultValue: textValueOf(node, values),
    placeholder: t("settings.mihonSettings.textPlaceholder"),
    confirmLabel: t("common.save"),
    cancelLabel: t("common.cancel"),
  })
  if (typeof text !== "string") return
  apply(text)
}
