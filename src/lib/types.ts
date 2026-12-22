export const SOURCE_IDS = ['x', 'telegram', 'missav', 'magnet', 'local', 'web'] as const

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
}

export type SettingsTab = 'appearance' | 'downloads' | 'network' | 'updates' | 'security'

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
  playbackUrl?: string
  downloadUrl?: string
  durationSec?: number
  year?: number
  warnings?: string[]
}

export type DownloadKind = 'http' | 'magnet'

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
