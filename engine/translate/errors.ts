export type AiFailure = "incomplete" | "unavailable"

export class AiTranslationError extends Error {
  readonly reason: AiFailure

  constructor(reason: AiFailure, detail: string) {
    super(`AI translation ${reason}: ${detail}`)
    this.name = "AiTranslationError"
    this.reason = reason
  }
}
