import { ProgressView, ZStack, useEffect, useState, type VirtualNode } from "scripting"

import { log } from "../engine/log"
import { PageBackground } from "./theme"

type Screen = (props: any) => VirtualNode

export function lazyScreen<S extends Screen>(name: string, load: () => Promise<S>): S {
  let loaded: S | null = null
  let pending: Promise<S> | null = null

  const ensure = (): Promise<S> => {
    pending ??= load().then(
      screen => {
        loaded = screen
        return screen
      },
      error => {
        pending = null
        log("error", "app", `${name} 載入失敗`, error)
        throw error
      }
    )
    return pending
  }

  function LazyScreen(props: Parameters<S>[0]) {
    const [screen, setScreen] = useState<S | null>(() => loaded)

    useEffect(() => {
      if (screen) return
      let alive = true
      ensure().then(
        next => {
          if (alive) setScreen(() => next)
        },
        () => {}
      )
      return () => {
        alive = false
      }
    }, [])

    if (!screen) {
      return (
        <ZStack>
          <PageBackground />
          <ProgressView />
        </ZStack>
      )
    }
    const Loaded = screen
    return <Loaded {...props} />
  }

  return LazyScreen as S
}
