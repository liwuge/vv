import type {
  AppSettings,
  BackupInfo,
  DatabaseInfo,
  DownloadJob,
  DownloadRequest,
  HiddenVaultSetupResult,
  HiddenVaultStatus,
  HiddenVaultView,
  BrowserCookieSource,
  InstagramCookieStatus,
  JavdbLookup,
  LanAccessStatus,
  MediaItem,
  MediaCacheEntry,
  MediaCacheStats,
  MagnetContent,
  NetworkInfo,
  ResolveResult,
  RestoreResult,
  SqlExportResult,
  SqlImportResult,
  SourceId,
  TelegramRequestCodeInput,
  TelegramStatus,
  UpdateInfo,
  UpdateProgressEvent,
  VvMediaCacheApi,
  XStatus,
  XToolId,
  XToolProgressEvent,
} from './types'
import { SOURCE_IDS } from './types'
import packageJson from '../../package.json'
import { mergeSettings } from './settings'
import { normalizeLinkInput, parseMagnet, resolveLinkLocally } from './sources'
import {
  createWebAccessRecord,
  isWebAccessRecord,
  normalizeAutoLockMinutes,
  verifyWebAccessRecord,
  type WebAccessRecord,
} from './auth'

export interface VvBackend {
  kind: 'tauri' | 'web' | 'remote'
  loadLibrary(): Promise<MediaItem[] | null>
  saveLibrary(items: MediaItem[]): Promise<void>
  loadSettings(): Promise<AppSettings | null>
  saveSettings(settings: AppSettings): Promise<void>
  resolveUrl(input: string): Promise<ResolveResult>
  /** 仅 Tauri 客户端可用：读取磁力的 BitTorrent 元数据文件清单。 */
  inspectMagnet?(input: string): Promise<MagnetContent>
  /** 输入番号或 JavDB 链接，通过 JavDB 查询影片与磁力；浏览器预览不提供。 */
  javdbLookup?(input: string): Promise<JavdbLookup>
  /** 把受 Referer / CORS 限制的 HLS 地址换成本地代理地址。 */
  getHlsProxyUrl(url: string, source: SourceId, referer?: string): Promise<string>
  getXStatus(): Promise<XStatus>
  saveXCookies(input: string): Promise<XStatus>
  clearXCookies(): Promise<XStatus>
  importXCookiesFromBrowser(browser: BrowserCookieSource): Promise<XStatus>
  getInstagramCookieStatus(): Promise<InstagramCookieStatus>
  saveInstagramCookies(input: string): Promise<InstagramCookieStatus>
  clearInstagramCookies(): Promise<InstagramCookieStatus>
  importInstagramCookiesFromBrowser(browser: BrowserCookieSource): Promise<InstagramCookieStatus>
  getTelegramStatus(): Promise<TelegramStatus>
  requestTelegramCode(input: TelegramRequestCodeInput): Promise<TelegramStatus>
  submitTelegramCode(code: string): Promise<TelegramStatus>
  submitTelegramPassword(password: string): Promise<TelegramStatus>
  logoutTelegram(): Promise<TelegramStatus>
  downloadXTool(tool: XToolId): Promise<XStatus>
  subscribeXToolProgress(listener: (event: XToolProgressEvent) => void): Promise<() => void>
  accessConfigured(): Promise<boolean>
  setupAccess(password: string): Promise<void>
  unlockAccess(password: string): Promise<void>
  changeAccessPassword(currentPassword: string, newPassword: string): Promise<void>
  /** 局域网客户端使用同源 Cookie 会话，而不是当前浏览器的访问密码记录。 */
  accessSessionActive?(): Promise<boolean>
  logoutAccess?(): Promise<void>
  /** Desktop-only read-only LAN service controls. */
  lanAccessStatus?(): Promise<LanAccessStatus>
  lanAccessStart?(port: number): Promise<LanAccessStatus>
  lanAccessStop?(): Promise<LanAccessStatus>
  hiddenVaultStatus(): Promise<HiddenVaultStatus>
  hiddenVaultSetup(password: string, confirmation: string): Promise<HiddenVaultSetupResult>
  hiddenVaultUnlock(password: string): Promise<HiddenVaultView>
  hiddenVaultList(): Promise<HiddenVaultView>
  hiddenVaultLock(): Promise<HiddenVaultStatus>
  hiddenVaultAdd(item: MediaItem): Promise<HiddenVaultView>
  hiddenVaultRemove(id: string): Promise<HiddenVaultView>
  hiddenVaultRecover(recoveryCode: string, newPassword: string, confirmation: string): Promise<HiddenVaultView>
  pickDirectory(defaultPath?: string): Promise<string | null>
  listDownloads(): Promise<DownloadJob[]>
  getNetworkInfo(source: SourceId): Promise<NetworkInfo>
  startDownload(request: DownloadRequest): Promise<DownloadJob>
  cancelDownload(id: string): Promise<void>
  removeDownload(id: string, deleteFile: boolean): Promise<void>
  /** 删除条目已下载的单个本地文件；文件不存在也视为成功。 */
  deleteLocalFile(path: string): Promise<void>
  /** 把已下载文件或 BitTorrent 文件夹解析为可播放的媒体文件路径。 */
  resolveLocalMedia?(path: string): Promise<string>
  subscribeDownloads(listener: (job: DownloadJob) => void): Promise<() => void>
  openExternal(url: string): Promise<void>
  revealPath(path: string): Promise<void>
  getAppVersion(): Promise<string>
  checkForUpdate(): Promise<UpdateInfo | null>
  installUpdate(version: string): Promise<void>
  subscribeUpdateProgress(listener: (event: UpdateProgressEvent) => void): Promise<() => void>
  /** 桌面端封面 / 图集图片的本地缓存；浏览器预览与局域网只读端不提供。 */
  mediaCache?: VvMediaCacheApi
  /** 以下为桌面端专有的 SQLite 数据管理功能，浏览器预览与局域网只读端不提供。 */
  databaseInfo?(): Promise<DatabaseInfo>
  databaseListBackups?(): Promise<BackupInfo[]>
  databaseCreateBackup?(): Promise<BackupInfo>
  databaseDeleteBackup?(name: string): Promise<void>
  databaseRestoreBackup?(name: string): Promise<RestoreResult>
  /** 打开保存对话框并导出标准 SQLite SQL 文件；取消时返回 null。 */
  exportSqlFile?(): Promise<SqlExportResult | null>
  /** 打开文件选择器并导入 .sql 文件；取消时返回 null。 */
  importSqlFile?(): Promise<SqlImportResult | null>
}

const LIBRARY_KEY = 'vv.library.v1'
const SETTINGS_KEY = 'vv.settings.v1'
const ACCESS_KEY = 'vv.access.v1'

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
}

function readStorage<T>(key: string): T | undefined {
  let raw: string | null
  try {
    raw = window.localStorage.getItem(key)
  } catch {
    throw new Error('浏览器本地存储不可用，请检查浏览器的隐私与存储设置')
  }
  if (raw === null) return undefined
  try {
    return JSON.parse(raw) as T
  } catch {
    throw new Error('浏览器本地数据不是有效的 JSON，请先备份再修复或清理对应记录')
  }
}

function writeStorage(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value)
  } catch {
    throw new Error('无法写入浏览器本地存储，请检查剩余空间与隐私设置')
  }
}

function normalizeLibrary(raw: unknown): MediaItem[] {
  if (!Array.isArray(raw)) {
    throw new Error('资料库数据不是记录列表，原文件未被覆盖，请备份后修复本地数据')
  }
  const valid = raw.filter(
    (entry): entry is MediaItem =>
      Boolean(entry) &&
      typeof entry === 'object' &&
      typeof (entry as MediaItem).id === 'string' &&
      typeof (entry as MediaItem).title === 'string',
  )
  if (valid.length !== raw.length) {
    throw new Error('资料库中有缺少 id 或标题的损坏记录，原文件未被覆盖，请备份后修复')
  }
  // Older records may omit tags/performers; createMediaItem normalizes those.
  return valid
}

function normalizeSettings(raw: unknown): AppSettings {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('设置数据格式无效，原文件未被覆盖，请备份后修复本地数据')
  }
  const source = raw as Partial<AppSettings>
  const proxyRules: AppSettings['proxyRules'] = {}
  if (source.proxyRules && typeof source.proxyRules === 'object') {
    for (const id of SOURCE_IDS) {
      const value = source.proxyRules[id]
      if (typeof value === 'string' && value.trim()) proxyRules[id] = value.trim()
    }
  }
  return {
    proxyMode:
      source.proxyMode === 'custom' || source.proxyMode === 'off' || source.proxyMode === 'system'
        ? source.proxyMode
        : 'system',
    proxyUrl: typeof source.proxyUrl === 'string' ? source.proxyUrl : 'http://127.0.0.1:7890',
    proxyRules,
    downloadDir: typeof source.downloadDir === 'string' ? source.downloadDir : '',
    resolverUrl: typeof source.resolverUrl === 'string' ? source.resolverUrl : '',
    autoResolveOnImport: source.autoResolveOnImport !== false,
    videoLoadMode: source.videoLoadMode === 'detail' ? 'detail' : 'click',
    autoCheckUpdates: source.autoCheckUpdates !== false,
    autoLockMinutes: normalizeAutoLockMinutes(source.autoLockMinutes),
    xYtdlpPath: typeof source.xYtdlpPath === 'string' ? source.xYtdlpPath : '',
    xFfmpegPath: typeof source.xFfmpegPath === 'string' ? source.xFfmpegPath : '',
    lanServerEnabled: source.lanServerEnabled === true,
    lanServerPort:
      typeof source.lanServerPort === 'number' && Number.isInteger(source.lanServerPort) && source.lanServerPort >= 1024 && source.lanServerPort <= 65535
        ? source.lanServerPort
        : 17890,
  }
}

function readAccessRecord(): WebAccessRecord | null {
  const raw = readStorage<unknown>(ACCESS_KEY)
  if (raw === undefined) return null
  if (!isWebAccessRecord(raw)) {
    throw new Error('访问密码记录格式无效，请检查或恢复浏览器本地存储中的访问密码记录')
  }
  return raw
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function createDemoDownload(request: DownloadRequest, jobId: string): DownloadJob {
  const now = new Date().toISOString()
  return {
    id: jobId,
    itemId: request.itemId,
    url: request.url,
    suggestedName: request.suggestedName,
    source: request.source,
    kind: request.kind,
    status: 'queued',
    bytesDownloaded: 0,
    totalBytes: request.kind === 'magnet' ? new Blob([magnetText(request.url)]).size : 18 * 1024 * 1024,
    speedBps: 0,
    createdAt: now,
    updatedAt: now,
  }
}

function magnetText(uri: string): string {
  const magnet = parseMagnet(uri)
  return `${magnet?.uri || uri}\n`
}

function safeFileName(name: string): string {
  const replaced = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^\.+/, '').trim()
  return (replaced || 'vv-download').slice(0, 120)
}

/** Browser-only backend: localStorage persistence and visible download progress simulation. */
function createWebBackend(): VvBackend {
  const listeners = new Set<(job: DownloadJob) => void>()
  const jobs = new Map<string, DownloadJob>()
  const timers = new Map<string, ReturnType<typeof setInterval>>()

  const emit = (job: DownloadJob) => {
    jobs.set(job.id, job)
    for (const listener of listeners) listener({ ...job })
  }

  const finishMagnet = (job: DownloadJob) => {
    try {
      const text = magnetText(job.url)
      const blob = new Blob([text], { type: 'application/x-bittorrent;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      const stem = job.suggestedName
        .replace(/\.magnet$/i, '')
        .replace(/\.[a-z0-9]+$/i, '')
        .trim() || 'vv-download'
      anchor.download = safeFileName(`${stem}.magnet`)
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      setTimeout(() => URL.revokeObjectURL(url), 2000)
      emit({
        ...job,
        status: 'completed',
        bytesDownloaded: blob.size,
        totalBytes: blob.size,
        speedBps: 0,
        updatedAt: new Date().toISOString(),
      })
    } catch (error) {
      emit({
        ...job,
        status: 'failed',
        error: error instanceof Error ? error.message : '浏览器阻止了磁力文件保存',
        updatedAt: new Date().toISOString(),
      })
    }
  }

  return {
    kind: 'web',

    async loadLibrary() {
      const raw = readStorage<unknown>(LIBRARY_KEY)
      return raw === undefined ? null : normalizeLibrary(raw)
    },

    async saveLibrary(items) {
      try {
        window.localStorage.setItem(LIBRARY_KEY, JSON.stringify(items))
      } catch {
        throw new Error('浏览器本地存储空间不足，请先在设置中导出并清理项目')
      }
    },

    async loadSettings() {
      const raw = readStorage<unknown>(SETTINGS_KEY)
      return raw === undefined ? null : normalizeSettings(raw)
    },

    async saveSettings(settings) {
      writeStorage(SETTINGS_KEY, JSON.stringify(settings))
    },

    async resolveUrl(input) {
      await delay(220)
      return resolveLinkLocally(normalizeLinkInput(input))
    },

    async javdbLookup() {
      throw new Error('浏览器预览不支持番号查询，请使用桌面端。')
    },

    async getHlsProxyUrl(url) {
      return url
    },

    async getXStatus() {
      return {
        cookieSaved: false,
        cookieCount: 0,
        hasAuthToken: false,
        hasCt0: false,
        ytdlpAvailable: false,
        ytdlpPath: '',
        ytdlpVersion: null,
        ffmpegAvailable: false,
        ffmpegPath: '',
        ffmpegVersion: null,
      }
    },

    async saveXCookies(_input) {
      throw new Error('浏览器预览不支持保存 X Cookie，请使用桌面端')
    },

    async clearXCookies() {
      throw new Error('浏览器预览不支持清除 X Cookie，请使用桌面端')
    },

    async importXCookiesFromBrowser(_browser) {
      throw new Error('浏览器预览不支持从浏览器读取 X Cookie，请使用桌面端')
    },

    async getInstagramCookieStatus() {
      return {
        cookieSaved: false,
        cookieCount: 0,
        hasSessionId: false,
        hasCsrftoken: false,
      }
    },

    async saveInstagramCookies(_input) {
      throw new Error('浏览器预览不支持保存 Instagram Cookie，请使用桌面端')
    },

    async clearInstagramCookies() {
      throw new Error('浏览器预览不支持清除 Instagram Cookie，请使用桌面端')
    },

    async importInstagramCookiesFromBrowser(_browser) {
      throw new Error('浏览器预览不支持从浏览器读取 Instagram Cookie，请使用桌面端')
    },

    async getTelegramStatus() {
      return { configured: false, hasSession: false, authorized: false, stage: 'idle' as const }
    },

    async requestTelegramCode(_input) {
      throw new Error('浏览器预览不支持 Telegram 登录，请使用桌面端')
    },

    async submitTelegramCode(_code) {
      throw new Error('浏览器预览不支持 Telegram 登录，请使用桌面端')
    },

    async submitTelegramPassword(password) {
      throw new Error('浏览器预览不支持 Telegram 登录，请使用桌面端')
    },

    async logoutTelegram() {
      throw new Error('浏览器预览不支持 Telegram 登录，请使用桌面端')
    },

    async downloadXTool(_tool) {
      throw new Error('浏览器预览不支持下载 X 工具，请使用桌面端')
    },

    async subscribeXToolProgress() {
      return () => {}
    },

    async accessConfigured() {
      return readAccessRecord() !== null
    },

    async setupAccess(password) {
      if (readAccessRecord() !== null) throw new Error('访问密码已经设置，请输入当前密码后修改。')
      const record = await createWebAccessRecord(password)
      writeStorage(ACCESS_KEY, JSON.stringify(record))
    },

    async unlockAccess(password) {
      const record = readAccessRecord()
      if (!record || !(await verifyWebAccessRecord(record, password))) {
        throw new Error('密码不正确，请再试一次')
      }
    },

    async changeAccessPassword(currentPassword, newPassword) {
      const record = readAccessRecord()
      if (!record || !(await verifyWebAccessRecord(record, currentPassword))) {
        throw new Error('当前密码不正确')
      }
      const next: WebAccessRecord = await createWebAccessRecord(newPassword)
      writeStorage(ACCESS_KEY, JSON.stringify(next))
    },

    async hiddenVaultStatus() {
      throw new Error('浏览器预览不支持隐藏项目，请使用桌面端')
    },

    async hiddenVaultSetup() {
      throw new Error('浏览器预览不支持隐藏项目，请使用桌面端')
    },

    async hiddenVaultUnlock() {
      throw new Error('浏览器预览不支持隐藏项目，请使用桌面端')
    },

    async hiddenVaultList() {
      throw new Error('浏览器预览不支持隐藏项目，请使用桌面端')
    },

    async hiddenVaultLock() {
      throw new Error('浏览器预览不支持隐藏项目，请使用桌面端')
    },

    async hiddenVaultAdd() {
      throw new Error('浏览器预览不支持隐藏项目，请使用桌面端')
    },

    async hiddenVaultRemove() {
      throw new Error('浏览器预览不支持隐藏项目，请使用桌面端')
    },

    async hiddenVaultRecover() {
      throw new Error('浏览器预览不支持隐藏项目，请使用桌面端')
    },

    async pickDirectory() {
      throw new Error('浏览器预览无法打开文件夹选择器，请直接填写绝对路径')
    },

    async getNetworkInfo(source) {
      await delay(160)
      return {
        reachable: true,
        ip: '203.0.113.42',
        region: '中国 广东 深圳 电信',
        latencyMs: 28,
        route: 'system',
        source,
        error: null,
      }
    },

    async listDownloads() {
      return [...jobs.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    },

    async startDownload(request) {
      const job = createDemoDownload(request, newIdSafe())
      emit(job)
      await delay(180)

      // The preview can be cancelled or removed while it is still queued.
      // Never let the delayed start overwrite that terminal decision.
      const current = jobs.get(job.id)
      if (!current) {
        return {
          ...job,
          status: 'cancelled',
          error: '下载任务已被移除',
          speedBps: 0,
          updatedAt: new Date().toISOString(),
        }
      }
      if (current.status !== 'queued') return current

      if (request.kind === 'magnet') {
        finishMagnet(current)
        return jobs.get(job.id) ?? current
      }

      const downloading: DownloadJob = {
        ...current,
        status: 'downloading',
        speedBps: 1.6 * 1024 * 1024,
        updatedAt: new Date().toISOString(),
      }
      emit(downloading)

      const timer = setInterval(() => {
        const current = jobs.get(job.id)
        if (!current || current.status !== 'downloading') {
          const activeTimer = timers.get(job.id)
          if (activeTimer) clearInterval(activeTimer)
          timers.delete(job.id)
          return
        }
        const total = current.totalBytes || 18 * 1024 * 1024
        const nextBytes = Math.min(total, current.bytesDownloaded + 0.7 * 1024 * 1024)
        const done = nextBytes >= total
        emit({
          ...current,
          status: done ? 'completed' : 'downloading',
          bytesDownloaded: nextBytes,
          totalBytes: total,
          speedBps: done ? 0 : 1.4 * 1024 * 1024,
          updatedAt: new Date().toISOString(),
        })
        if (done) {
          const activeTimer = timers.get(job.id)
          if (activeTimer) clearInterval(activeTimer)
          timers.delete(job.id)
        }
      }, 600)
      timers.set(job.id, timer)
      return jobs.get(job.id) ?? downloading
    },

    async cancelDownload(id) {
      const job = jobs.get(id)
      const timer = timers.get(id)
      if (timer) clearInterval(timer)
      timers.delete(id)
      if (job && (job.status === 'queued' || job.status === 'downloading')) {
        emit({ ...job, status: 'cancelled', speedBps: 0, updatedAt: new Date().toISOString() })
      }
    },

    async removeDownload(id, _deleteFile) {
      const timer = timers.get(id)
      if (timer) clearInterval(timer)
      timers.delete(id)
      jobs.delete(id)
    },

    async deleteLocalFile(_path) {
      // Browser preview has no real local filesystem to touch.
    },

    async subscribeDownloads(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },

    async openExternal(url) {
      const opened = window.open(url, '_blank', 'noopener,noreferrer')
      if (!opened) throw new Error('浏览器阻止了新窗口，请检查弹窗设置')
    },

    async revealPath(_path) {
      throw new Error('浏览器演示模式无法打开本地文件夹')
    },

    async getAppVersion() {
      return packageJson.version
    },

    async checkForUpdate() {
      throw new Error('浏览器预览不支持在线更新，请在已安装的桌面端中使用')
    },

    async installUpdate(_version) {
      throw new Error('浏览器预览不支持在线更新，请在已安装的桌面端中使用')
    },

    async subscribeUpdateProgress() {
      return () => {}
    },
  }
}

function newIdSafe(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID()
  return `vv-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

const REMOTE_READ_ONLY = '局域网浏览器仅可查看和播放，请回到运行 VV 的电脑上修改'

async function remoteJson<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers)
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json')
  }
  let response: Response
  try {
    response = await fetch(path, {
      ...init,
      credentials: 'same-origin',
      headers,
    })
  } catch {
    throw new Error('无法连接到运行 VV 的电脑，请确认电脑端仍开启局域网访问')
  }
  let payload: unknown = null
  try {
    payload = await response.json()
  } catch {
    // 下面按状态码给出错误信息。
  }
  if (!response.ok) {
    const message =
      payload && typeof payload === 'object' && typeof (payload as { error?: unknown }).error === 'string'
        ? (payload as { error: string }).error
        : response.status === 401
          ? '需要输入访问密码后继续使用'
          : '局域网服务返回错误（' + response.status + '）'
    throw new Error(message)
  }
  return payload as T
}

/** 由桌面端内的局域网服务返回的只读页面。 */
export function createRemoteBackend(): VvBackend {
  return {
    kind: 'remote',

    async loadLibrary() {
      const library = normalizeLibrary(await remoteJson<unknown>('/api/library'))
      // Resolve relative media endpoints against this LAN origin so players never treat them as local files.
      const origin = window.location.origin
      return library.map((item) => {
        if (!item.playbackUrl?.startsWith('/api/media/')) return item
        return { ...item, playbackUrl: new URL(item.playbackUrl, origin).toString() }
      })
    },

    async saveLibrary() {
      throw new Error(REMOTE_READ_ONLY)
    },

    async loadSettings() {
      // 访问保护、下载与代理等设置只属于运行服务的那台电脑。
      return mergeSettings({ lanServerEnabled: false, lanServerPort: 17890 })
    },

    async saveSettings() {
      throw new Error(REMOTE_READ_ONLY)
    },

    async resolveUrl() {
      throw new Error(REMOTE_READ_ONLY)
    },

    async javdbLookup() {
      throw new Error(REMOTE_READ_ONLY)
    },

    async getHlsProxyUrl(url, source, referer) {
      const result = await remoteJson<{ url?: unknown }>('/api/hls', {
        method: 'POST',
        body: JSON.stringify({ url, source, referer }),
      })
      if (typeof result.url !== 'string') throw new Error('局域网视频代理返回了无效地址')
      return result.url
    },

    async getXStatus() {
      return {
        cookieSaved: false, cookieCount: 0, hasAuthToken: false, hasCt0: false,
        ytdlpAvailable: false, ytdlpPath: '', ytdlpVersion: null,
        ffmpegAvailable: false, ffmpegPath: '', ffmpegVersion: null,
      }
    },
    async saveXCookies() { throw new Error(REMOTE_READ_ONLY) },
    async clearXCookies() { throw new Error(REMOTE_READ_ONLY) },
    async importXCookiesFromBrowser() { throw new Error(REMOTE_READ_ONLY) },
    async getInstagramCookieStatus() {
      return { cookieSaved: false, cookieCount: 0, hasSessionId: false, hasCsrftoken: false }
    },
    async saveInstagramCookies() { throw new Error(REMOTE_READ_ONLY) },
    async clearInstagramCookies() { throw new Error(REMOTE_READ_ONLY) },
    async importInstagramCookiesFromBrowser() { throw new Error(REMOTE_READ_ONLY) },
    async getTelegramStatus() {
      return { configured: false, hasSession: false, authorized: false, stage: 'idle' as const }
    },
    async requestTelegramCode() { throw new Error(REMOTE_READ_ONLY) },
    async submitTelegramCode() { throw new Error(REMOTE_READ_ONLY) },
    async submitTelegramPassword() { throw new Error(REMOTE_READ_ONLY) },
    async logoutTelegram() { throw new Error(REMOTE_READ_ONLY) },
    async downloadXTool() { throw new Error(REMOTE_READ_ONLY) },
    async subscribeXToolProgress() { return () => {} },

    async accessConfigured() {
      return true
    },
    async accessSessionActive() {
      const result = await remoteJson<{ authenticated?: unknown }>('/api/session')
      return result.authenticated === true
    },
    async setupAccess() { throw new Error(REMOTE_READ_ONLY) },
    async unlockAccess(password) {
      await remoteJson('/api/login', { method: 'POST', body: JSON.stringify({ password }) })
    },
    async changeAccessPassword() { throw new Error(REMOTE_READ_ONLY) },
    async logoutAccess() {
      await remoteJson('/api/logout', { method: 'POST' })
    },

    async hiddenVaultStatus() { throw new Error(REMOTE_READ_ONLY) },
    async hiddenVaultSetup() { throw new Error(REMOTE_READ_ONLY) },
    async hiddenVaultUnlock() { throw new Error(REMOTE_READ_ONLY) },
    async hiddenVaultList() { throw new Error(REMOTE_READ_ONLY) },
    async hiddenVaultLock() { throw new Error(REMOTE_READ_ONLY) },
    async hiddenVaultAdd() { throw new Error(REMOTE_READ_ONLY) },
    async hiddenVaultRemove() { throw new Error(REMOTE_READ_ONLY) },
    async hiddenVaultRecover() { throw new Error(REMOTE_READ_ONLY) },
    async pickDirectory() { throw new Error(REMOTE_READ_ONLY) },
    async listDownloads() { return [] },
    async getNetworkInfo() { throw new Error(REMOTE_READ_ONLY) },
    async startDownload() { throw new Error(REMOTE_READ_ONLY) },
    async cancelDownload() { throw new Error(REMOTE_READ_ONLY) },
    async removeDownload() { throw new Error(REMOTE_READ_ONLY) },
    async deleteLocalFile() { throw new Error(REMOTE_READ_ONLY) },
    async subscribeDownloads() { return () => {} },
    async openExternal(url) {
      const opened = window.open(url, '_blank', 'noopener,noreferrer')
      if (!opened) throw new Error('浏览器阻止了新窗口，请检查弹窗设置')
    },
    async revealPath() { throw new Error(REMOTE_READ_ONLY) },
    async getAppVersion() {
      return (await remoteJson<{ version?: unknown }>('/api/meta')).version as string
    },
    async checkForUpdate() { return null },
    async installUpdate() { throw new Error(REMOTE_READ_ONLY) },
    async subscribeUpdateProgress() { return () => {} },
  }
}

/** Tauri backend talks to the Rust commands and listens to download progress events. */
function createTauriBackend(): VvBackend {
  const invoke = async <T>(cmd: string, args?: Record<string, unknown>): Promise<T> => {
    const api = await import('@tauri-apps/api/core')
    return api.invoke<T>(cmd, args)
  }

  return {
    kind: 'tauri',

    async loadLibrary() {
      const raw = await invoke<unknown>('load_library')
      return raw === null ? null : normalizeLibrary(raw)
    },

    async saveLibrary(items) {
      await invoke('save_library', { items })
    },

    async loadSettings() {
      const raw = await invoke<unknown>('load_settings')
      return raw === null ? null : normalizeSettings(raw)
    },

    async saveSettings(settings) {
      await invoke('save_settings', { settings })
    },

    async resolveUrl(input) {
      return invoke<ResolveResult>('resolve_url', { input: normalizeLinkInput(input) })
    },

    async inspectMagnet(input) {
      return invoke<MagnetContent>('inspect_magnet', { input: normalizeLinkInput(input) })
    },

    async javdbLookup(input) {
      return invoke<JavdbLookup>('javdb_lookup', { input })
    },

    async getHlsProxyUrl(url, source, referer) {
      return invoke<string>('hls_proxy_url', { url, source, referer: referer ?? null })
    },

    mediaCache: {
      async fetch(url, source, referer) {
        return invoke<MediaCacheEntry>('media_cache_fetch', {
          url,
          source,
          referer: referer ?? null,
        })
      },
      async lookup(url) {
        return invoke<MediaCacheEntry | null>('media_cache_lookup', { url })
      },
      async stats() {
        return invoke<MediaCacheStats>('media_cache_stats')
      },
      async clear() {
        return invoke<MediaCacheStats>('media_cache_clear')
      },
      async fileUrl(path) {
        const { convertFileSrc } = await import('@tauri-apps/api/core')
        return convertFileSrc(path)
      },
    },

    async databaseInfo() {
      return invoke<DatabaseInfo>('database_info')
    },

    async databaseListBackups() {
      return invoke<BackupInfo[]>('database_list_backups')
    },

    async databaseCreateBackup() {
      return invoke<BackupInfo>('database_create_backup')
    },

    async databaseDeleteBackup(name) {
      await invoke('database_delete_backup', { name })
    },

    async databaseRestoreBackup(name) {
      return invoke<RestoreResult>('database_restore_backup', { name })
    },

    async exportSqlFile() {
      return invoke<SqlExportResult | null>('export_sql_file')
    },

    async importSqlFile() {
      return invoke<SqlImportResult | null>('import_sql_file')
    },

    async getXStatus() {
      return invoke<XStatus>('x_status')
    },

    async saveXCookies(input) {
      return invoke<XStatus>('x_save_cookies', { input })
    },

    async clearXCookies() {
      return invoke<XStatus>('x_clear_cookies')
    },

    async importXCookiesFromBrowser(browser) {
      return invoke<XStatus>('x_import_browser_cookies', { browser })
    },

    async getInstagramCookieStatus() {
      return invoke<InstagramCookieStatus>('instagram_cookie_status')
    },

    async saveInstagramCookies(input) {
      return invoke<InstagramCookieStatus>('instagram_save_cookies', { input })
    },

    async clearInstagramCookies() {
      return invoke<InstagramCookieStatus>('instagram_clear_cookies')
    },

    async importInstagramCookiesFromBrowser(browser) {
      return invoke<InstagramCookieStatus>('instagram_import_browser_cookies', { browser })
    },

    async getTelegramStatus() {
      return invoke<TelegramStatus>('telegram_status')
    },

    async requestTelegramCode(input) {
      return invoke<TelegramStatus>('telegram_request_code', { input })
    },

    async submitTelegramCode(code) {
      return invoke<TelegramStatus>('telegram_submit_code', { input: { code } })
    },

    async submitTelegramPassword(password) {
      return invoke<TelegramStatus>('telegram_submit_password', { input: { password } })
    },

    async logoutTelegram() {
      return invoke<TelegramStatus>('telegram_logout')
    },

    async downloadXTool(tool) {
      return invoke<XStatus>('x_download_tool', { tool })
    },

    async subscribeXToolProgress(listener) {
      const { listen } = await import('@tauri-apps/api/event')
      return listen<XToolProgressEvent>('x://tool-download', (event) => listener(event.payload))
    },

    async accessConfigured() {
      return invoke<boolean>('access_has_password')
    },

    async setupAccess(password) {
      await invoke('access_setup', { password })
    },

    async unlockAccess(password) {
      await invoke('access_unlock', { password })
    },

    async changeAccessPassword(currentPassword, newPassword) {
      await invoke('access_change_password', { currentPassword, newPassword })
    },

    async lanAccessStatus() {
      return invoke<LanAccessStatus>('lan_access_status')
    },

    async lanAccessStart(port) {
      return invoke<LanAccessStatus>('lan_access_start', { port })
    },

    async lanAccessStop() {
      return invoke<LanAccessStatus>('lan_access_stop')
    },

    async hiddenVaultStatus() {
      return invoke<HiddenVaultStatus>('hidden_vault_status')
    },

    async hiddenVaultSetup(password, confirmation) {
      return invoke<HiddenVaultSetupResult>('hidden_vault_setup', { password, confirmation })
    },

    async hiddenVaultUnlock(password) {
      return invoke<HiddenVaultView>('hidden_vault_unlock', { password })
    },

    async hiddenVaultList() {
      return invoke<HiddenVaultView>('hidden_vault_list')
    },

    async hiddenVaultLock() {
      return invoke<HiddenVaultStatus>('hidden_vault_lock')
    },

    async hiddenVaultAdd(item) {
      return invoke<HiddenVaultView>('hidden_vault_add', { item })
    },

    async hiddenVaultRemove(id) {
      return invoke<HiddenVaultView>('hidden_vault_remove', { id })
    },

    async hiddenVaultRecover(recoveryCode, newPassword, confirmation) {
      return invoke<HiddenVaultView>('hidden_vault_recover', { recoveryCode, newPassword, confirmation })
    },

    async pickDirectory(defaultPath) {
      return invoke<string | null>('pick_directory', { defaultPath: defaultPath || null })
    },

    async getNetworkInfo(source) {
      return invoke<NetworkInfo>('network_status', { source })
    },

    async listDownloads() {
      return invoke<DownloadJob[]>('list_downloads')
    },

    async startDownload(request) {
      return invoke<DownloadJob>('start_download', { request })
    },

    async cancelDownload(id) {
      await invoke('cancel_download', { id })
    },

    async removeDownload(id, deleteFile) {
      await invoke('remove_download', { id, deleteFile })
    },

    async deleteLocalFile(path) {
      await invoke('delete_local_file', { path })
    },

    async resolveLocalMedia(path) {
      return invoke<string>('resolve_local_media', { path })
    },

    async subscribeDownloads(listener) {
      const { listen } = await import('@tauri-apps/api/event')
      return listen<DownloadJob>('download://update', (event) => listener(event.payload))
    },

    async openExternal(url) {
      await invoke('open_external', { url })
    },

    async revealPath(path) {
      await invoke('reveal_path', { path })
    },

    async getAppVersion() {
      const { getVersion } = await import('@tauri-apps/api/app')
      return getVersion()
    },

    async checkForUpdate() {
      return invoke<UpdateInfo | null>('check_for_update')
    },

    async installUpdate(version) {
      await invoke('install_update', { version })
    },

    async subscribeUpdateProgress(listener) {
      const { listen } = await import('@tauri-apps/api/event')
      return listen<UpdateProgressEvent>('updater://update', (event) => listener(event.payload))
    },
  }
}

let cached: VvBackend | null = null

/**
 * 在线示例「重置示例」使用：只清除浏览器里的资料库记录（保留主题等偏好）。
 * 刷新后资料库会重新灌入示例数据。桌面端不会走到这里。
 */
export function resetWebLibraryForDemo(): void {
  if (isTauriRuntime()) return
  try {
    window.localStorage.removeItem(LIBRARY_KEY)
  } catch {
    // 存储不可用时无需额外处理，页面刷新后 store 会进入正常的错误提示。
  }
}

export function getBackend(): VvBackend {
  if (!cached) {
    const lanClient = typeof window !== 'undefined' && (window as Window & { __VV_LAN_CLIENT__?: boolean }).__VV_LAN_CLIENT__ === true
    cached = lanClient ? createRemoteBackend() : isTauriRuntime() ? createTauriBackend() : createWebBackend()
  }
  return cached
}

/** Re-exported for components and stores that want a local placeholder without network. */
export { resolveLinkLocally }
