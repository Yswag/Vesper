import { appDataRoot, isJsonObject, join, jsonFile } from "../engine/fs"

type Selections = Record<string, Array<string | null>>

const selectionsFile = jsonFile({
  path: () => join(appDataRoot(), "search-options.json"),
  isValid: isJsonObject,
  indent: 2,
})

export function loadSearchSelections(): Selections {
  const disk = selectionsFile.read()
  const out: Selections = {}
  if (disk.state !== "ok") return out
  for (const [key, value] of Object.entries(disk.value)) {
    if (!Array.isArray(value)) continue
    out[key] = value.map(item => (typeof item === "string" ? item : null))
  }
  return out
}

export function saveSearchSelection(sourceKey: string, options: Array<string | null>) {
  const all = loadSearchSelections()
  all[sourceKey] = options
  selectionsFile.write(all)
}
