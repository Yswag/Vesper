import { AbortController, type AbortSignal } from "scripting"

export interface PageChunk<T, C> {
  items: T[]
  next: C | null
  declared?: boolean
}

export type PageFetcher<T, C> = (cursor: C, signal: AbortSignal) => Promise<PageChunk<T, C>>

export type PagePhase = "loading" | "ready" | "empty" | "error"
export type PageMore = "idle" | "loading" | "error" | "done"

export interface PagedState<T> {
  items: T[]
  phase: PagePhase
  more: PageMore
  error: string
  moreError: string
}

export interface PageStart<T, C> {
  cursor: C | null
  fetch: PageFetcher<T, C> | null
  items?: T[]
}

export interface PagedList<T extends { id: string }, C> {
  readonly state: PagedState<T>
  reset(start: PageStart<T, C>): void
  loadMore(): void
  retryInitial(): void
  retryMore(): void
  dispose(): void
  subscribe(listener: () => void): () => void
}

function mergeItems<T extends { id: string }>(current: readonly T[], incoming: readonly T[]): T[] {
  const seen = new Set(current.map(item => item.id))
  const fresh: T[] = []
  for (const item of incoming) {
    if (seen.has(item.id)) continue
    seen.add(item.id)
    fresh.push(item)
  }
  return fresh
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function createPagedList<T extends { id: string }, C>(): PagedList<T, C> {
  let state: PagedState<T> = { items: [], phase: "loading", more: "done", error: "", moreError: "" }
  let generation = 0
  let fetch: PageFetcher<T, C> | null = null
  let startCursor: C | null = null
  let nextCursor: C | null = null
  let controller: AbortController | null = null
  const listeners = new Set<() => void>()

  function update(next: PagedState<T>): void {
    state = next
    for (const listener of [...listeners]) listener()
  }

  function abortCurrent(): void {
    const active = controller
    controller = null
    if (active) active.abort()
  }

  async function loadFirst(gen: number, cursor: C, fetcher: PageFetcher<T, C>): Promise<void> {
    const active = new AbortController()
    controller = active
    try {
      const chunk = await fetcher(cursor, active.signal)
      if (gen !== generation) return
      controller = null
      const items = mergeItems([], chunk.items)
      const next = chunk.next !== null && (chunk.declared === true || items.length > 0) ? chunk.next : null
      nextCursor = next
      update({
        items,
        phase: items.length === 0 ? "empty" : "ready",
        more: items.length > 0 && next !== null ? "idle" : "done",
        error: "",
        moreError: "",
      })
    } catch (error) {
      if (gen !== generation) return
      controller = null
      update({
        items: [],
        phase: "error",
        more: "done",
        error: messageOf(error),
        moreError: "",
      })
    }
  }

  async function loadNext(gen: number, cursor: C, fetcher: PageFetcher<T, C>): Promise<void> {
    const active = new AbortController()
    controller = active
    try {
      const chunk = await fetcher(cursor, active.signal)
      if (gen !== generation) return
      controller = null
      const fresh = mergeItems(state.items, chunk.items)
      const next = chunk.next !== null && (chunk.declared === true || fresh.length > 0) ? chunk.next : null
      nextCursor = next
      update({
        ...state,
        items: fresh.length > 0 ? [...state.items, ...fresh] : state.items,
        more: next !== null ? "idle" : "done",
        moreError: "",
      })
    } catch (error) {
      if (gen !== generation) return
      controller = null
      update({
        ...state,
        more: "error",
        moreError: messageOf(error),
      })
    }
  }

  function reset(start: PageStart<T, C>): void {
    generation++
    abortCurrent()
    fetch = start.fetch
    startCursor = start.cursor
    nextCursor = start.cursor
    if (start.items !== undefined) {
      const seed = mergeItems([], start.items)
      update({
        items: seed,
        phase: seed.length === 0 ? "empty" : "ready",
        more: seed.length > 0 && start.cursor !== null && start.fetch !== null ? "idle" : "done",
        error: "",
        moreError: "",
      })
      return
    }
    if (start.cursor === null || start.fetch === null) {
      update({ items: [], phase: "loading", more: "done", error: "", moreError: "" })
      return
    }
    const gen = generation
    update({ items: [], phase: "loading", more: "done", error: "", moreError: "" })
    void loadFirst(gen, start.cursor, start.fetch)
  }

  function loadMore(): void {
    if (state.phase !== "ready" || state.more !== "idle") return
    if (nextCursor === null || fetch === null) return
    const gen = generation
    const cursor = nextCursor
    update({ ...state, more: "loading", moreError: "" })
    void loadNext(gen, cursor, fetch)
  }

  function retryInitial(): void {
    if (state.phase !== "error" || startCursor === null || fetch === null) return
    const gen = generation
    update({ items: [], phase: "loading", more: "done", error: "", moreError: "" })
    void loadFirst(gen, startCursor, fetch)
  }

  function retryMore(): void {
    if (state.more !== "error" || nextCursor === null || fetch === null) return
    const gen = generation
    const cursor = nextCursor
    update({ ...state, more: "loading", moreError: "" })
    void loadNext(gen, cursor, fetch)
  }

  function dispose(): void {
    generation++
    abortCurrent()
    listeners.clear()
  }

  return {
    get state() {
      return state
    },
    reset,
    loadMore,
    retryInitial,
    retryMore,
    dispose,
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}
