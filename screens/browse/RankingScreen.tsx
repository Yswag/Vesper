import { ScrollView, VStack, ZStack, useEffect, useState } from "scripting"

import { type RankingOption } from "../../app/comic"
import { comicLibrary } from "../../app/services"
import { useSubscription } from "../../app/useSubscription"
import { subscribe as subscribeLocale, t } from "../../i18n"
import type { ComicListItem } from "../../engine/adapt"
import { ComicGridLayout, ComicGridSkeleton } from "../../components/ComicGrid"
import { Chip, ChipRow } from "../../design/chip"
import { scrollTopBar } from "../../design/glass"
import { EmptyState, ListFooter, NoticeBanner } from "../../design/status"
import { pageInsets } from "../../design/tokens"
import { PageBackground } from "../../app/theme"
import type { PageChunk } from "./PagedList"
import { usePagedList } from "./usePagedList"

export function RankingScreen({ sourceKey }: { sourceKey: string }) {
  const library = comicLibrary()
  useSubscription(subscribeLocale)
  const [options, setOptions] = useState<RankingOption[]>([])
  const [optionsLoaded, setOptionsLoaded] = useState(false)
  const [active, setActive] = useState(0)
  const paged = usePagedList<ComicListItem, number>()
  const state = paged.state

  async function fetchRanking(cursor: number): Promise<PageChunk<ComicListItem, number>> {
    const option = options[active]
    if (!option) return { items: [], next: null }
    const result = await library.ranking(sourceKey, option.value, cursor)
    const next = result.maxPage != null ? (cursor < result.maxPage ? cursor + 1 : null) : cursor + 1
    return { items: result.comics, next, declared: result.maxPage != null }
  }

  useEffect(() => {
    let next: RankingOption[] = []
    try {
      next = library.rankingOptions(sourceKey)
    } catch {}
    paged.reset({ cursor: null, fetch: null })
    setOptions(next)
    setActive(0)
    setOptionsLoaded(true)
  }, [sourceKey])

  useEffect(() => {
    if (options.length === 0) return
    paged.reset({ cursor: 1, fetch: fetchRanking })
  }, [sourceKey, active, options.length])

  return (
    <ZStack>
      <PageBackground />
      {}
      <VStack spacing={0} frame={{ maxWidth: "infinity", maxHeight: "infinity", alignment: "top" }}>
      {}
      <ScrollView
        scrollContentBackground="hidden"
        {...scrollTopBar(
          options.length > 1 ? (
            <ChipRow>
              {options.map((option, index) => (
                <Chip
                  key={`rank:${option.value}:${index}`}
                  text={option.label}
                  selected={index === active}
                  onTap={() => {
                    if (index === active) return
                    paged.reset({ cursor: null, fetch: null })
                    setActive(index)
                  }}
                />
              ))}
            </ChipRow>
          ) : null
        )}
      >

      {!optionsLoaded || (options.length > 0 && state.phase === "loading") ? <ComicGridSkeleton /> : null}

      {optionsLoaded && options.length === 0 ? (
        <EmptyState variant="page" icon="chart.bar" title={t("browse.noRankingOptions")} />
      ) : null}

      {options.length > 0 && state.phase === "error" ? (
        <VStack spacing={12} padding={{ top: 24, horizontal: pageInsets.horizontal }} frame={{ maxWidth: "infinity" }}>
          <NoticeBanner tone="error" text={state.error} />
          <Chip text={t("browse.reload")} icon="arrow.clockwise" onTap={() => paged.retryInitial()} />
        </VStack>
      ) : null}

      {options.length > 0 && state.phase === "empty" ? (
        <EmptyState variant="page" icon="magnifyingglass" title={t("browse.noResults")} />
      ) : null}

      {options.length > 0 && state.items.length > 0 ? (
        <VStack spacing={0}>
          <ComicGridLayout
            entries={state.items.map(comic => ({ sourceKey, comic }))}
            onLastAppear={state.more === "idle" ? () => paged.loadMore() : undefined}
          />

          <ListFooter loading={state.more !== "done"} error={state.moreError} onRetry={paged.retryMore} />
        </VStack>
      ) : null}
      </ScrollView>
    </VStack>
  </ZStack>
  )
}
