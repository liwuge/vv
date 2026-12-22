import { describe, expect, it } from 'vitest'
import {
  computeFacetCounts,
  computeQuickCounts,
  createDefaultFilters,
  filterItems,
  hasAnyFilter,
} from '@/lib/library'
import {
  createMediaItem,
  detectSource,
  downloadableVideoUrl,
  extractHashtags,
  isDirectVideoUrl,
  isHlsUrl,
  isHttpUrl,
  isXStatusUrl,
  normalizeLinkInput,
  parseMagnet,
  playableMediaUrl,
  resolveLinkLocally,
} from '@/lib/sources'
import { formatBytes, formatDuration, formatDurationInput, parseDurationInput, splitList, truncate } from '@/lib/utils'
import { isLegacyDemoItem } from '@/lib/legacySamples'
import type { ItemDraft } from '@/lib/sources'

const HASH = '0123456789abcdef0123456789abcdef01234567'
const MAGNET = `magnet:?xt=urn:btih:${HASH}&dn=${encodeURIComponent('海边的风 1080p')}&tr=${encodeURIComponent('udp://tracker.example:80/announce')}`

describe('link normalization and source detection', () => {
  it('normalizes pasted links without clobbering explicit protocols', () => {
    expect(normalizeLinkInput('  <https://example.com/a>  ')).toBe('https://example.com/a')
    expect(normalizeLinkInput('x.com/demo/status/123')).toBe('https://x.com/demo/status/123')
    expect(normalizeLinkInput('//cdn.example.com/video.mp4')).toBe('https://cdn.example.com/video.mp4')
    expect(normalizeLinkInput(MAGNET)).toBe(MAGNET)
  })

  it.each([
    ['https://x.com/demo/status/123', 'x'],
    ['https://twitter.com/demo/status/123', 'x'],
    ['https://www.t.me/demo/42', 'telegram'],
    ['https://missav.example/video/demo', 'missav'],
    [`magnet:?xt=urn:btih:${HASH}`, 'magnet'],
    ['file:///tmp/demo.mp4', 'local'],
    ['https://example.com/watch?id=1', 'web'],
  ])('detects %s as %s', (url, source) => {
    expect(detectSource(url)).toBe(source)
  })

  it('recognizes direct video and HLS URLs even with query strings', () => {
    expect(isDirectVideoUrl('https://cdn.example.com/a/flower.MP4?token=1')).toBe(true)
    expect(isDirectVideoUrl('https://cdn.example.com/a/trailer.OGV?token=1')).toBe(true)
    expect(isDirectVideoUrl('https://cdn.example.com/a/archive.MKV?token=1')).toBe(true)
    expect(isDirectVideoUrl('https://cdn.example.com/page.html')).toBe(false)
    expect(isHlsUrl('https://cdn.example.com/live/index.m3u8?token=1')).toBe(true)
    expect(isHlsUrl('https://cdn.example.com/video.mp4')).toBe(false)
    expect(isDirectVideoUrl('ftp://cdn.example.com/video.mp4')).toBe(false)
    expect(isHlsUrl('ftp://cdn.example.com/live.m3u8')).toBe(false)
    expect(isHttpUrl('https://cdn.example.com/video.mp4')).toBe(true)
    expect(isHttpUrl('file:///tmp/video.mp4')).toBe(false)
    expect(isHttpUrl('https://')).toBe(false)
  })

  it('never advertises magnets, invalid or non-stream URLs as playable', () => {
    expect(playableMediaUrl({ sourceUrl: 'https://example.com/watch', playbackUrl: MAGNET, downloadUrl: MAGNET })).toBeUndefined()
    expect(playableMediaUrl({ sourceUrl: 'https://example.com/watch', playbackUrl: 'ftp://cdn.example/v.mp4' })).toBeUndefined()
    expect(playableMediaUrl({ sourceUrl: 'https://example.com/watch', downloadUrl: 'javascript:alert(1)' })).toBeUndefined()
    expect(playableMediaUrl({ sourceUrl: 'file:///tmp/clip.mp4' })).toBe('file:///tmp/clip.mp4')
    expect(playableMediaUrl({ sourceUrl: 'https://example.com/watch', downloadUrl: ' https://cdn.example/clip.mp4 ' })).toBe(
      'https://cdn.example/clip.mp4',
    )
  })

  it('keeps HLS playlists playable without advertising a misleading video download', () => {
    const hls = 'https://cdn.example.com/live/index.m3u8?token=1'
    expect(downloadableVideoUrl({ sourceUrl: hls })).toBeUndefined()
    expect(downloadableVideoUrl({ sourceUrl: hls, downloadUrl: hls })).toBeUndefined()
    expect(downloadableVideoUrl({ sourceUrl: 'https://example.com/watch', downloadUrl: hls })).toBeUndefined()
    expect(downloadableVideoUrl({ sourceUrl: 'https://cdn.example.com/archive.MKV?token=1' })).toBe(
      'https://cdn.example.com/archive.MKV?token=1',
    )
    expect(downloadableVideoUrl({ sourceUrl: hls, downloadUrl: 'https://cdn.example.com/clip.webm' })).toBe(
      'https://cdn.example.com/clip.webm',
    )
    expect(downloadableVideoUrl({ sourceUrl: 'https://example.com/watch', downloadUrl: 'https://cdn.example.com/file.pdf' })).toBe(
      'https://cdn.example.com/file.pdf',
    )
    expect(downloadableVideoUrl({ sourceUrl: 'file:///tmp/clip.mp4' })).toBeUndefined()
  })
})

describe('X status URL eligibility', () => {
  it.each([
    'https://x.com/NASA/status/2132163081526493577',
    'https://x.com/artist/status/123',
    'https://twitter.com/a/statuses/12345',
    'https://www.x.com/a/status/12345?s=20',
    'https://fxtwitter.com/a/status/12345',
    'https://vxtwitter.com/a/status/12345/photo/1',
    'https://fixupx.com/a/status/12345',
    'x.com/a/status/12345',
  ])('accepts %s', (url) => expect(isXStatusUrl(url)).toBe(true))

  it.each([
    'https://x.com/artist',
    'https://example.com/a/status/12345',
    'https://x.com/a/status/12345abc',
    'https://x.com/a/status/12345678901234567890123456',
    'ftp://x.com/a/status/12345',
    'not a url',
  ])('rejects %s', (url) => expect(isXStatusUrl(url)).toBe(false))
})

describe('magnet parsing and local resolution', () => {
  it('extracts hash, decoded name and trackers', () => {
    const magnet = parseMagnet(MAGNET)
    expect(magnet).not.toBeNull()
    expect(magnet?.hash).toBe(HASH)
    expect(magnet?.title).toBe('海边的风 1080p')
    expect(magnet?.trackers).toEqual(['udp://tracker.example:80/announce'])
  })

  it('accepts base32 hashes but rejects an incomplete magnet', () => {
    expect(parseMagnet('magnet:?xt=urn:btih:ABCDEFGHIJKLMNOPQRSTUVWXYZ234567')?.hash).toHaveLength(32)
    expect(parseMagnet('magnet:?xt=urn:btih:short')).toBeNull()
    expect(parseMagnet('https://example.com')).toBeNull()
  })

  it('resolves a direct video into separated playback and download metadata', () => {
    const result = resolveLinkLocally('https://cdn.example.com/my-video.mp4')
    expect(result.title).toBe('my video')
    expect(result.playbackUrl).toBe('https://cdn.example.com/my-video.mp4')
    expect(result.downloadUrl).toBe(result.sourceUrl)
  })

  it('keeps a direct HLS entry playable in the browser preview without a fake download', () => {
    const result = resolveLinkLocally('https://cdn.example.com/live/index.m3u8?token=1')
    expect(result.playbackUrl).toBe('https://cdn.example.com/live/index.m3u8?token=1')
    expect(result.downloadUrl).toBeUndefined()
  })

  it('produces a clear warning for malformed magnets and URLs', () => {
    expect(resolveLinkLocally('magnet:?xt=urn:btih:bad').warnings).toContain('磁力链接缺少合法的 btih 哈希')
    expect(resolveLinkLocally('just some words').warnings?.[0]).toContain('无法识别的链接格式')
  })

  it('deduplicates hashtags and caps the tag list', () => {
    expect(extractHashtags('#电影 #夜景 #电影 #高清_1080 —— 文本')).toEqual(['电影', '夜景', '高清_1080'])
    expect(extractHashtags('a #1 #2 #3 #4 #5 #6 #7 #8 #9')).toHaveLength(8)
    expect(extractHashtags(undefined)).toEqual([])
  })
})

describe('library filtering, sorting and counts', () => {
  const items = [
    createMediaItem({
      id: 'x-1',
      title: 'Neon Harbor',
      source: 'x',
      author: 'NightBus',
      performers: ['Aya'],
      tags: ['city', 'film'],
      durationSec: 120,
      year: 2024,
      addedAt: '2026-01-03T00:00:00.000Z',
      playbackUrl: 'https://cdn.example.com/a.mp4',
    }),
    createMediaItem({
      id: 'magnet-1',
      title: 'Untagged Archive',
      source: 'magnet',
      sourceUrl: MAGNET,
      downloadUrl: MAGNET,
      author: 'Archive',
      tags: [],
      durationSec: 300,
      year: 2020,
      addedAt: '2026-01-02T00:00:00.000Z',
    }),
    createMediaItem({
      id: 'local-1',
      title: 'Local Flowers',
      source: 'local',
      author: 'Aya',
      tags: ['film', 'garden'],
      durationSec: 30,
      year: 2022,
      addedAt: '2026-01-01T00:00:00.000Z',
      localPath: '/tmp/flowers.mp4',
    }),
  ]
  const filter = (filters: Parameters<typeof filterItems>[1]) => filterItems(items, filters, new Set<string>())

  it('searches case-insensitively across text fields and requires every term', () => {
    const defaults = createDefaultFilters()
    expect(filter({ ...defaults, search: 'harbor aya' }).map((entry) => entry.id)).toEqual(['x-1'])
    expect(filter({ ...defaults, search: 'harbor garden' })).toHaveLength(0)
    expect(filter({ ...createDefaultFilters(), search: 'UNTAGGED' }).map((entry) => entry.id)).toEqual(['magnet-1'])
  })

  it('supports quick views and combined facets', () => {
    const defaults = createDefaultFilters()
    expect(filter({ ...defaults, quick: 'playable' }).map((entry) => entry.id)).toEqual(['x-1', 'local-1'])
    expect(filter({ ...defaults, quick: 'local' }).map((entry) => entry.id)).toEqual(['local-1'])
    expect(filter({ ...defaults, quick: 'untagged' }).map((entry) => entry.id)).toEqual(['magnet-1'])

    const combined = { ...defaults, sources: ['x' as const], tags: ['film', 'garden'], performers: ['Aya'] }
    expect(hasAnyFilter(combined)).toBe(true)
    expect(filter(combined).map((entry) => entry.id)).toEqual(['x-1'])
  })

  it('sorts by recency, title and duration', () => {
    const defaults = createDefaultFilters()
    expect(filter({ ...defaults, sort: 'recent' }).map((entry) => entry.id)).toEqual(['x-1', 'magnet-1', 'local-1'])
    expect(filter({ ...defaults, sort: 'year' }).map((entry) => entry.id)).toEqual(['x-1', 'local-1', 'magnet-1'])
    expect(filter({ ...defaults, sort: 'duration' }).map((entry) => entry.id)).toEqual(['magnet-1', 'x-1', 'local-1'])
    expect(filter({ ...defaults, sort: 'title' })).toHaveLength(3)
  })

  it('computes quick counts and facets without letting a facet filter itself out', () => {
    const defaults = createDefaultFilters()
    expect(computeQuickCounts(items, defaults, new Set())).toMatchObject({ all: 3, playable: 2, local: 1, untagged: 1 })

    const filtered = { ...defaults, sources: ['x' as const] }
    const facets = computeFacetCounts(items, filtered, new Set())
    expect(facets.sources).toEqual({ x: 1, telegram: 0, missav: 0, magnet: 1, local: 1, web: 0 })
    expect(facets.tags).toEqual({ city: 1, film: 1 })
  })

  it('filters actively downloading items into the downloading view', () => {
    const filters = { ...createDefaultFilters(), quick: 'downloading' as const }
    expect(filterItems(items, filters, new Set(['local-1']))).toHaveLength(1)
    expect(filterItems(items, filters, new Set())).toHaveLength(0)
  })

  it('treats a direct video URL as playable without mistaking a magnet task for a stream', () => {
    const direct = createMediaItem({ id: 'direct', title: 'Direct', sourceUrl: 'https://cdn.example/video.mp4?token=1' })
    const magnet = createMediaItem({ id: 'magnet', title: 'Magnet', sourceUrl: MAGNET, downloadUrl: MAGNET })
    const filters = { ...createDefaultFilters(), quick: 'playable' as const }
    expect(filterItems([direct, magnet], filters, new Set()).map((entry) => entry.id)).toEqual(['direct'])
  })

  it('removes only old built-in demo records during migration', () => {
    expect(isLegacyDemoItem(createMediaItem({ sourceUrl: 'https://archive.example.com/media/quiet-frequencies' }))).toBe(true)
    expect(isLegacyDemoItem(createMediaItem({ coverUrl: '/covers/after-hours.svg' }))).toBe(true)
    expect(isLegacyDemoItem(createMediaItem({ sourceUrl: 'https://example.com/my-own-video', coverUrl: 'https://cdn.example.com/cover.jpg' }))).toBe(false)
  })

  it('coerces malformed persisted fields into a safe, searchable media record', () => {
    const restored = createMediaItem({
      id: 42,
      title: '   ',
      source: 'unknown-source',
      sourceUrl: 123,
      author: { name: 'nested' },
      performers: [' Aya ', 'Aya', '', 7],
      tags: 'not-an-array',
      durationSec: '120',
      year: 2024.5,
      favorite: 'yes',
      addedAt: 0,
      updatedAt: null,
    } as unknown as ItemDraft)

    expect(restored).toMatchObject({
      title: '未命名项目',
      source: 'web',
      sourceUrl: '',
      performers: ['Aya'],
      tags: [],
      favorite: undefined,
    })
    expect(restored.id).not.toBe('')
    expect(restored.author).toBeUndefined()
    expect(restored.durationSec).toBeUndefined()
    expect(restored.year).toBeUndefined()
    expect(filterItems([restored], { ...createDefaultFilters(), search: '未命名 网页' }, new Set())).toHaveLength(1)
  })

  it('supports recent, favorites and explicit sort direction', () => {
    const viewed = items.map((item, index) =>
      index === 0 ? { ...item, favorite: true, lastViewedAt: '2026-03-01T00:00:00.000Z' } : item,
    )
    const defaults = createDefaultFilters()
    expect(filterItems(viewed, { ...defaults, quick: 'favorites' }, new Set()).map((entry) => entry.id)).toEqual(['x-1'])
    expect(filterItems(viewed, { ...defaults, quick: 'recent' }, new Set()).map((entry) => entry.id)).toEqual(['x-1'])
    expect(filterItems(items, { ...defaults, sort: 'year', sortDirection: 'asc' }, new Set()).map((entry) => entry.id)).toEqual(['magnet-1', 'local-1', 'x-1'])
    expect(computeQuickCounts(viewed, defaults, new Set())).toMatchObject({ recent: 1, favorites: 1 })
  })
})

describe('formatting helpers', () => {
  it('formats durations and parses human input', () => {
    expect(formatDuration(65)).toBe('1:05')
    expect(formatDuration(3661)).toBe('1:01:01')
    expect(formatDuration(undefined)).toBe('')
    expect(parseDurationInput('1:02:03')).toBe(3723)
    expect(parseDurationInput('3:20')).toBe(200)
    expect(parseDurationInput('-5')).toBeUndefined()
    expect(formatDurationInput(125)).toBe('2:05')
  })

  it('formats bytes and speed, splits lists and truncates cleanly', () => {
    expect(formatBytes(0)).toBe('0 B')
    expect(formatBytes(1536)).toBe('1.5 KB')
    expect(formatBytes(1024 * 1024 * 3)).toBe('3.0 MB')
    expect(splitList(' Aya, Mio\nSora, Aya ')).toEqual(['Aya', 'Mio', 'Sora'])
    expect(truncate('一二三四五六七八九十', 6)).toBe('一二三四五…')
  })
})
