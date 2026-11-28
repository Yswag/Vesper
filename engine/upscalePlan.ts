export interface UpscaleTarget {
  sourceRect?: { x: number; y: number; width: number; height: number }
  outWidth: number
  outHeight: number
}

export const MAX_OUTPUT_PIXELS = 21_000_000

export interface UpscaleSource {
  x?: number
  y?: number
  width: number
  height: number
}

export function planUpscale(
  source: UpscaleSource,
  box: { width: number; height: number }
): UpscaleTarget | null {
  if (source.width <= 0 || source.height <= 0 || box.width <= 0 || box.height <= 0) return null
  const scale = Math.min(box.width / source.width, box.height / source.height)
  if (scale <= 1) return null
  const factor = Math.min(scale, 2)
  const outWidth = Math.round(source.width * factor)
  const outHeight = Math.round(source.height * factor)
  if (outWidth * outHeight > MAX_OUTPUT_PIXELS) return null
  const whole = source.x === undefined && source.y === undefined
  return {
    ...(whole ? {} : { sourceRect: { x: source.x ?? 0, y: source.y ?? 0, width: source.width, height: source.height } }),
    outWidth,
    outHeight,
  }
}
