import { Script } from "scripting"

import { join } from "./fs"

export interface OrtRuntimeFile {
  route: string
  path: string
  type: string
}

export function ortRuntimeFiles(): OrtRuntimeFile[] {
  const directory: string = join(Script.directory, "assets/ort")
  return [
    { route: "/ort.min.js", path: join(directory, "ort.min.js.gz"), type: "text/javascript" },
    {
      route: "/ort-wasm-simd-threaded.wasm",
      path: join(directory, "ort-wasm-simd-threaded.wasm.gz"),
      type: "application/wasm",
    },
    { route: "/ort-wasm-simd.wasm", path: join(directory, "ort-wasm-simd.wasm.gz"), type: "application/wasm" },
  ]
}
