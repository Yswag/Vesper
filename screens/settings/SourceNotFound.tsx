import { useSubscription } from "../../app/useSubscription"
import { EmptyState } from "../../design/status"
import { subscribe as subscribeLocale, t } from "../../i18n"

export function SourceNotFound() {
  useSubscription(subscribeLocale)
  return (
    <EmptyState
      variant="page"
      icon="questionmark.circle"
      title={t("settings.sourceDetail.notFound")}
      detail={t("settings.sourceDetail.notFoundDetail")}
    />
  )
}
