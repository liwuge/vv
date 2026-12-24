import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { MediaCacheEntry, MediaCacheStats, MediaItem } from '@/lib/types'
import { createMediaItem } from '@/lib/sources'

const api = vi.hoisted(() => ({
  fetch: vi.fn(),
  lookup: vi.fn(),
  stats: vi.fn(),
  clear: vi.fn(),
  fileUrl: vi.fn(),
}))
const holder = vi.hoisted(() => ({ mediaCache: undefined as undefined | typeof api }))

vi.mock('@/lib/backend', () => ({ getBackend: () => ({ kind: 'tauri', mediaCache: holder.mediaCache }) }))

import { useMediaCacheStore } from './mediaCache'

function entry(url: string, name?: string): MediaCacheEntry {
  return { url, path: `/cache/${name ?? 'image.jpg'}`, bytes: 123, contentType: 'image/jpeg' }
}
function stats(overrides: Partial<MediaCacheStats> = {}): MediaCacheStats {
  return { count: 1, bytes: 123, dir: '/cache', ...overrides }
}
function media(patch: Partial<Parameters<typeof createMediaItem>[0]> = {}): MediaItem {
  return createMediaItem({
    id: 'item-1', title: '示例项目', source: 'x', sourceUrl: 'https://x.com/example/status/12345',
    coverUrl: 'https://img.test/cover.jpg', ...patch,
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  holder.mediaCache = api
  api.fileUrl.mockImplementation(async (path: string) => `asset://${path}`)
  api.fetch.mockImplementation(async (url: string) => entry(url, url.split('/').pop()))
  api.lookup.mockResolvedValue(null)
  api.stats.mockResolvedValue(stats())
  api.clear.mockResolvedValue(stats({ count: 0, bytes: 0 }))
  setActivePinia(createPinia())
})

describe('media cache store', () => {
  it('fetches a missing image and exposes its local asset URL through srcFor', async () => {
    const store = useMediaCacheStore()
    const url = 'https://img.test/cover.jpg'
    expect(store.available).toBe(true)
    const src = await store.resolveUrl(url, 'x', 'https://x.com/example/status/12345')
    expect(api.fetch).toHaveBeenCalledWith(url, 'x', 'https://x.com/example/status/12345')
    expect(api.fileUrl).toHaveBeenCalledWith('/cache/cover.jpg')
    expect(src).toBe('asset:///cache/cover.jpg')
    expect(store.srcFor(url)).toBe(src)
    expect(store.entriesByUrl[url]).toMatchObject({ url, path: '/cache/cover.jpg', bytes: 123 })
    expect(store.cachedCountForItem(media())).toBe(1)
    expect(store.isItemCached(media())).toBe(true)
  })

  it('keeps one in-flight request per URL and reuses cached entries afterwards', async () => {
    let release!: (value: MediaCacheEntry) => void
    api.fetch.mockImplementation(() => new Promise<MediaCacheEntry>((resolve) => { release = resolve }))
    const store = useMediaCacheStore()
    const url = 'https://img.test/same.jpg'
    const first = store.resolveUrl(url, 'x')
    const second = store.resolveUrl(url, 'x')
    expect(api.fetch).toHaveBeenCalledTimes(1)
    release(entry(url, 'same.jpg'))
    await expect(Promise.all([first, second])).resolves.toEqual(['asset:///cache/same.jpg', 'asset:///cache/same.jpg'])
    expect(api.fileUrl).toHaveBeenCalledTimes(1)
    await store.resolveUrl(url, 'x')
    expect(api.fetch).toHaveBeenCalledTimes(1)
  })

  it('rejects non-HTTP image URLs and strips unsafe referers', async () => {
    const store = useMediaCacheStore()
    await expect(store.resolveUrl('data:image/png;base64,x', 'x')).rejects.toThrow('该图片地址无法缓存')
    expect(api.fetch).not.toHaveBeenCalled()
    await store.resolveUrl('https://img.test/b.jpg', 'x', 'file:///Users/me/secret')
    expect(api.fetch).toHaveBeenLastCalledWith('https://img.test/b.jpg', 'x', undefined)
  })

  it('skips auto caching for hidden items and pauses retries after a failure', async () => {
    api.fetch.mockRejectedValue(new Error('offline'))
    const store = useMediaCacheStore()
    await expect(store.ensureCover({ ...media(), hidden: true })).resolves.toBeNull()
    await expect(store.ensureCover(media({ coverUrl: undefined }))).resolves.toBeNull()
    expect(api.fetch).not.toHaveBeenCalled()
    await expect(store.ensureCover(media())).resolves.toBeNull()
    await expect(store.ensureCover(media())).resolves.toBeNull()
    expect(api.fetch).toHaveBeenCalledTimes(1)
    expect(store.error).toBe('')
  })

  it('hydrates only from lookup and auto caches covers only for visible items', async () => {
    const cachedUrl = 'https://img.test/cached.jpg'
    api.lookup.mockImplementation(async (url: string) => (url === cachedUrl ? entry(url, 'cached.jpg') : null))
    const store = useMediaCacheStore()
    const loaded = await store.hydrateUrls([cachedUrl, ' https://img.test/missing.jpg '])
    expect(loaded).toBe(1)
    expect(api.lookup).toHaveBeenCalledTimes(2)
    expect(api.fetch).not.toHaveBeenCalled()
    expect(store.srcFor(cachedUrl)).toBe('asset:///cache/cached.jpg')
    expect(store.srcFor('https://img.test/missing.jpg')).toBeUndefined()

    const hidden = { ...media({ id: 'hidden', coverUrl: 'https://img.test/hidden.jpg' }), hidden: true }
    await store.prepareItem(hidden)
    expect(api.fetch).not.toHaveBeenCalled()
    await store.prepareItem(media({ id: 'fresh', coverUrl: 'https://img.test/fresh.jpg' }))
    expect(api.fetch).toHaveBeenCalledWith('https://img.test/fresh.jpg', 'x', 'https://x.com/example/status/12345')
  })

  it('caches all unique cover and gallery images, reports progress, and records failures', async () => {
    const first = media({
      id: 'a', coverUrl: 'https://img.test/a.jpg',
      images: ['https://img.test/a2.jpg', 'https://img.test/a.jpg'],
    })
    const second = media({
      id: 'b', source: 'web', sourceUrl: 'https://example.com/b',
      coverUrl: 'https://img.test/a.jpg', images: ['https://img.test/b.jpg'],
    })
    api.fetch.mockImplementation(async (url: string) => {
      if (url.endsWith('/b.jpg')) throw new Error('403 Forbidden')
      return entry(url, url.split('/').pop())
    })
    api.stats.mockResolvedValue(stats({ count: 2, bytes: 246 }))
    const store = useMediaCacheStore()
    const progress: number[][] = []
    const result = await store.cacheItems([first, second], (done, total, cached, failed) => progress.push([done, total, cached, failed]))
    expect(result).toMatchObject({ ok: false, total: 3, cached: 2, failed: 1, error: '403 Forbidden' })
    expect(result.errors).toEqual(['403 Forbidden'])
    expect(progress).toEqual([[1, 3, 1, 0], [2, 3, 2, 0], [3, 3, 2, 1]])
    expect(api.fetch).toHaveBeenCalledTimes(3)
    expect(api.stats).toHaveBeenCalledTimes(1)
    expect(store.stats).toEqual(stats({ count: 2, bytes: 246 }))
    expect(store.error).toBe('403 Forbidden')
    expect(store.cachedCountForItem(first)).toBe(2)
    expect(store.isItemCached(second)).toBe(false)
  })

  it('reports an empty batch without calling stats or loading any image', async () => {
    const store = useMediaCacheStore()
    const result = await store.cacheItems([media({ coverUrl: undefined, images: [] })])
    expect(result).toMatchObject({ ok: true, total: 0, cached: 0, failed: 0, errors: [] })
    expect(api.fetch).not.toHaveBeenCalled()
    expect(api.stats).toHaveBeenCalledTimes(1)
  })

  it('clears entries, waits for in-flight fetches, and rejects cache writes while clearing', async () => {
    let release!: (value: MediaCacheEntry) => void
    api.fetch.mockImplementation(() => new Promise<MediaCacheEntry>((resolve) => { release = resolve }))
    api.clear.mockResolvedValue(stats({ count: 0, bytes: 0 }))
    const store = useMediaCacheStore()
    const firstUrl = 'https://img.test/one.jpg'
    const resolving = store.resolveUrl(firstUrl, 'x')
    const clearing = store.clearCache()
    expect(store.clearing).toBe(true)
    await expect(store.resolveUrl('https://img.test/two.jpg', 'x')).rejects.toThrow('正在清理媒体缓存')
    release(entry(firstUrl, 'one.jpg'))
    await expect(resolving).rejects.toThrow('媒体缓存已清空')
    const result = await clearing
    expect(result).toEqual(stats({ count: 0, bytes: 0 }))
    expect(api.clear).toHaveBeenCalledTimes(1)
    expect(store.clearing).toBe(false)
    expect(store.srcFor(firstUrl)).toBeUndefined()
    expect(store.stats).toEqual(stats({ count: 0, bytes: 0 }))
  })

  it('refuses overlapping cache batches while one is running', async () => {
    let release!: (value: MediaCacheEntry) => void
    api.fetch.mockImplementation(() => new Promise<MediaCacheEntry>((resolve) => { release = resolve }))
    const store = useMediaCacheStore()
    const first = store.cacheItems([media({ coverUrl: 'https://img.test/one.jpg' })])
    expect(store.caching).toBe(true)
    await expect(store.cacheItems([media({ coverUrl: 'https://img.test/two.jpg' })])).rejects.toThrow('已有缓存任务正在进行')
    release(entry('https://img.test/one.jpg', 'one.jpg'))
    await expect(first).resolves.toMatchObject({ ok: true, total: 1, cached: 1 })
    expect(store.caching).toBe(false)
  })

  it('surfaces stats errors and degrades cleanly when no desktop cache API exists', async () => {
    api.stats.mockRejectedValueOnce(new Error('disk unavailable'))
    const store = useMediaCacheStore()
    expect(await store.refreshStats()).toBeNull()
    expect(store.error).toBe('disk unavailable')
    expect(store.statsLoading).toBe(false)

    holder.mediaCache = undefined
    setActivePinia(createPinia())
    const web = useMediaCacheStore()
    expect(web.available).toBe(false)
    await expect(web.resolveUrl('https://img.test/a.jpg', 'web')).rejects.toThrow('当前环境不支持本地媒体缓存')
    expect(await web.refreshStats()).toBeNull()
    expect(await web.hydrateUrls(['https://img.test/a.jpg'])).toBe(0)
    expect(await web.ensureCover(media())).toBeNull()
  })
})
