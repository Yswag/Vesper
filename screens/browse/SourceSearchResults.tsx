import {
  HStack,
  Navigation,
  ScrollView,
  VStack,
  ZStack,
  useEffect,
  useState,
  type AbortSignal,
} from "scripting"

import type { ComicListItem } from "../../engine/adapt"
import { comicLibrary } from "../../app/services"
import { loadSearchSelections, saveSearchSelection } from "../../app/searchOptions"
import { applyFilterDraft, filterEntries, filterPayload, loadSearchFilters, type SearchFilterSet } from "../../app/searchFilters"
import { PageBackground, ThemedNavigationStack } from "../../app/theme"
import { useSubscription } from "../../app/useSubscription"
import { subscribe as subscribeLocale, t } from "../../i18n"
import { decodeSearchOptions, defaultSearchValues, encodeSearchOptions, type SearchOptionRow, type SearchOptionValue } from "../../sources/searchOptions"
import { findSource } from "../../sources/registry"
import { ComicGridLayout, ComicGridSkeleton } from "../../components/ComicGrid"
import { SourceFilterBar, SourceFilterSheet } from "../../components/SourceFilterSheet"
import { Chip } from "../../design/chip"
import type { FilterControl } from "../../design/filterEntries"
import { scrollTopBar } from "../../design/glass"
import { EmptyState, ListFooter, NoticeBanner } from "../../design/status"
import { pageInsets } from "../../design/tokens"
import { SearchFilterSheet } from "../search/SearchFilterSheet"
import type { PageChunk } from "./PagedList"
import { usePagedList } from "./usePagedList"

function customOptionCount(rows: SearchOptionRow[], values: SearchOptionValue[]): number {
  return rows.filter(
    (row, index) =>
      JSON.stringify(encodeSearchOptions([row], [values[index]])) !==
      JSON.stringify(encodeSearchOptions([row], [row.initial]))
  ).length
}

export function SourceSearchResults({ sourceKey, term }: { sourceKey: string; term: string }) {
  const library = comicLibrary()
  useSubscription(subscribeLocale)
  const [loadedFilters, setLoadedFilters] = useState<SearchFilterSet | null>(null)
  const [filtersFor, setFiltersFor] = useState("")
  const [selections, setSelections] = useState<Record<string, Array<string | null>>>(loadSearchSelections())
  const paged = usePagedList<ComicListItem, number>()
  const state = paged.state

  const optionRows = library.source(sourceKey)?.searchOptions ?? []
  const optionValues = decodeSearchOptions(optionRows, selections[sourceKey])
  const optionRequest = encodeSearchOptions(optionRows, optionValues)
  const optionKey = JSON.stringify(optionRequest)
  const optionCount = customOptionCount(optionRows, optionValues)

  async function openOptions() {
    await Navigation.present({
      element: (
        <ThemedNavigationStack>
          <SearchFilterSheet
            rows={optionRows}
            values={optionValues}
            defaults={defaultSearchValues(optionRows)}
            onApply={next => {
              const options = encodeSearchOptions(optionRows, next)
              saveSearchSelection(sourceKey, options)
              setSelections(previous => ({ ...previous, [sourceKey]: options }))
            }}
          />
        </ThemedNavigationStack>
      ),
      modalPresentationStyle: "pageSheet",
    })
  }

  useEffect(() => {
    let alive = true
    setLoadedFilters(null)
    setFiltersFor("")
    paged.reset({ cursor: null, fetch: null })
    const source = findSource(sourceKey)
    if (!source) {
      setFiltersFor(sourceKey)
      return
    }
    void (async () => {
      let next: SearchFilterSet | null = null
      try {
        next = await loadSearchFilters(source)
      } catch {
        next = null
      }
      if (!alive) return
      setLoadedFilters(next)
      setFiltersFor(sourceKey)
    })()
    return () => {
      alive = false
    }
  }, [sourceKey])

  const ready = filtersFor === sourceKey
  const filters = ready ? loadedFilters : null
  const entries = filters ? filterEntries(filters) : []
  const payload = filters ? filterPayload(filters) : []
  const filterKey = JSON.stringify(payload)

  async function fetchPage(page: number, signal: AbortSignal): Promise<PageChunk<ComicListItem, number>> {
    const result = await library.searchSource(sourceKey, term, optionRequest, { signal, filters: payload, page })
    if (result.error) throw new Error(result.error)
    const next = result.maxPage != null ? (page < result.maxPage ? page + 1 : null) : page + 1
    return { items: result.comics, next, declared: result.maxPage != null }
  }

  useEffect(() => {
    if (!ready) return
    paged.reset({ cursor: 1, fetch: fetchPage })
  }, [sourceKey, term, optionKey, filterKey, ready])

  async function openFilters() {
    if (!filters) return
    const current = filters
    await Navigation.present({
      element: (
        <ThemedNavigationStack>
          <SourceFilterSheet
            entries={filterEntries(current)}
            onApply={draft => setLoadedFilters(applyFilterDraft(current, draft))}
          />
        </ThemedNavigationStack>
      ),
      modalPresentationStyle: "pageSheet",
    })
  }

  function applyValue(id: string, control: FilterControl) {
    if (!filters) return
    setLoadedFilters(applyFilterDraft(filters, { [id]: control }))
  }

  function filterBar() {
    if (optionRows.length > 0 && !filters) {
      return (
        <HStack
          spacing={6}
          padding={{ horizontal: pageInsets.horizontal, vertical: 6 }}
          frame={{ maxWidth: "infinity", alignment: "leading" }}
        >
          <Chip
            icon="line.3.horizontal.decrease"
            detail={optionCount > 0 ? String(optionCount) : undefined}
            selected={optionCount > 0}
            onTap={() => void openOptions()}
            accessibilityLabel={t("search.filterTitle")}
          />
        </HStack>
      )
    }
    if (!filters) return <VStack spacing={0} />
    return <SourceFilterBar entries={entries} onOpenAll={() => void openFilters()} onChange={applyValue} />
  }

  function body() {
    if (!ready || state.phase === "loading") {
      return (
        <ScrollView scrollDisabled={true}>
          <ComicGridSkeleton />
        </ScrollView>
      )
    }
    if (state.phase === "error") {
      return (
        <VStack spacing={12} padding={{ top: 40, horizontal: pageInsets.horizontal }} frame={{ maxWidth: "infinity" }}>
          <NoticeBanner tone="error" text={state.error} />
          <Chip text={t("browse.refresh")} icon="arrow.clockwise" onTap={() => paged.retryInitial()} />
        </VStack>
      )
    }
    if (state.phase === "empty") {
      return <EmptyState variant="page" icon="magnifyingglass" title={t("browse.noResults")} />
    }
    return (
      <ScrollView scrollDismissesKeyboard="interactively">
        <VStack
          spacing={0}
          frame={{ maxWidth: "infinity", maxHeight: "infinity" }}
          onTapGesture={() => {
            if (Keyboard.visible) Keyboard.hide()
          }}
        >
          <ComicGridLayout
            entries={state.items.map(comic => ({ sourceKey, comic }))}
            onLastAppear={state.more === "idle" ? () => paged.loadMore() : undefined}
          />
          <ListFooter loading={state.more !== "done"} error={state.moreError} onRetry={paged.retryMore} />
        </VStack>
      </ScrollView>
    )
  }

  return (
    <ZStack>
      <PageBackground />
      <VStack
        spacing={0}
        frame={{ maxWidth: "infinity", maxHeight: "infinity", alignment: "top" }}
        {...scrollTopBar(filterBar())}
      >
        {body()}
      </VStack>
    </ZStack>
  )
}
