import type { LocaleId } from "../locale"
import zhHant from "./zh-Hant/index"

export type Message = string | { one: string; other: string }

export type Translations = typeof zhHant

type KeyPaths<T> = {
  [K in keyof T & string]: T[K] extends Message ? K : `${K}.${KeyPaths<T[K]>}`
}[keyof T & string]

export type MessageKey = KeyPaths<Translations>

export const defaultDictionary: Translations = zhHant

export function loadDictionary(locale: LocaleId): Promise<Translations> {
  switch (locale) {
    case "zh-Hant":
      return Promise.resolve(zhHant)
    case "zh-Hans":
      return import("./zh-Hans/index").then((module): Translations => module.default)
    case "en":
      return import("./en/index").then((module): Translations => module.default)
  }
}
