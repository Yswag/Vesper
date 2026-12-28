export interface TimerHandle {
  cancel(): void
}

function scheduleTimer(repeating: boolean, callback: () => void, ms: number): TimerHandle | null {
  let cancelled: boolean = false
  let id: number | null = null
  let fired: boolean = false
  const run = (): void => {
    if (cancelled) return
    if (!repeating) {
      if (fired) return
      fired = true
    }
    callback()
  }
  const cancel = (): void => {
    cancelled = true
    const current: number | null = id
    id = null
    if (current === null) return
    try {
      if (repeating) clearInterval(current)
      else clearTimeout(current)
    } catch {
    }
  }
  const handle: TimerHandle = { cancel }
  try {
    id = repeating ? setInterval(run, ms) : setTimeout(run, ms)
    return handle
  } catch {
  }
  let returned: boolean = false
  let attempted: boolean = false
  const failCycle = (): void => {
    if (repeating || cancelled || fired) return
    if (returned) {
      fired = true
      callback()
      return
    }
    queueMicrotask(() => {
      if (cancelled || fired) return
      fired = true
      callback()
    })
  }
  const createOnMain = (): void => {
    if (cancelled || attempted) return
    attempted = true
    try {
      const next: number = repeating ? setInterval(run, ms) : setTimeout(run, ms)
      if (cancelled) {
        try {
          if (repeating) clearInterval(next)
          else clearTimeout(next)
        } catch {
        }
        return
      }
      id = next
    } catch {
      failCycle()
    }
  }
  try {
    Thread.runInMain(createOnMain)
  } catch {
    return null
  }
  returned = true
  return handle
}

export function timerAfter(callback: () => void, ms: number): TimerHandle | null {
  return scheduleTimer(false, callback, ms)
}

export function timerEvery(callback: () => void, ms: number): TimerHandle | null {
  return scheduleTimer(true, callback, ms)
}

export function delay(ms: number): Promise<void> {
  return new Promise<void>(resolve => {
    if (timerAfter(() => resolve(), ms) === null) resolve()
  })
}
