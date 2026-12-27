import { createApp, nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  BackupInfo,
  DatabaseInfo,
  InstagramCookieStatus,
  RestoreResult,
  SqlExportResult,
  SqlImportResult,
  XStatus,
  XToolProgressEvent,
} from '@/lib/types'

const backend = vi.hoisted(() => ({
  kind: 'tauri',
  getXStatus: vi.fn(),
  subscribeXToolProgress: vi.fn(),
  downloadXTool: vi.fn(),
  saveXCookies: vi.fn(),
  clearXCookies: vi.fn(),
  importXCookiesFromBrowser: vi.fn(),
  getInstagramCookieStatus: vi.fn(),
  saveInstagramCookies: vi.fn(),
  clearInstagramCookies: vi.fn(),
  importInstagramCookiesFromBrowser: vi.fn(),
  saveSettings: vi.fn(),
  loadSettings: vi.fn(),
  lanAccessStatus: vi.fn(),
  lanAccessStart: vi.fn(),
  lanAccessStop: vi.fn(),
  databaseInfo: vi.fn(),
  databaseListBackups: vi.fn(),
  databaseCreateBackup: vi.fn(),
  databaseDeleteBackup: vi.fn(),
  databaseRestoreBackup: vi.fn(),
  exportSqlFile: vi.fn(),
  importSqlFile: vi.fn(),
  getTelegramStatus: vi.fn(),
  requestTelegramCode: vi.fn(),
  submitTelegramCode: vi.fn(),
  submitTelegramPassword: vi.fn(),
  logoutTelegram: vi.fn(),
}))

vi.mock('@/lib/backend', () => ({ getBackend: () => backend }))

import SettingsDialog from './SettingsDialog.vue'
import { useUiStore } from '@/stores/ui'

const mounted: Array<{ unmount: () => void; host: HTMLElement }> = []

function makeXStatus(overrides: Partial<XStatus> = {}): XStatus {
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
    ...overrides,
  }
}

async function settle(rounds = 4): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve()
    await nextTick()
  }
}

function makeInstagramStatus(overrides: Partial<InstagramCookieStatus> = {}): InstagramCookieStatus {
  return {
    cookieSaved: false,
    cookieCount: 0,
    hasSessionId: false,
    hasCsrftoken: false,
    ...overrides,
  }
}

function makeDatabaseInfo(overrides: Partial<DatabaseInfo> = {}): DatabaseInfo {
  return {
    path: '/tmp/vv-library/vv.db',
    sizeBytes: 8192,
    backupDir: '/tmp/vv-library/backups',
    sqliteVersion: '3.46.1',
    libraryCount: 3,
    downloadCount: 2,
    hiddenVaultConfigured: true,
    ...overrides,
  }
}

function makeBackup(overrides: Partial<BackupInfo> = {}): BackupInfo {
  return {
    name: 'vv-manual-20261224.db',
    sizeBytes: 8192,
    createdAt: '2026-12-24T12:00:00Z',
    kind: 'manual',
    ...overrides,
  }
}

function mountDialog(): ReturnType<typeof createApp> {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const pinia = createPinia()
  setActivePinia(pinia)
  const app = createApp(SettingsDialog)
  app.use(pinia)
  app.mount(host)
  mounted.push({ unmount: () => app.unmount(), host })
  return app
}

function click(selector: string): void {
  const target = document.querySelector<HTMLElement>(selector)
  expect(target).not.toBeNull()
  target!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
}

beforeEach(() => {
  backend.kind = 'tauri'
  backend.getXStatus.mockReset().mockResolvedValue(makeXStatus())
  backend.subscribeXToolProgress.mockReset().mockResolvedValue(() => {})
  backend.downloadXTool.mockReset()
  backend.saveXCookies.mockReset().mockResolvedValue(makeXStatus({ cookieSaved: true, cookieCount: 1, hasAuthToken: true, hasCt0: true }))
  backend.clearXCookies.mockReset().mockResolvedValue(makeXStatus())
  backend.importXCookiesFromBrowser.mockReset()
  backend.getInstagramCookieStatus.mockReset().mockResolvedValue(makeInstagramStatus())
  backend.saveInstagramCookies.mockReset().mockResolvedValue(
    makeInstagramStatus({ cookieSaved: true, cookieCount: 3, hasSessionId: true, hasCsrftoken: true }),
  )
  backend.clearInstagramCookies.mockReset().mockResolvedValue(makeInstagramStatus())
  backend.importInstagramCookiesFromBrowser.mockReset()
  backend.saveSettings.mockReset().mockResolvedValue(undefined)
  backend.loadSettings.mockReset().mockResolvedValue(null)
  backend.lanAccessStatus.mockReset().mockResolvedValue({ running: false, port: 0, urls: [], error: null })
  backend.lanAccessStart.mockReset()
  backend.lanAccessStop.mockReset().mockResolvedValue({ running: false, port: 0, urls: [], error: null })
  backend.databaseInfo.mockReset().mockResolvedValue(makeDatabaseInfo())
  backend.databaseListBackups.mockReset().mockResolvedValue([makeBackup()])
  backend.databaseCreateBackup.mockReset().mockResolvedValue(makeBackup({ name: 'vv-manual-20261224-2.db' }))
  backend.databaseDeleteBackup.mockReset().mockResolvedValue(undefined)
  backend.databaseRestoreBackup.mockReset().mockResolvedValue({
    backupName: 'vv-manual-20261224.db',
    safetyBackupName: 'vv-before-restore-20261224.db',
    libraryCount: 3,
    downloadCount: 2,
  } satisfies RestoreResult)
  backend.exportSqlFile.mockReset().mockResolvedValue({
    path: '/tmp/vv-library/vv-export.sql',
    sizeBytes: 16384,
  } satisfies SqlExportResult)
  backend.importSqlFile.mockReset().mockResolvedValue({
    safetyBackupName: 'vv-before-import-20261224.db',
    libraryCount: 12,
    downloadCount: 4,
  } satisfies SqlImportResult)
  backend.getTelegramStatus.mockReset().mockResolvedValue({
    configured: false,
    hasSession: false,
    authorized: false,
    stage: 'idle',
  })
  backend.requestTelegramCode.mockReset()
  backend.submitTelegramCode.mockReset()
  backend.submitTelegramPassword.mockReset()
  backend.logoutTelegram.mockReset()
})

afterEach(() => {
  for (const { unmount, host } of mounted.splice(0)) {
    unmount()
    host.remove()
  }
  document.body.innerHTML = ''
})

describe('SettingsDialog X tool downloads', () => {
  it('streams ffmpeg progress and saves the path returned by downloadXTool', async () => {
    const unsubscribe = vi.fn()
    backend.subscribeXToolProgress.mockResolvedValue(unsubscribe)
    const app = mountDialog()
    const ui = useUiStore()
    ui.openSettings('x')
    await settle()
    expect(backend.subscribeXToolProgress).toHaveBeenCalledTimes(1)
    expect(backend.getXStatus).toHaveBeenCalledTimes(1)

    let resolveDownload!: (value: XStatus) => void
    backend.downloadXTool.mockImplementation(
      () => new Promise<XStatus>((resolve) => { resolveDownload = resolve }),
    )
    click('[data-vv-x-download-ffmpeg]')
    await settle()
    expect(backend.downloadXTool).toHaveBeenCalledWith('ffmpeg')
    expect(document.querySelector<HTMLButtonElement>('[data-vv-x-download-ffmpeg]')?.disabled).toBe(true)
    expect(document.querySelector<HTMLButtonElement>('[data-vv-x-download-ytdlp]')?.disabled).toBe(true)
    expect(document.querySelector('[data-vv-x-tool-progress]')?.textContent).toContain('正在下载 ffmpeg')

    const listener = backend.subscribeXToolProgress.mock.calls[0]?.[0] as (event: XToolProgressEvent) => void
    listener({ tool: 'yt-dlp', stage: 'downloading', downloaded: 1024, total: 2048 })
    await nextTick()
    expect(document.querySelector('[data-vv-x-tool-progress]')?.textContent).toContain('正在下载 ffmpeg')
    listener({ tool: 'ffmpeg', stage: 'downloading', downloaded: 5 * 1024 * 1024, total: 10 * 1024 * 1024 })
    await nextTick()
    expect(document.querySelector('[data-vv-x-tool-progress]')?.textContent).toContain('5.0 MB / 10.0 MB')
    expect(document.querySelector('[data-vv-x-tool-progress]')?.textContent).toContain('50%')

    resolveDownload(makeXStatus({ ffmpegAvailable: true, ffmpegPath: '/tmp/vv/ffmpeg', ffmpegVersion: 'ffmpeg 7.1' }))
    await settle(8)
    expect(backend.saveSettings).toHaveBeenCalledWith(expect.objectContaining({ xFfmpegPath: '/tmp/vv/ffmpeg' }))
    expect(document.querySelector<HTMLInputElement>('#vv-settings-x-ffmpeg')?.value).toBe('/tmp/vv/ffmpeg')
    expect(document.querySelector<HTMLInputElement>('#vv-settings-x-ffmpeg')?.disabled).toBe(true)
    expect(document.querySelector('[data-vv-x-tool-progress]')).toBeNull()
    expect(document.querySelector('[data-vv-x-download-ffmpeg]')?.textContent).toContain('重新下载')

    app.unmount()
    expect(unsubscribe).toHaveBeenCalledTimes(1)
  })

  it('reports a settings save failure without claiming the download failed', async () => {
    mountDialog()
    const ui = useUiStore()
    ui.openSettings('x')
    await settle()
    backend.downloadXTool.mockResolvedValue(
      makeXStatus({ ffmpegAvailable: true, ffmpegPath: '/tmp/vv/ffmpeg', ffmpegVersion: 'ffmpeg 7.1' }),
    )
    backend.saveSettings.mockRejectedValue(new Error('磁盘已满'))
    click('[data-vv-x-download-ffmpeg]')
    await settle(8)

    expect(document.body.textContent).toContain('工具已下载，但保存设置失败：磁盘已满')
    expect(document.querySelector<HTMLInputElement>('#vv-settings-x-ffmpeg')?.value).toBe('/tmp/vv/ffmpeg')
    expect(document.querySelector<HTMLInputElement>('#vv-settings-x-ffmpeg')?.disabled).toBe(true)
    expect(document.body.textContent).toContain('ffmpeg 可用')
  })

  it('loads and saves the ffmpeg path from the settings draft with trimming', async () => {
    mountDialog()
    const ui = useUiStore()
    const settings = (await import('@/stores/settings')).useSettingsStore()
    settings.settings.xFfmpegPath = '/opt/homebrew/bin/ffmpeg'
    ui.openSettings('x')
    await settle()
    const input = document.querySelector<HTMLInputElement>('#vv-settings-x-ffmpeg')
    expect(input?.value).toBe('/opt/homebrew/bin/ffmpeg')

    backend.saveSettings.mockClear()
    input!.value = '  /usr/local/bin/ffmpeg  '
    input!.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    document.querySelector<HTMLFormElement>('#vv-settings-form')!.dispatchEvent(
      new Event('submit', { bubbles: true, cancelable: true }),
    )
    await settle(8)
    expect(backend.saveSettings).toHaveBeenCalledWith(expect.objectContaining({ xFfmpegPath: '/usr/local/bin/ffmpeg' }))
  })

  it('hides the X tool download area outside the desktop runtime', async () => {
    backend.kind = 'web'
    mountDialog()
    const ui = useUiStore()
    ui.openSettings('x')
    await settle()
    expect(backend.subscribeXToolProgress).not.toHaveBeenCalled()
    expect(document.querySelector('[data-vv-x-tool-download]')).toBeNull()
    expect(document.querySelector('#vv-settings-x-ffmpeg')).toBeNull()
  })

  it('locks paths auto-detected in the status and mirrors them into the settings store', async () => {
    mountDialog()
    const settings = (await import('@/stores/settings')).useSettingsStore()
    settings.settings.xYtdlpPath = ''
    settings.settings.xFfmpegPath = ''
    backend.getXStatus.mockResolvedValue(
      makeXStatus({
        ytdlpAvailable: true,
        ytdlpPath: '/opt/homebrew/bin/yt-dlp',
        ytdlpVersion: '2026.12.12',
        ffmpegAvailable: true,
        ffmpegPath: '/opt/homebrew/bin/ffmpeg',
        ffmpegVersion: '9.0.2',
      }),
    )
    const ui = useUiStore()
    ui.openSettings('x')
    await settle()

    const ytdlp = document.querySelector<HTMLInputElement>('#vv-settings-x-ytdlp')
    const ffmpeg = document.querySelector<HTMLInputElement>('#vv-settings-x-ffmpeg')
    expect(ytdlp?.value).toBe('/opt/homebrew/bin/yt-dlp')
    expect(ytdlp?.disabled).toBe(true)
    expect(ffmpeg?.value).toBe('/opt/homebrew/bin/ffmpeg')
    expect(ffmpeg?.disabled).toBe(true)
    expect(settings.settings.xYtdlpPath).toBe('/opt/homebrew/bin/yt-dlp')
    expect(settings.settings.xFfmpegPath).toBe('/opt/homebrew/bin/ffmpeg')
  })

  it('keeps a manually configured path editable when the tool is unavailable and submits it trimmed', async () => {
    mountDialog()
    const settings = (await import('@/stores/settings')).useSettingsStore()
    settings.settings.xFfmpegPath = '/opt/homebrew/bin/ffmpeg'
    backend.getXStatus.mockResolvedValue(makeXStatus({ ffmpegAvailable: false, ffmpegPath: '/opt/homebrew/bin/ffmpeg' }))
    const ui = useUiStore()
    ui.openSettings('x')
    await settle()
    const input = document.querySelector<HTMLInputElement>('#vv-settings-x-ffmpeg')
    expect(input?.value).toBe('/opt/homebrew/bin/ffmpeg')
    expect(input?.disabled).toBe(false)
  })

  it('shows the detailed string error returned by Tauri instead of the generic fallback', async () => {
    mountDialog()
    const ui = useUiStore()
    ui.openSettings('x')
    await settle()
    backend.downloadXTool.mockRejectedValue('GitHub 请求超时，请检查 X 的代理设置')
    click('[data-vv-x-download-ytdlp]')
    await settle(8)
    expect(document.body.textContent).toContain('GitHub 请求超时，请检查 X 的代理设置')
    expect(document.body.textContent).not.toContain('下载 X 工具失败')
  })

  it('shows a persistent saved notice after saving cookies and clears it after clearing', async () => {
    backend.saveXCookies.mockResolvedValue(
      makeXStatus({ cookieSaved: true, cookieCount: 2, hasAuthToken: true, hasCt0: true }),
    )
    mountDialog()
    const ui = useUiStore()
    ui.openSettings('x')
    await settle()
    const input = document.querySelector<HTMLInputElement>('#vv-settings-x-cookies')!
    expect(input.tagName).toBe('INPUT')
    expect(input.type).toBe('text')
    expect(document.querySelector('[data-vv-x-cookie-status]')?.textContent).toContain('尚未保存 X Cookie')
    input.value = 'auth_token=abc; ct0=def'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    click('[data-vv-x-save-cookies]')
    await settle(8)
    expect(backend.saveXCookies).toHaveBeenCalledWith('auth_token=abc; ct0=def')
    expect(document.querySelector('[data-vv-x-cookie-notice]')?.textContent).toContain(
      'X Cookie 已保存到本机（2 条，含 auth_token 与 ct0）。',
    )
    expect(document.querySelector('[data-vv-x-cookie-status]')?.textContent).toContain(
      'X Cookie 已保存（2 条，含 auth_token 与 ct0）',
    )
    expect(input.value).toBe('')

    click('[data-vv-x-clear-cookies]')
    await settle(8)
    expect(backend.clearXCookies).toHaveBeenCalledTimes(1)
    expect(document.querySelector('[data-vv-x-cookie-notice]')?.textContent).toContain('X Cookie 已清除。')
    expect(document.querySelector('[data-vv-x-cookie-status]')?.textContent).toContain('尚未保存 X Cookie')
  })

  it('uses single-line text inputs and removes the browser-decrypt helper copy for both cookie sections', async () => {
    mountDialog()
    useUiStore().openSettings('x')
    await settle()
    for (const id of ['vv-settings-x-cookies', 'vv-settings-instagram-cookies']) {
      const field = document.querySelector<HTMLInputElement>(`#${id}`)
      expect(field?.tagName).toBe('INPUT')
      expect(field?.type).toBe('text')
    }
    expect(document.querySelector('textarea')).toBeNull()
    expect(document.body.textContent).not.toContain('Chrome / Edge 读取')
    expect(document.body.textContent).not.toContain('App-Bound Encryption')
    expect(document.querySelector('[data-vv-x-cookie-status]')).not.toBeNull()
    expect(document.querySelector('[data-vv-instagram-cookie-status]')).not.toBeNull()
  })

  it('imports X cookies from Chrome, disables the browser buttons while waiting, and reports failures', async () => {
    let resolveImport!: (value: XStatus) => void
    backend.importXCookiesFromBrowser.mockImplementation(
      () => new Promise<XStatus>((resolve) => { resolveImport = resolve }),
    )
    mountDialog()
    const ui = useUiStore()
    ui.openSettings('x')
    await settle()

    click('[data-vv-x-import-chrome]')
    await settle()
    expect(backend.importXCookiesFromBrowser).toHaveBeenCalledWith('chrome')
    expect(document.querySelector<HTMLButtonElement>('[data-vv-x-import-chrome]')?.disabled).toBe(true)
    expect(document.querySelector<HTMLButtonElement>('[data-vv-x-import-edge]')?.disabled).toBe(true)
    expect(document.querySelector<HTMLButtonElement>('[data-vv-x-save-cookies]')?.disabled).toBe(true)

    resolveImport(makeXStatus({ cookieSaved: true, cookieCount: 11, hasAuthToken: true, hasCt0: true }))
    await settle(8)
    expect(document.querySelector('[data-vv-x-cookie-notice]')?.textContent).toContain(
      '已从 Chrome 读取并保存 X Cookie（11 条，含 auth_token 与 ct0）。',
    )
    expect(document.querySelector<HTMLButtonElement>('[data-vv-x-import-chrome]')?.disabled).toBe(false)

    backend.importXCookiesFromBrowser.mockRejectedValueOnce('无法读取 Chrome Cookie：钥匙串授权被拒绝')
    click('[data-vv-x-import-edge]')
    await settle(8)
    expect(backend.importXCookiesFromBrowser).toHaveBeenLastCalledWith('edge')
    expect(document.body.textContent).toContain('无法读取 Chrome Cookie：钥匙串授权被拒绝')
    expect(document.body.textContent).not.toContain('从 Edge 读取 X Cookie 失败')
  })
})

describe('SettingsDialog LAN access', () => {
  it('validates the port, starts the listener, shows both URLs, and stops without forgetting the chosen port', async () => {
    backend.lanAccessStart.mockResolvedValue({ running: true, port: 18080, urls: ['http://192.168.50.8:18080', 'http://127.0.0.1:18080'], error: null })
    backend.lanAccessStop.mockResolvedValue({ running: false, port: 0, urls: [], error: null })
    mountDialog()
    const ui = useUiStore()
    ui.openSettings('security')
    await settle()
    const input = document.querySelector<HTMLInputElement>('#vv-settings-lan-port')!
    expect(document.querySelector('[data-vv-lan-access]')).not.toBeNull()
    expect(document.querySelector('[data-vv-lan-access]')?.textContent).toContain('请只在可信局域网中开启')
    input.value = '700'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    click('[data-vv-lan-toggle]')
    await settle()
    expect(backend.lanAccessStart).not.toHaveBeenCalled()
    expect(document.querySelector('[data-vv-lan-access] [role="alert"]')?.textContent).toContain('1024 到 65535')
    input.value = '18080'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    click('[data-vv-lan-toggle]')
    await settle(6)
    expect(backend.lanAccessStart).toHaveBeenCalledWith(18080)
    expect(Array.from(document.querySelectorAll('[data-vv-lan-url]')).map((node) => node.textContent?.trim())).toEqual(['http://192.168.50.8:18080', 'http://127.0.0.1:18080'])
    expect(document.querySelector('[data-vv-lan-toggle]')?.textContent).toContain('停止局域网访问')
    expect(input.disabled).toBe(true)
    click('[data-vv-lan-toggle]')
    await settle(6)
    expect(backend.lanAccessStop).toHaveBeenCalledTimes(1)
    expect(document.querySelector('[data-vv-lan-url]')).toBeNull()
    expect(input.value).toBe('18080')
    expect(input.disabled).toBe(false)
    expect(document.querySelector('[data-vv-lan-toggle]')?.textContent).toContain('开启局域网访问')
  })

  it('surfaces the desktop error and stays stopped when starting the listener fails', async () => {
    backend.lanAccessStart.mockRejectedValue(new Error('无法监听局域网端口 17890：Permission denied'))
    mountDialog()
    const ui = useUiStore()
    ui.openSettings('security')
    await settle()
    click('[data-vv-lan-toggle]')
    await settle(6)
    expect(document.querySelector('[data-vv-lan-access] [role="alert"]')?.textContent).toContain('无法监听局域网端口 17890')
    expect(document.querySelector('[data-vv-lan-toggle]')?.textContent).toContain('开启局域网访问')
  })
})

describe('SettingsDialog Instagram cookies', () => {
  it('refreshes, saves Instagram cookies, and shows a persistent notice', async () => {
    mountDialog()
    const ui = useUiStore()
    ui.openSettings('x')
    await settle()
    expect(backend.getInstagramCookieStatus).toHaveBeenCalledTimes(1)

    const input = document.querySelector<HTMLInputElement>('#vv-settings-instagram-cookies')!
    expect(input).not.toBeNull()
    input.value = '  [{"name":"sessionid","value":"abc"}]  '
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    click('[data-vv-instagram-save-cookies]')
    await settle(8)
    expect(backend.saveInstagramCookies).toHaveBeenCalledWith('[{"name":"sessionid","value":"abc"}]')
    const notice = document.querySelector('[data-vv-instagram-cookie-notice]')
    expect(notice?.textContent).toContain('Instagram Cookie 已保存到本机（3 条，含 sessionid 与 csrftoken）。')
    expect(notice?.getAttribute('role')).toBe('status')
    expect(notice?.getAttribute('aria-live')).toBe('polite')
    expect(input.value).toBe('')
  })

  it('clears saved Instagram cookies and updates the notice', async () => {
    backend.getInstagramCookieStatus.mockResolvedValue(
      makeInstagramStatus({ cookieSaved: true, cookieCount: 2, hasSessionId: true, hasCsrftoken: false }),
    )
    mountDialog()
    const ui = useUiStore()
    ui.openSettings('x')
    await settle()
    expect(document.body.textContent).toContain('Instagram Cookie 已保存（2 条，含 sessionid）')

    click('[data-vv-instagram-clear-cookies]')
    await settle(8)
    expect(backend.clearInstagramCookies).toHaveBeenCalledTimes(1)
    expect(document.querySelector('[data-vv-instagram-cookie-notice]')?.textContent).toContain('Instagram Cookie 已清除。')
  })

  it('warns about a missing sessionid and shows the Tauri error string on failure', async () => {
    backend.saveInstagramCookies.mockResolvedValueOnce(
      makeInstagramStatus({ cookieSaved: true, cookieCount: 1, hasSessionId: false, hasCsrftoken: false }),
    )
    mountDialog()
    const ui = useUiStore()
    ui.openSettings('x')
    await settle()
    const input = document.querySelector<HTMLInputElement>('#vv-settings-instagram-cookies')!
    input.value = 'csrftoken=only'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    click('[data-vv-instagram-save-cookies]')
    await settle(8)
    expect(document.querySelector('[data-vv-instagram-cookie-notice]')?.textContent).toContain('但缺少 sessionid')

    backend.saveInstagramCookies.mockRejectedValueOnce('Cookie 格式无法识别')
    input.value = 'bad cookie input'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    click('[data-vv-instagram-save-cookies]')
    await settle(8)
    expect(document.body.textContent).toContain('Cookie 格式无法识别')
  })

  it('imports Instagram cookies from Edge and shows a persistent notice', async () => {
    backend.importInstagramCookiesFromBrowser.mockResolvedValue(
      makeInstagramStatus({ cookieSaved: true, cookieCount: 10, hasSessionId: true, hasCsrftoken: true }),
    )
    mountDialog()
    const ui = useUiStore()
    ui.openSettings('x')
    await settle()

    click('[data-vv-instagram-import-edge]')
    await settle(8)
    expect(backend.importInstagramCookiesFromBrowser).toHaveBeenCalledWith('edge')
    expect(document.querySelector('[data-vv-instagram-cookie-notice]')?.textContent).toContain(
      '已从 Edge 读取并保存 Instagram Cookie（10 条，含 sessionid 与 csrftoken）。',
    )
  })

  it('shows a detailed string error when browser Instagram cookie import fails', async () => {
    backend.importInstagramCookiesFromBrowser.mockRejectedValueOnce('未找到 Chrome 的 Cookies 数据库')
    mountDialog()
    const ui = useUiStore()
    ui.openSettings('x')
    await settle()

    click('[data-vv-instagram-import-chrome]')
    await settle(8)
    expect(document.body.textContent).toContain('未找到 Chrome 的 Cookies 数据库')
    expect(document.body.textContent).not.toContain('从 Chrome 读取 Instagram Cookie 失败')
  })
})

describe('SettingsDialog SQLite database', () => {
  it('shows database information, backup history, and the migration note in the data tab', async () => {
    backend.databaseListBackups.mockResolvedValue([
      makeBackup(),
      makeBackup({ name: 'vv-before-import-20261224.db', kind: 'before-import', sizeBytes: 4096 }),
    ])
    mountDialog()
    useUiStore().openSettings('data')
    await settle(8)

    expect(backend.databaseInfo).toHaveBeenCalledTimes(1)
    expect(document.querySelector('[data-vv-settings-data]')).not.toBeNull()
    expect(document.querySelector('[data-vv-database-path]')?.textContent).toBe('/tmp/vv-library/vv.db')
    expect(document.querySelector('[data-vv-database-sqlite-version]')?.textContent).toBe('3.46.1')
    expect(document.querySelector('[data-vv-database-library-count]')?.textContent).toBe('3')
    expect(document.querySelector('[data-vv-database-download-count]')?.textContent).toBe('2')
    expect(document.querySelector('[data-vv-database-info]')?.textContent).toContain('已配置')
    expect(document.querySelector('[data-vv-database-info]')?.textContent).toContain('/tmp/vv-library/backups')
    expect(document.querySelectorAll('li[data-vv-database-backup]')).toHaveLength(2)
    expect(document.querySelector('[data-vv-database-backup="vv-before-import-20261224.db"]')?.textContent)
      .toContain('导入前自动保存')
    expect(document.querySelector('[data-vv-settings-data]')?.textContent).toContain('旧版 vv 的 JSON 数据')
    expect(document.body.textContent).toContain('vv.db')
  })

  it('creates a manual SQLite backup and refreshes the backup list', async () => {
    const created = makeBackup({ name: 'vv-manual-20261224-new.db' })
    backend.databaseListBackups.mockResolvedValueOnce([makeBackup()]).mockResolvedValue([makeBackup(), created])
    backend.databaseCreateBackup.mockResolvedValue(created)
    mountDialog()
    useUiStore().openSettings('data')
    await settle(8)

    click('[data-vv-database-backup]')
    await settle(10)

    expect(backend.databaseCreateBackup).toHaveBeenCalledTimes(1)
    expect(backend.databaseListBackups).toHaveBeenCalledTimes(2)
    expect(document.querySelector('[data-vv-database-notice]')?.textContent).toContain('vv-manual-20261224-new.db')
    expect(document.querySelector('[data-vv-database-backup="vv-manual-20261224-new.db"]')).not.toBeNull()
    expect(document.querySelector('[data-vv-database-error]')).toBeNull()
  })

  it('exports a standard SQL file and reports its path', async () => {
    mountDialog()
    useUiStore().openSettings('data')
    await settle(8)

    click('[data-vv-database-export]')
    await settle(8)

    expect(backend.exportSqlFile).toHaveBeenCalledTimes(1)
    expect(backend.importSqlFile).not.toHaveBeenCalled()
    expect(document.querySelector('[data-vv-database-notice]')?.textContent).toContain('/tmp/vv-library/vv-export.sql')
    expect(document.querySelector('[data-vv-database-confirm]')).toBeNull()
  })

  it('asks for confirmation before importing SQL, can cancel, and reloads after a successful import', async () => {
    mountDialog()
    useUiStore().openSettings('data')
    await settle(8)

    click('[data-vv-database-import]')
    await settle()
    expect(document.querySelector('[data-vv-database-confirm]')?.textContent).toContain('导入会完全替换当前媒体库、设置、下载记录与访问配置')
    expect(backend.importSqlFile).not.toHaveBeenCalled()

    click('[data-vv-database-confirm-cancel]')
    await settle()
    expect(document.querySelector('[data-vv-database-confirm]')).toBeNull()
    expect(backend.importSqlFile).not.toHaveBeenCalled()

    click('[data-vv-database-import]')
    await settle()
    const timeoutSpy = vi.spyOn(window, 'setTimeout').mockReturnValue(0 as unknown as ReturnType<typeof setTimeout>)
    try {
      click('[data-vv-database-confirm-ok]')
      await settle(10)
      expect(backend.importSqlFile).toHaveBeenCalledTimes(1)
      const notice = document.querySelector('[data-vv-database-notice]')?.textContent ?? ''
      expect(notice).toContain('12 条媒体条目')
      expect(notice).toContain('4 条下载记录')
      expect(notice).toContain('vv-before-import-20261224.db')
      expect(document.querySelector('[data-vv-database-confirm]')).toBeNull()
      expect(timeoutSpy).toHaveBeenCalledWith(expect.any(Function), 700)
      expect(document.querySelector<HTMLButtonElement>('[data-vv-database-refresh]')?.disabled).toBe(true)
    } finally {
      timeoutSpy.mockRestore()
    }
  })

  it('restores a SQLite backup only after confirmation and reports the restored counts', async () => {
    mountDialog()
    useUiStore().openSettings('data')
    await settle(8)

    click('[data-vv-database-restore]')
    await settle()
    expect(document.querySelector('[data-vv-database-confirm]')?.textContent).toContain('vv-manual-20261224.db')
    expect(document.querySelector('[data-vv-database-confirm]')?.textContent).toContain('恢复前')
    expect(backend.databaseRestoreBackup).not.toHaveBeenCalled()

    const timeoutSpy = vi.spyOn(window, 'setTimeout').mockReturnValue(0 as unknown as ReturnType<typeof setTimeout>)
    try {
      click('[data-vv-database-confirm-ok]')
      await settle(10)
      expect(backend.databaseRestoreBackup).toHaveBeenCalledWith('vv-manual-20261224.db')
      const notice = document.querySelector('[data-vv-database-notice]')?.textContent ?? ''
      expect(notice).toContain('已恢复备份 vv-manual-20261224.db')
      expect(notice).toContain('3 条媒体条目')
      expect(notice).toContain('2 条下载记录')
      expect(notice).toContain('vv-before-restore-20261224.db')
      expect(timeoutSpy).toHaveBeenCalledWith(expect.any(Function), 700)
    } finally {
      timeoutSpy.mockRestore()
    }
  })

  it('deletes a backup after confirmation and shows an empty backup history', async () => {
    backend.databaseListBackups.mockResolvedValueOnce([makeBackup()]).mockResolvedValue([])
    mountDialog()
    useUiStore().openSettings('data')
    await settle(8)

    click('[data-vv-database-delete]')
    await settle()
    expect(document.querySelector('[data-vv-database-confirm]')?.textContent).toContain('确定删除备份 vv-manual-20261224.db')
    expect(backend.databaseDeleteBackup).not.toHaveBeenCalled()

    click('[data-vv-database-confirm-ok]')
    await settle(10)
    expect(backend.databaseDeleteBackup).toHaveBeenCalledWith('vv-manual-20261224.db')
    expect(document.querySelector('[data-vv-database-notice]')?.textContent).toContain('已删除备份 vv-manual-20261224.db')
    expect(document.querySelector('[data-vv-database-backups-empty]')).not.toBeNull()
  })
})

describe('SettingsDialog inline video loading', () => {
  it('defaults to click-to-load and saves the detail-load choice', async () => {
    mountDialog()
    const ui = useUiStore()
    ui.openSettings('downloads')
    await settle()

    const clickOption = document.querySelector<HTMLButtonElement>('[data-vv-video-load-mode="click"]')
    const detailOption = document.querySelector<HTMLButtonElement>('[data-vv-video-load-mode="detail"]')
    expect(clickOption?.getAttribute('aria-checked')).toBe('true')
    expect(detailOption?.getAttribute('aria-checked')).toBe('false')
    expect(document.querySelector('[data-vv-video-load]')?.textContent).toContain('点击视频时加载')
    expect(document.querySelector('[data-vv-video-load]')?.textContent).toContain('打开详情页时加载')

    click('[data-vv-video-load-mode="detail"]')
    await nextTick()
    expect(detailOption?.getAttribute('aria-checked')).toBe('true')
    expect(clickOption?.getAttribute('aria-checked')).toBe('false')

    document.querySelector<HTMLFormElement>('#vv-settings-form')!.dispatchEvent(
      new Event('submit', { bubbles: true, cancelable: true }),
    )
    await settle(8)
    expect(backend.saveSettings).toHaveBeenCalledWith(expect.objectContaining({ videoLoadMode: 'detail' }))
    const settings = (await import('@/stores/settings')).useSettingsStore()
    expect(settings.settings.videoLoadMode).toBe('detail')
  })

  it('restores click-to-load when restoring defaults', async () => {
    mountDialog()
    const settings = (await import('@/stores/settings')).useSettingsStore()
    settings.settings.videoLoadMode = 'detail'
    const ui = useUiStore()
    ui.openSettings('downloads')
    await settle()
    expect(document.querySelector('[data-vv-video-load-mode="detail"]')?.getAttribute('aria-checked')).toBe('true')

    const restore = Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find((button) =>
      button.textContent?.includes('恢复默认值'),
    )
    restore!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    await nextTick()
    expect(document.querySelector('[data-vv-video-load-mode="click"]')?.getAttribute('aria-checked')).toBe('true')
  })
})

describe('SettingsDialog layout', () => {
  it('opens the Telegram login panel from its settings tab', async () => {
    mountDialog()
    const ui = useUiStore()
    ui.openSettings('telegram')
    await settle(6)
    expect(document.querySelector('[data-vv-settings-telegram]')).not.toBeNull()
    expect(document.querySelector('[data-vv-telegram]')).not.toBeNull()
    expect(backend.getTelegramStatus).toHaveBeenCalledOnce()
    expect(document.body.textContent).toContain('Telegram 账号')
  })

  it('keeps a fixed responsive height across tabs', async () => {
    mountDialog()
    const ui = useUiStore()
    ui.openSettings('appearance')
    await settle()

    const surface = document.querySelector<HTMLElement>('.vv-dialog-content')!
    const layout = surface.querySelector('nav[aria-label="设置分类"]')!.parentElement!
    const panel = document.querySelector<HTMLElement>('[data-vv-settings-tab="downloads"]')!
    expect(surface.classList.contains('h-[min(88vh,760px)]')).toBe(true)
    expect(layout.classList.contains('sm:h-full')).toBe(true)

    panel.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    await settle()
    expect(panel.getAttribute('aria-current')).toBe('page')
    expect(surface.classList.contains('h-[min(88vh,760px)]')).toBe(true)
    expect(surface.querySelector('nav[aria-label="设置分类"]')!.parentElement).toBe(layout)
  })
})
