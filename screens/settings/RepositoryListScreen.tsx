import {
  Button,
  Divider,
  HStack,
  Image,
  LazyVStack,
  NavigationLink,
  ProgressView,
  Spacer,
  Text,
  TextField,
  VStack,
  ZStack,
  useEffect,
  useState,
} from "scripting"

import { Card, CardGroup, GroupHeader, PageScroll } from "../../design/layout"
import { matchesQuery, useToolbarSearch } from "../../design/search"
import { Chevron } from "../../design/rows"
import { EmptyState, NoticeBanner, statusTone, type StatusNotice } from "../../design/status"
import { rowPadding, toneText } from "../../design/tokens"
import { useSubscription } from "../../app/useSubscription"
import { subscribe as subscribeLocale, t } from "../../i18n"
import {
  addRepository,
  installRepositoryEntry,
  refreshRepository,
  repositoryEntries,
  subscribeSources,
  type RepositoryEntryStatus,
} from "../../sources/registry"
import {
  getRepository,
  listRepositories,
  removeRepository,
  repositoryNameFor,
  saveRepository,
  subscribeRepositories,
  type StoredRepository,
} from "../../sources/repository"
import { actionLabel, confirmInstall, EntryRow, RepositoryDetailScreen } from "./RepositoryDetailScreen"

export function RepositoryListScreen({ initialQuery = "" }: { initialQuery?: string } = {}) {
  useSubscription(subscribeLocale, subscribeSources)
  const search = useToolbarSearch(t("settings.repos.searchPrompt"), initialQuery)
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [repositories, setRepositories] = useState<StoredRepository[]>([])
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<StatusNotice | null>(null)
  const [refreshProgress, setRefreshProgress] = useState<{ current: number; total: number } | null>(null)

  useEffect(() => {
    const refresh = () => setRepositories(listRepositories())
    refresh()
    return subscribeRepositories(refresh)
  }, [])

  async function handleRefreshAll() {
    const list = listRepositories()
    if (list.length === 0) return

    let finished = 0
    setRefreshProgress({ current: 0, total: list.length })
    try {
      const tasks = list.map(async repo => {
        try {
          await Promise.race([
            refreshRepository(repo.url),
            new Promise<never>((_, reject) =>
              setTimeout(() => reject(new Error(t("settings.repos.timeout"))), 8000)
            ),
          ])
        } finally {
          finished++
          setRefreshProgress({ current: finished, total: list.length })
        }
      })

      const results = await Promise.allSettled(tasks)
      const failed = results.filter(r => r.status === "rejected").length
      const success = results.filter(r => r.status === "fulfilled").length
      if (failed > 0) {
        setStatus({
          kind: "error",
          text: t("settings.repos.refreshPartial", { done: success, failed }),
        })
      } else {
        setStatus({ kind: "ready", text: t("settings.repos.refreshAll", { n: success }) })
      }
    } finally {
      setRefreshProgress(null)
    }
  }

  async function run(label: string, task: () => Promise<StoredRepository>) {
    setBusy(true)
    setStatus({ kind: "loading", text: t("common.inProgress", { label }) })
    try {
      const repository = await task()
      setStatus({
        kind: "ready",
        text: t("settings.repos.addDone", {
          label,
          name: repository.name,
          count: repository.entries.length,
        }),
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      setStatus({ kind: "error", text: t("common.failed", { message }) })
    } finally {
      setBusy(false)
    }
  }

  async function install(repository: StoredRepository, item: RepositoryEntryStatus) {
    if (busyKey !== null || !(await confirmInstall(repository, item))) return
    setBusyKey(`${repository.url}\n${item.entry.key}`)
    setStatus({ kind: "loading", text: t("settings.repo.installing", { name: item.entry.name }) })
    try {
      const result = await installRepositoryEntry(repository.url, item.entry.key)
      setStatus({
        kind: "ready",
        text: result.updated
          ? t("settings.repo.updated", { name: result.name, version: result.version })
          : t("settings.repo.installed", { name: result.name, version: result.version }),
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      setStatus({ kind: "error", text: t("common.failed", { message }) })
      await Dialog.alert({ title: item.entry.name, message })
    } finally {
      setBusyKey(null)
    }
  }

  async function handleRename(repository: StoredRepository) {
    const nextName = await Dialog.prompt({
      title: t("settings.repos.renameTitle"),
      defaultValue: repository.name,
      placeholder: t("settings.repos.renamePlaceholder"),
      confirmLabel: t("common.save"),
      cancelLabel: t("common.cancel"),
    })
    renameRepository(repository, nextName)
  }

  async function handleDelete(repository: StoredRepository) {
    const ok = await Dialog.confirm({
      title: t("settings.repos.removeTitle"),
      message: t("settings.repos.removeMessage", { name: repository.name }),
      confirmLabel: t("common.remove"),
      cancelLabel: t("common.cancel"),
    })
    if (!ok) return
    removeRepository(repository.url)
  }

  async function handleAddRepository() {
    const targetUrl = await Dialog.prompt({
      title: t("settings.repos.addTitle"),
      placeholder: t("settings.repos.addPlaceholder"),
      confirmLabel: t("common.add"),
      cancelLabel: t("common.cancel"),
    })
    if (!targetUrl || !targetUrl.trim()) return
    void run(t("common.add"), () => addRepository(targetUrl.trim()))
  }

  const TrailingButton = () => (
    <Button
      title=""
      systemImage="plus"
      buttonStyle="plain"
      font="headline"
      action={() => void handleAddRepository()}
    />
  )

  if (search.query) {
    const groups = repositories
      .map(repository => ({
        repository,
        items: repositoryEntries(repository.url).filter(item => matchesQuery(search.query, item.entry.name, item.entry.key)),
      }))
      .filter(group => group.items.length > 0)

    return (
      <PageScroll title={t("settings.shared.repository")} trailing={TrailingButton} search={search}>
        {status ? <NoticeBanner tone={statusTone(status.kind)} text={status.text} /> : null}
        {groups.length === 0 ? (
          <EmptyState variant="page" icon="magnifyingglass" title={t("common.noMatch", { query: search.query })} />
        ) : (
          groups.map(({ repository, items }) => (
            <CardGroup key={repository.url} title={`${repository.name} (${items.length})`}>
              {items.map((item, index) => {
                const id = `${repository.url}\n${item.entry.key}`
                return (
                  <VStack key={`${item.entry.key}:${index}`} spacing={0}>
                    {index > 0 ? <Divider padding={{ leading: 16 }} /> : null}
                    <EntryRow
                      status={item}
                      busy={busyKey !== null}
                      label={busyKey === id ? t("settings.repo.processing") : actionLabel(item)}
                      onInstall={() => void install(repository, item)}
                    />
                  </VStack>
                )
              })}
            </CardGroup>
          ))
        )}
      </PageScroll>
    )
  }

  return (
    <PageScroll title={t("settings.shared.repository")} trailing={TrailingButton} onRefresh={handleRefreshAll} search={search}>
      <VStack spacing={8} alignment="leading">
        <HStack alignment="center" frame={{ maxWidth: "infinity" }}>
          <GroupHeader title={t("settings.repos.joined", { n: repositories.length })} />
          <Spacer />
          {refreshProgress ? (
            <Text font="caption2" foregroundStyle="secondaryLabel">
              {t("settings.repos.refreshing", { done: refreshProgress.current, total: refreshProgress.total })}
            </Text>
          ) : null}
        </HStack>

        {repositories.length === 0 ? (
          <EmptyState
            variant="page"
            icon="shippingbox"
            title={t("settings.repos.empty")}
            detail={t("settings.repos.emptyDetail")}
          />
        ) : (
          <Card swipeActionsContainer={true}>
            <LazyVStack spacing={0} frame={{ maxWidth: "infinity" }}>
            {repositories.map((repository, index) => {
              const hasError = !!repository.error

              return (
                <VStack
                  key={repository.url}
                  spacing={0}
                  trailingSwipeActions={{
                    allowsFullSwipe: false,
                    actions: [
                      <Button
                        key="delete"
                        title={t("common.delete")}
                        systemImage="trash"
                        role="destructive"
                        action={() => void handleDelete(repository)}
                      />,
                      <Button
                        key="rename"
                        title={t("settings.repos.rename")}
                        systemImage="pencil"
                        tint="orange"
                        action={() => void handleRename(repository)}
                      />,
                    ],
                  }}
                >
                  {index > 0 ? <Divider padding={{ leading: 52 }} /> : null}
                  <NavigationLink
                    destination={<RepositoryDetailScreen repositoryUrl={repository.url} />}
                  >
                    <HStack
                      spacing={14}
                      padding={rowPadding}
                      alignment="center"
                      frame={{ maxWidth: "infinity" }}
                    >
                      {}
                      <Image
                        systemName={hasError ? "exclamationmark.triangle" : "shippingbox"}
                        font="title3"
                        foregroundStyle={hasError ? toneText.danger : "secondaryLabel"}
                      />

                      <VStack alignment="leading" spacing={2} frame={{ maxWidth: "infinity", alignment: "leading" }}>
                        <Text font="body" fontWeight="medium" foregroundStyle="label" lineLimit={1} truncationMode="middle">
                          {repositoryLabel(repository).title}
                        </Text>
                        <Text
                          font="caption"
                          foregroundStyle={hasError ? toneText.danger : "secondaryLabel"}
                          lineLimit={1}
                          truncationMode="middle"
                        >
                          {hasError
                            ? t("settings.shared.readFailed")
                            : `${repositoryLabel(repository).owner} · ${t("settings.shared.countSources", { n: repository.entries.length })}`}
                        </Text>
                      </VStack>


                      <Chevron />
                    </HStack>
                  </NavigationLink>
                </VStack>
              )
            })}
          </LazyVStack>
          </Card>
        )}
      </VStack>

      {status ? <NoticeBanner tone={statusTone(status.kind)} text={status.text} /> : null}
    </PageScroll>
  )
}

export function renameRepository(repository: StoredRepository, input: string | null | undefined): boolean {
  if (typeof input !== "string") return false
  const trimmed = input.trim()
  if (!trimmed) return false
  const current = getRepository(repository.url)
  if (!current) return false
  saveRepository({ ...current, name: trimmed })
  return true
}

function repositoryLabel(repository: StoredRepository): { title: string; owner: string } {
  const derived = repositoryNameFor(repository.url)
  const slash = repository.name.indexOf("/")
  if (repository.name === derived && slash > 0 && slash < repository.name.length - 1) {
    return { title: repository.name.slice(slash + 1), owner: repository.name.slice(0, slash) }
  }
  return { title: repository.name, owner: derived }
}
