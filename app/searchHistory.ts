import { appDataRoot, join, jsonFile } from "../engine/fs"

const MAX = 30

const historyFile = jsonFile<unknown[]>({
  path: () => join(appDataRoot(), "search-history.json"),
  isValid: (value): value is unknown[] => Array.isArray(value),
  indent: 2,
})

export function loadHistory(): string[] {
  const disk = historyFile.read()
  return disk.state === "ok" ? disk.value.filter((item): item is string => typeof item === "string") : []
}

export function pushHistory(keyword: string): string[] {
  const trimmed = keyword.trim()
  if (!trimmed) return loadHistory()
  const next = [trimmed, ...loadHistory().filter(item => item !== trimmed)].slice(0, MAX)
  historyFile.write(next)
  return next
}

export function clearHistory(): string[] {
  historyFile.write([])
  return []
}
