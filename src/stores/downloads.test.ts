import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { DownloadJob, DownloadRequest, MediaItem } from '@/lib/types'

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
  deleteLocalFile: vi.fn(),
  subscribeDownloads: vi.fn(),
  hiddenVaultAdd: vi.fn(),
  openExternal: vi.fn(),
  revealPath: vi.fn(),
}))

vi.mock('@/lib/backend', () => ({ getBackend: () => mockBackend }))

import { useDownloadsStore } from './downloads'
import { useLibraryStore } from './library'
import { useToastStore } from './toast'
import { useUiStore } from './ui'
import { useHiddenStore } from './hidden'

function makeJob(overrides: Partial<DownloadJob> = {}): DownloadJob {
  return {
    id: 'download-1',
    itemId: 'item-1',
    url: 'https://example.com/video.mp4',
    suggestedName: 'video.mp4',
    source: 'web',
    kind: 'http',
    status: 'queued',
    bytesDownloaded: 0,
    totalBytes: 1024,
    speedBps: 0,
    createdAt: '2026-12-22T00:00:00.000Z',
    updatedAt: '2026-12-22T00:00:00.000Z',
    ...overrides,
  }
}

function makeItem(id: string, title: string): MediaItem {
  return {
    id,
    title,
    source: 'web',
    sourceUrl: `https://example.com/${id}`,
    performers: [],
    tags: [],
    addedAt: '2026-12-22T00:00:00.000Z',
    updatedAt: '2026-12-22T00:00:00.000Z',
  }
}

function request(itemId = 'item-1'): DownloadRequest {
  return {
    itemId,
    url: 'https://example.com/video.mp4',
    suggestedName: 'video.mp4',
    source: 'web',
    kind: 'http',
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  setActivePinia(createPinia())
  mockBackend.loadLibrary.mockResolvedValue([])
  mockBackend.saveLibrary.mockResolvedValue(undefined)
  mockBackend.listDownloads.mockResolvedValue([])
  mockBackend.subscribeDownloads.mockResolvedValue(() => {})
  mockBackend.cancelDownload.mockResolvedValue(undefined)
  mockBackend.removeDownload.mockResolvedValue(undefined)
  mockBackend.deleteLocalFile.mockResolvedValue(undefined)
})

describe('download queue state', () => {
  it('distinguishes job IDs from media item IDs for queue and library views', async () => {
    const library = useLibraryStore()
    library.items = [makeItem('item-1', '正在下载'), makeItem('item-2', '已经完成'), makeItem('item-3', '尚未下载')]
    mockBackend.listDownloads.mockResolvedValue([
      makeJob({ id: 'job-a', itemId: 'item-1', status: 'downloading' }),
      makeJob({ id: 'job-b', itemId: 'item-2', status: 'completed' }),
      // A job without a library item still counts as an active queue task.
      makeJob({ id: 'job-c', itemId: undefined, status: 'queued' }),
    ])

    const downloads = useDownloadsStore()
    await downloads.init()
    expect([...downloads.activeIds].sort()).toEqual(['job-a', 'job-c'])
    expect([...downloads.activeItemIds]).toEqual(['item-1'])
    expect(downloads.activeCount).toBe(2)
    expect(downloads.finishedCount).toBe(1)
    expect(downloads.activeJobForItem('item-1')?.id).toBe('job-a')

    const ui = useUiStore()
    ui.setQuick('downloading')
    expect(ui.filteredItems.map((item) => item.id)).toEqual(['item-1'])
    expect(ui.quickCounts.downloading).toBe(1)
  })

  it('keeps newer progress and completion when start resolves with an older snapshot', async () => {
    const library = useLibraryStore()
    library.items = [makeItem('item-1', '下载目标')]
    let emit: ((job: DownloadJob) => void) | undefined
    mockBackend.subscribeDownloads.mockImplementation(async (listener: (job: DownloadJob) => void) => {
      emit = listener
      return () => {}
    })
    const downloads = useDownloadsStore()
    await downloads.init()

    const queued = makeJob()
    const downloading = makeJob({
      status: 'downloading',
      bytesDownloaded: 512,
      speedBps: 256,
      updatedAt: '2026-12-22T00:00:01.000Z',
    })
    const completed = makeJob({
      status: 'completed',
      bytesDownloaded: 1024,
      destPath: '/tmp/video.mp4',
      updatedAt: '2026-12-22T00:00:02.000Z',
    })
    mockBackend.startDownload.mockImplementation(async () => {
      emit?.(downloading)
      emit?.(completed)
      return queued
    })

    const result = await downloads.start(request())
    expect(result.status).toBe('completed')
    expect(downloads.jobs).toHaveLength(1)
    expect(downloads.jobs[0]).toMatchObject({ status: 'completed', bytesDownloaded: 1024 })
    expect(library.getItem('item-1')?.localPath).toBe('/tmp/video.mp4')

    // Even if an old queued event arrives later, a terminal job is immutable.
    emit?.(queued)
    expect(downloads.jobs[0].status).toBe('completed')
    expect(downloads.activeIds.size).toBe(0)
    expect(downloads.activeItemIds.size).toBe(0)
    expect(useToastStore().messages.filter((entry) => entry.message.startsWith('下载完成'))).toHaveLength(1)
  })

  it('ignores a late progress event after cancellation', async () => {
    let emit: ((job: DownloadJob) => void) | undefined
    mockBackend.subscribeDownloads.mockImplementation(async (listener: (job: DownloadJob) => void) => {
      emit = listener
      return () => {}
    })
    const active = makeJob({ status: 'downloading', updatedAt: '2026-12-22T00:00:00.000Z' })
    mockBackend.listDownloads.mockResolvedValue([active])
    const downloads = useDownloadsStore()
    await downloads.init()
    mockBackend.cancelDownload.mockImplementation(async () => {
      emit?.({
        ...active,
        status: 'cancelled',
        speedBps: 0,
        updatedAt: '2026-12-22T00:00:02.000Z',
      })
    })

    await downloads.cancel(active.id)
    emit?.({
      ...active,
      bytesDownloaded: 900,
      updatedAt: '2026-12-22T00:00:03.000Z',
    })
    expect(downloads.jobs[0].status).toBe('cancelled')
    expect(downloads.jobs[0].bytesDownloaded).toBe(0)
    expect(downloads.activeItemIds.size).toBe(0)
  })

  it('retries initialization after a transient backend failure', async () => {
    const recovered = makeJob({ id: 'job-recovered', itemId: undefined, status: 'completed' })
    mockBackend.listDownloads
      .mockRejectedValueOnce(new Error('IPC 暂时不可用'))
      .mockResolvedValueOnce([recovered])
    const downloads = useDownloadsStore()

    await downloads.init()
    expect(downloads.loaded).toBe(false)
    expect(downloads.jobs).toHaveLength(0)
    expect(useToastStore().messages.some((entry) => entry.tone === 'error' && entry.message.includes('IPC'))).toBe(true)

    await downloads.init()
    expect(downloads.loaded).toBe(true)
    expect(downloads.jobs.map((job) => job.id)).toEqual(['job-recovered'])
    expect(mockBackend.listDownloads).toHaveBeenCalledTimes(2)
    // Each failed attempt releases its subscription before retrying.
    expect(mockBackend.subscribeDownloads).toHaveBeenCalledTimes(2)
  })

  it('does not resurrect a removed job when its start or progress resolves late', async () => {
    let emit: ((job: DownloadJob) => void) | undefined
    mockBackend.subscribeDownloads.mockImplementation(async (listener: (job: DownloadJob) => void) => {
      emit = listener
      return () => {}
    })
    let resolveStart!: (job: DownloadJob) => void
    const startReply = new Promise<DownloadJob>((resolve) => {
      resolveStart = resolve
    })
    mockBackend.startDownload.mockReturnValue(startReply)
    const downloads = useDownloadsStore()
    await downloads.init()

    const job = makeJob({ id: 'job-removed', status: 'downloading' })
    const queued = makeJob({ id: 'job-removed', status: 'queued' })
    const pendingStart = downloads.start(request())
    // The backend emitted progress while its start IPC call is still pending.
    emit?.(job)
    expect(downloads.jobs).toHaveLength(1)

    await downloads.remove(job.id, false)
    expect(downloads.jobs).toHaveLength(0)

    emit?.(makeJob({ id: job.id, status: 'completed', bytesDownloaded: 1024 }))
    resolveStart(queued)
    await pendingStart

    expect(downloads.jobs).toHaveLength(0)
    expect(downloads.activeIds.size).toBe(0)
  })

  it('does not lose a completion event emitted while the initial queue snapshot is loading', async () => {
    let emit: ((job: DownloadJob) => void) | undefined
    let resolveList!: (jobs: DownloadJob[]) => void
    const listReply = new Promise<DownloadJob[]>((resolve) => {
      resolveList = resolve
    })
    mockBackend.listDownloads.mockReturnValueOnce(listReply)
    mockBackend.subscribeDownloads.mockImplementation(async (listener: (job: DownloadJob) => void) => {
      emit = listener
      return () => {}
    })
    const downloads = useDownloadsStore()
    const pendingInit = downloads.init()
    await vi.waitFor(() => expect(emit).toBeDefined())
    expect(mockBackend.listDownloads).toHaveBeenCalledTimes(1)

    emit?.(makeJob({
      id: 'job-fast',
      status: 'completed',
      bytesDownloaded: 1024,
      destPath: '/tmp/video.mp4',
      updatedAt: '2026-12-22T00:00:02.000Z',
    }))
    resolveList([makeJob({ id: 'job-fast', status: 'downloading' })])
    await pendingInit

    expect(downloads.jobs).toHaveLength(1)
    expect(downloads.jobs[0]).toMatchObject({ status: 'completed', destPath: '/tmp/video.mp4' })
    expect(downloads.activeIds.size).toBe(0)
  })

  it('reports a partial clear when removing a finished job fails', async () => {
    mockBackend.listDownloads.mockResolvedValue([
      makeJob({ id: 'job-a', itemId: undefined, status: 'completed' }),
      makeJob({ id: 'job-b', itemId: undefined, status: 'failed' }),
    ])
    mockBackend.removeDownload.mockImplementation(async (id: string) => {
      if (id === 'job-b') throw new Error('磁盘繁忙')
    })
    const downloads = useDownloadsStore()
    await downloads.init()

    expect(await downloads.clearFinished()).toBe(false)
    expect(downloads.jobs.map((job) => job.id)).toEqual(['job-b'])
    expect(useToastStore().messages.some((entry) => entry.tone === 'error' && entry.message.includes('磁盘繁忙'))).toBe(true)
  })

  it('detaches only the removed local copy after deleting a completed file', async () => {
    const library = useLibraryStore()
    const item = makeItem('item-1', '下载目标')
    item.localPath = '/downloads/old.mp4'
    item.fileName = 'old.mp4'
    const other = makeItem('item-2', '另一个文件')
    other.localPath = '/downloads/keep.mp4'
    library.items = [item, other]
    mockBackend.listDownloads.mockResolvedValue([
      makeJob({ id: 'job-old', status: 'completed', destPath: '/downloads/old.mp4' }),
      makeJob({ id: 'job-other', itemId: 'item-2', status: 'completed', destPath: '/downloads/keep.mp4' }),
    ])
    const downloads = useDownloadsStore()
    await downloads.init()

    expect(await downloads.remove('job-old', true)).toBe(true)
    expect(mockBackend.removeDownload).toHaveBeenLastCalledWith('job-old', true)
    expect(downloads.jobs.map((job) => job.id)).toEqual(['job-other'])
    expect(library.getItem('item-1')).toMatchObject({ title: '下载目标' })
    expect(library.getItem('item-1')?.localPath).toBeUndefined()
    expect(library.getItem('item-1')?.fileName).toBeUndefined()
    expect(library.getItem('item-2')?.localPath).toBe('/downloads/keep.mp4')
  })

  it('keeps pointing at a newer download when an older task is removed', async () => {
    const library = useLibraryStore()
    const item = makeItem('item-1', '重新下载')
    item.localPath = '/downloads/new.mp4'
    item.fileName = 'new.mp4'
    library.items = [item]
    mockBackend.listDownloads.mockResolvedValue([
      makeJob({ id: 'job-old', status: 'completed', destPath: '/downloads/old.mp4' }),
    ])
    const downloads = useDownloadsStore()
    await downloads.init()

    await downloads.remove('job-old', true)
    expect(library.getItem('item-1')?.localPath).toBe('/downloads/new.mp4')
    expect(library.getItem('item-1')?.fileName).toBe('new.mp4')
  })

  it('keeps the library path when forgetting a completed queue entry without deleting files', async () => {
    const library = useLibraryStore()
    const item = makeItem('item-1', '保留文件')
    item.localPath = '/downloads/keep.mp4'
    library.items = [item]
    mockBackend.listDownloads.mockResolvedValue([
      makeJob({ id: 'job-keep', status: 'completed', destPath: '/downloads/keep.mp4' }),
    ])
    const downloads = useDownloadsStore()
    await downloads.init()

    await downloads.remove('job-keep')
    expect(mockBackend.removeDownload).toHaveBeenLastCalledWith('job-keep', false)
    expect(library.getItem('item-1')?.localPath).toBe('/downloads/keep.mp4')
  })

  it('deletes a matching completed job and its library path when asked to remove the local file', async () => {
    const library = useLibraryStore()
    const item = makeItem('item-1', '删除本地文件')
    item.localPath = '/downloads/delete-me.mp4'
    item.fileName = 'delete-me.mp4'
    library.items = [item]
    mockBackend.listDownloads.mockResolvedValue([
      makeJob({ id: 'job-delete', status: 'completed', destPath: '/downloads/delete-me.mp4' }),
    ])
    const downloads = useDownloadsStore()
    await downloads.init()

    await downloads.deleteLocalFileForItem('item-1', '/downloads/delete-me.mp4')
    expect(mockBackend.removeDownload).toHaveBeenCalledWith('job-delete', true)
    expect(mockBackend.deleteLocalFile).not.toHaveBeenCalled()
    expect(downloads.jobs).toEqual([])
    expect(library.getItem('item-1')?.localPath).toBeUndefined()
    expect(library.getItem('item-1')?.fileName).toBeUndefined()
  })

  it('deletes a local file directly when no completed queue entry matches its path', async () => {
    const library = useLibraryStore()
    const item = makeItem('item-1', '直接删除本地文件')
    item.localPath = '/downloads/direct.mp4'
    library.items = [item]
    mockBackend.listDownloads.mockResolvedValue([
      makeJob({ id: 'job-other', status: 'completed', destPath: '/downloads/other.mp4' }),
    ])
    const downloads = useDownloadsStore()
    await downloads.init()

    await downloads.deleteLocalFileForItem('item-1', '/downloads/direct.mp4')
    expect(mockBackend.deleteLocalFile).toHaveBeenCalledWith('/downloads/direct.mp4')
    expect(mockBackend.removeDownload).not.toHaveBeenCalled()
    expect(downloads.jobs).toHaveLength(1)
    expect(library.getItem('item-1')?.localPath).toBeUndefined()
  })

  it('keeps the queue entry and library path when deleting the local file fails', async () => {
    const library = useLibraryStore()
    const item = makeItem('item-1', '删除失败')
    item.localPath = '/downloads/locked.mp4'
    library.items = [item]
    mockBackend.listDownloads.mockResolvedValue([
      makeJob({ id: 'job-locked', status: 'completed', destPath: '/downloads/locked.mp4' }),
    ])
    mockBackend.removeDownload.mockRejectedValueOnce('无法删除本地文件 /downloads/locked.mp4')
    const downloads = useDownloadsStore()
    await downloads.init()

    await expect(downloads.deleteLocalFileForItem('item-1', '/downloads/locked.mp4')).rejects.toBe(
      '无法删除本地文件 /downloads/locked.mp4',
    )
    expect(downloads.jobs).toHaveLength(1)
    expect(library.getItem('item-1')?.localPath).toBe('/downloads/locked.mp4')
  })
  it('treats a gallery as one project: no per-file writeback and one completion toast', async () => {
    const library = useLibraryStore()
    const toast = useToastStore()
    library.items = [makeItem('post-1', 'Post title')]
    let emit: ((job: DownloadJob) => void) | undefined
    mockBackend.subscribeDownloads.mockImplementation(async (listener: (job: DownloadJob) => void) => {
      emit = listener
      return () => {}
    })
    const downloads = useDownloadsStore()
    await downloads.init()

    const gallery = { itemId: 'post-1', source: 'instagram', kind: 'gallery' } as const
    emit!(makeJob({ id: 'gallery-a', ...gallery, url: 'https://cdn.example/post/one.jpg', suggestedName: 'post-01.jpg' }))
    emit!(makeJob({ id: 'gallery-b', ...gallery, url: 'https://cdn.example/post/two.jpg', suggestedName: 'post-02.jpg' }))
    emit!(makeJob({
      id: 'gallery-a', ...gallery, url: 'https://cdn.example/post/one.jpg', suggestedName: 'post-01.jpg',
      status: 'completed', destPath: '/downloads/Post title/post-01.jpg', bytesDownloaded: 1024,
      updatedAt: '2026-12-22T00:01:00.000Z',
    }))
    expect(toast.messages).toEqual([])
    expect(library.getItem('post-1')?.localPath).toBeUndefined()

    emit!(makeJob({
      id: 'gallery-b', ...gallery, url: 'https://cdn.example/post/two.jpg', suggestedName: 'post-02.jpg',
      status: 'completed', destPath: '/downloads/Post title/post-02.jpg', bytesDownloaded: 1024,
      updatedAt: '2026-12-22T00:01:00.000Z',
    }))
    expect(toast.messages.map((entry) => [entry.message, entry.tone])).toEqual([
      ['项目原图已下载完成：Post title', 'success'],
    ])
    expect(library.getItem('post-1')?.localPath).toBeUndefined()
  })

  it('reports one aggregate gallery failure without writing a failed original into the item path', async () => {
    const library = useLibraryStore()
    const toast = useToastStore()
    library.items = [makeItem('post-1', 'Post title')]
    const downloads = useDownloadsStore()
    await downloads.init()
    const gallery = { itemId: 'post-1', source: 'instagram', kind: 'gallery' } as const

    downloads.upsert(makeJob({ id: 'gallery-a', ...gallery, suggestedName: 'post-01.jpg' }))
    downloads.upsert(makeJob({ id: 'gallery-b', ...gallery, suggestedName: 'post-02.jpg' }))
    downloads.upsert(makeJob({
      id: 'gallery-a', ...gallery, suggestedName: 'post-01.jpg', status: 'completed',
      destPath: '/downloads/Post title/post-01.jpg', updatedAt: '2026-12-22T00:01:00.000Z',
    }))
    expect(toast.messages).toEqual([])
    downloads.upsert(makeJob({
      id: 'gallery-b', ...gallery, suggestedName: 'post-02.jpg', status: 'failed', error: '网络中断',
      updatedAt: '2026-12-22T00:01:00.000Z',
    }))

    expect(toast.messages.map((entry) => [entry.message, entry.tone])).toEqual([['网络中断', 'error']])
    expect(library.getItem('post-1')?.localPath).toBeUndefined()
  })

  it('does not restore a gallery original as the item file from the initial download snapshot', async () => {
    const library = useLibraryStore()
    const toast = useToastStore()
    library.items = [makeItem('post-1', 'Post title')]
    mockBackend.listDownloads.mockResolvedValue([
      makeJob({
        id: 'gallery-a', itemId: 'post-1', kind: 'gallery', status: 'completed',
        suggestedName: 'post-01.jpg', destPath: '/downloads/Post title/post-01.jpg',
      }),
    ])
    const downloads = useDownloadsStore()
    await downloads.init()

    expect(downloads.jobs).toHaveLength(1)
    expect(library.getItem('post-1')?.localPath).toBeUndefined()
    expect(toast.messages).toEqual([])
  })

  it('removing a completed gallery record never clears the separate item playlist file', async () => {
    const library = useLibraryStore()
    const item = makeItem('post-1', 'Post title')
    item.localPath = '/downloads/Post title/post-01.jpg'
    library.items = [item]
    mockBackend.listDownloads.mockResolvedValue([
      makeJob({
        id: 'gallery-a', itemId: 'post-1', kind: 'gallery', status: 'completed',
        suggestedName: 'post-01.jpg', destPath: '/downloads/Post title/post-01.jpg',
      }),
    ])
    const downloads = useDownloadsStore()
    await downloads.init()

    await downloads.remove('gallery-a', true)
    expect(mockBackend.removeDownload).toHaveBeenCalledWith('gallery-a', true)
    expect(downloads.jobs).toEqual([])
    expect(library.getItem('post-1')?.localPath).toBe('/downloads/Post title/post-01.jpg')
  })

})

describe('hidden item download writeback', () => {
  function unlockHiddenItem(localPath?: string): ReturnType<typeof useHiddenStore> {
    const hidden = useHiddenStore()
    const item = makeItem('hidden-1', '隐藏项目')
    if (localPath) {
      item.localPath = localPath
      item.fileName = localPath.split('/').pop()
    }
    hidden.configured = true
    hidden.unlocked = true
    hidden.items = [item]
    mockBackend.hiddenVaultAdd.mockImplementation(async (next: MediaItem) => ({
      items: [next],
      status: { configured: true, unlocked: true },
    }))
    return hidden
  }

  it('writes a completed download path to the vault instead of the visible library', async () => {
    const hidden = unlockHiddenItem()
    const library = useLibraryStore()
    let emit: ((job: DownloadJob) => void) | undefined
    mockBackend.subscribeDownloads.mockImplementation(async (listener: (job: DownloadJob) => void) => {
      emit = listener
      return () => {}
    })
    mockBackend.listDownloads.mockResolvedValue([
      makeJob({ id: 'job-hidden', itemId: 'hidden-1', status: 'downloading' }),
    ])
    const downloads = useDownloadsStore()
    await downloads.init()

    emit!(
      makeJob({
        id: 'job-hidden',
        itemId: 'hidden-1',
        status: 'completed',
        destPath: '/downloads/hidden.mp4',
        suggestedName: 'hidden.mp4',
        updatedAt: '2026-12-23T00:00:00.000Z',
      }),
    )
    await vi.waitFor(() => expect(hidden.items[0]?.localPath).toBe('/downloads/hidden.mp4'))
    expect(mockBackend.hiddenVaultAdd).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'hidden-1',
        localPath: '/downloads/hidden.mp4',
        fileName: 'hidden.mp4',
      }),
    )
    expect(hidden.items[0]?.fileName).toBe('hidden.mp4')
    expect(library.getItem('hidden-1')).toBeUndefined()
  })

  it('clears a hidden item path when its completed queue record is deleted with the file', async () => {
    const hidden = unlockHiddenItem('/downloads/hidden.mp4')
    const library = useLibraryStore()
    mockBackend.listDownloads.mockResolvedValue([
      makeJob({
        id: 'job-hidden',
        itemId: 'hidden-1',
        status: 'completed',
        destPath: '/downloads/hidden.mp4',
        suggestedName: 'hidden.mp4',
      }),
    ])
    const downloads = useDownloadsStore()
    await downloads.init()

    await downloads.deleteLocalFileForItem('hidden-1', '/downloads/hidden.mp4')
    expect(mockBackend.removeDownload).toHaveBeenCalledWith('job-hidden', true)
    expect(downloads.jobs).toEqual([])
    expect(hidden.items[0]?.localPath).toBeUndefined()
    expect(hidden.items[0]?.fileName).toBeUndefined()
    expect(hidden.items.some((item) => item.id === 'hidden-1')).toBe(true)
    expect(library.getItem('hidden-1')).toBeUndefined()
    expect(mockBackend.hiddenVaultAdd).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'hidden-1', localPath: undefined, fileName: undefined }),
    )
  })

  it('keeps a hidden item path when a queue record is forgotten without deleting its file', async () => {
    const hidden = unlockHiddenItem('/downloads/hidden.mp4')
    mockBackend.listDownloads.mockResolvedValue([
      makeJob({
        id: 'job-hidden',
        itemId: 'hidden-1',
        status: 'completed',
        destPath: '/downloads/hidden.mp4',
      }),
    ])
    const downloads = useDownloadsStore()
    await downloads.init()

    await downloads.remove('job-hidden')
    expect(mockBackend.removeDownload).toHaveBeenLastCalledWith('job-hidden', false)
    expect(hidden.items[0]?.localPath).toBe('/downloads/hidden.mp4')
    expect(mockBackend.hiddenVaultAdd).not.toHaveBeenCalled()
  })
})
