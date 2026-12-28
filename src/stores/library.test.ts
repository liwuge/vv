import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { MediaItem } from '@/lib/types'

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

function makeItem(overrides: Partial<MediaItem> = {}): MediaItem {
  return {
    id: 'item-a',
    title: '原始标题',
    source: 'web',
    sourceUrl: 'https://example.com/item-a',
    performers: ['演员甲'],
    tags: ['纪录'],
    addedAt: '2026-12-20T00:00:00.000Z',
    updatedAt: '2026-12-20T00:00:00.000Z',
    ...overrides,
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

beforeEach(() => {
  vi.clearAllMocks()
  setActivePinia(createPinia())
})

describe('library store persistence', () => {
  it('starts with a truly empty library and writes that empty snapshot', async () => {
    mockBackend.loadLibrary.mockResolvedValue(null)
    mockBackend.saveLibrary.mockResolvedValue(undefined)
    const library = useLibraryStore()

    await library.init()

    expect(library.loaded).toBe(true)
    expect(library.loading).toBe(false)
    expect(library.items).toEqual([])
    expect(library.storageError).toBe('')
    expect(mockBackend.saveLibrary).toHaveBeenCalledTimes(1)
    expect(mockBackend.saveLibrary).toHaveBeenCalledWith([])
  })

  it('removes old demo records from storage without touching real records', async () => {
    const oldDemo = makeItem({ id: 'old-demo', title: '旧演示条目', coverUrl: '/covers/after-hours.svg' })
    const real = makeItem({ id: 'real', title: '用户自己的条目' })
    mockBackend.loadLibrary.mockResolvedValue([oldDemo, real])
    mockBackend.saveLibrary.mockResolvedValue(undefined)
    const library = useLibraryStore()

    await library.init()

    expect(library.items.map((item) => item.id)).toEqual(['real'])
    expect(mockBackend.saveLibrary).toHaveBeenCalledTimes(1)
    expect(mockBackend.saveLibrary.mock.calls[0][0].map((item: MediaItem) => item.id)).toEqual(['real'])
  })

  it('keeps duplicate stored records but repairs their identities and persists the repair', async () => {
    const first = makeItem({ id: 'duplicate', title: '保留的第一条' })
    const second = makeItem({ id: ' duplicate ', title: '保留的第二条' })
    mockBackend.loadLibrary.mockResolvedValue([first, second])
    mockBackend.saveLibrary.mockResolvedValue(undefined)
    const library = useLibraryStore()

    await library.init()
    await library.flush()

    expect(library.items.map((item) => item.title)).toEqual(['保留的第一条', '保留的第二条'])
    expect(library.items[0].id).toBe('duplicate')
    expect(library.items[1].id).not.toBe('duplicate')
    expect(new Set(library.items.map((item) => item.id)).size).toBe(2)
    expect(mockBackend.saveLibrary).toHaveBeenCalledTimes(1)
    expect(mockBackend.saveLibrary.mock.calls[0][0][1].id).toBe(library.items[1].id)
  })

  it('shows a read error instead of silently restoring demo data', async () => {
    mockBackend.loadLibrary.mockRejectedValue(new Error('library.json 内容不是有效的 JSON'))
    const library = useLibraryStore()

    await library.init()

    expect(library.items).toEqual([])
    expect(library.loaded).toBe(true)
    expect(library.storageError).toContain('有效的 JSON')
    expect(mockBackend.saveLibrary).not.toHaveBeenCalled()

    // Editing in-memory state after a failed read must not overwrite the
    // unreadable file with an empty/partial snapshot.
    library.updateItem('item-a', { favorite: true })
    library.markViewed('item-a')
    await library.flush()
    expect(mockBackend.saveLibrary).not.toHaveBeenCalled()
  })

  it('serializes writes so an older snapshot cannot finish after a newer one', async () => {
    const firstWrite = deferred<void>()
    const secondWrite = deferred<void>()
    const snapshots: MediaItem[][] = []
    mockBackend.loadLibrary.mockResolvedValue([makeItem()])
    mockBackend.saveLibrary.mockImplementation((items: MediaItem[]) => {
      snapshots.push(items)
      return snapshots.length === 1 ? firstWrite.promise : secondWrite.promise
    })
    const library = useLibraryStore()
    await library.init()
    expect(mockBackend.saveLibrary).not.toHaveBeenCalled()

    library.updateItem('item-a', { title: '第一次修改' })
    library.updateItem('item-a', { title: '第二次修改' })
    await Promise.resolve()

    // The second save must wait for the first one instead of racing it.
    expect(mockBackend.saveLibrary).toHaveBeenCalledTimes(1)
    expect(snapshots[0][0].title).toBe('第一次修改')
    expect(library.items[0].title).toBe('第二次修改')

    firstWrite.resolve(undefined)
    await vi.waitFor(() => expect(mockBackend.saveLibrary).toHaveBeenCalledTimes(2))
    expect(snapshots[1][0].title).toBe('第二次修改')

    secondWrite.reject(new Error('磁盘空间不足'))
    await library.flush()
    expect(library.storageError).toBe('磁盘空间不足')
    // Mutating a UI property must not mutate a snapshot already handed to IPC.
    expect(snapshots[1][0].title).toBe('第二次修改')
  })

  it('clears a previous save error after a later write succeeds', async () => {
    const firstWrite = deferred<void>()
    const secondWrite = deferred<void>()
    const writes = [firstWrite, secondWrite]
    mockBackend.loadLibrary.mockResolvedValue([makeItem()])
    mockBackend.saveLibrary.mockImplementation(() => writes.shift()!.promise)
    const library = useLibraryStore()
    await library.init()

    library.updateItem('item-a', { favorite: true })
    library.updateItem('item-a', { favorite: false })
    firstWrite.reject(new Error('暂时无法保存'))
    await vi.waitFor(() => expect(mockBackend.saveLibrary).toHaveBeenCalledTimes(2))
    secondWrite.resolve(undefined)

    await library.flush()
    expect(library.storageError).toBe('')
    expect(library.items[0].favorite).toBe(false)
  })

  it('deduplicates batch imports and persists the batch once', async () => {
    mockBackend.loadLibrary.mockResolvedValue([makeItem({ sourceUrl: 'https://example.com/existing' })])
    mockBackend.saveLibrary.mockResolvedValue(undefined)
    const library = useLibraryStore()
    await library.init()
    mockBackend.saveLibrary.mockClear()

    const added = library.importMany([
      { id: 'item-a', title: '新条目一', sourceUrl: 'https://example.com/new-1' },
      { title: '已有条目', sourceUrl: 'https://example.com/existing' },
      { id: 'item-a', title: '新条目二', sourceUrl: 'https://example.com/new-2' },
      { title: '重复的新条目', sourceUrl: 'https://example.com/new-1' },
    ])
    await library.flush()

    expect(added.map((item) => item.title)).toEqual(['新条目一', '新条目二'])
    expect(added.every((item) => item.id !== 'item-a')).toBe(true)
    expect(new Set(library.items.map((item) => item.id)).size).toBe(3)
    expect(library.items).toHaveLength(3)
    expect(mockBackend.saveLibrary).toHaveBeenCalledTimes(1)
    expect(mockBackend.saveLibrary.mock.calls[0][0]).toHaveLength(3)
  })

  it('trims and deduplicates edited metadata while preserving immutable fields', async () => {
    mockBackend.loadLibrary.mockResolvedValue([makeItem()])
    mockBackend.saveLibrary.mockResolvedValue(undefined)
    const library = useLibraryStore()
    await library.init()
    const original = library.items[0]

    const updated = library.updateItem('item-a', {
      performers: [' 演员乙 ', '演员甲', '', '演员乙'],
      tags: [' 纪录 ', '夜景', '纪录'],
      addedAt: '1999-01-01T00:00:00.000Z',
      id: 'hijacked-id',
    } as Partial<MediaItem>)

    expect(updated?.id).toBe('item-a')
    expect(updated?.addedAt).toBe(original.addedAt)
    expect(updated?.performers).toEqual(['演员乙', '演员甲'])
    expect(updated?.tags).toEqual(['纪录', '夜景'])
    await library.flush()
  })

  it('keeps Telegram MTProto media descriptors through import, updates, and reload', async () => {
    mockBackend.loadLibrary.mockResolvedValue(null)
    mockBackend.saveLibrary.mockResolvedValue(undefined)
    let library = useLibraryStore()
    await library.init()
    mockBackend.saveLibrary.mockClear()

    const descriptor = {
      kind: 'photo' as const,
      mimeType: 'image/jpeg',
      fileName: 'poster.jpg',
      width: 1200,
      height: 1200,
      size: 4096,
    }
    const added = library.importResolved({
      title: 'Private photo',
      source: 'telegram',
      sourceUrl: 'https://t.me/private_channel/42',
      tags: ['图片'],
      coverUrl: 'data:image/jpeg;base64,cover',
      telegramMedia: descriptor,
    })
    await library.flush()

    expect(added.telegramMedia).toEqual(descriptor)
    const snapshot = JSON.parse(
      JSON.stringify(mockBackend.saveLibrary.mock.calls.at(-1)?.[0]),
    ) as MediaItem[]
    expect(snapshot[0]?.telegramMedia).toEqual(descriptor)
    expect(snapshot[0]?.playbackUrl).toBeUndefined()
    expect(snapshot[0]?.downloadUrl).toBeUndefined()

    setActivePinia(createPinia())
    mockBackend.loadLibrary.mockResolvedValue(snapshot)
    library = useLibraryStore()
    await library.init()
    expect(library.items[0]?.telegramMedia).toEqual(descriptor)

    const updated = library.updateItem(library.items[0]!.id, { favorite: true })
    expect(updated?.favorite).toBe(true)
    expect(updated?.telegramMedia).toEqual(descriptor)
  })
})
