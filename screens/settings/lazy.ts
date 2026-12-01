import { lazyScreen } from "../../app/lazyScreen"

export const SourceListScreen = lazyScreen("SourceListScreen", () =>
  import("./SourceListScreen").then(module => module.SourceListScreen)
)
export const RepositoryListScreen = lazyScreen("RepositoryListScreen", () =>
  import("./RepositoryListScreen").then(module => module.RepositoryListScreen)
)
export const SourceDetailScreen = lazyScreen("SourceDetailScreen", () =>
  import("./SourceDetailScreen").then(module => module.SourceDetailScreen)
)
export const ExtensionDetailScreen = lazyScreen("ExtensionDetailScreen", () =>
  import("./ExtensionDetailScreen").then(module => module.ExtensionDetailScreen)
)
export const MihonSettingsScreen = lazyScreen("MihonSettingsScreen", () =>
  import("./MihonSettingsScreen").then(module => module.MihonSettingsScreen)
)
export const SourceSettingsScreen = lazyScreen("SourceSettingsScreen", () =>
  import("./SourceSettingsScreen").then(module => module.SourceSettingsScreen)
)
export const AidokuSettingsScreen = lazyScreen("AidokuSettingsScreen", () =>
  import("./AidokuSettingsScreen").then(module => module.AidokuSettingsScreen)
)
export const SourceAccountScreen = lazyScreen("SourceAccountScreen", () =>
  import("./SourceAccountScreen").then(module => module.SourceAccountScreen)
)
export const DownloadScreen = lazyScreen("DownloadScreen", () =>
  import("./DownloadScreen").then(module => module.DownloadScreen)
)
export const ImageCacheSettingsScreen = lazyScreen("ImageCacheSettingsScreen", () =>
  import("./ImageCacheSettingsScreen").then(module => module.ImageCacheSettingsScreen)
)
export const LogScreen = lazyScreen("LogScreen", () =>
  import("./LogScreen").then(module => module.LogScreen)
)
export const MiniHubSettingsScreen = lazyScreen("MiniHubSettingsScreen", () =>
  import("./MiniHubSettingsScreen").then(module => module.MiniHubSettingsScreen)
)
export const ThemeSettingsScreen = lazyScreen("ThemeSettingsScreen", () =>
  import("./ThemeSettingsScreen").then(module => module.ThemeSettingsScreen)
)
export const ContentLanguageScreen = lazyScreen("ContentLanguageScreen", () =>
  import("./ContentLanguageScreen").then(module => module.ContentLanguageScreen)
)
