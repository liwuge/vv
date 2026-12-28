import type { MediaItem, SourceId } from '@/lib/types'

/** 仅 http(s) 图片可以写入本地媒体缓存。 */
export function isCacheableMediaUrl(url: string | null | undefined): url is string {
  return Boolean(url && /^https?:\/\//i.test(url.trim()))
}

/** 顺序收集条目可缓存的封面与图集原图地址，去掉空白与重复项。 */
export function collectMediaCacheUrls(
  item: Pick<MediaItem, 'coverUrl' | 'images'>,
): string[] {
  const result: string[] = []
  const candidates = [item.coverUrl, ...(item.images ?? [])]
  for (const raw of candidates) {
    if (!isCacheableMediaUrl(raw)) continue
    const url = raw.trim()
    if (!result.includes(url)) result.push(url)
  }
  return result
}

/** 下载封面 / 图集时附带来源页作为 Referer，只接受 http(s)。 */
export function mediaCacheRefererFor(item: Pick<MediaItem, 'sourceUrl'>): string | undefined {
  const url = item.sourceUrl?.trim()
  return url && /^https?:\/\//i.test(url) ? url : undefined
}

export interface MediaCacheTarget {
  url: string
  source: SourceId
  referer?: string
}

/** 为批量缓存汇总去重后的目标；同一张图片只请求一次。 */
export function collectMediaCacheTargets(items: readonly Pick<MediaItem, 'coverUrl' | 'images' | 'sourceUrl' | 'source'>[]): MediaCacheTarget[] {
  const result: MediaCacheTarget[] = []
  const seen = new Set<string>()
  for (const item of items) {
    const referer = mediaCacheRefererFor(item)
    for (const url of collectMediaCacheUrls(item)) {
      if (seen.has(url)) continue
      seen.add(url)
      result.push({ url, source: item.source, referer })
    }
  }
  return result
}

/** 根据条目图片地址总量与命中数生成易读的进度文案。 */
export function cacheProgressLabel(completed: number, total: number): string {
  if (total <= 0) return '没有可缓存的图片'
  return `正在缓存图片 ${Math.min(completed, total)} / ${total}`
}
