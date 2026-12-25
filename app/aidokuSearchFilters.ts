import { appDataRoot, isJsonObject, join, jsonFile } from "../engine/fs"
import * as aidoku from "../sources/aidoku"
import {
  defaultFilterValues,
  decodeFilters,
  manifestFilterRows,
  runtimeFilterRows,
  type AidokuFilterRow,
  type AidokuFilterValue,
} from "../sources/aidokuFilters"
import type { InstalledSource } from "../sources/registry"

type Stored = Record<string, unknown[]>

const storeFile = jsonFile({
  path: () => join(appDataRoot(), "aidoku-search-filters.json"),
  isValid: isJsonObject,
  indent: 2,
})

function loadAll(): Stored {
  const disk = storeFile.read()
  const out: Stored = {}
  if (disk.state !== "ok") return out
  for (const [key, value] of Object.entries(disk.value)) {
    if (Array.isArray(value)) out[key] = value
  }
  return out
}

const rowsCache = new Map<string, AidokuFilterRow[]>()

export async function aidokuFilterRows(source: InstalledSource): Promise<AidokuFilterRow[]> {
  const cached = rowsCache.get(source.stored.key)
  if (cached) return cached

  const declared = manifestFilterRows(aidoku.filterDefsOf(source.stored.key))
  const rows = declared.length > 0 ? declared : runtimeFilterRows(await aidoku.runtimeFilterDefs(source))
  rowsCache.set(source.stored.key, rows)
  return rows
}

export function loadFilterValues(sourceKey: string, rows: AidokuFilterRow[]): AidokuFilterValue[] {
  return decodeFilters(rows, loadAll()[sourceKey])
}

export function saveFilterValues(sourceKey: string, rows: AidokuFilterRow[], values: AidokuFilterValue[]): void {
  const all = loadAll()
  all[sourceKey] = values
  storeFile.write(all)
}
