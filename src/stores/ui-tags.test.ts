import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { HiddenVaultView, MediaItem } from '@/lib/types'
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
  listDownloads: vi.fn(),
  startDownload: vi.fn(),
  cancelDownload: vi.fn(),
  removeDownload: vi.fn(),
  subscribeDownloads: vi.fn(),
  openExternal: vi.fn(),
  revealPath: vi.fn(),
}))

vi.mock('@/lib/backend', () => ({ getBackend: () => mockBackend }))

import { useHiddenStore } from './hidden'
import { useLibraryStore } from './library'
import { useSettingsStore } from './settings'
import { useToastStore } from './toast'
import { useUiStore } from './ui'

function makeItem(id: string, tags: string[]): MediaItem {
  return createMediaItem({
    id,
    title: `项目 ${id}`,
    source: 'web',
    sourceUrl: `https://example.com/${id}`,
    tags,
    addedAt: '2026-12-24T00:00:00.000Z',
    updatedAt: '2026-12-24T00:00:00.000Z',
  })
}

const initialItems = () => [
  makeItem('a', ['ins', '日常']),
  makeItem('b', ['ins']),
  makeItem('c', ['ins']),
  makeItem('d', ['日常']),
]

function hiddenView(items: MediaItem[]): HiddenVaultView {
  return { items, status: { configured: true, unlocked: true } }
}

beforeEach(async () => {
  vi.clearAllMocks()
  setActivePinia(createPinia())
  mockBackend.loadLibrary.mockResolvedValue(initialItems())
  mockBackend.saveLibrary.mockResolvedValue(undefined)
  mockBackend.loadSettings.mockResolvedValue(null)
  mockBackend.hiddenVaultAdd.mockImplementation(async (item: MediaItem) => hiddenView([item]))
  await useLibraryStore().init()
  await useSettingsStore().init()
  useToastStore()
})

describe('tag editing in the UI store', () => {
  it('creates a tag only on the selected projects without touching others', async () => {
    const ui = useUiStore()
    const library = useLibraryStore()
    ui.openTagEditor()
    expect(ui.tagEditorOpen).toBe(true)
    expect(ui.tagEditorTag).toBeNull()

    const result = await ui.saveTagEdit({ name: '  #新标签  ', selectedIds: ['a', 'd'] })
    expect(result).toMatchObject({ ok: true, created: true, name: '新标签', previousName: null, changed: 2 })
    expect(library.items.map((item) => item.tags)).toEqual([
      ['ins', '日常', '新标签'],
      ['ins'],
      ['ins'],
      ['日常', '新标签'],
    ])
    await library.flush()
  })

  it('edits an existing tag, renaming it and setting membership from the selected projects', async () => {
    const ui = useUiStore()
    const library = useLibraryStore()
    ui.toggleFacet('tags', 'ins')
    expect(ui.filters.tags).toEqual(['ins'])
    ui.openTagEditor('ins')

    const result = await ui.saveTagEdit({ name: '#inspo', selectedIds: ['a', 'c'] })
    expect(result).toMatchObject({ ok: true, created: false, name: 'inspo', previousName: 'ins', changed: 3 })
    expect(library.items.map((item) => item.tags)).toEqual([
      ['inspo', '日常'],
      [],
      ['inspo'],
      ['日常'],
    ])
    expect(ui.filters.tags).toEqual(['inspo'])
    expect(ui.filteredItems.map((item) => item.id).sort()).toEqual(['a', 'c'])
    expect(ui.facets.tags.inspo).toBe(2)
    expect(ui.facets.tags.ins).toBeUndefined()
    await library.flush()
  })

  it('rejects conflicting tag names for creating and editing without changing any item', async () => {
    const ui = useUiStore()
    const library = useLibraryStore()
    const before = library.items.map((item) => [...item.tags])

    ui.openTagEditor()
    const createConflict = await ui.saveTagEdit({ name: 'INS', selectedIds: ['a', 'b', 'c', 'd'] })
    expect(createConflict).toMatchObject({ ok: false, changed: 0, created: true })
    expect(createConflict.error).toContain('已存在')

    ui.openTagEditor('ins')
    const editConflict = await ui.saveTagEdit({ name: '日常', selectedIds: ['a', 'b', 'c', 'd'] })
    expect(editConflict).toMatchObject({ ok: false, changed: 0, created: false })
    expect(editConflict.error).toContain('已有同名标签')

    expect(library.items.map((item) => item.tags)).toEqual(before)
  })

  it('asks for at least one selected project', async () => {
    const ui = useUiStore()
    ui.openTagEditor()
    const result = await ui.saveTagEdit({ name: '新标签', selectedIds: [] })
    expect(result.ok).toBe(false)
    expect(result.changed).toBe(0)
    expect(result.error).toBe('请至少选择一个项目')
  })

  it('deletes a tag from all projects and from an active tag filter', async () => {
    const ui = useUiStore()
    const library = useLibraryStore()
    ui.toggleFacet('tags', 'ins')
    expect(ui.filters.tags).toEqual(['ins'])

    const result = await ui.deleteTag('ins')
    expect(result).toEqual({ ok: true, changed: 3 })
    expect(library.items.map((item) => item.tags)).toEqual([
      ['日常'],
      [],
      [],
      ['日常'],
    ])
    expect(ui.filters.tags).toEqual([])
    expect(ui.filteredItems).toHaveLength(4)
    await library.flush()
  })

  it('updates tags on a hidden item through the hidden vault while unlocked', async () => {
    const ui = useUiStore()
    const library = useLibraryStore()
    const hidden = useHiddenStore()
    hidden.$patch({ configured: true, unlocked: true, items: [makeItem('h', ['ins'])] })
    expect(ui.catalogItems.map((item) => item.id)).toEqual(['a', 'b', 'c', 'd', 'h'])
    expect(ui.catalogItems.find((item) => item.id === 'h')?.hidden).toBe(true)
    ui.openTagEditor('ins')

    const result = await ui.saveTagEdit({ name: 'inspo', selectedIds: ['a', 'h'] })
    expect(result).toMatchObject({ ok: true, changed: 4, name: 'inspo', previousName: 'ins' })
    expect(library.items.map((item) => item.tags)).toEqual([
      ['inspo', '日常'],
      [],
      [],
      ['日常'],
    ])
    expect(hidden.items).toHaveLength(1)
    expect(hidden.items[0].tags).toEqual(['inspo'])
    expect(hidden.items[0].hidden).toBeUndefined()
    expect(mockBackend.hiddenVaultAdd).toHaveBeenCalledTimes(1)
    expect(mockBackend.hiddenVaultAdd.mock.calls[0][0]).not.toHaveProperty('hidden')
    expect(mockBackend.hiddenVaultAdd.mock.calls[0][0].tags).toEqual(['inspo'])
    expect(ui.catalogItems.find((item) => item.id === 'h')?.hidden).toBe(true)
    await library.flush()
  })

  it('reports a failed hidden-item save instead of partially claiming success', async () => {
    const ui = useUiStore()
    const hidden = useHiddenStore()
    hidden.$patch({ configured: true, unlocked: true, items: [makeItem('h', ['ins'])] })
    mockBackend.hiddenVaultAdd.mockRejectedValue(new Error('存储写入失败'))
    ui.openTagEditor()

    const result = await ui.saveTagEdit({ name: '新标签', selectedIds: ['h'] })
    expect(result.ok).toBe(false)
    expect(result.changed).toBe(0)
    expect(result.error).toContain('有 1 个项目保存失败')
    expect(hidden.items[0].tags).toEqual(['ins'])
  })

  it('closes the tag editor with closeAllOverlays', () => {
    const ui = useUiStore()
    ui.openTagEditor('ins')
    expect(ui.tagEditorOpen).toBe(true)
    expect(ui.tagEditorTag).toBe('ins')
    ui.closeAllOverlays()
    expect(ui.tagEditorOpen).toBe(false)
    expect(ui.tagEditorTag).toBeNull()
  })
})
