import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { DownloadJob, DownloadRequest, MediaItem, ResolveResult } from '@/lib/types'
import { createMediaItem } from '@/lib/sources'

const mockBackend = vi.hoisted(() => ({
  kind: 'tauri' as const,
  loadLibrary: vi.fn(),
  saveLibrary: vi.fn(),
  loadSettings: vi.fn(),
  saveSettings: vi.fn(),
  resolveUrl: vi.fn(),
  accessConfigured: vi.fn(),
  setupAccess: vi.fn(),
  unlockAccess: vi.fn(),
  changeAccessPassword: vi.fn(),
  pickDirectory: vi.fn(),
  listDownloads: vi.fn(),
  startDownload: vi.fn(),
  cancelDownload: vi.fn(),
  removeDownload: vi.fn(),
  subscribeDownloads: vi.fn(),
  openExternal: vi.fn(),
  revealPath: vi.fn(),
}))

vi.mock('@/lib/backend', () => ({ getBackend: () => mockBackend }))

import { useLibraryStore } from './library'
import { useDownloadsStore } from './downloads'
import { useSettingsStore } from './settings'
import { useToastStore } from './toast'
import { useUiStore } from './ui'

const item = {
  id: 'item-refresh',
  title: '我整理的标题',
  source: 'x',
  sourceUrl: 'https://x.com/artist/status/123',
  tags: ['手动标签'],
  performers: ['手动演员'],
  description: '手动说明',
  coverUrl: 'https://images.example/old.jpg',
  addedAt: '2026-01-01T00:00:00.000Z',
}

function placeholder(overrides: Partial<ResolveResult> = {}): ResolveResult {
  return {
    source: 'x',
    sourceUrl: item.sourceUrl,
    title: 'X 帖子 #123',
    author: '@artist',
    performers: [],
    tags: [],
    warnings: ['公共 X 元数据读取失败（网络不可用）'],
    ...overrides,
  }
}

beforeEach(async () => {
  vi.clearAllMocks()
  setActivePinia(createPinia())
  mockBackend.loadLibrary.mockResolvedValue([item])
  mockBackend.saveLibrary.mockResolvedValue(undefined)
  mockBackend.loadSettings.mockResolvedValue(null)
  await useLibraryStore().init()
  await useSettingsStore().init()
  useToastStore()
})

describe('refreshing existing media metadata', () => {
  it('keeps curated fields when a failed lookup only returns a placeholder', async () => {
    mockBackend.resolveUrl.mockResolvedValue(placeholder())
    const library = useLibraryStore()
    const ui = useUiStore()
    mockBackend.saveLibrary.mockClear()

    const result = await ui.refreshItem(item.id)
    await library.flush()

    expect(result?.title).toBe('我整理的标题')
    expect(result?.author).toBeUndefined()
    expect(result?.coverUrl).toBe('https://images.example/old.jpg')
    expect(result?.description).toBe('手动说明')
    expect(result?.tags).toEqual(['手动标签'])
    expect(mockBackend.saveLibrary).not.toHaveBeenCalled()
    expect(useToastStore().messages.at(-1)?.message).toContain('网络不可用')
  })

  it('merges new source metadata while preserving user-added tags and performers', async () => {
    mockBackend.resolveUrl.mockResolvedValue({
      source: 'x',
      sourceUrl: item.sourceUrl,
      title: 'Artist — new work',
      author: '@artist',
      performers: ['Artist'],
      tags: ['Art', '手动标签'],
      description: 'A new description',
      coverUrl: 'https://images.example/new.jpg',
      playbackUrl: 'https://video.example/new.mp4',
      durationSec: 42,
      year: 2026,
      warnings: [],
    })
    const library = useLibraryStore()
    const ui = useUiStore()

    const result = await ui.refreshItem(item.id)
    await library.flush()

    expect(result).toMatchObject({
      title: 'Artist — new work',
      playbackUrl: 'https://video.example/new.mp4',
      description: 'A new description',
      durationSec: 42,
      year: 2026,
    })
    expect(result?.performers).toEqual(expect.arrayContaining(['Artist', '手动演员']))
    expect(result?.tags).toEqual(expect.arrayContaining(['Art', '手动标签']))
    expect(useToastStore().messages.at(-1)?.message).toBe('来源信息已刷新')
  })

  it('stores gallery images from a refresh and keeps them when a later result omits images', async () => {
    const images = ['https://cdn.example/gallery/one.jpg', 'https://cdn.example/gallery/two.jpg']
    mockBackend.resolveUrl.mockResolvedValue(placeholder({ images }))
    const library = useLibraryStore()
    const ui = useUiStore()

    const first = await ui.refreshItem(item.id)
    await library.flush()
    expect(first?.images).toEqual(images)

    mockBackend.resolveUrl.mockResolvedValue({
      source: 'x',
      sourceUrl: item.sourceUrl,
      title: 'X 帖子 #123',
      tags: ['新标签'],
      warnings: [],
    })
    const second = await ui.refreshItem(item.id)
    await library.flush()
    expect(second?.images).toEqual(images)
  })

  it('retains existing metadata when the lookup itself rejects', async () => {
    mockBackend.resolveUrl.mockRejectedValue(new Error('解析服务超时'))
    const ui = useUiStore()
    const result = await ui.refreshItem(item.id)

    expect(result?.title).toBe('我整理的标题')
    expect(result?.coverUrl).toBe('https://images.example/old.jpg')
    expect(useToastStore().messages.at(-1)?.message).toContain('解析服务超时')
    expect(ui.resolvingId).toBeNull()
  })
})

describe('preparing download requests', () => {
  const validMagnet = 'magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567&dn=Archive'
  const media = (overrides: Partial<MediaItem> = {}) =>
    createMediaItem({
      ...item,
      source: 'x' as const,
      sourceUrl: 'https://example.com/watch',
      updatedAt: item.addedAt,
      ...overrides,
    })

  const queuedGalleryJob = (request: DownloadRequest): DownloadJob => ({
    id: `job-${request.suggestedName}`,
    ...request,
    status: 'queued',
    bytesDownloaded: 0,
    totalBytes: 1280,
    speedBps: 0,
    createdAt: '2026-12-29T00:00:00.000Z',
    updatedAt: '2026-12-29T00:00:00.000Z',
  })

  const galleryItem = () => media({
    id: 'gallery-1',
    source: 'instagram',
    sourceUrl: 'https://www.instagram.com/p/gallery-demo/',
    title: 'Post by yasal_170',
    coverUrl: 'https://cdn.example/gallery-demo/cover.jpg',
    tags: ['图片'],
    images: [
      'https://cdn.example/gallery-demo/one.jpg',
      'https://cdn.example/gallery-demo/two.webp',
    ],
  })

  it('rejects missing, malformed magnet and non-HTTP media routes', () => {
    const ui = useUiStore()
    for (const sourceUrl of [
      'https://example.com/watch?id=1',
      'https://cdn.example.com/live/index.m3u8?token=1',
      'ftp://cdn.example/video.mp4',
      'file:///tmp/owned.mp4',
    ]) {
      expect(() => ui.getDownloadRequest(media({ sourceUrl }))).toThrow('该来源没有直接的下载地址')
    }
    expect(() =>
      ui.getDownloadRequest(media({ downloadUrl: 'magnet:?xt=urn:btih:broken' })),
    ).toThrow('该来源没有直接的下载地址')
    expect(() => ui.getDownloadRequest(media({ downloadUrl: 'ftp://cdn.example/video.mp4' }))).toThrow(
      '该来源没有直接的下载地址',
    )
    expect(() =>
      ui.getDownloadRequest(media({ downloadUrl: 'https://cdn.example.com/live/index.m3u8?token=1' })),
    ).toThrow('该来源没有直接的下载地址')
  })

  it('keeps valid magnet and HTTP routes, preferring a valid magnet source', () => {
    const ui = useUiStore()
    expect(ui.getDownloadRequest(media({ downloadUrl: validMagnet }))).toEqual({
      url: validMagnet,
      kind: 'magnet',
      suggestedName: 'Archive.mp4',
    })
    expect(ui.getDownloadRequest(media({ sourceUrl: 'https://cdn.example/clip.webm?token=1' }))).toEqual({
      url: 'https://cdn.example/clip.webm?token=1',
      kind: 'http',
      suggestedName: `${item.title}.webm`,
    })
    expect(ui.getDownloadRequest(media({
      sourceUrl: 'https://cdn.example/trailer.mov',
      title: 'Festival Cut.mov',
      fileName: 'old-copy.mp4',
      localPath: '/tmp/old-copy.mp4',
    }))).toEqual({
      url: 'https://cdn.example/trailer.mov',
      kind: 'http',
      suggestedName: 'Festival Cut.mov',
    })
    expect(ui.getDownloadRequest(media({
      downloadUrl: 'https://cdn.example/stream?id=7',
      title: 'Direct',
      fileName: 'remembered.mkv',
    }))).toEqual({
      url: 'https://cdn.example/stream?id=7',
      kind: 'http',
      suggestedName: 'remembered.mkv',
    })
  })

  it('routes X status posts through yt-dlp even when a media URL is present', () => {
    const ui = useUiStore()
    expect(ui.getDownloadRequest(media({
      sourceUrl: 'https://x.com/NASA/status/2132163081526493577?s=20',
      downloadUrl: 'https://video.twimg.com/ext_tw_video/1/pu/vid/1280x720/abc.mp4?tag=12',
      title: 'Launch: 4K',
      fileName: 'previous.mp4',
    }))).toEqual({
      url: 'https://x.com/NASA/status/2132163081526493577?s=20',
      kind: 'ytdlp',
      suggestedName: 'previous.mp4',
    })
    expect(ui.getDownloadRequest(media({
      sourceUrl: 'https://twitter.com/artist/status/987654321',
      title: '海边日落',
      fileName: undefined,
    }))).toEqual({
      url: 'https://twitter.com/artist/status/987654321',
      kind: 'ytdlp',
      suggestedName: '海边日落.mp4',
    })
    expect(ui.getDownloadRequest(media({ sourceUrl: 'https://x.com/artist/status/123' }))).toEqual({
      url: 'https://x.com/artist/status/123',
      kind: 'ytdlp',
      suggestedName: `${item.title}.mp4`,
    })
    expect(() => ui.getDownloadRequest(media({ sourceUrl: 'https://x.com/artist/status/not-a-number' }))).toThrow(
      '该来源没有直接的下载地址',
    )
  })

  it('routes Instagram reels and yt-dlp whitelist URLs through yt-dlp', () => {
    const ui = useUiStore()
    expect(ui.getDownloadRequest(media({
      source: 'instagram',
      sourceUrl: 'https://www.instagram.com/reel/CDUMkliABpa/',
      title: 'Reel',
    }))).toEqual({
      url: 'https://www.instagram.com/reel/CDUMkliABpa/',
      kind: 'ytdlp',
      suggestedName: 'Reel.mp4',
    })
    expect(ui.getDownloadRequest(media({
      source: 'web',
      sourceUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      title: 'YouTube Clip',
    }))).toEqual({
      url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      kind: 'ytdlp',
      suggestedName: 'YouTube Clip.mp4',
    })
    expect(ui.getDownloadRequest(media({
      source: 'web',
      sourceUrl: 'www.tiktok.com/@demo/video/123',
      title: 'TikTok Clip',
    }))).toEqual({
      url: 'https://www.tiktok.com/@demo/video/123',
      kind: 'ytdlp',
      suggestedName: 'TikTok Clip.mp4',
    })
    expect(ui.getDownloadRequest(media({
      source: 'ytdlp',
      sourceUrl: 'https://example.com/custom-watch',
      title: '自定义 yt-dlp 条目',
    }))).toEqual({
      url: 'https://example.com/custom-watch',
      kind: 'ytdlp',
      suggestedName: '自定义 yt-dlp 条目.mp4',
    })
    expect(() => ui.getDownloadRequest(media({
      source: 'instagram',
      sourceUrl: 'ftp://www.instagram.com/reel/CDUMkliABpa/',
    }))).toThrow('该来源没有直接的下载地址')
  })

  it('routes MissAV pages through yt-dlp using the page URL', () => {
    const ui = useUiStore()
    expect(ui.getDownloadRequest(media({
      source: 'missav',
      sourceUrl: 'https://missav.ws/en/abc-123?foo=1',
      title: 'ABC-123',
      fileName: undefined,
    }))).toEqual({
      url: 'https://missav.ws/en/abc-123?foo=1',
      kind: 'ytdlp',
      suggestedName: 'ABC-123.mp4',
    })
    expect(ui.getDownloadRequest(media({
      source: 'web',
      sourceUrl: 'https://missav.example/en/abc-123',
      title: 'MissAV 镜像',
    }))).toEqual({
      url: 'https://missav.example/en/abc-123',
      kind: 'ytdlp',
      suggestedName: 'MissAV 镜像.mp4',
    })
  })

  it('prefers the stored JavDB magnet over MissAV HLS playback for a number-lookup entry', () => {
    const ui = useUiStore()
    expect(ui.getDownloadRequest(media({
      source: 'missav',
      sourceUrl: 'https://missav.ai/en/ssis-348',
      playbackUrl: 'https://c-surrit.mrstcdn.store/demo/playlist.m3u8',
      downloadUrl: validMagnet,
      title: 'SSIS-348 测试标题',
      fileName: undefined,
    }))).toEqual({
      url: validMagnet,
      kind: 'magnet',
      suggestedName: 'Archive.mp4',
    })
  })

  it('uses Telegram resolved media URLs directly over HTTP instead of yt-dlp', () => {
    const ui = useUiStore()
    const sourceUrl = 'https://t.me/telegram/441?embed=1&mode=tme'
    const mediaUrl = 'https://cdn1.telesco.pe/file/clip.mp4?token=abc'
    expect(ui.getDownloadRequest(media({
      source: 'telegram',
      sourceUrl,
      playbackUrl: mediaUrl,
      downloadUrl: mediaUrl,
      title: 'Telegram clip',
    }))).toEqual({
      url: mediaUrl,
      kind: 'http',
      suggestedName: 'Telegram clip.mp4',
    })
    expect(() => ui.getDownloadRequest(media({
      source: 'telegram',
      sourceUrl,
      title: 'Telegram preview only',
    }))).toThrow('该来源没有直接的下载地址')
  })

  it('queues Telegram MTProto media through the authorized account instead of yt-dlp', () => {
    const ui = useUiStore()
    expect(ui.getDownloadRequest(media({
      source: 'telegram',
      sourceUrl: 'https://t.me/private_channel/42?embed=1',
      title: 'Private clip',
      telegramMedia: { kind: 'video', mimeType: 'video/mp4' },
    }))).toEqual({
      url: 'https://t.me/private_channel/42?embed=1',
      kind: 'telegram',
      suggestedName: 'Private clip.mp4',
    })
    expect(ui.getDownloadRequest(media({
      source: 'telegram',
      sourceUrl: 'https://t.me/private_channel/43',
      title: 'Gallery photo',
      telegramMedia: { kind: 'photo', mimeType: 'image/jpeg' },
    }))).toEqual({
      url: 'https://t.me/private_channel/43',
      kind: 'telegram',
      suggestedName: 'Gallery photo.jpg',
    })
    expect(ui.getDownloadRequest(media({
      source: 'telegram',
      sourceUrl: 'https://t.me/private_channel/44',
      title: 'Archive',
      telegramMedia: { kind: 'file', fileName: 'release 01.zip' },
    }))).toEqual({
      url: 'https://t.me/private_channel/44',
      kind: 'telegram',
      suggestedName: 'release 01.zip',
    })
    expect(() => ui.getDownloadRequest(media({
      source: 'telegram',
      sourceUrl: 'https://t.me/joinchat/private-invite',
      title: 'Broken',
      telegramMedia: { kind: 'photo' },
    }))).toThrow('Telegram 下载需要有效的消息链接')
  })

  it('shows Telegram copy when queuing an MTProto download', async () => {
    const ui = useUiStore()
    const sourceUrl = 'https://t.me/private_channel/42'
    mockBackend.startDownload.mockResolvedValueOnce({
      id: 'telegram-download',
      itemId: item.id,
      url: sourceUrl,
      suggestedName: 'Private clip.mp4',
      source: 'telegram',
      kind: 'telegram',
      status: 'queued',
      bytesDownloaded: 0,
      speedBps: 0,
      createdAt: '2026-12-23T00:00:00.000Z',
      updatedAt: '2026-12-23T00:00:00.000Z',
    })
    await ui.downloadItem(media({
      id: item.id,
      source: 'telegram',
      sourceUrl,
      title: 'Private clip',
      telegramMedia: { kind: 'video', mimeType: 'video/mp4' },
    }))
    expect(mockBackend.startDownload).toHaveBeenCalledWith(expect.objectContaining({
      url: sourceUrl,
      kind: 'telegram',
      source: 'telegram',
      suggestedName: 'Private clip.mp4',
    }))
    expect(useToastStore().messages.at(-1)?.message).toBe('已开始通过 Telegram 下载，可在下载队列查看进度')
  })

  it('uses generic yt-dlp success copy when starting an Instagram download', async () => {
    const ui = useUiStore()
    mockBackend.startDownload.mockResolvedValueOnce({
      id: 'instagram-download',
      itemId: item.id,
      url: 'https://www.instagram.com/reel/CDUMkliABpa/',
      suggestedName: 'Reel.mp4',
      source: 'instagram',
      kind: 'ytdlp',
      status: 'queued',
      bytesDownloaded: 0,
      speedBps: 0,
      createdAt: '2026-12-23T00:00:00.000Z',
      updatedAt: '2026-12-23T00:00:00.000Z',
    })

    await ui.downloadItem(media({
      id: item.id,
      source: 'instagram',
      sourceUrl: 'https://www.instagram.com/reel/CDUMkliABpa/',
      title: 'Reel',
    }))

    expect(mockBackend.startDownload).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'ytdlp',
      source: 'instagram',
      suggestedName: 'Reel.mp4',
    }))
    expect(useToastStore().messages.at(-1)?.message).toBe('已开始通过 yt-dlp 下载，可在下载队列查看进度')
  })

  it('refuses to queue an image-only post through yt-dlp', async () => {
    const ui = useUiStore()
    const imagePost = media({
      source: 'instagram',
      sourceUrl: 'https://www.instagram.com/p/Dg1SNuvEmhA/',
      title: 'Post by yasal_170',
      tags: ['图片'],
      coverUrl: 'https://cdn.example/cover.jpg',
    })
    expect(() => ui.getDownloadRequest(imagePost)).toThrow('纯图片内容')
    await ui.downloadItem(imagePost)
    expect(mockBackend.startDownload).not.toHaveBeenCalled()
    expect(useToastStore().messages.at(-1)?.message).toContain('纯图片内容')
  })

  it('returns the error when the backend immediately reports a failed download', async () => {
    const ui = useUiStore()
    mockBackend.startDownload.mockResolvedValueOnce({
      id: 'failed-download',
      itemId: item.id,
      url: 'https://cdn.example/video.mp4',
      suggestedName: 'Video.mp4',
      source: 'web',
      kind: 'http',
      status: 'failed',
      bytesDownloaded: 0,
      speedBps: 0,
      error: '连接被重置',
      createdAt: '2026-12-23T00:00:00.000Z',
      updatedAt: '2026-12-23T00:00:00.000Z',
    })

    const result = await ui.downloadItem(media({
      id: item.id,
      source: 'web',
      sourceUrl: 'https://cdn.example/video.mp4',
      downloadUrl: 'https://cdn.example/video.mp4',
      title: 'Video',
    }))

    expect(result).toEqual({ ok: false, jobId: 'failed-download', error: '连接被重置' })
    expect(useToastStore().messages.at(-1)).toMatchObject({ message: '连接被重置', tone: 'error' })
  })

  it('returns a start error when the backend rejects a download request', async () => {
    const ui = useUiStore()
    mockBackend.startDownload.mockRejectedValueOnce(new Error('IPC 不可用'))

    const result = await ui.downloadItem(media({
      id: item.id,
      source: 'web',
      sourceUrl: 'https://cdn.example/video.mp4',
      title: 'Video',
    }))

    expect(result).toEqual({ ok: false, error: 'IPC 不可用' })
    expect(useToastStore().messages.at(-1)).toMatchObject({ message: 'IPC 不可用', tone: 'error' })
  })

  it('returns the new job id when a download is queued successfully', async () => {
    const ui = useUiStore()
    mockBackend.startDownload.mockResolvedValueOnce({
      id: 'ok-download',
      itemId: item.id,
      url: 'https://cdn.example/video.mp4',
      suggestedName: 'Video.mp4',
      source: 'web',
      kind: 'http',
      status: 'queued',
      bytesDownloaded: 0,
      speedBps: 0,
      createdAt: '2026-12-23T00:00:00.000Z',
      updatedAt: '2026-12-23T00:00:00.000Z',
    })

    const result = await ui.downloadItem(media({
      id: item.id,
      source: 'web',
      sourceUrl: 'https://cdn.example/video.mp4',
      title: 'Video',
    }))

    expect(result).toEqual({ ok: true, jobId: 'ok-download' })
  })
  it('queues every gallery original as one project download with a single toast', async () => {
    const ui = useUiStore()
    mockBackend.startDownload.mockImplementation(async (request: DownloadRequest) => queuedGalleryJob(request))
    const gallery = galleryItem()

    expect(await ui.downloadGalleryItem(gallery)).toEqual({ ok: true, jobId: 'job-gallery-demo-01.jpg' })
    expect(mockBackend.startDownload.mock.calls.map(([request]) => request)).toEqual([
      {
        itemId: 'gallery-1',
        url: 'https://cdn.example/gallery-demo/one.jpg',
        suggestedName: 'gallery-demo-01.jpg',
        source: 'instagram',
        kind: 'gallery',
        folderName: 'Post by yasal_170',
      },
      {
        itemId: 'gallery-1',
        url: 'https://cdn.example/gallery-demo/two.webp',
        suggestedName: 'gallery-demo-02.jpg',
        source: 'instagram',
        kind: 'gallery',
        folderName: 'Post by yasal_170',
      },
    ])
    expect(useToastStore().messages.at(-1)).toMatchObject({
      message: '已开始下载项目原图（2 张），可在下载队列查看进度',
      tone: 'success',
    })
  })

  it('continues after a rejected gallery original and reports the partial batch', async () => {
    const ui = useUiStore()
    mockBackend.startDownload
      .mockRejectedValueOnce(new Error('磁盘已满'))
      .mockImplementation(async (request: DownloadRequest) => queuedGalleryJob(request))

    expect(await ui.downloadGalleryItem(galleryItem())).toEqual({
      ok: true,
      jobId: 'job-gallery-demo-02.jpg',
      error: '磁盘已满',
    })
    expect(mockBackend.startDownload).toHaveBeenCalledTimes(2)
    expect(useToastStore().messages.at(-1)).toMatchObject({
      message: '已开始 1 张原图，1 张未能加入下载队列：磁盘已满',
      tone: 'error',
    })
  })

  it('does not queue a project again while its originals are active', async () => {
    const ui = useUiStore()
    mockBackend.startDownload.mockImplementation(async (request: DownloadRequest) => queuedGalleryJob(request))
    const gallery = galleryItem()

    expect((await ui.downloadGalleryItem(gallery)).ok).toBe(true)
    const again = await ui.downloadGalleryItem(gallery)

    expect(again.ok).toBe(false)
    expect(mockBackend.startDownload).toHaveBeenCalledTimes(2)
    expect(useToastStore().messages.at(-1)).toMatchObject({ message: '这个项目已经在下载队列中', tone: 'info' })
  })

  it('retries only the unfinished originals of a project', async () => {
    const ui = useUiStore()
    const gallery = galleryItem()
    const first = {
      ...queuedGalleryJob({
        itemId: 'gallery-1',
        url: 'https://cdn.example/gallery-demo/one.jpg',
        suggestedName: 'gallery-demo-01.jpg',
        source: 'instagram',
        kind: 'gallery',
        folderName: 'Post by yasal_170',
      }),
      status: 'completed' as const,
      destPath: '/downloads/Post by yasal_170/gallery-demo-01.jpg',
    }
    const second = {
      ...queuedGalleryJob({
        itemId: 'gallery-1',
        url: 'https://cdn.example/gallery-demo/two.webp',
        suggestedName: 'gallery-demo-02.jpg',
        source: 'instagram',
        kind: 'gallery',
        folderName: 'Post by yasal_170',
      }),
      status: 'failed' as const,
      error: '连接断开',
    }
    useDownloadsStore().jobs = [first, second]
    mockBackend.startDownload.mockImplementation(async (request: DownloadRequest) => ({
      ...queuedGalleryJob(request),
      id: 'retry-gallery-02',
    }))

    expect(await ui.downloadGalleryItem(gallery, { retry: true })).toEqual({
      ok: true,
      jobId: 'retry-gallery-02',
    })
    expect(mockBackend.startDownload).toHaveBeenCalledTimes(1)
    expect(mockBackend.startDownload).toHaveBeenCalledWith(expect.objectContaining({
      itemId: 'gallery-1',
      suggestedName: 'gallery-demo-02.jpg',
      kind: 'gallery',
    }))
    expect(useToastStore().messages.at(-1)).toMatchObject({
      message: '已开始重试项目原图（1 张），可在下载队列查看进度',
      tone: 'success',
    })
  })

})

describe('refreshing Telegram metadata through MTProto', () => {
  it('replaces stale public preview URLs with the authorized account media descriptor', async () => {
    const library = useLibraryStore()
    const ui = useUiStore()
    const stale = library.createItemFromDraft({
      source: 'telegram',
      sourceUrl: 'https://t.me/private_channel/42',
      title: 'Public preview',
      playbackUrl: 'https://cdn1.telesco.pe/file/old.mp4?token=expired',
      downloadUrl: 'https://cdn1.telesco.pe/file/old.mp4?token=expired',
      images: ['https://cdn1.telesco.pe/file/old.jpg?token=expired'],
      tags: ['视频'],
    })
    mockBackend.resolveUrl.mockResolvedValue({
      source: 'telegram',
      sourceUrl: stale.sourceUrl,
      title: 'Authorized post',
      author: '@private_channel',
      coverUrl: 'data:image/jpeg;base64,cover',
      description: 'MTProto caption',
      tags: ['图片'],
      telegramMedia: { kind: 'photo', mimeType: 'image/jpeg', fileName: 'photo-01.jpg', width: 1200, height: 1200, size: 4096 },
      warnings: [],
    })
    const refreshed = await ui.refreshItem(stale.id)
    await library.flush()
    expect(refreshed).toMatchObject({
      title: 'Authorized post',
      source: 'telegram',
      author: '@private_channel',
      coverUrl: 'data:image/jpeg;base64,cover',
      description: 'MTProto caption',
      telegramMedia: { kind: 'photo', mimeType: 'image/jpeg', fileName: 'photo-01.jpg' },
    })
    expect(refreshed?.playbackUrl).toBeUndefined()
    expect(refreshed?.downloadUrl).toBeUndefined()
    expect(refreshed?.images).toBeUndefined()
    expect(useToastStore().messages.at(-1)?.message).toBe('来源信息已刷新')
  })
})

describe('importing an image-only Instagram carousel', () => {
  it('adds the post with its cover and metadata and saves the library', async () => {
    const liveResult: ResolveResult = {
      source: 'instagram',
      sourceUrl:
        'https://www.instagram.com/p/Dg1SNuvEmhA/?utm_source=ig_web_copy_link&dmpr=NTc4MTIwNjQ2YQ==',
      title: 'Post by yasal_170',
      author: '야살',
      performers: [],
      tags: ['Hsin', 'WutheingWaves', '图片'],
      description: '#Hsin #WutheingWaves',
      coverUrl: 'https://scontent-nrt1-3.cdninstagram.com/v/t51.82787-15/example.heic?stp=dst-jpg_e35_tt6',
      year: 2026,
      warnings: [],
    }
    mockBackend.resolveUrl.mockResolvedValue(liveResult)
    const library = useLibraryStore()
    const ui = useUiStore()
    mockBackend.saveLibrary.mockClear()

    const result = await ui.importLink(liveResult.sourceUrl)
    await library.flush()

    expect(result).toMatchObject({
      source: 'instagram',
      sourceUrl: liveResult.sourceUrl,
      title: 'Post by yasal_170',
      author: '야살',
      coverUrl: liveResult.coverUrl,
      tags: ['Hsin', 'WutheingWaves', '图片'],
      year: 2026,
    })
    expect(result.playbackUrl).toBeUndefined()
    expect(result.downloadUrl).toBeUndefined()
    expect(library.items[0]?.id).toBe(result.id)
    expect(mockBackend.saveLibrary).toHaveBeenCalledTimes(1)
    const saved = mockBackend.saveLibrary.mock.calls[0]?.[0] as MediaItem[]
    expect(saved).toHaveLength(2)
    expect(saved.find((entry) => entry.id === result.id)).toMatchObject({
      title: 'Post by yasal_170',
      tags: ['Hsin', 'WutheingWaves', '图片'],
      coverUrl: liveResult.coverUrl,
    })
    expect(useToastStore().messages.at(-1)?.message).toContain('已添加到资料库')
  })

  it('keeps every carousel image URL on the imported item', async () => {
    const images = [
      'https://cdn.example/gallery/one.jpg',
      'https://cdn.example/gallery/two.jpg',
      'https://cdn.example/gallery/three.jpg',
    ]
    const liveResult: ResolveResult = {
      source: 'instagram',
      sourceUrl: 'https://www.instagram.com/p/gallery-demo/',
      title: 'Post by yasal_170',
      images,
      coverUrl: images[0],
      warnings: [],
    }
    mockBackend.resolveUrl.mockResolvedValue(liveResult)
    const library = useLibraryStore()
    const ui = useUiStore()
    mockBackend.saveLibrary.mockClear()

    const result = await ui.importLink(liveResult.sourceUrl)
    await library.flush()

    expect(result.images).toEqual(images)
    expect(result.tags).toContain('图片')
    expect(library.items.find((entry) => entry.id === result.id)?.images).toEqual(images)
    const saved = mockBackend.saveLibrary.mock.calls[0]?.[0] as MediaItem[]
    expect(saved.find((entry) => entry.id === result.id)?.images).toEqual(images)
  })
})

describe('importing multiple links', () => {
  it('imports each unique new link in one batch, dedupes existing links, and reports progress', async () => {
    const library = useLibraryStore()
    const settings = useSettingsStore()
    const ui = useUiStore()
    settings.settings.autoResolveOnImport = false
    mockBackend.saveLibrary.mockClear()

    const progress: Array<[number, number]> = []
    const result = await ui.importLinks(
      [
        'https://example.com/new-one',
        'x.com/demo/status/987654321',
        '',
        'https://example.com/new-one',
        item.sourceUrl,
      ].join('\n'),
      (done, total) => progress.push([done, total]),
    )
    await library.flush()

    expect(result.imported.map((entry) => entry.sourceUrl)).toEqual([
      'https://example.com/new-one',
      'https://x.com/demo/status/987654321',
    ])
    expect(result.duplicateCount).toBe(1)
    expect(result.failures).toEqual([])
    expect(progress).toEqual([
      [0, 3],
      [1, 3],
      [2, 3],
      [3, 3],
    ])
    expect(library.items).toHaveLength(3)
    expect(mockBackend.saveLibrary).toHaveBeenCalledTimes(1)
    expect(useToastStore().messages.at(-1)?.message).toBe('已添加 2 个项目到资料库，跳过 1 条已有链接')
  })

  it('keeps importing valid links when one magnet is malformed and reports the bad line', async () => {
    const library = useLibraryStore()
    const settings = useSettingsStore()
    const ui = useUiStore()
    settings.settings.autoResolveOnImport = false
    const invalidMagnet = 'magnet:?xt=urn:btih:not-a-valid-hash&=broken'

    const result = await ui.importLinks(
      ['https://example.com/new-two', invalidMagnet, 'https://example.com/new-three'].join('\n'),
    )

    expect(result.imported).toHaveLength(2)
    expect(result.failures).toEqual([
      { link: invalidMagnet, message: '磁力链接格式不完整：缺少 btih 哈希或参数' },
    ])
    expect(library.items).toHaveLength(3)
    expect(useToastStore().messages.at(-1)?.message).toBe('已添加 2 个项目到资料库，1 条未导入')
  })

  it('counts links as duplicates when resolution maps them to the same canonical URL', async () => {
    const library = useLibraryStore()
    const ui = useUiStore()
    mockBackend.resolveUrl.mockResolvedValue({
      source: 'instagram',
      sourceUrl: 'https://www.instagram.com/p/same/',
      title: '同一个帖子',
      performers: [],
      tags: [],
      warnings: [],
    })

    const result = await ui.importLinks(
      'https://instagram.com/p/same/\nhttps://www.instagram.com/p/same/?utm_source=copy',
    )

    expect(mockBackend.resolveUrl).toHaveBeenCalledTimes(2)
    expect(result.imported).toHaveLength(1)
    expect(result.imported[0]?.sourceUrl).toBe('https://www.instagram.com/p/same/')
    expect(result.duplicateCount).toBe(1)
    expect(library.items).toHaveLength(2)
    expect(useToastStore().messages.at(-1)?.message).toBe('已添加 1 个项目到资料库，跳过 1 条已有链接')
  })
})
