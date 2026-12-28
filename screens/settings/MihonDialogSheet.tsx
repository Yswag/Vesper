import { Button, Divider, HStack, Image, Navigation, ProgressView, Spacer, VStack, useEffect, useRef, useState } from "scripting"

import { useTint } from "../../app/theme"
import { useSubscription } from "../../app/useSubscription"
import { CardGroup, PageScroll } from "../../design/layout"
import { FieldRow, rowSeparatorInset } from "../../design/rows"
import { NoticeBanner, type NoticeTone } from "../../design/status"
import { rowPadding } from "../../design/tokens"
import { subscribe as subscribeLocale, t } from "../../i18n"
import { dialogAction, type MihonDialog, type MihonDialogButton } from "../../sources/mihon"
import type { InstalledSource } from "../../sources/registry"

const POSITIVE = -1

function CancelToolbar({ onPress }: { onPress: () => void }) {
  return (
    <Button action={onPress} buttonStyle="plain" accessibilityLabel={t("common.cancel")}>
      <Image systemName="xmark" font="subheadline" fontWeight="semibold" foregroundStyle="label" />
    </Button>
  )
}

export function MihonDialogSheet({
  source,
  initial,
  onToasts,
}: {
  source: InstalledSource
  initial: MihonDialog
  onToasts: (toasts: string[]) => void
}) {
  useSubscription(subscribeLocale)
  const dismiss = Navigation.useDismiss()
  const tint = useTint()
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])
  const [dialog, setDialog] = useState<MihonDialog>(initial)
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(initial.fields.map(field => [field.id, field.text]))
  )
  const [notice, setNotice] = useState<{ tone: NoticeTone; text: string } | null>(null)
  const [pending, setPending] = useState<number | null>(null)

  async function press(button: MihonDialogButton) {
    if (pending !== null) return
    setPending(button.which)
    setNotice(null)
    try {
      const step = await dialogAction(source, dialog, button.which, values)
      if (!alive.current) return
      if (step.dialog) {
        setDialog(step.dialog)
        setValues(Object.fromEntries(step.dialog.fields.map(field => [field.id, field.text])))
        if (step.toasts.length > 0) setNotice({ tone: "info", text: step.toasts.join("\n") })
        setPending(null)
        return
      }
      onToasts(step.toasts)
      dismiss()
    } catch (error) {
      if (!alive.current) return
      setNotice({ tone: "error", text: error instanceof Error ? error.message : String(error) })
      setPending(null)
    }
  }

  const [CancelButton] = useState(() => () => (
    <CancelToolbar
      onPress={() => {
        alive.current = false
        dismiss()
      }}
    />
  ))

  const positive = dialog.buttons.filter(button => button.which === POSITIVE)
  const others = dialog.buttons.filter(button => button.which !== POSITIVE)

  function ActionButton({ button }: { button: MihonDialogButton }) {
    const primary = button.which === POSITIVE
    return (
      <Button
        title={button.text}
        buttonStyle="bordered"
        controlSize="regular"
        tint={primary ? tint.tint : "secondaryLabel"}
        disabled={pending !== null}
        action={() => void press(button)}
      />
    )
  }

  return (
    <PageScroll title={dialog.title} leading={CancelButton}>
      {notice ? <NoticeBanner tone={notice.tone} text={notice.text} /> : null}

      <CardGroup footnote={dialog.message || undefined}>
        {dialog.fields.map((field, index) => (
          <VStack key={field.id} spacing={0}>
            {index > 0 ? <Divider padding={{ leading: rowSeparatorInset }} /> : null}
            <FieldRow
              icon={field.password ? "key" : "person"}
              prompt={field.hint}
              value={values[field.id] ?? ""}
              secure={field.password}
              onChanged={text => setValues(current => ({ ...current, [field.id]: text }))}
            />
          </VStack>
        ))}
        {dialog.fields.length > 0 ? <Divider padding={{ leading: rowSeparatorInset }} /> : null}
        <HStack spacing={10} padding={rowPadding} alignment="center" frame={{ maxWidth: "infinity" }}>
          {others.map(button => (
            <ActionButton key={String(button.which)} button={button} />
          ))}
          <Spacer />
          {pending !== null ? <ProgressView controlSize="small" /> : null}
          {positive.map(button => (
            <ActionButton key={String(button.which)} button={button} />
          ))}
        </HStack>
      </CardGroup>
    </PageScroll>
  )
}
