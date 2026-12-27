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

const rowsCache = new Map<string, { version: string; rows: AidokuFilterRow[] }>()

export async function aidokuFilterRows(source: InstalledSource): Promise<AidokuFilterRow[]> {
  const key = source.stored.key
  const cached = rowsCache.get(key)
  if (cached && cached.version === source.stored.version) return cached.rows
  rowsCache.delete(key)

  const declared = manifestFilterRows(aidoku.filterDefsOf(key))
  const rows = declared.length > 0 ? declared : runtimeFilterRows(await aidoku.runtimeFilterDefs(source))
  if (rows.length > 0) rowsCache.set(key, { version: source.stored.version, rows })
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
