import { Button, Navigation, ProgressView, Spacer, Text, VStack, WebView, ZStack, useEffect, useRef, useState } from "scripting"

import { NoticeBanner } from "../../design/status"
import { Chip } from "../../design/chip"
import { useSubscription } from "../../app/useSubscription"
import { subscribe as subscribeLocale, t } from "../../i18n"
import type { AidokuSettingItem } from "../../sources/aidoku"
import { harvestAidokuLogin } from "../../sources/aidokuLogin"
import { loginAidokuWebview, notifyAidokuSource } from "../../sources/registry"

export function AidokuWebLoginScreen({ sourceKey, item }: { sourceKey: string; item: AidokuSettingItem }) {
  const dismiss = Navigation.useDismiss()
  useSubscription(subscribeLocale)
  const controllerRef = useRef<WebViewController | null>(null)
  if (!controllerRef.current) controllerRef.current = new WebViewController({ ephemeral: true })
  const controller = controllerRef.current
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const closedRef = useRef(false)

  function close() {
    closedRef.current = true
    dismiss()
  }

  useEffect(() => {
    closedRef.current = false
    void (async () => {
      try {
        await controller.loadURL(item.url ?? "")
        await controller.waitForLoad()
      } catch (error) {
        if (!closedRef.current) {
          setMessage(
            t("settings.aidokuSettings.webLoginFailed", {
              message: error instanceof Error ? error.message : String(error),
            })
          )
        }
      } finally {
        if (!closedRef.current) setLoading(false)
      }
    })()
    return () => {
      closedRef.current = true
      try {
        controller.dispose()
      } catch {
      }
    }
  }, [])

  async function retryLoad() {
    setMessage(null)
    setLoading(true)
    try {
      await controller.loadURL(item.url ?? "")
      await controller.waitForLoad()
    } catch (error) {
      if (!closedRef.current) {
        setMessage(
          t("settings.aidokuSettings.webLoginFailed", {
            message: error instanceof Error ? error.message : String(error),
          })
        )
      }
    } finally {
      if (!closedRef.current) setLoading(false)
    }
  }

  async function finish() {
    if (saving || loading) return
    setSaving(true)
    try {
      const data = await harvestAidokuLogin(controller, {
        url: item.url ?? "",
        localStorageKeys: item.localStorageKeys,
      })
      if (closedRef.current) return
      loginAidokuWebview(sourceKey, item.key, data)
      if (item.notification) await notifyAidokuSource(sourceKey, item.notification)
      if (closedRef.current) return
      dismiss()
    } catch (error) {
      if (closedRef.current) return
      setSaving(false)
      setMessage(
        t("settings.aidokuSettings.webLoginFailed", {
          message: error instanceof Error ? error.message : String(error),
        })
      )
    }
  }

  return (
    <ZStack frame={{ maxWidth: "infinity", maxHeight: "infinity" }}>
      <VStack
        spacing={0}
        navigationTitle={item.title}
        navigationBarTitleDisplayMode="inline"
        toolbar={{
          topBarLeading: (
            <Button buttonStyle="plain" disabled={saving} action={close}>
              <Text font="body">{t("common.cancel")}</Text>
            </Button>
          ),
          topBarTrailing: (
            <Button buttonStyle="plain" disabled={saving || loading} action={() => void finish()}>
              <Text font="body" fontWeight="semibold">
                {t("settings.aidokuSettings.webLoginFinish")}
              </Text>
            </Button>
          ),
        }}
        frame={{ maxWidth: "infinity", maxHeight: "infinity" }}
      >
        <WebView controller={controller} frame={{ maxWidth: "infinity", maxHeight: "infinity" }} />
      </VStack>

      {loading ? (
        <VStack spacing={8} frame={{ maxWidth: "infinity", maxHeight: "infinity" }}>
          <ProgressView />
          <Text font="footnote" foregroundStyle="secondaryLabel">
            {t("common.loading")}
          </Text>
        </VStack>
      ) : null}

      {message ? (
        <VStack
          spacing={8}
          alignment="leading"
          padding={{ horizontal: 16, bottom: 24 }}
          frame={{ maxWidth: "infinity", maxHeight: "infinity" }}
        >
          <Spacer />
          <NoticeBanner tone="error" text={message} />
          <Chip icon="arrow.clockwise" text={t("common.retry")} onTap={() => void retryLoad()} />
        </VStack>
      ) : null}
    </ZStack>
  )
}
