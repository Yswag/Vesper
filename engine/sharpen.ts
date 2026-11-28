import type { UpscaleResult } from "./upscale"
import type { UpscaleTarget } from "./upscalePlan"

type Engine = typeof import("./upscale")

let engine: Engine | null = null
let loading: Promise<Engine> | null = null

function loadEngine(): Promise<Engine> {
  loading ??= import("./upscale").then(
    module => {
      engine = module
      return module
    },
    error => {
      loading = null
      throw error
    }
  )
  return loading
}

function whenLoaded(run: (loaded: Engine) => void): void {
  if (engine) run(engine)
  else void loading?.then(run, () => {})
}

export async function sharpenImage(
  pageKey: string,
  sourceData: Data,
  isCancelled?: () => boolean,
  target?: UpscaleTarget
): Promise<UpscaleResult | null> {
  const loaded = await loadEngine()
  return loaded.sharpenImage(pageKey, sourceData, isCancelled, target)
}

export function clearUpscaleCache(): void {
  whenLoaded(loaded => loaded.clearUpscaleCache())
}

export function disposeUpscaleEngine(): void {
  whenLoaded(loaded => loaded.disposeUpscaleEngine())
}
