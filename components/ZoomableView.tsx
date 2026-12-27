import {
  DragGesture,
  GeometryReader,
  MagnifyGesture,
  VStack,
  ZStack,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Point,
  type VirtualNode,
} from "scripting"

export const MAX_ZOOM = 5

const DOUBLE_TAP_WINDOW = 330

const DOUBLE_TAP_ANIMATION = Animation.snappy({ duration: 0.3 })

export interface Size {
  width: number
  height: number
}

export interface Offset {
  x: number
  y: number
}

export interface PanBounds {
  maxX: number
  maxY: number
}

export function clampZoom(value: number, maxZoom: number): number {
  return Math.min(maxZoom, Math.max(1, value))
}

export function panBounds(content: Size, viewport: Size, zoom: number): PanBounds {
  return {
    maxX: Math.max(0, (content.width * zoom - viewport.width) / 2),
    maxY: Math.max(0, (content.height * zoom - viewport.height) / 2),
  }
}

export function clampPan(pan: Offset, zoom: number, content: Size, viewport: Size, clamp: boolean): Offset {
  if (!clamp) return pan
  const bounds = panBounds(content, viewport, zoom)
  return {
    x: Math.min(bounds.maxX, Math.max(-bounds.maxX, pan.x)),
    y: Math.min(bounds.maxY, Math.max(-bounds.maxY, pan.y)),
  }
}

function SizeReporter({
  size,
  onSize,
}: {
  size: Size
  onSize: (size: Size) => void
}) {
  useEffect(() => {
    onSize({ width: size.width, height: size.height })
  }, [size.width, size.height])
  return null
}

export interface ZoomableViewProps {
  children: VirtualNode
  contentSize?: Size
  box?: Size
  onZoomChange?: (zoomed: boolean) => void
  resetToken?: string | number
  maxZoom?: number
  doubleTapZoom?: number
  clampPan?: boolean
  onSingleTap?: (location: Point) => void
}

interface ZoomState {
  zoom: number
  pan: Offset
  box: Size
  content: Size
  maxZoom: number
  shouldClamp: boolean
  startZoom: number
  startPan: Offset
  anchorVector: Offset
  dragging: boolean
}

export function ZoomableView({
  children,
  contentSize,
  box,
  onZoomChange,
  resetToken,
  maxZoom = MAX_ZOOM,
  doubleTapZoom = 2.5,
  clampPan: shouldClamp = true,
  onSingleTap,
}: ZoomableViewProps) {
  const [measuredContent, setMeasuredContent] = useState<Size>({ width: 0, height: 0 })
  const [zoom, setZoom] = useState(1)
  const [pan, setPan] = useState<Offset>({ x: 0, y: 0 })
  const [dragEnabled, setDragEnabled] = useState(false)
  const latest = useRef<ZoomState>({
    zoom: 1,
    pan: { x: 0, y: 0 },
    box: { width: 0, height: 0 },
    content: { width: 0, height: 0 },
    maxZoom,
    shouldClamp,
    startZoom: 0,
    startPan: { x: 0, y: 0 },
    anchorVector: { x: 0, y: 0 },
    dragging: false,
  })

  const viewport = box ?? { width: 0, height: 0 }
  const content = contentSize ?? measuredContent
  latest.current.box = viewport
  latest.current.content = content
  latest.current.maxZoom = maxZoom
  latest.current.shouldClamp = shouldClamp

  const commit = (nextZoom: number, nextPan: Offset) => {
    const current = latest.current
    if (nextZoom !== current.zoom && (nextZoom === 1 || Math.abs(nextZoom - current.zoom) > 0.005)) {
      current.zoom = nextZoom
      setZoom(nextZoom)
    }
    const panDiffers = nextPan.x !== current.pan.x || nextPan.y !== current.pan.y
    const centered = nextPan.x === 0 && nextPan.y === 0
    if (
      panDiffers &&
      (centered || Math.abs(nextPan.x - current.pan.x) > 0.5 || Math.abs(nextPan.y - current.pan.y) > 0.5)
    ) {
      current.pan = nextPan
      setPan(nextPan)
    }
  }

  const zoomChangeRef = useRef(onZoomChange)
  zoomChangeRef.current = onZoomChange
  const notify = () => {
    const next = latest.current.zoom > 1.001
    setDragEnabled(next)
    zoomChangeRef.current?.(next)
  }

  const clearStart = () => {
    latest.current.startZoom = 0
    latest.current.startPan = { x: 0, y: 0 }
    latest.current.anchorVector = { x: 0, y: 0 }
  }

  const singleTapRef = useRef(onSingleTap)
  singleTapRef.current = onSingleTap
  const pendingTap = useRef<number | null>(null)
  const cancelPendingTap = () => {
    if (pendingTap.current === null) return
    clearTimeout(pendingTap.current)
    pendingTap.current = null
  }

  const resetTokenRef = useRef(resetToken)
  useEffect(() => {
    if (resetTokenRef.current === resetToken) return
    resetTokenRef.current = resetToken
    cancelPendingTap()
    clearStart()
    commit(1, { x: 0, y: 0 })
    notify()
  }, [resetToken])

  useEffect(() => {
    const current = latest.current
    if (current.zoom <= 1.001) return
    const next = clampPan(current.pan, current.zoom, current.content, current.box, current.shouldClamp)
    if (next.x === current.pan.x && next.y === current.pan.y) return
    current.pan = next
    setPan(next)
  }, [viewport.width, viewport.height, content.width, content.height, shouldClamp])

  useEffect(() => () => {
    cancelPendingTap()
    if (latest.current.zoom > 1.001) zoomChangeRef.current?.(false)
  }, [])

  const gestures = useMemo(
    () => ({
      magnify: MagnifyGesture()
        .onChanged(value => {
          const current = latest.current
          if (current.startZoom <= 0) {
            current.startZoom = current.zoom
            current.startPan = current.pan
            const cx = (current.box.width || current.content.width) / 2
            const cy = (current.box.height || current.content.height) / 2
            const loc = value.startLocation ?? { x: cx, y: cy }
            current.anchorVector = {
              x: loc.x - cx - current.pan.x,
              y: loc.y - cy - current.pan.y,
            }
          }
          const magnitude = value.magnification > 0 ? value.magnification : 1
          const next = clampZoom(current.startZoom * magnitude, current.maxZoom)
          const scaleDelta = next / current.startZoom
          const nextPan = clampPan(
            {
              x: current.startPan.x + current.anchorVector.x * (1 - scaleDelta),
              y: current.startPan.y + current.anchorVector.y * (1 - scaleDelta),
            },
            next,
            current.content,
            current.box,
            current.shouldClamp
          )
          commit(next, nextPan)
        })
        .onEnded(() => {
          clearStart()
          notify()
        }),
      drag: DragGesture()
        .onChanged(value => {
          const current = latest.current
          if (current.zoom <= 1.001) return
          if (!current.dragging) {
            current.dragging = true
            current.startPan = current.pan
          }
          const next = clampPan(
            {
              x: current.startPan.x + value.translation.width,
              y: current.startPan.y + value.translation.height,
            },
            current.zoom,
            current.content,
            current.box,
            current.shouldClamp
          )
          commit(current.zoom, next)
        })
        .onEnded(() => {
          latest.current.dragging = false
          clearStart()
        }),
    }),
    []
  )

  const animateTo = (nextZoom: number, nextPan: Offset) => {
    latest.current.zoom = nextZoom
    latest.current.pan = nextPan
    void withAnimation(DOUBLE_TAP_ANIMATION, () => {
      setZoom(nextZoom)
      setPan(nextPan)
    })
    notify()
  }

  const toggleAt = (location: Point) => {
    const current = latest.current
    if (current.zoom > 1.001) {
      clearStart()
      animateTo(1, { x: 0, y: 0 })
      return
    }
    const qx = location.x - current.box.width / 2
    const qy = location.y - current.box.height / 2
    const target = doubleTapZoom
    clearStart()
    animateTo(
      target,
      clampPan(
        { x: qx * (1 - target), y: qy * (1 - target) },
        target,
        current.content,
        current.box,
        current.shouldClamp
      )
    )
  }

  const handleTap = (location: Point) => {
    if (pendingTap.current !== null) {
      cancelPendingTap()
      toggleAt(location)
      return
    }
    pendingTap.current = setTimeout(() => {
      pendingTap.current = null
      singleTapRef.current?.(location)
    }, DOUBLE_TAP_WINDOW)
  }

  return (
    <ZStack
      alignment="center"
      gesture={gestures.magnify}
      simultaneousGesture={dragEnabled ? gestures.drag : undefined}
      contentShape={onSingleTap ? "rect" : undefined}
      onTapGesture={
        onSingleTap
          ? { count: 1, coordinateSpace: "local", perform: handleTap }
          : { count: 2, coordinateSpace: "local", perform: toggleAt }
      }
    >
      <VStack
        alignment="center"
        spacing={0}
        frame={contentSize ? { width: contentSize.width, height: contentSize.height } : undefined}
        background={
          contentSize
            ? undefined
            : <GeometryReader>
                {geometry => (
                  <SizeReporter
                    size={{ width: geometry.size.width, height: geometry.size.height }}
                    onSize={setMeasuredContent}
                  />
                )}
              </GeometryReader>
        }
        scaleEffect={zoom}
        offset={pan}
      >
        {children}
      </VStack>
    </ZStack>
  )
}
