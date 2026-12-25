import { appDataRoot, isJsonObject, join, jsonFile } from "../engine/fs"
import * as mihon from "../sources/mihon"
import {
  decodeValues,
  defaultValues,
  hasEditable,
  filterNodes,
  signatureOf,
  type MihonFilterNode,
  type MihonFilterValues,
} from "../sources/mihonFilters"
import type { InstalledSource } from "../sources/registry"

interface StoredEntry {
  signature: string
  values: MihonFilterValues
}

type Stored = Record<string, StoredEntry>

const storeFile = jsonFile({
  path: () => join(appDataRoot(), "mihon-search-filters.json"),
  isValid: isJsonObject,
  indent: 2,
})

function loadAll(): Stored {
  const disk = storeFile.read()
  const out: Stored = {}
  if (disk.state !== "ok") return out
  for (const [key, value] of Object.entries(disk.value)) {
    const entry = value as Partial<StoredEntry> | null
    if (entry && typeof entry.signature === "string" && entry.values && typeof entry.values === "object") {
      out[key] = { signature: entry.signature, values: entry.values as MihonFilterValues }
    }
  }
  return out
}

export async function mihonFilterNodes(source: InstalledSource): Promise<MihonFilterNode[]> {
  const nodes = filterNodes(await mihon.filterDefs(source))
  return hasEditable(nodes) ? nodes : []
}

export function loadMihonValues(sourceKey: string, nodes: MihonFilterNode[]): MihonFilterValues {
  const entry = loadAll()[sourceKey]
  if (!entry || entry.signature !== signatureOf(nodes)) return defaultValues(nodes)
  return decodeValues(nodes, entry.values)
}

export function saveMihonValues(sourceKey: string, nodes: MihonFilterNode[], values: MihonFilterValues): void {
  const all = loadAll()
  all[sourceKey] = { signature: signatureOf(nodes), values }
  storeFile.write(all)
}
