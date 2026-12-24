export const SOURCE_IDS = ['x', 'instagram', 'ytdlp', 'telegram', 'missav', 'magnet', 'local', 'web'] as const

export type SourceId = (typeof SOURCE_IDS)[number]

export type QuickView = 'all' | 'recent' | 'favorites' | 'playable' | 'local' | 'downloading' | 'untagged'

export type SortKey = 'recent' | 'viewed' | 'title' | 'year' | 'duration'
export type SortDirection = 'asc' | 'desc'

export interface MediaItem {
  id: string
  title: string
  source: SourceId
  /** 来源页地址，磁力条目则保存完整 magnet URI。 */
  sourceUrl: string
  playbackUrl?: string
  downloadUrl?: string
  coverUrl?: string
  /** 图片帖的全部原图地址（按帖子顺序）。 */
  images?: string[]
  /** 作者 / 发布者 / 创作者。 */
  author?: string
  /** 出演者，名称均为独立字符串。 */
  performers: string[]
  tags: string[]
  description?: string
  durationSec?: number
  year?: number
  addedAt: string
  updatedAt: string
  favorite?: boolean
  lastViewedAt?: string
  /** 本地文件的绝对路径；下载完成后由渲染层写回。 */
  localPath?: string
  /** 下载文件名（不含目录）。 */
  fileName?: string
}

export interface LibraryFilters {
  quick: QuickView
  search: string
  sources: SourceId[]
  authors: string[]
  performers: string[]
  tags: string[]
  sort: SortKey
  sortDirection: SortDirection
}

export type ProxyMode = 'system' | 'custom' | 'off'

export interface AppSettings {
  proxyMode: ProxyMode
  proxyUrl: string
  proxyRules: Partial<Record<SourceId, string>>
  /** 留空时使用系统 Downloads/VV。 */
  downloadDir: string
  /** 可选的外部解析服务，见 README 的接口约定。 */
  resolverUrl: string
  autoResolveOnImport: boolean
  /** 解锁后自动检查一次新版本，只提示，不自动安装。 */
  autoCheckUpdates: boolean
  /** 连续多少分钟没有操作后锁定资料库，默认 30。 */
  autoLockMinutes: number
  /** yt-dlp 可执行文件路径；留空时自动在 PATH 与常见位置查找。 */
  xYtdlpPath: string
  /** ffmpeg 可执行文件路径；留空时自动在 PATH 与常见位置查找。 */
  xFfmpegPath: string
  /** 在局域网内提供只读浏览器访问；仅桌面端可开启。 */
  lanServerEnabled: boolean
  lanServerPort: number
}

export type SettingsTab = 'appearance' | 'downloads' | 'x' | 'network' | 'updates' | 'security'

/** 桌面端 X / Twitter 能力状态（Cookie jar 与 yt-dlp / ffmpeg 探测结果）。 */
export interface XStatus {
  cookieSaved: boolean
  cookieCount: number
  hasAuthToken: boolean
  hasCt0: boolean
  ytdlpAvailable: boolean
  ytdlpPath: string
  ytdlpVersion: string | null
  ffmpegAvailable: boolean
  ffmpegPath: string
  ffmpegVersion: string | null
}

export type XToolId = 'yt-dlp' | 'ffmpeg'

/** 设置页支持一键读取本机 Cookie 的浏览器。 */
export type BrowserCookieSource = 'chrome' | 'edge'

/** 桌面端 Instagram Cookie 状态（Cookie jar 摘要，不回传 Cookie 原文）。 */
export interface InstagramCookieStatus {
  cookieSaved: boolean
  cookieCount: number
  hasSessionId: boolean
  hasCsrftoken: boolean
}

export type XToolStage = 'starting' | 'downloading' | 'verifying' | 'done' | 'error'

/** 桌面端下载 yt-dlp / ffmpeg 时的进度事件（事件 x://tool-download）。 */
export interface XToolProgressEvent {
  tool: XToolId
  stage: XToolStage
  downloaded: number | null
  total: number | null
  message?: string | null
}

export interface UpdateInfo {
  currentVersion: string
  version: string
  date?: string
  notes?: string
}

export type UpdateStage = 'downloading' | 'verifying' | 'installing' | 'restarting'

export interface UpdateProgressEvent {
  stage: UpdateStage
  downloaded?: number
  total?: number | null
}

export interface ResolveResult {
  source: SourceId
  sourceUrl: string
  title: string
  author?: string
  performers?: string[]
  tags?: string[]
  description?: string
  coverUrl?: string
  images?: string[]
  playbackUrl?: string
  downloadUrl?: string
  durationSec?: number
  year?: number
  warnings?: string[]
}

export type DownloadKind = 'http' | 'magnet' | 'ytdlp'

export type DownloadStatus = 'queued' | 'downloading' | 'completed' | 'failed' | 'cancelled'

export interface DownloadRequest {
  itemId?: string
  url: string
  suggestedName: string
  source: SourceId
  kind: DownloadKind
}

export interface DownloadJob {
  id: string
  itemId?: string
  url: string
  suggestedName: string
  source: SourceId
  kind: DownloadKind
  status: DownloadStatus
  bytesDownloaded: number
  totalBytes?: number
  speedBps: number
  destPath?: string
  error?: string
  createdAt: string
  updatedAt: string
}

export type ThemeMode = 'light' | 'dark' | 'system'

export interface ToastMessage {
  id: string
  message: string
  tone: 'info' | 'success' | 'error'
}

export interface LibraryPersisted {
  version: 1
  items: MediaItem[]
}

export interface DownloadUpdateEvent {
  job: DownloadJob
}

export type NetworkRoute = 'direct' | 'proxy' | 'system'

export interface NetworkInfo {
  reachable: boolean
  ip: string | null
  region: string | null
  latencyMs: number | null
  route: NetworkRoute
  source: SourceId
  error: string | null
}

export interface HiddenVaultStatus {
  configured: boolean
  unlocked: boolean
}

export interface HiddenVaultView {
  items: MediaItem[]
  status: HiddenVaultStatus
}

export interface HiddenVaultSetupResult {
  recoveryCode: string
  status: HiddenVaultStatus
}

export interface LanAccessStatus {
  running: boolean
  port: number
  urls: string[]
  error: string | null
}
