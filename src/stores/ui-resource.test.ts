import { beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import type { DownloadJob, HiddenVaultView, MediaItem } from '@/lib/types'
import { createMediaItem } from '@/lib/sources'

const mockBackend = vi.hoisted(() => ({
  kind: 'tauri' as const,
  loadLibrary: vi.fn(),
  saveLibrary: vi.fn(),
  loadSettings: vi.fn(),
  saveSettings: vi.fn(),
  resolveUrl: vi.fn(),
  hiddenVaultAdd: vi.fn(),
  hiddenVaultStatus: vi.fn(),
  hiddenVaultList: vi.fn(),
  hiddenVaultRemove: vi.fn(),
  hiddenVaultUnlock: vi.fn(),
  listDownloads: vi.fn(),
  startDownload: vi.fn(),
  cancelDownload: vi.fn(),
  deleteLocalFile: vi.fn(),
  removeDownload: vi.fn(),
  subscribeDownloads: vi.fn(),
  openExternal: vi.fn(),
  revealPath: vi.fn(),
}))

vi.mock('@/lib/backend', () => ({ getBackend: () => mockBackend }))

import { useDownloadsStore } from './downloads'
import { useHiddenStore } from './hidden'
import { useLibraryStore } from './library'
import { useSettingsStore } from './settings'
import { useToastStore } from './toast'
import { useUiStore } from './ui'

function makeItem(id: string, tags: string[], patch: Partial<MediaItem> = {}): MediaItem {
  return createMediaItem({
    id,
    title: `项目 ${id}`,
    source: 'web',
    sourceUrl: `https://example.com/${id}`,
    tags,
    addedAt: '2026-12-24T00:00:00.000Z',
    updatedAt: '2026-12-24T00:00:00.000Z',
    ...patch,
  })
}

const initialItems = () => [
  makeItem('a', ['ins']),
  makeItem('b', ['ins']),
  makeItem('c', ['daily']),
  makeItem('d', ['daily']),
]

function hiddenView(items: MediaItem[]): HiddenVaultView {
  return { items, status: { configured: true, unlocked: true } }
}

function queuedJob(itemId: string): DownloadJob {
  return {
    id: `job-${itemId}`,
    itemId,
    url: `https://example.com/${itemId}.mp4`,
    suggestedName: `${itemId}.mp4`,
    source: 'web',
    kind: 'http',
    status: 'queued',
    bytesDownloaded: 0,
    speedBps: 0,
    createdAt: '2026-12-24T00:00:00.000Z',
    updatedAt: '2026-12-24T00:00:00.000Z',
  }
}

beforeEach(async () => {
  vi.clearAllMocks()
  setActivePinia(createPinia())
  mockBackend.loadLibrary.mockResolvedValue(initialItems())
  mockBackend.saveLibrary.mockResolvedValue(undefined)
  mockBackend.loadSettings.mockResolvedValue(null)
  mockBackend.hiddenVaultAdd.mockImplementation(async (item: MediaItem) => hiddenView([item]))
  mockBackend.hiddenVaultRemove.mockResolvedValue(hiddenView([]))
  mockBackend.cancelDownload.mockResolvedValue(undefined)
  mockBackend.deleteLocalFile.mockResolvedValue(undefined)
  await useLibraryStore().init()
  await useSettingsStore().init()
  useToastStore()
})

describe('resource editor carousel in the UI store', () => {
  it('snapshots the current filtered results and steps through them in order', () => {
    const ui = useUiStore()
    ui.toggleFacet('tags', 'ins')
    expect(ui.filteredItems.map((item) => item.id)).toEqual(['a', 'b'])

    ui.openResourceEditor('b')
    expect(ui.editorOpen).toBe(true)
    expect(ui.editorId).toBe('b')
    expect(ui.editorQueue.map((item) => item.id)).toEqual(['a', 'b'])
    expect(ui.editorQueueIndex).toBe(1)

    expect(ui.stepEditor(-1)).toBe(true)
    expect(ui.editorId).toBe('a')
    expect(ui.stepEditor(-1)).toBe(false)
    expect(ui.editorId).toBe('a')
    expect(ui.stepEditor(1)).toBe(true)
    expect(ui.editorId).toBe('b')
    expect(ui.stepEditor(1)).toBe(false)

    // Changing filters does not rewrite the snapshot taken when the carousel opened.
    ui.toggleFacet('tags', 'ins')
    expect(ui.filteredItems.map((item) => item.id)).toEqual(['a', 'b', 'c', 'd'])
    expect(ui.editorQueue.map((item) => item.id)).toEqual(['a', 'b'])
    ui.closeEditor()
    expect(ui.editorOpen).toBe(false)
    expect(ui.editorId).toBeNull()
    expect(ui.editorQueue).toEqual([])
  })

  it('starts from the first filtered item when no valid start id is provided and ignores empty results', () => {
    const ui = useUiStore()
    ui.toggleFacet('tags', 'daily')
    expect(ui.filteredItems.map((item) => item.id)).toEqual(['c', 'd'])
    ui.openResourceEditor('missing')
    expect(ui.editorId).toBe('c')
    expect(ui.editorQueue.map((item) => item.id)).toEqual(['c', 'd'])
    ui.closeEditor()

    ui.toggleFacet('tags', 'daily')
    ui.setSearch('does-not-exist')
    ui.openResourceEditor()
    expect(ui.editorOpen).toBe(false)
    expect(ui.editorQueue).toEqual([])
  })
})

describe('duplicate removal in the UI store', () => {
  it('removes requested normal and hidden duplicates, cancels their jobs and keeps other selections', async () => {
    const ui = useUiStore()
    const library = useLibraryStore()
    const hidden = useHiddenStore()
    const downloads = useDownloadsStore()
    library.updateItem('a', { localPath: '/tmp/vv-test/a.mp4' })
    hidden.$patch({
      configured: true,
      unlocked: true,
      items: [makeItem('h1', ['ins']), makeItem('h2', ['ins'])],
    })
    await nextTick()
    downloads.$patch({ jobs: [queuedJob('a')] })
    mockBackend.hiddenVaultRemove.mockImplementation(async () => hiddenView([hidden.items[1]]))
    ui.toggleBatchMode()
    for (const id of ['a', 'b', 'h1']) ui.toggleBatchSelection(id)

    const result = await ui.removeDuplicateItems(['a', 'h1', 'missing'])
    expect(result).toMatchObject({ ok: true, removed: 2, failed: 0 })
    expect(mockBackend.cancelDownload).toHaveBeenCalledWith('job-a')
    expect(mockBackend.deleteLocalFile).not.toHaveBeenCalled()
    expect(mockBackend.hiddenVaultRemove).toHaveBeenCalledWith('h1')
    expect(library.items.map((item) => item.id)).toEqual(['b', 'c', 'd'])
    expect(hidden.items.map((item) => item.id)).toEqual(['h2'])
    expect([...ui.batchSelectedIds]).toEqual(['b'])
    await library.flush()
  })

  it('keeps the hidden project when its vault delete fails and reports a partial failure', async () => {
    const ui = useUiStore()
    const library = useLibraryStore()
    const hidden = useHiddenStore()
    hidden.$patch({ configured: true, unlocked: true, items: [makeItem('h1', ['ins']), makeItem('h2', ['ins'])] })
    await nextTick()
    mockBackend.hiddenVaultRemove.mockRejectedValueOnce(new Error('保险库写入失败'))

    const result = await ui.removeDuplicateItems(['h1', 'a'])
    expect(result).toMatchObject({ ok: false, removed: 1, failed: 1, error: '有 1 个项目未能删除' })
    expect(library.items.map((item) => item.id)).toEqual(['b', 'c', 'd'])
    expect(hidden.items.map((item) => item.id)).toEqual(['h1', 'h2'])
    expect(hidden.error).toBe('保险库写入失败')
    await library.flush()
  })
})