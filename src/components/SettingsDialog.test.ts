import { createApp, nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { XStatus, XToolProgressEvent } from '@/lib/types'

const backend = vi.hoisted(() => ({
  kind: 'tauri',
  getXStatus: vi.fn(),
  subscribeXToolProgress: vi.fn(),
  downloadXTool: vi.fn(),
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
})

