import { Script } from "scripting"

import { t } from "../i18n"

export type ProFeature = "aidoku" | "mihon" | "upscale" | "translate"

export function hasPro(): boolean {
  return Script.hasFullAccess()
}

function proMessage(feature: ProFeature): string {
  switch (feature) {
    case "aidoku":
      return t("sources.aidoku.requiresPro")
    case "mihon":
      return t("sources.mihon.requiresPro")
    case "upscale":
      return t("reader.upscaleRequiresPro")
    case "translate":
      return t("reader.translateRequiresPro")
  }
}

export class ProRequiredError extends Error {
  readonly feature: ProFeature

  constructor(feature: ProFeature) {
    super(proMessage(feature))
    this.name = "ProRequiredError"
    this.feature = feature
  }
}

export function requirePro(feature: ProFeature, allowed: boolean = hasPro()): void {
  if (!allowed) throw new ProRequiredError(feature)
}
