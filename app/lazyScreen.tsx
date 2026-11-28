import { ProgressView, ZStack, useEffect, useState, type VirtualNode } from "scripting"

import { log } from "../engine/log"
import { PageBackground } from "./theme"

type Screen<P> = (props: P) => VirtualNode

export function lazyScreen<P extends object>(name: string, load: () => Promise<Screen<P>>): Screen<P> {
  let loaded: Screen<P> | null = null
  let pending: Promise<Screen<P>> | null = null

  const ensure = (): Promise<Screen<P>> => {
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

  function LazyScreen(props: P) {
    const [screen, setScreen] = useState<Screen<P> | null>(() => loaded)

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

  return LazyScreen
}
