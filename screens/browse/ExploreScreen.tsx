import {
  GeometryReader,
  HStack,
  LazyHStack,
  LazyVStack,
  NamespaceReader,
  NavigationLink,
  ScrollView,
  Spacer,
  Text,
  VStack,
  ZStack,
  useEffect,
  useRef,
  useState,
} from "scripting"

import type { ComicListItem, ComicSection, JumpTarget, SectionPage } from "../../engine/adapt"
import { type ExploreEntry, type SourceHome } from "../../app/comic"
import { comicLibrary } from "../../app/services"
import { useSubscription } from "../../app/useSubscription"
import { subscribe as subscribeLocale, t } from "../../i18n"
import { ComicDetailScreen } from "../shared/ComicDetailScreen"
import { exploreCardSize } from "../shared/comicMetrics"
import { ComicGridLayout, ComicGridSkeleton } from "../../components/ComicGrid"
import { WidthReporter } from "../../components/WidthReporter"
import { SkeletonBlock, SkeletonText } from "../../design/skeleton"
import { CoverImage } from "../../components/CoverImage"
import { HomeSections, HomeSkeleton, visibleHomeComponents } from "./HomeSections"
import { SectionGridScreen } from "./SectionGridScreen"
import type { PageChunk } from "./PagedList"
import { usePagedList } from "./usePagedList"
import { PageBackground } from "../../app/theme"
import { CoverBadge } from "../../design/CoverBadge"
import { Chevron } from "../../design/rows"
import { EmptyState, ListFooter, NoticeBanner } from "../../design/status"
import { Chip, ChipRow } from "../../design/chip"
import { scrollTopBar } from "../../design/glass"
import { pageInsets } from "../../design/tokens"

type Cursor = { page: number } | { next: string }

type MoreSource =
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

type ExploreCursor =
  | { kind: "first"; entry: ExploreEntry }
  | { kind: "entry"; entry: ExploreEntry; cursor: Cursor }
  | { kind: "target"; target: JumpTarget; page: number }

interface ExploreItem {
  id: string
  comic: ComicListItem
  sectionIndex: number
  sectionTitle: string
  sectionMore?: JumpTarget
  initialMore: MoreSource
}

interface ExploreGroup {
  section: ComicSection
  initialMore: MoreSource
}

function groupSections(items: ExploreItem[]): ExploreGroup[] {
  const groups: ExploreGroup[] = []
  const byIndex = new Map<number, ExploreGroup>()
  for (const item of items) {
    let group = byIndex.get(item.sectionIndex)
    if (!group) {
      group = {
        section: { title: item.sectionTitle, comics: [], more: item.sectionMore },
        initialMore: item.initialMore,
      }
      byIndex.set(item.sectionIndex, group)
      groups.push(group)
    }
    group.section.comics.push(item.comic)
  }
  return groups
}

function singleItem(comic: ComicListItem): ExploreItem {
  return {
    id: `0:${comic.id}`,
    comic,
    sectionIndex: 0,
    sectionTitle: "",
    initialMore: NO_MORE,
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function ExploreScreen({ sourceKey }: { sourceKey: string }) {
  const library = comicLibrary()
  useSubscription(subscribeLocale)
  const [entries, setEntries] = useState<ExploreEntry[]>([])
  const [entriesLoading, setEntriesLoading] = useState(true)
  const [entriesError, setEntriesError] = useState("")
  const [homeAvailable, setHomeAvailable] = useState(false)
  const [selection, setSelection] = useState(0)
  const [home, setHome] = useState<SourceHome | null>(null)
  const [homeLoading, setHomeLoading] = useState(false)
  const [homeError, setHomeError] = useState("")
  const paged = usePagedList<ExploreItem, ExploreCursor>()
  const state = paged.state
  const entryRun = useRef(0)
  const homeRun = useRef(0)
  const listingSource = useRef("")

  const showHome = homeAvailable && selection === 0
  const listingIndex = homeAvailable ? selection - 1 : selection

  async function loadEntries() {
    const id = ++entryRun.current
    const current = () => entryRun.current === id
    setEntriesLoading(true)
    setEntriesError("")
    try {
      const list = await library.explore(sourceKey)
      const available = library.hasHome(sourceKey)
      if (!current()) return
      listingSource.current = sourceKey
      setHomeAvailable(available)
      setSelection(0)
      setEntries(list)
    } catch (error) {
      if (!current()) return
      const available = library.hasHome(sourceKey)
      setHomeAvailable(available)
      setSelection(0)
      setEntries([])
      setEntriesError(available ? "" : messageOf(error))
    } finally {
      if (current()) setEntriesLoading(false)
    }
  }

  async function loadHome(reload = false) {
    const id = ++homeRun.current
    const current = () => homeRun.current === id
    setHomeLoading(true)
    setHomeError("")
    try {
      const layout = await library.home(sourceKey, { reload })
      if (current()) setHome(layout)
    } catch (error) {
      if (!current()) return
      setHomeError(messageOf(error))
    } finally {
      if (current()) setHomeLoading(false)
    }
  }

  async function fetchExplore(cursor: ExploreCursor): Promise<PageChunk<ExploreItem, ExploreCursor>> {
    if (cursor.kind === "first") {
      const page = await library.browse(sourceKey, { kind: "explore", index: cursor.entry.index }, { page: 1 })
      const entryPaging = entryMore(page, { page: 1 })
      const sections = page.sections.filter(item => item.comics.length > 0)
      const items: ExploreItem[] = []
      sections.forEach((section, sectionIndex) => {
        const initialMore: MoreSource = entryPaging.kind !== "none"
          ? entryPaging
          : section.more
            ? { kind: "target", target: section.more, page: 1 }
            : NO_MORE
        for (const comic of section.comics) {
          items.push({
            id: `${sectionIndex}:${comic.id}`,
            comic,
            sectionIndex,
            sectionTitle: section.title,
            sectionMore: section.more,
            initialMore,
          })
        }
      })
      let next: ExploreCursor | null = null
      if (sections.length === 1) {
        const only = sections[0]
        if (entryPaging.kind === "entry") {
          next = { kind: "entry", entry: cursor.entry, cursor: entryPaging.cursor }
        } else if (only.more) {
          next = { kind: "target", target: only.more, page: 1 }
        }
      }
      return { items, next, declared: true }
    }
    if (cursor.kind === "entry") {
      const page = await library.browse(sourceKey, { kind: "explore", index: cursor.entry.index }, cursor.cursor)
      const items = page.sections.flatMap(section => section.comics).map(singleItem)
      const more = entryMore(page, cursor.cursor)
      const next: ExploreCursor | null = more.kind === "entry"
        ? { kind: "entry", entry: cursor.entry, cursor: more.cursor }
        : null
      return { items, next, declared: true }
    }
    const result = await library.browse(sourceKey, { kind: "category", target: cursor.target }, { page: cursor.page })
    const items = result.sections.flatMap(section => section.comics).map(singleItem)
    const nextPage = cursor.page + 1
    const hasNext = result.maxPage != null ? nextPage <= result.maxPage : true
    return {
      items,
      next: hasNext ? { kind: "target", target: cursor.target, page: nextPage } : null,
      declared: result.maxPage != null,
    }
  }

  useEffect(() => {
    paged.reset({ cursor: null, fetch: null })
    setEntries([])
    setEntriesError("")
    setHomeAvailable(false)
    setHome(null)
    setHomeError("")
    setSelection(0)
    void loadEntries()
    return () => {
      entryRun.current++
    }
  }, [sourceKey])

  useEffect(() => {
    if (showHome) {
      paged.reset({ cursor: null, fetch: null })
      if (home === null && !homeLoading) void loadHome()
      return
    }
    if (entriesLoading || listingSource.current !== sourceKey || entries.length === 0) return
    const entry = entries[listingIndex]
    if (!entry) return
    paged.reset({ cursor: { kind: "first", entry }, fetch: fetchExplore })
  }, [sourceKey, selection, entries.length, homeAvailable, entriesLoading])

  const groups = groupSections(state.items)
  const isMultiSection = groups.length > 1
  const singleGroup = groups[0]
  const singleSection = singleGroup?.section
  const homeComponents = home ? visibleHomeComponents(home.components) : []

  const navTitle = library.source(sourceKey)?.name ?? t("browse.explore")

  const chipItems = [
    ...(homeAvailable ? [{ key: "home", title: t("browse.home"), index: 0 }] : []),
    ...entries.map(entry => ({
      key: `listing:${entry.index}`,
      title: entry.title,
      index: homeAvailable ? entry.index + 1 : entry.index,
    })),
  ]

  const chipRow =
    homeAvailable || chipItems.length > 1 ? (
      <ChipRow>
        {chipItems.map(item => (
          <Chip
            key={`chip:${item.key}`}
            text={item.title}
            selected={item.index === selection}
            onTap={() => {
              if (item.index === selection) return
              paged.reset({ cursor: null, fetch: null })
              setSelection(item.index)
            }}
          />
        ))}
      </ChipRow>
    ) : null

  function homeContent() {
    if (homeLoading && home === null) return <HomeSkeleton />
    if (homeError) return <RetryBlock text={homeError} onRetry={() => void loadHome(true)} />
    if (home === null) return null
    if (homeComponents.length === 0) {
      return <EmptyState variant="page" icon="house" title={t("browse.homeEmpty")} />
    }
    return <HomeSections sourceKey={sourceKey} components={home.components} />
  }

  return (
    <ZStack>
      <PageBackground />
      <VStack
        spacing={0}
        navigationTitle={navTitle}
        navigationBarTitleDisplayMode="inline"
        frame={{ maxHeight: "infinity", alignment: "top" }}
      >
      {}
      <ScrollView
        key={`tab:${selection}`}
        scrollContentBackground="hidden"
        scrollDismissesKeyboard="interactively"
        {...scrollTopBar(chipRow)}
      >

        {}
        {showHome ? homeContent() : null}

        {}
        {!showHome && entries.length === 0 ? (
          entriesLoading ? (
            <ComicGridSkeleton />
          ) : entriesError ? (
            <RetryBlock text={entriesError} onRetry={() => void loadEntries()} />
          ) : homeAvailable ? null : (
            <EmptyState variant="page" icon="magnifyingglass" title={t("browse.searchOnly")} />
          )
        ) : null}

        {}
        {!showHome && entries.length > 0 && state.phase === "error" ? (
          <RetryBlock text={state.error} onRetry={() => paged.retryInitial()} />
        ) : null}

        {!showHome && entries.length > 0 && state.phase === "empty" ? (
          <EmptyState variant="page" icon="magnifyingglass" title={t("browse.noResults")} />
        ) : null}

        {}
        {!showHome && entries.length > 0 && state.phase === "loading" ? (
          MULTI_PART_TYPES.has(entries[listingIndex]?.type ?? "") ? <MagazineSkeleton /> : <ComicGridSkeleton />
        ) : null}

        {!showHome && isMultiSection ? (
          <LazyVStack spacing={14} padding={{ top: 10, bottom: 44 }}>
            {groups.map((group, idx) => (
              <MagazineSectionRow
                key={`mag:${idx}:${group.section.title}`}
                sourceKey={sourceKey}
                entry={entries[listingIndex] ?? { index: 0, title: "", type: "", supportsNext: false }}
                section={group.section}
                initialMore={group.initialMore}
              />
            ))}
          </LazyVStack>
        ) : !showHome && singleSection ? (
          <VStack spacing={0}>
            {singleSection.title ? (
              <HStack padding={{ horizontal: pageInsets.horizontal, top: 12, bottom: 4 }}>
                <Text font="headline" fontWeight="bold">
                  {singleSection.title}
                </Text>
                <Spacer />
              </HStack>
            ) : null}
            <ComicGridLayout
              entries={singleSection.comics.map(comic => ({ sourceKey, comic }))}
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

const MULTI_PART_TYPES = new Set(["multiPartPage", "singlePageWithMultiPart"])

function MagazineSkeleton() {
  const [width, setWidth] = useState(0)
  const card = exploreCardSize(width)
  return (
    <VStack
      spacing={14}
      padding={{ top: 10, bottom: 44 }}
      frame={{ maxWidth: "infinity", alignment: "leading" }}
      accessibilityLabel={t("common.loading")}
      background={
        <GeometryReader>
          {geometry => <WidthReporter width={geometry.size.width} onWidth={value => setWidth(Math.round(value))} />}
        </GeometryReader>
      }
    >
      {width > 0
        ? [0, 1, 2].map(row => (
          <VStack key={row} spacing={4} alignment="leading" frame={{ maxWidth: "infinity", alignment: "leading" }}>
            <HStack padding={{ horizontal: pageInsets.horizontal }} alignment="center">
              <SkeletonText font="title3" fontWeight="bold" length={2} />
              <Spacer />
            </HStack>
            <ScrollView axes="horizontal" scrollDisabled={true} scrollIndicator="hidden">
              <HStack spacing={12} padding={{ horizontal: pageInsets.horizontal, vertical: 12 }}>
                {[0, 1, 2, 3].map(index => (
                  <VStack key={index} alignment="leading" spacing={6} frame={{ width: card.width }}>
                    <SkeletonBlock width={card.width} height={card.height} />
                    <VStack alignment="leading" spacing={1.5}>
                      <SkeletonText font="footnote" fontWeight="medium" length={2} />
                      <SkeletonText font="caption2" length={1} />
                    </VStack>
                  </VStack>
                ))}
              </HStack>
            </ScrollView>
          </VStack>
        ))
        : null}
    </VStack>
  )
}

function MagazineSectionRow({
  sourceKey,
  entry,
  section,
  initialMore,
}: {
  sourceKey: string
  entry: ExploreEntry
  section: ComicSection
  initialMore: MoreSource
}) {
  const [carouselWidth, setCarouselWidth] = useState(0)
  const card = exploreCardSize(carouselWidth)

  return (
    <NamespaceReader>
      {exploreNs => (
        <VStack spacing={4}>
          {}
          <NavigationLink
            destination={
              <SectionGridScreen
                sourceKey={sourceKey}
                entry={entry}
                section={section}
                initialMore={initialMore}
              />
            }
          >
            <HStack padding={{ horizontal: pageInsets.horizontal }} alignment="center">
              <Text font="title3" fontWeight="bold" foregroundStyle="label">
                {section.title || t("browse.hotPicks")}
              </Text>
              <Spacer />
              <Chevron />
            </HStack>
          </NavigationLink>

          {}
          <ScrollView
            axes="horizontal"
            scrollIndicator="hidden"
            background={
              <GeometryReader>
                {geometry => (
                  <WidthReporter
                    width={geometry.size.width}
                    onWidth={width => setCarouselWidth(Math.round(width))}
                  />
                )}
              </GeometryReader>
            }
          >
            <LazyHStack spacing={12} padding={{ horizontal: pageInsets.horizontal, vertical: 12 }}>
              {section.comics.map(comic => {
                const sourceID = `explore:${sourceKey}:${comic.id}`
                return (
                  <NavigationLink
                    key={`card:${sourceKey}:${comic.id}`}
                    destination={
                      <ComicDetailScreen
                        sourceKey={sourceKey}
                        comicId={comic.id}
                        title={comic.title}
                        zoomTransition={{ sourceID, namespace: exploreNs }}
                      />
                    }
                    buttonStyle="plain"
                  >
                    <VStack alignment="leading" spacing={6} frame={{ width: card.width }}>
                      {}
                      <ZStack
                        alignment="bottomTrailing"
                        frame={{ width: card.width, height: card.height }}
                        matchedTransitionSource={{ id: sourceID, namespace: exploreNs }}
                      >
                        <CoverImage
                          sourceKey={sourceKey}
                          url={comic.cover}
                          title={comic.title}
                          width={card.width}
                          height={card.height}
                          lifted
                        />
                        {comic.updateTime ? (
                          <HStack
                            offset={{ x: -6, y: -6 }}
                            frame={{ maxWidth: "infinity", maxHeight: "infinity", alignment: "bottomTrailing" }}
                          >
                            <CoverBadge text={comic.updateTime} maxWidth={card.width - 12} />
                          </HStack>
                        ) : null}
                      </ZStack>

                      {}
                      <VStack alignment="leading" spacing={1.5} frame={{ width: card.width }}>
                        <Text
                          font="footnote"
                          fontWeight="medium"
                          foregroundStyle="label"
                          lineLimit={1}
                          multilineTextAlignment="leading"
                          frame={{ width: card.width, alignment: "leading" }}
                        >
                          {comic.title}
                        </Text>

                        {}
                        {comic.subtitle || (comic.tags && comic.tags[0]) ? (
                          <Text
                            font="caption2"
                            fontWeight="regular"
                            foregroundStyle="secondaryLabel"
                            lineLimit={1}
                            multilineTextAlignment="leading"
                            frame={{ width: card.width, alignment: "leading" }}
                          >
                            {comic.subtitle || comic.tags![0]}
                          </Text>
                        ) : null}
                      </VStack>
                    </VStack>
                  </NavigationLink>
                )
              })}
            </LazyHStack>
          </ScrollView>
        </VStack>
      )}
    </NamespaceReader>
  )
}

function RetryBlock({ text, onRetry }: { text: string; onRetry: () => void }) {
  return (
    <VStack
      alignment="center"
      spacing={12}
      padding={{ top: 40, horizontal: pageInsets.horizontal }}
      frame={{ maxWidth: "infinity" }}
    >
      <NoticeBanner tone="error" text={text} />
      <Chip text={t("browse.refresh")} icon="arrow.clockwise" onTap={onRetry} />
    </VStack>
  )
}
