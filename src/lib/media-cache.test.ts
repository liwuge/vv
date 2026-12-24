import { describe, expect, it } from 'vitest'
import type { MediaItem, SourceId } from '@/lib/types'
import {
  cacheProgressLabel,
  collectMediaCacheTargets,
  collectMediaCacheUrls,
  isCacheableMediaUrl,
  mediaCacheRefererFor,
} from './media-cache'

type CacheItem = Pick<MediaItem, 'coverUrl' | 'images' | 'sourceUrl' | 'source'>

function item(patch: Partial<CacheItem>): CacheItem {
  return { coverUrl: undefined, images: [], sourceUrl: 'https://x.com/example/status/12345', source: 'x' as SourceId, ...patch }
}

describe('media cache helper functions', () => {
  it('accepts only trimmed HTTP(S) image URLs', () => {
    expect(isCacheableMediaUrl('https://cdn.example.com/a.jpg')).toBe(true)
    expect(isCacheableMediaUrl('  http://cdn.example.com/a.jpg  ')).toBe(true)
    expect(isCacheableMediaUrl('data:image/png;base64,abc')).toBe(false)
    expect(isCacheableMediaUrl('blob:https://example.com/abc')).toBe(false)
    expect(isCacheableMediaUrl('/Users/me/a.jpg')).toBe(false)
    expect(isCacheableMediaUrl('')).toBe(false)
    expect(isCacheableMediaUrl(null)).toBe(false)
  })

  it('collects the cover first then gallery images, trimming and deduplicating', () => {
    expect(
      collectMediaCacheUrls(item({ coverUrl: ' https://img.test/cover.jpg ', images: ['https://img.test/1.jpg', 'https://img.test/cover.jpg', 'https://img.test/1.jpg', 'data:image/png;base64,x', 'https://img.test/2.jpg'] })),
    ).toEqual(['https://img.test/cover.jpg', 'https://img.test/1.jpg', 'https://img.test/2.jpg'])
    expect(collectMediaCacheUrls(item({ images: ['ftp://img.test/a.jpg', 'https://img.test/only.jpg'] }))).toEqual(['https://img.test/only.jpg'])
    expect(collectMediaCacheUrls(item({}))).toEqual([])
  })

  it('uses an HTTP(S) source page as referer and ignores unsafe values', () => {
    expect(mediaCacheRefererFor({ sourceUrl: ' https://x.com/a/status/1 ' })).toBe('https://x.com/a/status/1')
    expect(mediaCacheRefererFor({ sourceUrl: 'file:///etc/passwd' })).toBeUndefined()
    expect(mediaCacheRefererFor({ sourceUrl: 'magnet:?xt=urn:btih:abc' })).toBeUndefined()
    expect(mediaCacheRefererFor({ sourceUrl: '' })).toBeUndefined()
  })

  it('merges targets across items while fetching every repeated image URL only once', () => {
    const first = item({ coverUrl: 'https://img.test/cover.jpg', images: ['https://img.test/1.jpg'], source: 'x' })
    const second = item({
      coverUrl: 'https://img.test/cover.jpg',
      images: ['https://img.test/2.jpg', 'https://img.test/1.jpg'],
      source: 'web',
      sourceUrl: 'https://example.com/post',
    })
    expect(collectMediaCacheTargets([first, second])).toEqual([
      { url: 'https://img.test/cover.jpg', source: 'x', referer: 'https://x.com/example/status/12345' },
      { url: 'https://img.test/1.jpg', source: 'x', referer: 'https://x.com/example/status/12345' },
      { url: 'https://img.test/2.jpg', source: 'web', referer: 'https://example.com/post' },
    ])
  })

  it('formats progress labels for empty and clamped counts', () => {
    expect(cacheProgressLabel(0, 0)).toBe('没有可缓存的图片')
    expect(cacheProgressLabel(0, -2)).toBe('没有可缓存的图片')
    expect(cacheProgressLabel(0, 3)).toBe('正在缓存图片 0 / 3')
    expect(cacheProgressLabel(2, 3)).toBe('正在缓存图片 2 / 3')
    expect(cacheProgressLabel(5, 3)).toBe('正在缓存图片 3 / 3')
  })
})
