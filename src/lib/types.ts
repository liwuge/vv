export const SOURCE_IDS = ['x', 'instagram', 'ytdlp', 'telegram', 'missav', 'magnet', 'local', 'web'] as const

export type SourceId = (typeof SOURCE_IDS)[number]

export type QuickView = 'all' | 'recent' | 'favorites' | 'playable' | 'local' | 'downloading' | 'untagged' | 'hidden'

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
  /** 仅渲染层使用：由已解锁的隐藏保险库合并进来的项目标记，不持久化。 */
  hidden?: boolean
  /** Telegram MTProto 解析得到的媒体描述；下载必须经已登录的 Telegram 客户端完成。 */
  telegramMedia?: TelegramMedia
}

export type TelegramMediaKind = 'video' | 'photo' | 'audio' | 'file'

export interface TelegramMedia {
  kind: TelegramMediaKind
  fileName?: string
  mimeType?: string
  size?: number
  durationSec?: number
  width?: number
  height?: number
}

/** idle：尚未登录；code：等待验证码；password：等待两步验证密码。 */
export type TelegramStage = 'idle' | 'code' | 'password'

export interface TelegramStatus {
  configured: boolean
  hasSession: boolean
  authorized: boolean
  stage: TelegramStage
  phoneMasked?: string
  username?: string
  passwordHint?: string
  error?: string
}

export interface TelegramRequestCodeInput {
  apiId: number
  apiHash: string
  phone: string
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

/** 详情页内嵌视频何时开始加载：默认点击视频后才加载。 */
export type VideoLoadMode = 'click' | 'detail'

export interface AppSettings {
  proxyMode: ProxyMode
  proxyUrl: string
  proxyRules: Partial<Record<SourceId, string>>
  /** 留空时使用系统 Downloads/VV。 */
  downloadDir: string
  /** 可选的外部解析服务，见 README 的接口约定。 */
  resolverUrl: string
  autoResolveOnImport: boolean
  /** 详情页内嵌视频加载时机；旧设置缺少该字段时默认点击视频后加载。 */
  videoLoadMode: VideoLoadMode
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

export type SettingsTab = 'appearance' | 'downloads' | 'x' | 'telegram' | 'network' | 'updates' | 'security' | 'data'

/** 本地 SQLite 数据库的概况（仅桌面端提供）。 */
export interface DatabaseInfo {
  path: string
  sizeBytes: number
  backupDir: string
  sqliteVersion: string
  libraryCount: number
  downloadCount: number
  hiddenVaultConfigured: boolean
}

/** backups 目录中的一份 SQLite 一致性快照。kind: manual | before-import | before-restore。 */
export interface BackupInfo {
  name: string
  sizeBytes: number
  createdAt: string
  kind: string
}

export interface SqlExportResult {
  path: string
  sizeBytes: number
}

export interface SqlImportResult {
  safetyBackupName?: string | null
  libraryCount: number
  downloadCount: number
}

export interface RestoreResult {
  backupName: string
  safetyBackupName?: string | null
  libraryCount: number
  downloadCount: number
}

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
  /** Telegram MTProto 单条消息的媒体描述（照片、视频、音频或文件）。 */
  telegramMedia?: TelegramMedia
  /** 磁力链接真实 BitTorrent 元数据中的文件清单。 */
  magnetContent?: MagnetContent
}

export interface MagnetContent {
  name?: string
  files: MagnetFile[]
  totalBytes: number
}

export interface MagnetFile {
  path: string
  size: number
}

export type DownloadKind = 'http' | 'magnet' | 'ytdlp' | 'telegram' | 'gallery'

export type DownloadStatus = 'queued' | 'downloading' | 'completed' | 'failed' | 'cancelled'

export interface DownloadRequest {
  itemId?: string
  url: string
  suggestedName: string
  source: SourceId
  kind: DownloadKind
  /** 可选：把文件保存到下载目录内以该项目名称命名的子文件夹。 */
  folderName?: string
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

/** JavDB 影片的一条磁力链接。 */
export interface JavdbMagnet {
  uri: string
  hash: string
  name: string
  sizeLabel?: string
  sizeBytes?: number
  fileCount?: number
  publishedAt?: string
  hd: boolean
  subtitled: boolean
}

/** 从 JavDB 影片页解析出的详情。 */
export interface JavdbMovie {
  id: string
  code: string
  title: string
  pageUrl: string
  coverUrl?: string
  releaseDate?: string
  durationSec?: number
  rating?: number
  ratingCount?: number
  maker?: string
  series?: string
  director?: string
  performers: string[]
  tags: string[]
  previewImages: string[]
  magnets: JavdbMagnet[]
}

/** JavDB 搜索结果中的影片候选。 */
export interface JavdbCandidate {
  id: string
  code: string
  title: string
  pageUrl: string
  coverUrl?: string
  rating?: number
  ratingCount?: number
  releaseDate?: string
}

/** 番号查询结果：命中详情，或仅返回相关候选。 */
export interface JavdbLookup {
  query: string
  matched: boolean
  movie?: JavdbMovie
  candidates: JavdbCandidate[]
  warnings?: string[]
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

/** 一张已缓存到本机缓存目录的封面 / 图集图片。 */
export interface MediaCacheEntry {
  url: string
  path: string
  bytes: number
  contentType?: string | null
}

export interface MediaCacheStats {
  count: number
  bytes: number
  dir: string
}

/** 桌面端媒体缓存的本地文件访问接口；仅 Tauri 后端提供。 */
export interface VvMediaCacheApi {
  fetch(url: string, source: SourceId, referer?: string): Promise<MediaCacheEntry>
  lookup(url: string): Promise<MediaCacheEntry | null>
  stats(): Promise<MediaCacheStats>
  clear(): Promise<MediaCacheStats>
  fileUrl(path: string): Promise<string>
}
