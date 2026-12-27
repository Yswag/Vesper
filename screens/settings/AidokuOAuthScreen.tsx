import { Button, Navigation, ProgressView, Spacer, Text, VStack, WebView, ZStack, useEffect, useRef, useState } from "scripting"

import { useSubscription } from "../../app/useSubscription"
import { NoticeBanner } from "../../design/status"
import { Chip } from "../../design/chip"
import { subscribe as subscribeLocale, t } from "../../i18n"
import type { AidokuSettingItem } from "../../sources/aidoku"
import { callbackFailure, codeOf, exchangeToken, paramsOf, randomVerifier, withPkce } from "../../sources/aidokuOAuth"
import { findSource, loginAidokuOAuth, notifyAidokuSource, updateAidokuSetting } from "../../sources/registry"

export function AidokuOAuthScreen({ sourceKey, item }: { sourceKey: string; item: AidokuSettingItem }) {
  const dismiss = Navigation.useDismiss()
  useSubscription(subscribeLocale)
  const controllerRef = useRef<WebViewController | null>(null)
  if (!controllerRef.current) controllerRef.current = new WebViewController({ ephemeral: true })
  const controller = controllerRef.current
  const [loading, setLoading] = useState(true)
  const [message, setMessage] = useState<string | null>(null)
  const closedRef = useRef(false)
  const finished = useRef(false)
  const authUrlRef = useRef("")
  const verifierRef = useRef("")

  function close() {
    closedRef.current = true
    dismiss()
  }

  function authUrlOf(): string {
    const source = findSource(sourceKey)
    const raw = item.urlKey ? source?.stored.settings?.[item.urlKey] : item.url
    const authUrl = typeof raw === "string" ? raw.trim() : ""
    if (!authUrl) throw new Error(t("settings.aidokuSettings.oauthMissingUrl"))
    return authUrl
  }

  function prepareUrl(): string {
    const authUrl = authUrlOf()
    if (!item.pkce) return authUrl
    if (!verifierRef.current) {
      verifierRef.current = randomVerifier()
      updateAidokuSetting(sourceKey, `${item.key}.codeVerifier`, verifierRef.current)
    }
    return withPkce(authUrl, verifierRef.current)
  }

  async function complete(callbackUrl: string) {
    try {
      const requiresCode = item.pkce && Boolean(item.tokenUrl)
      const failure = callbackFailure(callbackUrl, requiresCode)
      if (failure) throw new Error(failure)
      const value = requiresCode
        ? await exchangeToken({
            tokenUrl: item.tokenUrl ?? "",
            code: codeOf(callbackUrl),
            verifier: verifierRef.current,
            ...paramsOf(authUrlRef.current),
          })
        : callbackUrl
      if (closedRef.current) return
      if (!value.trim()) throw new Error("empty token response")
      loginAidokuOAuth(sourceKey, item.key, value)
      if (item.notification) await notifyAidokuSource(sourceKey, item.notification)
      if (closedRef.current) return
      dismiss()
    } catch (error) {
      if (closedRef.current) return
      finished.current = false
      setMessage(
        t("settings.aidokuSettings.oauthFailed", {
          message: error instanceof Error ? error.message : String(error),
        })
      )
    }
  }

  async function loadAuth(): Promise<void> {
    setMessage(null)
    setLoading(true)
    finished.current = false
    try {
      const url = prepareUrl()
      authUrlRef.current = url
      const scheme = `${item.callbackScheme || "aidoku"}://`
      controller.shouldAllowRequest = async request => {
        if (!request.url.toLowerCase().startsWith(scheme.toLowerCase())) return true
        if (!finished.current) {
          finished.current = true
          void complete(request.url)
        }
        return false
      }
      await controller.loadURL(url)
      await controller.waitForLoad()
    } catch (error) {
      if (!closedRef.current) {
        setMessage(
          t("settings.aidokuSettings.oauthFailed", {
            message: error instanceof Error ? error.message : String(error),
          })
        )
      }
    } finally {
      if (!closedRef.current) setLoading(false)
    }
  }

  useEffect(() => {
    closedRef.current = false
    void loadAuth()
    return () => {
      closedRef.current = true
      try {
        controller.dispose()
      } catch {
      }
    }
  }, [])

  return (
    <ZStack frame={{ maxWidth: "infinity", maxHeight: "infinity" }}>
      <VStack
        spacing={0}
        navigationTitle={item.title}
        navigationBarTitleDisplayMode="inline"
        toolbar={{
          topBarLeading: (
            <Button buttonStyle="plain" action={close}>
              <Text font="body">{t("common.cancel")}</Text>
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
          <Chip icon="arrow.clockwise" text={t("common.retry")} onTap={() => void loadAuth()} />
        </VStack>
      ) : null}
    </ZStack>
  )
}
