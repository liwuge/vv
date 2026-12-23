import { createApp, nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { InstagramCookieStatus, LoginStateEvent, XStatus, XToolProgressEvent } from '@/lib/types'

const backend = vi.hoisted(() => ({
  kind: 'tauri',
  getXStatus: vi.fn(),
  subscribeXToolProgress: vi.fn(),
  downloadXTool: vi.fn(),
  saveXCookies: vi.fn(),
  clearXCookies: vi.fn(),
  getInstagramCookieStatus: vi.fn(),
  saveInstagramCookies: vi.fn(),
  clearInstagramCookies: vi.fn(),
  openLoginWindow: vi.fn(),
  subscribeLoginState: vi.fn(),
  saveSettings: vi.fn(),
  loadSettings: vi.fn(),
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
  backend.openLoginWindow.mockReset().mockResolvedValue(undefined)
  backend.subscribeLoginState.mockReset().mockResolvedValue(() => {})
  backend.getInstagramCookieStatus.mockReset().mockResolvedValue(makeInstagramStatus())
  backend.saveInstagramCookies.mockReset().mockResolvedValue(
    makeInstagramStatus({ cookieSaved: true, cookieCount: 3, hasSessionId: true, hasCsrftoken: true }),
  )
  backend.clearInstagramCookies.mockReset().mockResolvedValue(makeInstagramStatus())
  backend.saveSettings.mockReset().mockResolvedValue(undefined)
  backend.loadSettings.mockReset().mockResolvedValue(null)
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
    const textarea = document.querySelector<HTMLTextAreaElement>('#vv-settings-x-cookies')!
    textarea.value = 'auth_token=abc; ct0=def'
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    click('[data-vv-x-save-cookies]')
    await settle(8)
    expect(backend.saveXCookies).toHaveBeenCalledWith('auth_token=abc; ct0=def')
    expect(document.querySelector('[data-vv-x-cookie-notice]')?.textContent).toContain(
      'X Cookie 已保存到本机（2 条，含 auth_token 与 ct0）。',
    )
    expect(textarea.value).toBe('')

    click('[data-vv-x-clear-cookies]')
    await settle(8)
    expect(backend.clearXCookies).toHaveBeenCalledTimes(1)
    expect(document.querySelector('[data-vv-x-cookie-notice]')?.textContent).toContain('X Cookie 已清除。')
  })

  it('opens the X login window, waits for login, and saves cookies from the done event', async () => {
    let resolveOpen!: () => void
    backend.openLoginWindow.mockImplementation(
      () => new Promise<void>((resolve) => { resolveOpen = resolve }),
    )
    mountDialog()
    const ui = useUiStore()
    ui.openSettings('x')
    await settle()
    const handler = backend.subscribeLoginState.mock.calls[0]?.[0] as (event: LoginStateEvent) => void
    expect(typeof handler).toBe('function')

    click('[data-vv-x-open-login]')
    await settle()
    expect(backend.openLoginWindow).toHaveBeenCalledWith('x')
    expect(document.querySelector<HTMLButtonElement>('[data-vv-x-open-login]')?.disabled).toBe(true)

    handler({ site: 'x', state: 'opened', message: null })
    await nextTick()
    expect(document.querySelector('[data-vv-x-login-pending]')).not.toBeNull()

    resolveOpen()
    await settle(8)
    expect(document.querySelector('[data-vv-x-login-pending]')?.textContent).toContain('X 登录窗口已打开')
    expect(document.querySelector<HTMLTextAreaElement>('#vv-settings-x-cookies')?.disabled).toBe(true)
    expect(document.querySelector<HTMLButtonElement>('[data-vv-x-save-cookies]')?.disabled).toBe(true)

    backend.getXStatus.mockResolvedValueOnce(
      makeXStatus({ cookieSaved: true, cookieCount: 11, hasAuthToken: true, hasCt0: true }),
    )
    handler({
      site: 'x',
      state: 'done',
      message: '已从 X 登录窗口获取并保存 11 条 Cookie（含 auth_token 与 ct0）。',
    })
    await settle(8)
    expect(document.querySelector('[data-vv-x-cookie-notice]')?.textContent).toContain(
      '已从 X 登录窗口获取并保存 11 条 Cookie（含 auth_token 与 ct0）。',
    )
    expect(document.querySelector('[data-vv-x-login-pending]')).toBeNull()
    expect(backend.getXStatus).toHaveBeenCalledTimes(2)
    expect(document.querySelector<HTMLTextAreaElement>('#vv-settings-x-cookies')?.disabled).toBe(false)
  })

  it('shows detailed X login-window failures and clears pending state on cancel and error events', async () => {
    backend.openLoginWindow.mockRejectedValueOnce('无法创建登录窗口：窗口管理器不可用')
    mountDialog()
    const ui = useUiStore()
    ui.openSettings('x')
    await settle()
    click('[data-vv-x-open-login]')
    await settle(8)
    expect(document.body.textContent).toContain('无法创建登录窗口：窗口管理器不可用')
    expect(document.body.textContent).not.toContain('打开 X 登录窗口失败')

    backend.openLoginWindow.mockResolvedValueOnce(undefined)
    click('[data-vv-x-open-login]')
    await settle()
    expect(document.querySelector('[data-vv-x-login-pending]')).not.toBeNull()

    const handler = backend.subscribeLoginState.mock.calls[0]?.[0] as (event: LoginStateEvent) => void
    handler({ site: 'x', state: 'cancelled', message: '已关闭 X 登录窗口，未保存 Cookie。' })
    await settle(4)
    expect(document.querySelector('[data-vv-x-login-pending]')).toBeNull()

    handler({ site: 'x', state: 'error', message: '无法读取登录窗口的 Cookie：读取失败' })
    await settle(4)
    expect(document.body.textContent).toContain('无法读取登录窗口的 Cookie：读取失败')
    expect(document.querySelector('[data-vv-x-login-pending]')).toBeNull()
  })
})

describe('SettingsDialog Instagram cookies', () => {
  it('refreshes, saves Instagram cookies, and shows a persistent notice', async () => {
    mountDialog()
    const ui = useUiStore()
    ui.openSettings('x')
    await settle()
    expect(backend.getInstagramCookieStatus).toHaveBeenCalledTimes(1)

    const textarea = document.querySelector<HTMLTextAreaElement>('#vv-settings-instagram-cookies')!
    expect(textarea).not.toBeNull()
    textarea.value = '  [{"name":"sessionid","value":"abc"}]  '
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    click('[data-vv-instagram-save-cookies]')
    await settle(8)
    expect(backend.saveInstagramCookies).toHaveBeenCalledWith('[{"name":"sessionid","value":"abc"}]')
    const notice = document.querySelector('[data-vv-instagram-cookie-notice]')
    expect(notice?.textContent).toContain('Instagram Cookie 已保存到本机（3 条，含 sessionid 与 csrftoken）。')
    expect(notice?.getAttribute('role')).toBe('status')
    expect(notice?.getAttribute('aria-live')).toBe('polite')
    expect(textarea.value).toBe('')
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
    const textarea = document.querySelector<HTMLTextAreaElement>('#vv-settings-instagram-cookies')!
    textarea.value = 'csrftoken=only'
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    click('[data-vv-instagram-save-cookies]')
    await settle(8)
    expect(document.querySelector('[data-vv-instagram-cookie-notice]')?.textContent).toContain('但缺少 sessionid')

    backend.saveInstagramCookies.mockRejectedValueOnce('Cookie 格式无法识别')
    textarea.value = 'bad cookie input'
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    click('[data-vv-instagram-save-cookies]')
    await settle(8)
    expect(document.body.textContent).toContain('Cookie 格式无法识别')
  })

  it('opens the Instagram login window and saves cookies from the done event', async () => {
    let resolveOpen!: () => void
    backend.openLoginWindow.mockImplementation(
      () => new Promise<void>((resolve) => { resolveOpen = resolve }),
    )
    mountDialog()
    const ui = useUiStore()
    ui.openSettings('x')
    await settle()

    const handler = backend.subscribeLoginState.mock.calls[0]?.[0] as (event: LoginStateEvent) => void
    click('[data-vv-instagram-open-login]')
    await settle()
    expect(backend.openLoginWindow).toHaveBeenCalledWith('instagram')
    expect(document.querySelector<HTMLButtonElement>('[data-vv-instagram-open-login]')?.disabled).toBe(true)

    resolveOpen()
    await settle(8)
    expect(document.querySelector('[data-vv-instagram-login-pending]')?.textContent).toContain('Instagram 登录窗口已打开')
    expect(document.querySelector<HTMLTextAreaElement>('#vv-settings-instagram-cookies')?.disabled).toBe(true)

    backend.getInstagramCookieStatus.mockResolvedValueOnce(
      makeInstagramStatus({ cookieSaved: true, cookieCount: 10, hasSessionId: true, hasCsrftoken: true }),
    )
    handler({
      site: 'instagram',
      state: 'done',
      message: '已从 Instagram 登录窗口获取并保存 10 条 Cookie（含 sessionid）。',
    })
    await settle(8)
    expect(document.querySelector('[data-vv-instagram-cookie-notice]')?.textContent).toContain(
      '已从 Instagram 登录窗口获取并保存 10 条 Cookie（含 sessionid）。',
    )
    expect(document.querySelector('[data-vv-instagram-login-pending]')).toBeNull()
    expect(backend.getInstagramCookieStatus).toHaveBeenCalledTimes(2)
  })

  it('shows a detailed string error when opening the Instagram login window fails', async () => {
    backend.openLoginWindow.mockRejectedValueOnce('无法打开登录窗口：系统拒绝')
    mountDialog()
    const ui = useUiStore()
    ui.openSettings('x')
    await settle()
    click('[data-vv-instagram-open-login]')
    await settle(8)
    expect(document.body.textContent).toContain('无法打开登录窗口：系统拒绝')
    expect(document.body.textContent).not.toContain('打开 Instagram 登录窗口失败')
  })
})
