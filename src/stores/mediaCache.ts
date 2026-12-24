import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import { getBackend } from '@/lib/backend'
import { collectMediaCacheTargets, collectMediaCacheUrls, isCacheableMediaUrl, mediaCacheRefererFor } from '@/lib/media-cache'
import type { MediaCacheEntry, MediaCacheStats, MediaItem, SourceId } from '@/lib/types'
import { errorMessage } from '@/lib/utils'

export interface MediaCacheBatchResult {
  ok: boolean
  total: number
  cached: number
  failed: number
  error?: string
  errors: string[]
}

const AUTO_RETRY_MS = 30_000

function cacheKey(url: string): string {
  return url.trim()
}

function cleanReferer(referer?: string): string | undefined {
  const value = referer?.trim()
  return value && /^https?:\/\//i.test(value) ? value : undefined
}

export const useMediaCacheStore = defineStore('mediaCache', () => {
  const api = getBackend().mediaCache
  const available = computed(() => Boolean(api))
  const srcByUrl = ref<Record<string, string>>({})
  const entriesByUrl = ref<Record<string, MediaCacheEntry>>({})
  const stats = ref<MediaCacheStats | null>(null)
  const statsLoading = ref(false)
  const clearing = ref(false)
  const caching = ref(false)
  const error = ref('')
  let generation = 0
  const inflight = new Map<string, Promise<string>>()
  const retryAfter = new Map<string, number>()

  function requireApi() {
    if (!api) throw new Error('当前环境不支持本地媒体缓存，请使用桌面端')
    return api
  }

  /** 已缓存的本地图片地址（用于 <img src> / 海报），没有命中时返回 undefined。 */
  function srcFor(url: string | null | undefined): string | undefined {
    if (!url) return undefined
    return srcByUrl.value[cacheKey(url)]
  }

  function cachedCountForItem(item: Pick<MediaItem, 'coverUrl' | 'images'>): number {
    return collectMediaCacheUrls(item).filter((url) => Boolean(srcByUrl.value[url])).length
  }

  function isItemCached(item: Pick<MediaItem, 'coverUrl' | 'images'>): boolean {
    const urls = collectMediaCacheUrls(item)
    return urls.length > 0 && urls.every((url) => Boolean(srcByUrl.value[url]))
  }

  async function applyEntry(key: string, entry: MediaCacheEntry): Promise<string> {
    const source = requireApi()
    if (!entry?.path) throw new Error('媒体缓存没有返回本地文件路径')
    const src = await source.fileUrl(entry.path)
    srcByUrl.value = { ...srcByUrl.value, [key]: src }
    entriesByUrl.value = { ...entriesByUrl.value, [key]: { ...entry, url: key } }
    retryAfter.delete(key)
    return src
  }

  /** 下载并写入缓存；同一地址的并发请求会复用同一次任务。 */
  async function resolveUrl(url: string, source: SourceId, referer?: string): Promise<string> {
    const cache = requireApi()
    const key = cacheKey(url)
    if (!isCacheableMediaUrl(key)) throw new Error('该图片地址无法缓存（仅支持 http/https）')
    if (clearing.value) throw new Error('正在清理媒体缓存，请稍后再试')
    const existing = srcByUrl.value[key]
    if (existing) return existing
    const pending = inflight.get(key)
    if (pending) return pending
    const gen = generation
    const task = (async () => {
      const entry = await cache.fetch(key, source, cleanReferer(referer))
      if (gen !== generation) throw new Error('媒体缓存已清空，请稍后重试')
      const result = await applyEntry(key, entry)
      if (gen !== generation) throw new Error('媒体缓存已清空，请稍后重试')
      return result
    })()
    inflight.set(key, task)
    try {
      return await task
    } finally {
      if (inflight.get(key) === task) inflight.delete(key)
    }
  }

  /** 卡片封面自动缓存：失败静默（仍显示远程图），30 秒内不反复重试。 */
  async function ensureCover(item: MediaItem): Promise<string | null> {
    if (!api || item.hidden || !isCacheableMediaUrl(item.coverUrl)) return null
    const key = cacheKey(item.coverUrl!)
    const existing = srcByUrl.value[key]
    if (existing) return existing
    const retryAt = retryAfter.get(key)
    if (retryAt && Date.now() < retryAt) return null
    try {
      return await resolveUrl(key, item.source, mediaCacheRefererFor(item))
    } catch {
      retryAfter.set(key, Date.now() + AUTO_RETRY_MS)
      return null
    }
  }

  /** 打开详情时只查磁盘上已有的缓存，不联网。 */
  async function hydrateUrls(urls: readonly string[]): Promise<number> {
    if (!api) return 0
    const gen = generation
    let loaded = 0
    await Promise.allSettled(urls.map(async (raw) => {
      const key = cacheKey(raw)
      if (!key || srcByUrl.value[key] || inflight.has(key)) return
      try {
        const entry = await api.lookup(key)
        if (!entry || gen !== generation) return
        await applyEntry(key, entry)
        if (gen === generation) loaded += 1
      } catch {
        // 缓存目录里的旧文件读不到时回退到原始远程图片。
      }
    }))
    return loaded
  }

  async function hydrateItem(item: MediaItem): Promise<number> {
    return hydrateUrls(collectMediaCacheUrls(item))
  }

  /** 打开详情前准备：读已缓存图片，普通条目再自动缓存封面。 */
  async function prepareItem(item: MediaItem): Promise<void> {
    if (!api) return
    await hydrateItem(item)
    if (!item.hidden) await ensureCover(item)
  }

  async function refreshStats(): Promise<MediaCacheStats | null> {
    if (!api) {
      stats.value = null
      return null
    }
    statsLoading.value = true
    error.value = ''
    try {
      const next = await api.stats()
      stats.value = next
      return next
    } catch (cause) {
      error.value = errorMessage(cause)
      return null
    } finally {
      statsLoading.value = false
    }
  }

  /** 下载封面 / 图集到本地；重复调用已缓存的地址不会重新联网。 */
  async function cacheItems(
    items: readonly MediaItem[],
    onProgress?: (completed: number, total: number, cached: number, failed: number) => void,
  ): Promise<MediaCacheBatchResult> {
    const cache = requireApi()
    if (caching.value) throw new Error('已有缓存任务正在进行，请稍候')
    caching.value = true
    error.value = ''
    const targets = collectMediaCacheTargets(items)
    let cached = 0
    let failed = 0
    const errors: string[] = []
    try {
      for (let index = 0; index < targets.length; index += 1) {
        const target = targets[index]
        try {
          await resolveUrl(target.url, target.source, target.referer)
          cached += 1
        } catch (cause) {
          failed += 1
          errors.push(errorMessage(cause))
        }
        onProgress?.(index + 1, targets.length, cached, failed)
      }
      await refreshStats()
      if (failed) error.value = errors[0] || '部分图片缓存失败'
      return { ok: failed === 0, total: targets.length, cached, failed, error: errors[0], errors }
    } finally {
      caching.value = false
    }
  }

  /** 清空本机缓存目录并丢弃前端引用；会先等待进行中的缓存请求结束。 */
  async function clearCache(): Promise<MediaCacheStats> {
    const cache = requireApi()
    if (clearing.value) throw new Error('正在清理媒体缓存，请稍候')
    clearing.value = true
    generation += 1
    error.value = ''
    try {
      if (inflight.size) await Promise.allSettled([...inflight.values()])
      const next = await cache.clear()
      srcByUrl.value = {}
      entriesByUrl.value = {}
      retryAfter.clear()
      stats.value = next
      return next
    } catch (cause) {
      error.value = errorMessage(cause)
      throw cause
    } finally {
      clearing.value = false
    }
  }

  return {
    available,
    srcByUrl,
    entriesByUrl,
    stats,
    statsLoading,
    clearing,
    caching,
    error,
    srcFor,
    cachedCountForItem,
    isItemCached,
    resolveUrl,
    ensureCover,
    hydrateUrls,
    hydrateItem,
    prepareItem,
    refreshStats,
    cacheItems,
    clearCache,
  }
})