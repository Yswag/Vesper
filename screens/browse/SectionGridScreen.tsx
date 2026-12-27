import { HStack, ScrollView, VStack, ZStack, useEffect, useRef, useState } from "scripting"

import type { ComicListItem, ComicSection, JumpTarget, SectionPage } from "../../engine/adapt"
import { type CategoryOptionRow, type ExploreEntry, type HomeListing } from "../../app/comic"
import { comicLibrary } from "../../app/services"
import { useSubscription } from "../../app/useSubscription"
import { subscribe as subscribeLocale, t } from "../../i18n"
import { ComicGridLayout, ComicGridSkeleton } from "../../components/ComicGrid"
import { Chip, ChipRow } from "../../design/chip"
import { scrollTopBar } from "../../design/glass"
import { EmptyState, ListFooter, NoticeBanner } from "../../design/status"
import { Caption } from "../../design/text"
import { pageInsets } from "../../design/tokens"
import { initialOptionValues } from "../../sources/category"
import { PageBackground } from "../../app/theme"
import type { PageChunk, PageStart } from "./PagedList"
import { usePagedList } from "./usePagedList"

type Cursor = { page: number } | { next: string }

export type MoreSource =
  | { kind: "entry"; cursor: Cursor }
  | { kind: "target"; target: JumpTarget; page: number }
  | { kind: "none" }

const NO_MORE: MoreSource = { kind: "none" }

function entryMore(page: SectionPage, used: Cursor): MoreSource {
  if (page.next) return { kind: "entry", cursor: { next: page.next } }
  if ("page" in used && typeof page.maxPage === "number" && used.page < page.maxPage) {
    return { kind: "entry", cursor: { page: used.page + 1 } }
  }
  return NO_MORE
}

type GridCursor =
  | { kind: "entry"; entry: ExploreEntry; cursor: Cursor }
  | { kind: "listing"; listing: HomeListing; page: number }
  | { kind: "search"; keyword: string; filters: unknown[]; page: number }
  | { kind: "target"; target: JumpTarget; page: number }

const EMPTY_SECTION: ComicSection = { title: "", comics: [] }

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export interface SectionGridScreenProps {
  sourceKey: string
  entry?: ExploreEntry
  section?: ComicSection
  initialMore?: MoreSource
  listing?: HomeListing
  search?: { keyword: string; filters: unknown[] }
  title?: string
}

export function SectionGridScreen({
  sourceKey,
  entry,
  section: initialSection = EMPTY_SECTION,
  initialMore = NO_MORE,
  listing,
  search,
  title,
}: SectionGridScreenProps) {
  const library = comicLibrary()
  useSubscription(subscribeLocale)
  const categoryTarget = initialMore.kind === "target" ? initialMore.target : undefined
  const [rows, setRows] = useState<CategoryOptionRow[]>([])
  const [selected, setSelected] = useState<string[]>([])
  const [prepare, setPrepare] = useState<"idle" | "loading" | "error">(categoryTarget ? "loading" : "idle")
  const [prepareError, setPrepareError] = useState("")
  const prepareRun = useRef(0)
  const paged = usePagedList<ComicListItem, GridCursor>(() => initialSeed())
  const state = paged.state

  function initialSeed(): PageStart<ComicListItem, GridCursor> | null {
    if (listing || search || categoryTarget) return null
    const cursor: GridCursor | null = entry && initialMore.kind === "entry"
      ? { kind: "entry", entry, cursor: initialMore.cursor }
      : null
    return { cursor, items: initialSection.comics, fetch: fetchGrid }
  }

  async function fetchGrid(cursor: GridCursor): Promise<PageChunk<ComicListItem, GridCursor>> {
    if (cursor.kind === "entry") {
      const result = await library.browse(sourceKey, { kind: "explore", index: cursor.entry.index }, cursor.cursor)
      const more = entryMore(result, cursor.cursor)
      return {
        items: result.sections.flatMap(item => item.comics),
        next: more.kind === "entry" ? { kind: "entry", entry: cursor.entry, cursor: more.cursor } : null,
        declared: true,
      }
    }
    if (cursor.kind === "listing") {
      const result = await library.browse(
        sourceKey,
        { kind: "listing", listing: cursor.listing },
        { page: cursor.page }
      )
      const nextPage = cursor.page + 1
      const hasNext = result.maxPage != null ? nextPage <= result.maxPage : true
      return {
        items: result.sections.flatMap(item => item.comics),
        next: hasNext ? { kind: "listing", listing: cursor.listing, page: nextPage } : null,
        declared: result.maxPage != null,
      }
    }
    if (cursor.kind === "search") {
      const result = await library.browse(
        sourceKey,
        { kind: "search", keyword: cursor.keyword, filters: cursor.filters },
        { page: cursor.page }
      )
      const nextPage = cursor.page + 1
      const hasNext = result.maxPage != null ? nextPage <= result.maxPage : true
      return {
        items: result.sections.flatMap(item => item.comics),
        next: hasNext ? { kind: "search", keyword: cursor.keyword, filters: cursor.filters, page: nextPage } : null,
        declared: result.maxPage != null,
      }
    }
    const result = await library.browse(sourceKey, { kind: "category", target: cursor.target }, { page: cursor.page })
    const nextPage = cursor.page + 1
    const hasNext = result.maxPage != null ? nextPage <= result.maxPage : true
    return {
      items: result.sections.flatMap(item => item.comics),
      next: hasNext ? { kind: "target", target: cursor.target, page: nextPage } : null,
      declared: result.maxPage != null,
    }
  }

  function startCategory(base: JumpTarget, options: string[]): void {
    const target: JumpTarget = { ...base, attributes: { ...base.attributes, options } }
    paged.reset({
      cursor: { kind: "target", target, page: 1 },
      fetch: fetchGrid,
    })
  }

  async function openCategory(base: JumpTarget, keepExisting: boolean): Promise<void> {
    const id = ++prepareRun.current
    setPrepare("loading")
    setPrepareError("")
    try {
      const loaded = await library.categoryOptionRows(sourceKey, base)
      if (prepareRun.current !== id) return
      setRows(loaded)
      if (keepExisting && loaded.length === 0) {
        setPrepare("idle")
        paged.reset({
          cursor: {
            kind: "target",
            target: base,
            page: initialMore.kind === "target" ? initialMore.page : 1,
          },
          items: initialSection.comics,
          fetch: fetchGrid,
        })
        return
      }
      const values = initialOptionValues(loaded)
      setSelected(values)
      setPrepare("idle")
      startCategory(base, values)
    } catch (error) {
      if (prepareRun.current !== id) return
      setPrepare("error")
      setPrepareError(messageOf(error))
    }
  }

  function choose(index: number, value: string): void {
    const next = selected.map((current, at) => (at === index ? value : current))
    setSelected(next)
    if (categoryTarget) startCategory(categoryTarget, next)
  }

  useEffect(() => {
    if (listing) {
      paged.reset({
        cursor: { kind: "listing", listing, page: 1 },
        fetch: fetchGrid,
      })
      return
    }
    if (search) {
      paged.reset({
        cursor: { kind: "search", keyword: search.keyword, filters: search.filters, page: 1 },
        fetch: fetchGrid,
      })
      return
    }
    if (categoryTarget) void openCategory(categoryTarget, initialSection.comics.length > 0)
    return () => {
      prepareRun.current++
    }
  }, [])

  const initialError = prepare === "error" ? prepareError : state.phase === "error" ? state.error : ""
  const loading = prepare === "loading" || (prepare !== "error" && state.phase === "loading")

  function retryInitial(): void {
    if (prepare === "error" && categoryTarget) {
      void openCategory(categoryTarget, initialSection.comics.length > 0)
      return
    }
    paged.retryInitial()
  }

  const filterBar = rows.length > 0 ? (
    <VStack spacing={0} frame={{ maxWidth: "infinity" }}>
      {rows.map((row, index) => (
        <VStack key={`option:${index}`} alignment="leading" spacing={0} frame={{ maxWidth: "infinity" }}>
          {row.label ? (
            <HStack padding={{ horizontal: 16 }}>
              <Caption>{row.label}</Caption>
            </HStack>
          ) : null}

          <ChipRow>
            {row.options.map(option => (
              <Chip
                key={`option:${index}:${option.value}:${option.label}`}
                text={option.label}
                selected={selected[index] === option.value}
                onTap={() => choose(index, option.value)}
              />
            ))}
          </ChipRow>
        </VStack>
      ))}
    </VStack>
  ) : null

  return (
    <ZStack>
      <PageBackground />
      <VStack
        spacing={0}
        navigationTitle={initialSection.title || entry?.title || listing?.name || title || t("browse.all")}
        navigationBarTitleDisplayMode="inline"
        {...scrollTopBar(filterBar)}
      >
        {loading ? (
          <ScrollView scrollDisabled={true} scrollContentBackground="hidden">
            <ComicGridSkeleton />
          </ScrollView>
        ) : initialError ? (
          <ScrollView scrollContentBackground="hidden">
            <VStack spacing={12} padding={{ top: 24, horizontal: pageInsets.horizontal }} frame={{ maxWidth: "infinity" }}>
              <NoticeBanner tone="error" text={initialError} />
              <Chip text={t("common.retry")} icon="arrow.clockwise" onTap={retryInitial} />
            </VStack>
          </ScrollView>
        ) : (
          <ScrollView scrollContentBackground="hidden">
            {state.items.length === 0 ? (
              <EmptyState variant="page" icon="magnifyingglass" title={t("browse.noResults")} />
            ) : (
              <VStack spacing={0}>
                <ComicGridLayout
                  entries={state.items.map(comic => ({ sourceKey, comic }))}
                  onLastAppear={state.more === "idle" ? () => paged.loadMore() : undefined}
                />

                <ListFooter loading={state.more !== "done"} error={state.moreError} onRetry={paged.retryMore} />
              </VStack>
            )}
          </ScrollView>
        )}
      </VStack>
    </ZStack>
  )
}
