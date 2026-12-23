import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppSettings, DownloadJob, MediaItem } from './types'

import { getBackend } from './backend'

const request = {
  itemId: 'item-web',
  url: 'https://example.com/video.mp4',
  suggestedName: 'video.mp4',
  source: 'web' as const,
  kind: 'http' as const,
}

const settings: AppSettings = {
  proxyMode: 'system',
  proxyUrl: 'http://127.0.0.1:7890',
  proxyRules: {},
  downloadDir: '',
  resolverUrl: '',
  autoResolveOnImport: true,
  autoCheckUpdates: true,
  autoLockMinutes: 30,
  xYtdlpPath: '',
  xFfmpegPath: '',
}

beforeEach(() => {
  window.localStorage.clear()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('browser preview download simulation', () => {
  it('does not start a timer when a queued preview job is cancelled', async () => {
    vi.useFakeTimers()
    const backend = getBackend()
    expect(backend.kind).toBe('web')
    const updates: DownloadJob[] = []
    const unsubscribe = await backend.subscribeDownloads((job) => updates.push(job))

    const pending = backend.startDownload(request)
    const queued = updates[0]
    expect(queued.status).toBe('queued')
    await backend.cancelDownload(queued.id)
    await vi.advanceTimersByTimeAsync(180)

    const result = await pending
    expect(result.status).toBe('cancelled')
    await vi.advanceTimersByTimeAsync(5000)
    expect(updates.map((job) => job.status)).toEqual(['queued', 'cancelled'])
    await backend.removeDownload(queued.id, false)
    unsubscribe()
  })

  it('returns the current downloading snapshot and completes once on schedule', async () => {
    vi.useFakeTimers()
    const backend = getBackend()
    const updates: DownloadJob[] = []
    const unsubscribe = await backend.subscribeDownloads((job) => updates.push(job))

    const pending = backend.startDownload({ ...request, itemId: 'item-progress' })
    await vi.advanceTimersByTimeAsync(180)
    const started = await pending
    expect(started.status).toBe('downloading')

    // 18 MiB in 0.7 MiB ticks every 600 ms takes 26 ticks.
    await vi.advanceTimersByTimeAsync(20_000)
    const completed = updates.filter((job) => job.itemId === 'item-progress' && job.status === 'completed')
    expect(completed).toHaveLength(1)
    expect(completed[0].bytesDownloaded).toBe(completed[0].totalBytes)
    expect(updates.every((job) => job.itemId !== 'item-progress' || job.status !== 'failed')).toBe(true)
    await backend.removeDownload(started.id, false)
    unsubscribe()
  })
})

describe('browser preview HLS proxy', () => {
  it('returns the original HLS URL without invoking a desktop proxy', async () => {
    const backend = getBackend()
    expect(backend.kind).toBe('web')
    const url = 'https://cdn.example.com/live/index.m3u8?token=1'
    await expect(backend.getHlsProxyUrl(url, 'missav', 'https://missav.ws/en/demo')).resolves.toBe(url)
  })
})

describe('browser preview storage integrity', () => {
  it('surfaces malformed library JSON instead of treating it as a fresh library', async () => {
    const backend = getBackend()
    await backend.saveLibrary([])
    const key = window.localStorage.key(0)!
    window.localStorage.setItem(key, '{"broken')

    await expect(backend.loadLibrary()).rejects.toThrow('不是有效的 JSON')
    expect(window.localStorage.getItem(key)).toBe('{"broken')
  })

  it('rejects incomplete library records without overwriting them', async () => {
    const backend = getBackend()
    await backend.saveLibrary([])
    const key = window.localStorage.key(0)!
    const damaged = JSON.stringify([{ id: 'incomplete' }])
    window.localStorage.setItem(key, damaged)

    await expect(backend.loadLibrary()).rejects.toThrow('缺少 id 或标题')
    expect(window.localStorage.getItem(key)).toBe(damaged)
  })

  it('surfaces malformed settings rather than silently reverting to defaults', async () => {
    const backend = getBackend()
    await backend.saveSettings({ ...settings })
    const key = window.localStorage.key(0)!
    window.localStorage.setItem(key, 'null')

    await expect(backend.loadSettings()).rejects.toThrow('设置数据格式无效')
    expect(window.localStorage.getItem(key)).toBe('null')
  })

  it('round-trips xFfmpegPath and defaults missing values for older settings', async () => {
    const backend = getBackend()
    await backend.saveSettings({ ...settings, xFfmpegPath: '/opt/homebrew/bin/ffmpeg' })
    expect((await backend.loadSettings())?.xFfmpegPath).toBe('/opt/homebrew/bin/ffmpeg')

    const { xFfmpegPath: _omitted, ...legacy } = settings
    await backend.saveSettings(legacy as AppSettings)
    expect((await backend.loadSettings())?.xFfmpegPath).toBe('')
  })

  it('keeps a damaged access record locked instead of allowing password replacement', async () => {
    const backend = getBackend()
    await backend.setupAccess('original password')
    const key = window.localStorage.key(0)!
    const damaged = '{"version":1}'
    window.localStorage.setItem(key, damaged)

    await expect(backend.accessConfigured()).rejects.toThrow('访问密码记录格式无效')
    await expect(backend.setupAccess('replacement password')).rejects.toThrow('格式无效')
    await expect(backend.unlockAccess('original password')).rejects.toThrow('格式无效')
    await expect(backend.changeAccessPassword('original password', 'replacement password'))
      .rejects.toThrow('格式无效')
    expect(window.localStorage.getItem(key)).toBe(damaged)
  })
})

describe('browser preview X tools', () => {
  it('reports empty ffmpeg path fields in the preview status', async () => {
    const backend = getBackend()
    await expect(backend.getXStatus()).resolves.toMatchObject({ ffmpegPath: '', ffmpegVersion: null })
  })

  it('rejects X tool downloads and subscribes as a no-op in the browser preview', async () => {
    const backend = getBackend()
    await expect(backend.downloadXTool('yt-dlp')).rejects.toThrow('浏览器预览不支持下载 X 工具，请使用桌面端')
    await expect(backend.downloadXTool('ffmpeg')).rejects.toThrow('浏览器预览不支持下载 X 工具，请使用桌面端')
    const unsubscribe = await backend.subscribeXToolProgress(() => {})
    expect(typeof unsubscribe).toBe('function')
    expect(() => unsubscribe()).not.toThrow()
  })
})

describe('browser preview Instagram cookies', () => {
  it('reports an empty Instagram cookie status in the browser preview', async () => {
    const backend = getBackend()
    await expect(backend.getInstagramCookieStatus()).resolves.toEqual({
      cookieSaved: false,
      cookieCount: 0,
      hasSessionId: false,
      hasCsrftoken: false,
    })
  })

  it('rejects Instagram cookie save and clear in the browser preview', async () => {
    const backend = getBackend()
    await expect(backend.saveInstagramCookies('sessionid=abc')).rejects.toThrow(
      '浏览器预览不支持保存 Instagram Cookie，请使用桌面端',
    )
    await expect(backend.clearInstagramCookies()).rejects.toThrow(
      '浏览器预览不支持清除 Instagram Cookie，请使用桌面端',
    )
  })
})

describe('browser preview login window', () => {
  it('rejects opening a login window in the browser preview and returns a no-op subscription', async () => {
    const backend = getBackend()
    await expect(backend.openLoginWindow('x')).rejects.toThrow(
      '浏览器预览不支持打开登录窗口，请使用桌面端',
    )
    await expect(backend.openLoginWindow('instagram')).rejects.toThrow(
      '浏览器预览不支持打开登录窗口，请使用桌面端',
    )
    const unsubscribe = await backend.subscribeLoginState(() => {})
    expect(typeof unsubscribe).toBe('function')
    expect(() => unsubscribe()).not.toThrow()
  })
})

describe('browser preview network info', () => {
  it('returns deterministic simulated network info for the requested source', async () => {
    vi.useFakeTimers()
    const backend = getBackend()

    const pending = backend.getNetworkInfo('telegram')
    await vi.advanceTimersByTimeAsync(200)
    const first = await pending
    expect(first).toMatchObject({
      reachable: true,
      source: 'telegram',
      route: 'system',
      error: null,
    })
    expect(first.ip).toEqual(expect.any(String))
    expect(first.region).toContain('中国')
    expect(first.latencyMs).toEqual(expect.any(Number))

    const again = backend.getNetworkInfo('telegram')
    await vi.advanceTimersByTimeAsync(200)
    await expect(again).resolves.toEqual(first)

    const web = backend.getNetworkInfo('web')
    await vi.advanceTimersByTimeAsync(200)
    expect(await web).toMatchObject({ ...first, source: 'web' })
  })
})

describe('browser preview hidden vault', () => {
  it('rejects every hidden vault command in the browser preview', async () => {
    const backend = getBackend()
    const item: MediaItem = {
      id: 'hidden-1',
      title: '隐藏条目',
      source: 'web',
      sourceUrl: 'https://example.com/hidden-1',
      performers: [],
      tags: [],
      addedAt: '2026-12-23T00:00:00.000Z',
      updatedAt: '2026-12-23T00:00:00.000Z',
    }
    const expected = '浏览器预览不支持隐藏空间，请使用桌面端'
    const calls = [
      () => backend.hiddenVaultStatus(),
      () => backend.hiddenVaultSetup('secret-1', 'secret-1'),
      () => backend.hiddenVaultUnlock('secret-1'),
      () => backend.hiddenVaultList(),
      () => backend.hiddenVaultLock(),
      () => backend.hiddenVaultAdd(item),
      () => backend.hiddenVaultRemove('hidden-1'),
      () => backend.hiddenVaultRecover('aaaa-bbbb', 'new-secret', 'new-secret'),
    ]
    for (const call of calls) {
      await expect(call()).rejects.toThrow(expected)
    }
  })
})
