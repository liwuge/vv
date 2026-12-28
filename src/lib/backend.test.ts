import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppSettings, DownloadJob, MediaItem } from './types'

import { createRemoteBackend, getBackend } from './backend'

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
  videoLoadMode: 'click',
  autoCheckUpdates: true,
  autoLockMinutes: 30,
  xYtdlpPath: '',
  xFfmpegPath: '',
  lanServerEnabled: false,
  lanServerPort: 17890,
}

beforeEach(() => {
  window.localStorage.clear()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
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

  it('returns a cancelled snapshot when the queued preview job is removed during startup', async () => {
    vi.useFakeTimers()
    const backend = getBackend()
    const updates: DownloadJob[] = []
    const unsubscribe = await backend.subscribeDownloads((job) => updates.push(job))

    const pending = backend.startDownload({ ...request, itemId: 'item-removed' })
    expect(updates).toHaveLength(1)
    await backend.removeDownload(updates[0].id, false)
    await vi.advanceTimersByTimeAsync(180)
    const result = await pending
    expect(result).toMatchObject({ status: 'cancelled', error: '下载任务已被移除', speedBps: 0 })

    await vi.advanceTimersByTimeAsync(5000)
    expect(updates).toHaveLength(1)
    expect(await backend.listDownloads()).not.toContainEqual(expect.objectContaining({ id: result.id }))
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

  it('round-trips xFfmpegPath and videoLoadMode, and defaults missing values for older settings', async () => {
    const backend = getBackend()
    await backend.saveSettings({ ...settings, xFfmpegPath: '/opt/homebrew/bin/ffmpeg' })
    expect((await backend.loadSettings())?.xFfmpegPath).toBe('/opt/homebrew/bin/ffmpeg')
    await backend.saveSettings({ ...settings, videoLoadMode: 'detail' })
    expect((await backend.loadSettings())?.videoLoadMode).toBe('detail')

    const { xFfmpegPath: _omitted, videoLoadMode: _modeOmitted, ...legacy } = settings
    await backend.saveSettings(legacy as AppSettings)
    const restored = await backend.loadSettings()
    expect(restored?.xFfmpegPath).toBe('')
    expect(restored?.videoLoadMode).toBe('click')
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

describe('browser preview browser cookie import', () => {
  it('rejects Chrome / Edge cookie import in the browser preview', async () => {
    const backend = getBackend()
    await expect(backend.importXCookiesFromBrowser('chrome')).rejects.toThrow(
      '浏览器预览不支持从浏览器读取 X Cookie，请使用桌面端',
    )
    await expect(backend.importInstagramCookiesFromBrowser('edge')).rejects.toThrow(
      '浏览器预览不支持从浏览器读取 Instagram Cookie，请使用桌面端',
    )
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

describe('LAN read-only backend', () => {
  it('resolves LAN media endpoints against the page origin and sends same-origin credentials', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => [{
      id: 'video 1', title: '局域网视频', source: 'web', sourceUrl: 'https://example.com/video-1',
      playbackUrl: '/api/media/video%201', performers: [], tags: [],
      addedAt: '2026-12-24T00:00:00.000Z', updatedAt: '2026-12-24T00:00:00.000Z',
    }] })
    vi.stubGlobal('fetch', fetchMock)
    const remote = createRemoteBackend()
    expect(remote.kind).toBe('remote')
    const items = await remote.loadLibrary()
    expect(items?.[0].playbackUrl).toBe(new URL('/api/media/video%201', window.location.origin).toString())
    expect(fetchMock).toHaveBeenCalledWith('/api/library', expect.objectContaining({ credentials: 'same-origin' }))
    await expect(remote.saveLibrary([])).rejects.toThrow('局域网浏览器仅可查看和播放')
  })

  it('logs in through the host password and reports a rejected password', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ authenticated: true }) })
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ authenticated: true }) })
      .mockResolvedValueOnce({ ok: false, status: 401, json: async () => ({ error: '访问密码不正确，请重试' }) })
    vi.stubGlobal('fetch', fetchMock)
    const remote = createRemoteBackend()
    await expect(remote.accessSessionActive?.()).resolves.toBe(true)
    await remote.unlockAccess('page password')
    expect(fetchMock.mock.calls[1]).toEqual(['/api/login', expect.objectContaining({
      method: 'POST', credentials: 'same-origin', body: JSON.stringify({ password: 'page password' }),
    })])
    await expect(remote.unlockAccess('wrong password')).rejects.toThrow('访问密码不正确，请重试')
    expect(fetchMock.mock.calls[2]?.[1]?.body).toBe(JSON.stringify({ password: 'wrong password' }))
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
    const expected = '浏览器预览不支持隐藏项目，请使用桌面端'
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
