import { describe, expect, it } from 'vitest'
import {
  computeFacetCounts,
  computeQuickCounts,
  createDefaultFilters,
  filterItems,
  hasAnyFilter,
} from '@/lib/library'
import {
  canDownloadMediaItem,
  createMediaItem,
  detectSource,
  downloadableVideoUrl,
  extractHashtags,
  inferMediaTypeTags,
  isDirectVideoUrl,
  isHlsUrl,
  isHttpUrl,
  isImageOnlyMedia,
  isInstagramSourceUrl,
  isMissavSourceUrl,
  isXStatusUrl,
  isYtDlpSourceUrl,
  missavUrlForCode,
  normalizeLinkInput,
  parseMagnet,
  playableMediaUrl,
  resolveLinkLocally,
  splitLinkInputs,
} from '@/lib/sources'
import { formatBytes, formatDuration, formatDurationInput, parseDurationInput, splitList, truncate } from '@/lib/utils'
import { isLegacyDemoItem } from '@/lib/legacySamples'
import type { ItemDraft } from '@/lib/sources'
import type { MediaItem } from '@/lib/types'

const HASH = '0123456789abcdef0123456789abcdef01234567'
const MAGNET = `magnet:?xt=urn:btih:${HASH}&dn=${encodeURIComponent('海边的风 1080p')}&tr=${encodeURIComponent('udp://tracker.example:80/announce')}`

describe('link normalization and source detection', () => {
  it('normalizes pasted links without clobbering explicit protocols', () => {
    expect(normalizeLinkInput('  <https://example.com/a>  ')).toBe('https://example.com/a')
    expect(normalizeLinkInput('x.com/demo/status/123')).toBe('https://x.com/demo/status/123')
    expect(normalizeLinkInput('//cdn.example.com/video.mp4')).toBe('https://cdn.example.com/video.mp4')
    expect(normalizeLinkInput(MAGNET)).toBe(MAGNET)
  })

  it('splits pasted links by line, normalizes them, and folds duplicates', () => {
    expect(
      splitLinkInputs(
        ' https://example.com/a \n\n x.com/demo/status/123\r\n<https://example.com/a>\n https://example.com/b ',
      ),
    ).toEqual([
      'https://example.com/a',
      'https://x.com/demo/status/123',
      'https://example.com/b',
    ])
    expect(splitLinkInputs('  \n\r\n\t')).toEqual([])
    expect(splitLinkInputs(`${MAGNET}\n${MAGNET}`)).toEqual([MAGNET])
  })

  it.each([
    ['https://x.com/demo/status/123', 'x'],
    ['https://twitter.com/demo/status/123', 'x'],
    ['https://www.t.me/demo/42', 'telegram'],
    ['https://missav.example/video/demo', 'missav'],
    [`magnet:?xt=urn:btih:${HASH}`, 'magnet'],
    ['file:///tmp/demo.mp4', 'local'],
    ['https://www.instagram.com/reel/CDUMkliABpa/', 'instagram'],
    ['https://instagr.am/p/demo', 'instagram'],
    ['https://ddinstagram.com/reel/demo', 'instagram'],
    ['https://www.youtube.com/watch?v=demo', 'ytdlp'],
    ['https://youtu.be/demo', 'ytdlp'],
    ['https://www.tiktok.com/@demo/video/123', 'ytdlp'],
    ['https://www.bilibili.com/video/BV1demo', 'ytdlp'],
    ['https://www.douyin.com/video/123', 'ytdlp'],
    ['https://vimeo.com/12345', 'ytdlp'],
    ['https://www.twitch.tv/demo', 'ytdlp'],
    ['https://www.reddit.com/r/demo/comments/123', 'ytdlp'],
    ['https://www.xiaohongshu.com/explore/123', 'ytdlp'],
    ['https://example.com/watch?id=1', 'web'],
  ])('detects %s as %s', (url, source) => {
    expect(detectSource(url)).toBe(source)
  })

  it('matches Instagram and yt-dlp hosts case-insensitively including subdomains', () => {
    expect(detectSource('HTTPS://WWW.YOUTUBE.COM/watch?v=demo')).toBe('ytdlp')
    expect(detectSource('https://music.youtube.com/watch?v=demo')).toBe('ytdlp')
    expect(detectSource('https://sub.instagram.com/reel/demo')).toBe('instagram')
    expect(detectSource('https://notyoutube.com/watch?v=demo')).toBe('web')
    expect(detectSource('https://youtube.com.evil.example/watch?v=demo')).toBe('web')
    expect(detectSource('https://example.com/?next=https://youtube.com/watch?v=demo')).toBe('web')
  })

  it('guards Instagram and yt-dlp URL helpers against non-HTTP inputs', () => {
    expect(isInstagramSourceUrl('https://www.instagram.com/reel/demo/')).toBe(true)
    expect(isYtDlpSourceUrl('https://youtu.be/demo')).toBe(true)
    expect(isYtDlpSourceUrl('ftp://youtube.com/watch?v=demo')).toBe(false)
    expect(isInstagramSourceUrl('javascript:alert(1)')).toBe(false)
    expect(isYtDlpSourceUrl('https://example.com/watch')).toBe(false)
  })

  it('recognises MissAV source URLs without treating other hosts as MissAV', () => {
    expect(isMissavSourceUrl('https://missav.ws/en/demo')).toBe(true)
    expect(isMissavSourceUrl('missav.example/video/demo')).toBe(true)
    expect(isMissavSourceUrl('https://example.com/missav')).toBe(false)
    expect(isMissavSourceUrl('ftp://missav.ws/demo')).toBe(false)
  })

  it('builds lowercase MissAV page URLs from JavDB codes', () => {
    expect(missavUrlForCode(' SSIS-348 ')).toBe('https://missav.ai/en/ssis-348')
    expect(missavUrlForCode('FC2-PPV-1234567')).toBe('https://missav.ai/en/fc2-ppv-1234567')
    expect(missavUrlForCode('IPX 123')).toBe('https://missav.ai/en/ipx-123')
    expect(missavUrlForCode('   ')).toBeNull()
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

describe('shared download eligibility', () => {
  it('allows direct media and download-capable pages but excludes HLS-only and image-only entries', () => {
    expect(canDownloadMediaItem(createMediaItem({ source: 'web', sourceUrl: 'https://cdn.example/clip.mp4' }))).toBe(true)
    expect(canDownloadMediaItem(createMediaItem({ source: 'x', sourceUrl: 'https://x.com/demo/status/1234567890' }))).toBe(true)
    expect(canDownloadMediaItem(createMediaItem({ source: 'missav', sourceUrl: 'https://missav.ws/en/abc-123' }))).toBe(true)
    expect(canDownloadMediaItem(createMediaItem({ source: 'web', sourceUrl: MAGNET }))).toBe(true)

    expect(canDownloadMediaItem(createMediaItem({ source: 'web', sourceUrl: 'https://example.com/watch' }))).toBe(false)
    expect(canDownloadMediaItem(createMediaItem({ source: 'web', sourceUrl: 'https://cdn.example/live/master.m3u8' }))).toBe(false)
    const photo = createMediaItem({
      source: 'instagram',
      sourceUrl: 'https://www.instagram.com/p/gallery-demo/',
      tags: ['图片'],
      images: ['https://cdn.example/one.jpg'],
    })
    expect(canDownloadMediaItem(photo)).toBe(false)

    const telegramVideo = createMediaItem({
      source: 'telegram',
      sourceUrl: 'https://t.me/telegram/441?embed=1&mode=tme',
      playbackUrl: 'https://cdn1.telesco.pe/file/clip.mp4?token=abc',
      downloadUrl: 'https://cdn1.telesco.pe/file/clip.mp4?token=abc',
      tags: ['视频'],
    })
    expect(canDownloadMediaItem(telegramVideo)).toBe(true)
    expect(canDownloadMediaItem(createMediaItem({
      source: 'telegram',
      sourceUrl: 'https://t.me/telegram/441',
    }))).toBe(false)
    expect(canDownloadMediaItem(createMediaItem({
      source: 'telegram',
      sourceUrl: 'https://t.me/telegram/442',
      images: ['https://cdn1.telesco.pe/file/one.jpg'],
      tags: ['图片'],
    }))).toBe(false)
  })

  it('allows Telegram media resolved through an authorized MTProto session', () => {
    const photo = createMediaItem({
      source: 'telegram',
      sourceUrl: 'https://t.me/private_channel/42',
      title: 'Photo post',
      tags: ['图片'],
      telegramMedia: { kind: 'photo', mimeType: 'image/jpeg', width: 1280, height: 1280, size: 2048 },
    })
    expect(canDownloadMediaItem(photo)).toBe(true)
    expect(isImageOnlyMedia(photo)).toBe(true)
    expect(canDownloadMediaItem({
      ...photo,
      telegramMedia: { kind: 'video', mimeType: 'video/mp4', durationSec: 12, size: 4096 },
    })).toBe(true)
    expect(canDownloadMediaItem({
      ...photo,
      telegramMedia: { kind: 'audio', mimeType: 'audio/mpeg' },
    })).toBe(true)
    expect(canDownloadMediaItem({
      ...photo,
      telegramMedia: { kind: 'file', fileName: 'archive.zip' },
    })).toBe(true)
  })
})

describe('automatic media type tags', () => {
  it('infers video, image, GIF and audio tags from extensions and URLs', () => {
    expect(inferMediaTypeTags({ sourceUrl: 'https://cdn.example/clip.mp4?token=1' })).toEqual(['视频'])
    expect(inferMediaTypeTags({ fileName: 'cover.JPEG' })).toEqual(['图片'])
    expect(inferMediaTypeTags({ downloadUrl: 'https://cdn.example/anim.gif' })).toEqual(['GIF'])
    expect(inferMediaTypeTags({ localPath: '/tmp/night.flac' })).toEqual(['音频'])
    expect(inferMediaTypeTags({ fileName: 'photo.webp', downloadUrl: 'https://cdn.example/photo.webp' })).toEqual(['图片'])
    expect(inferMediaTypeTags({ playbackUrl: 'https://cdn.example/audio.opus' })).toEqual(['音频'])
    expect(inferMediaTypeTags({})).toEqual([])
  })

  it('treats an unknown playback URL as video without overriding known image or audio types', () => {
    expect(inferMediaTypeTags({ playbackUrl: 'https://cdn.example/stream?id=1' })).toEqual(['视频'])
    expect(inferMediaTypeTags({ playbackUrl: 'https://cdn.example/cover.png' })).toEqual(['图片'])
    expect(inferMediaTypeTags({ playbackUrl: 'https://cdn.example/audio.mp3' })).toEqual(['音频'])
  })

  it('appends inferred tags after existing user tags and dedupes them', () => {
    const tagged = createMediaItem({
      tags: ['我的标签', '视频'],
      playbackUrl: 'https://cdn.example/clip.mp4',
    })
    expect(tagged.tags).toEqual(['我的标签', '视频'])
    const image = createMediaItem({ tags: ['收藏'], fileName: 'photo.png' })
    expect(image.tags).toEqual(['收藏', '图片'])
  })

  it('adds media type tags to local direct-link resolution results', () => {
    expect(resolveLinkLocally('https://cdn.example.com/my-video.mp4').tags).toEqual(['视频'])
    expect(resolveLinkLocally('https://cdn.example.com/photo.png').tags).toEqual(['图片'])
  })

  it('recognises image-only posts that have no downloadable media URL', () => {
    const image = createMediaItem({
      source: 'instagram',
      sourceUrl: 'https://www.instagram.com/p/Dg1SNuvEmhA/',
      tags: ['图片'],
      coverUrl: 'https://cdn.example/cover.jpg',
    })
    expect(isImageOnlyMedia(image)).toBe(true)
    expect(isImageOnlyMedia({ ...image, tags: ['图片', '视频'] })).toBe(false)
    expect(isImageOnlyMedia({ ...image, tags: ['GIF'] })).toBe(false)
    expect(isImageOnlyMedia({ ...image, downloadUrl: 'https://cdn.example/video.mp4' })).toBe(false)
    expect(isImageOnlyMedia({ ...image, localPath: '/tmp/photo.jpg' })).toBe(false)
    expect(isImageOnlyMedia({ ...image, tags: ['视频'] })).toBe(false)
  })

  it('cleans gallery image lists and treats posts with images as image-only', () => {
    const gallery = createMediaItem({
      source: 'instagram',
      sourceUrl: 'https://www.instagram.com/p/gallery-demo/',
      title: 'Gallery',
      tags: ['收藏'],
      images: [
        ' https://cdn.example/one.jpg ',
        'https://cdn.example/one.jpg',
        'https://cdn.example/two.webp',
        'javascript:alert(1)',
        'not a url',
        '',
      ],
    })
    expect(gallery.images).toEqual(['https://cdn.example/one.jpg', 'https://cdn.example/two.webp'])
    expect(gallery.tags).toEqual(['收藏', '图片'])
    expect(isImageOnlyMedia(gallery)).toBe(true)
    expect(createMediaItem({ source: 'instagram', title: 'No images', tags: ['图片'] }).images).toBeUndefined()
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
    expect(facets.sources).toEqual({
      x: 1,
      instagram: 0,
      ytdlp: 0,
      telegram: 0,
      missav: 0,
      magnet: 1,
      local: 1,
      web: 0,
    })
    expect(facets.tags).toEqual({ city: 1, film: 1, 视频: 1 })
  })

  it('filters actively downloading items into the downloading view', () => {
    const filters = { ...createDefaultFilters(), quick: 'downloading' as const }
    expect(filterItems(items, filters, new Set(['local-1']))).toHaveLength(1)
    expect(filterItems(items, filters, new Set())).toHaveLength(0)
  })

  it('filters hidden items into the hidden view and counts that view independently', () => {
    const hiddenItem: MediaItem = { ...items[0]!, id: 'hidden-1', hidden: true }
    const all = [...items, hiddenItem]
    const filters = { ...createDefaultFilters(), quick: 'hidden' as const }
    expect(hasAnyFilter(filters)).toBe(true)
    expect(filterItems(all, filters, new Set()).map((entry) => entry.id)).toEqual(['hidden-1'])
    expect(computeQuickCounts(all, createDefaultFilters(), new Set())).toMatchObject({ all: 4, hidden: 1 })
    expect(computeQuickCounts(all, filters, new Set())).toMatchObject({ hidden: 1 })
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
