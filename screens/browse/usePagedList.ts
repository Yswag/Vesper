import { useEffect, useRef, useState } from "scripting"

import { createPagedList, type PageStart, type PagedList, type PagedState } from "./PagedList"

export interface PagedListHandle<T extends { id: string }, C> {
  state: PagedState<T>
  reset(start: PageStart<T, C>): void
  loadMore(): void
  retryInitial(): void
  retryMore(): void
}

export function usePagedList<T extends { id: string }, C>(
  initial?: () => PageStart<T, C> | null
): PagedListHandle<T, C> {
  const holder = useRef<PagedList<T, C> | null>(null)
  if (holder.current === null) {
    const list = createPagedList<T, C>()
    const start = initial ? initial() : null
    if (start) list.reset(start)
    holder.current = list
  }
  const list = holder.current
  const [, bump] = useState(0)
  useEffect(() => {
    const stop = list.subscribe(() => bump(value => value + 1))
    return () => {
      stop()
      list.dispose()
    }
  }, [list])
  return {
    state: list.state,
    reset: list.reset,
    loadMore: list.loadMore,
    retryInitial: list.retryInitial,
    retryMore: list.retryMore,
  }
}
