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

describe('batch selection in the UI store', () => {
  it('selects only catalog items, keeps filtered selection consistent, and exits cleanly', () => {
    const ui = useUiStore()
    ui.toggleBatchMode()
    expect(ui.batchMode).toBe(true)
    ui.toggleBatchSelection('a')
    ui.toggleBatchSelection('ghost')
    expect(ui.batchSelectedCount).toBe(1)
    expect([...ui.batchSelectedIds]).toEqual(['a'])

    ui.toggleFacet('tags', 'ins')
    expect(ui.filteredItems.map((item) => item.id).sort()).toEqual(['a', 'b'])
    ui.toggleBatchSelection('d')
    ui.selectAllFilteredBatch()
    expect([...ui.batchSelectedIds].sort()).toEqual(['a', 'b', 'd'])
    expect(ui.batchAllFilteredSelected).toBe(true)

    ui.toggleBatchSelection('a')
    expect(ui.batchAllFilteredSelected).toBe(false)
    ui.toggleBatchMode()
    expect(ui.batchMode).toBe(false)
    expect(ui.batchSelectedCount).toBe(0)
  })

  it('drops selected hidden projects from the selection when the hidden lock closes', async () => {
    const ui = useUiStore()
    const hidden = useHiddenStore()
    hidden.$patch({ configured: true, unlocked: true, items: [makeItem('h', ['ins'], { favorite: false })] })
    expect(ui.catalogItems.some((item) => item.id === 'h' && item.hidden)).toBe(true)
    await nextTick()
    ui.toggleBatchMode()
    ui.toggleBatchSelection('h')
    ui.toggleBatchSelection('a')
    expect(ui.batchSelectedCount).toBe(2)

    hidden.$patch({ unlocked: false, items: [] })
    expect(ui.catalogItems.some((item) => item.id === 'h')).toBe(false)
    ui.batchSelectedCount
    await nextTick()
    expect(ui.batchSelectedCount).toBe(1)
    expect([...ui.batchSelectedIds]).toEqual(['a'])
  })

  it('clearAllOverlays exits batch mode and clears the selection', () => {
    const ui = useUiStore()
    ui.toggleBatchMode()
    ui.toggleBatchSelection('a')
    ui.closeAllOverlays()
    expect(ui.batchMode).toBe(false)
    expect(ui.batchSelectedCount).toBe(0)
  })
})

describe('batch favorite and tag editing', () => {
  it('favorites selected projects, skips unchanged ones, and routes hidden items to the vault', async () => {
    const ui = useUiStore()
    const library = useLibraryStore()
    const hidden = useHiddenStore()
    library.updateItem('b', { favorite: true })
    hidden.$patch({ configured: true, unlocked: true, items: [makeItem('h', ['ins'], { favorite: false })] })
    ui.toggleBatchMode()
    for (const id of ['a', 'b', 'c', 'h']) ui.toggleBatchSelection(id)

    const result = await ui.batchFavorite(true)
    expect(result).toMatchObject({ ok: true, changed: 3, skipped: 1, failed: 0 })
    expect(library.getItem('a')?.favorite).toBe(true)
    expect(library.getItem('b')?.favorite).toBe(true)
    expect(library.getItem('c')?.favorite).toBe(true)
    expect(library.getItem('d')?.favorite).toBeUndefined()
    expect(hidden.items[0].favorite).toBe(true)
    expect(hidden.items[0].hidden).toBeUndefined()
    expect(mockBackend.hiddenVaultAdd).toHaveBeenCalledTimes(1)
    expect(mockBackend.hiddenVaultAdd.mock.calls[0][0]).not.toHaveProperty('hidden')
    await library.flush()
  })

  it('continues after one failed hidden favorite update and reports the failure', async () => {
    const ui = useUiStore()
    const library = useLibraryStore()
    const hidden = useHiddenStore()
    hidden.$patch({ configured: true, unlocked: true, items: [makeItem('h', ['ins'], { favorite: false })] })
    mockBackend.hiddenVaultAdd.mockRejectedValueOnce(new Error('磁盘写入失败'))
    ui.toggleBatchMode()
    ui.toggleBatchSelection('a')
    ui.toggleBatchSelection('h')

    const result = await ui.batchFavorite(true)
    expect(result.ok).toBe(false)
    expect(result.changed).toBe(1)
    expect(result.failed).toBe(1)
    expect(result.error).toBe('有 1 个项目未能更新')
    expect(library.getItem('a')?.favorite).toBe(true)
    expect(hidden.items[0].favorite).not.toBe(true)
    expect(ui.batchSelectedCount).toBe(2)
  })

  it('adds and then removes a tag across selected normal and hidden projects', async () => {
    const ui = useUiStore()
    const library = useLibraryStore()
    const hidden = useHiddenStore()
    hidden.$patch({ configured: true, unlocked: true, items: [makeItem('h', ['ins'])] })
    ui.toggleBatchMode()
    ui.toggleBatchSelection('a')
    ui.toggleBatchSelection('h')

    const added = await ui.batchAddTag('  #精选  ')
    expect(added).toMatchObject({ ok: true, changed: 2, skipped: 0, failed: 0, tag: '精选' })
    expect(library.getItem('a')?.tags).toEqual(['ins', '精选'])
    expect(hidden.items[0].tags).toEqual(['ins', '精选'])
    expect(library.getItem('b')?.tags).toEqual(['ins'])

    const again = await ui.batchAddTag('精选')
    expect(again).toMatchObject({ ok: true, changed: 0, skipped: 2, failed: 0 })
    expect(mockBackend.hiddenVaultAdd).toHaveBeenCalledTimes(1)

    const removed = await ui.batchRemoveTag('精选')
    expect(removed).toMatchObject({ ok: true, changed: 2, skipped: 0, failed: 0, tag: '精选' })
    expect(library.getItem('a')?.tags).toEqual(['ins'])
    expect(hidden.items[0].tags).toEqual(['ins'])
    expect(mockBackend.hiddenVaultAdd).toHaveBeenCalledTimes(2)

    const noMatch = await ui.batchRemoveTag('不存在')
    expect(noMatch).toMatchObject({ ok: true, changed: 0, skipped: 2, failed: 0 })
    await library.flush()
  })

  it('validates a batch tag name before touching projects', async () => {
    const ui = useUiStore()
    ui.toggleBatchMode()
    ui.toggleBatchSelection('a')
    const invalid = await ui.batchAddTag('a,b')
    expect(invalid.ok).toBe(false)
    expect(invalid.changed).toBe(0)
    expect(invalid.error).toContain('不能包含逗号')
    expect(mockBackend.saveLibrary).not.toHaveBeenCalled()
    const hidden = useHiddenStore()
    hidden.$patch({ configured: true, unlocked: true, items: [makeItem('h', ['ins'])] })
    ui.toggleBatchSelection('h')
    mockBackend.hiddenVaultAdd.mockRejectedValueOnce(new Error('保存失败'))
    const partial = await ui.batchAddTag('新标签')
    expect(partial).toMatchObject({ ok: false, changed: 1, failed: 1, skipped: 0 })
    expect(partial.error).toBe('有 1 个项目未能更新')
  })
})

describe('batch delete', () => {
  it('deletes normal and hidden selected projects, cancels active jobs, and clears the selection', async () => {
    const ui = useUiStore()
    const library = useLibraryStore()
    const hidden = useHiddenStore()
    const downloads = useDownloadsStore()
    hidden.$patch({ configured: true, unlocked: true, items: [makeItem('h', ['ins'])] })
    downloads.$patch({ jobs: [queuedJob('a')] })
    ui.toggleBatchMode()
    for (const id of ['a', 'b', 'h']) ui.toggleBatchSelection(id)

    const result = await ui.deleteBatchSelected(false)
    expect(result).toMatchObject({ ok: true, removed: 3, failed: 0 })
    expect(mockBackend.cancelDownload).toHaveBeenCalledWith('job-a')
    expect(mockBackend.deleteLocalFile).not.toHaveBeenCalled()
    expect(library.items.map((item) => item.id)).toEqual(['c', 'd'])
    expect(hidden.items).toEqual([])
    expect(mockBackend.hiddenVaultRemove).toHaveBeenCalledWith('h')
    expect(ui.batchSelectedCount).toBe(0)
    await library.flush()
  })

  it('optionally deletes the recorded local file and removes the project', async () => {
    const ui = useUiStore()
    const library = useLibraryStore()
    library.updateItem('a', { localPath: '/tmp/vv-test/a.mp4' })
    ui.toggleBatchMode()
    ui.toggleBatchSelection('a')

    const result = await ui.deleteBatchSelected(true)
    expect(result).toMatchObject({ ok: true, removed: 1, failed: 0 })
    expect(mockBackend.deleteLocalFile).toHaveBeenCalledWith('/tmp/vv-test/a.mp4')
    expect(library.getItem('a')).toBeUndefined()
    expect(library.items.map((item) => item.id)).toEqual(['b', 'c', 'd'])
    await library.flush()
  })

  it('reports a failed hidden delete without claiming it was removed', async () => {
    const ui = useUiStore()
    const hidden = useHiddenStore()
    hidden.$patch({ configured: true, unlocked: true, items: [makeItem('h', ['ins'])] })
    mockBackend.hiddenVaultRemove.mockRejectedValueOnce(new Error('保险库写入失败'))
    ui.toggleBatchMode()
    ui.toggleBatchSelection('h')

    const result = await ui.deleteBatchSelected(false)
    expect(result.ok).toBe(false)
    expect(result.removed).toBe(0)
    expect(result.failed).toBe(1)
    expect(hidden.items).toHaveLength(1)
  })
})

describe('batch hide and unhide', () => {
  it('hides selected normal projects into the unlocked vault and clears their selection', async () => {
    const ui = useUiStore()
    const library = useLibraryStore()
    const hidden = useHiddenStore()
    hidden.$patch({ configured: true, unlocked: true, items: [] })
    let vault: MediaItem[] = []
    mockBackend.hiddenVaultAdd.mockImplementation(async (item: MediaItem) => {
      vault = [item, ...vault]
      return hiddenView(vault)
    })
    ui.toggleBatchMode()
    for (const id of ['a', 'b', 'c']) ui.toggleBatchSelection(id)

    const result = await ui.batchHideSelected()
    expect(result).toMatchObject({ ok: true, changed: 3, skipped: 0, failed: 0 })
    expect(result.pending).toBeUndefined()
    expect(library.items.map((item) => item.id)).toEqual(['d'])
    expect(hidden.items.map((item) => item.id).sort()).toEqual(['a', 'b', 'c'])
    expect(ui.batchSelectedCount).toBe(0)
    await library.flush()
  })

  it('asks to unlock a locked vault and then applies the pending batch', async () => {
    const ui = useUiStore()
    const library = useLibraryStore()
    const hidden = useHiddenStore()
    hidden.$patch({ configured: true, unlocked: false, items: [] })
    mockBackend.hiddenVaultStatus.mockResolvedValue({ configured: true, unlocked: false })
    mockBackend.hiddenVaultUnlock.mockResolvedValue(hiddenView([]))
    let vault: MediaItem[] = []
    mockBackend.hiddenVaultAdd.mockImplementation(async (item: MediaItem) => {
      vault = [item, ...vault]
      return hiddenView(vault)
    })
    ui.toggleBatchMode()
    ui.toggleBatchSelection('a')
    ui.toggleBatchSelection('b')

    const result = await ui.batchHideSelected()
    expect(result).toMatchObject({ ok: true, changed: 0, skipped: 0, pending: true })
    expect(hidden.dialog).toBe('unlock')
    expect(hidden.pendingHideBatch.map((item) => item.id)).toEqual(['a', 'b'])
    expect(library.items).toHaveLength(4)
    expect(mockBackend.hiddenVaultAdd).not.toHaveBeenCalled()

    expect(await hidden.submitUnlock('secret-password')).toBe(true)
    expect(hidden.dialog).toBeNull()
    expect(hidden.unlocked).toBe(true)
    expect(hidden.pendingHideBatch).toEqual([])
    expect(library.items.map((item) => item.id)).toEqual(['c', 'd'])
    expect(hidden.items.map((item) => item.id).sort()).toEqual(['a', 'b'])
    expect(ui.batchSelectedCount).toBe(0)
    expect(useToastStore().messages.some((entry) => entry.message === '已隐藏 2 个项目')).toBe(true)
    await library.flush()
  })

  it('skips projects that are already hidden', async () => {
    const ui = useUiStore()
    const library = useLibraryStore()
    const hidden = useHiddenStore()
    hidden.$patch({ configured: true, unlocked: true, items: [makeItem('h', ['ins'])] })
    mockBackend.hiddenVaultAdd.mockImplementation(async (item: MediaItem) =>
      hiddenView([item, ...hidden.items.filter((entry) => entry.id !== item.id)]),
    )
    ui.toggleBatchMode()
    ui.toggleBatchSelection('h')
    ui.toggleBatchSelection('a')

    const result = await ui.batchHideSelected()
    expect(result).toMatchObject({ ok: true, changed: 1, skipped: 1, failed: 0 })
    expect(hidden.items.map((item) => item.id).sort()).toEqual(['a', 'h'])
    expect(library.items.map((item) => item.id)).toEqual(['b', 'c', 'd'])
    expect([...ui.batchSelectedIds]).toEqual(['h'])
    expect(ui.batchSelectedCount).toBe(1)
    await library.flush()
  })

  it('reports a partial hide failure and keeps the failed project in the library', async () => {
    const ui = useUiStore()
    const library = useLibraryStore()
    const hidden = useHiddenStore()
    hidden.$patch({ configured: true, unlocked: true, items: [] })
    let vault: MediaItem[] = []
    mockBackend.hiddenVaultAdd.mockImplementation(async (item: MediaItem) => {
      if (item.id === 'b') throw new Error('磁盘已满')
      vault = [item, ...vault]
      return hiddenView(vault)
    })
    ui.toggleBatchMode()
    for (const id of ['a', 'b', 'c']) ui.toggleBatchSelection(id)

    const result = await ui.batchHideSelected()
    expect(result).toMatchObject({ ok: false, changed: 2, failed: 1, error: '磁盘已满' })
    expect(library.items.map((item) => item.id)).toEqual(['b', 'd'])
    expect(hidden.items.map((item) => item.id).sort()).toEqual(['a', 'c'])
    expect([...ui.batchSelectedIds]).toEqual(['b'])
    await library.flush()
  })

  it('restores selected hidden projects and leaves normal selections untouched', async () => {
    const ui = useUiStore()
    const library = useLibraryStore()
    const hidden = useHiddenStore()
    hidden.$patch({
      configured: true,
      unlocked: true,
      items: [makeItem('h1', ['ins']), makeItem('h2', ['ins'])],
    })
    let vault = [...hidden.items]
    mockBackend.hiddenVaultRemove.mockImplementation(async (id: string) => {
      vault = vault.filter((item) => item.id !== id)
      return hiddenView(vault)
    })
    ui.toggleBatchMode()
    for (const id of ['h1', 'a', 'h2']) ui.toggleBatchSelection(id)

    const result = await ui.batchUnhideSelected()
    expect(result).toMatchObject({ ok: true, changed: 2, skipped: 1, failed: 0 })
    expect(hidden.items).toEqual([])
    expect(library.items.map((item) => item.id)).toEqual(expect.arrayContaining(['a', 'b', 'c', 'd', 'h1', 'h2']))
    expect([...ui.batchSelectedIds]).toEqual(['a'])
    await library.flush()
  })

  it('does nothing when only normal projects are selected for unhide', async () => {
    const ui = useUiStore()
    ui.toggleBatchMode()
    ui.toggleBatchSelection('a')
    const result = await ui.batchUnhideSelected()
    expect(result).toMatchObject({ ok: true, changed: 0, skipped: 1, failed: 0 })
    expect(mockBackend.hiddenVaultRemove).not.toHaveBeenCalled()
  })
})
