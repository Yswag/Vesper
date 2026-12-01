import { type VirtualNode } from "scripting"

import { groupIdOf } from "../../sources/groups"
import { isMihonKey } from "../../sources/mihon"
import { ExtensionDetailScreen, SourceDetailScreen } from "./lazy"

export function sourceDetailScreen(sourceKey: string): VirtualNode {
  return isMihonKey(sourceKey) ? (
    <ExtensionDetailScreen packageKey={groupIdOf(sourceKey)} />
  ) : (
    <SourceDetailScreen sourceKey={sourceKey} />
  )
}
