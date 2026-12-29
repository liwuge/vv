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
  hiddenVaultStatus: vi.fn(),
  hiddenVaultSetup: vi.fn(),
  hiddenVaultUnlock: vi.fn(),
  hiddenVaultList: vi.fn(),
  hiddenVaultLock: vi.fn(),
  hiddenVaultAdd: vi.fn(),
  hiddenVaultRemove: vi.fn(),
  hiddenVaultRecover: vi.fn(),
}))

vi.mock('@/lib/backend', () => ({ getBackend: () => mockBackend }))

import { useHiddenStore, validateHiddenPassword } from './hidden'
import { useLibraryStore } from './library'
import { useToastStore } from './toast'
import { useUiStore } from './ui'

function makeItem(overrides: Partial<MediaItem> = {}): MediaItem {
  return createMediaItem({
    id: 'item-visible',
    title: '资料条目',
    source: 'web',
    sourceUrl: 'https://example.com/visible',
    updatedAt: '2026-12-23T00:00:00.000Z',
    ...overrides,
  })
}

const visibleItem = makeItem()
const hiddenItem = makeItem({ id: 'item-hidden', title: '隐藏条目' })
const recoveryCode = 'aaaa1111-bbbb2222-cccc3333-dddd4444-eeee5555-ffff6666-77777777-88888888'
const unlockedStatus = { configured: true, unlocked: true }
const lockedStatus = { configured: true, unlocked: false }

function view(items: MediaItem[], status = unlockedStatus): HiddenVaultView {
  return { items, status }
}

beforeEach(async () => {
  vi.resetAllMocks()
  setActivePinia(createPinia())
  mockBackend.loadLibrary.mockResolvedValue([visibleItem])
  mockBackend.saveLibrary.mockResolvedValue(undefined)
  mockBackend.loadSettings.mockResolvedValue(null)
  await useLibraryStore().init()
})

describe('hidden vault password validation', () => {
  it('requires 6 to 128 characters and a matching confirmation', () => {
    expect(validateHiddenPassword('12345', '12345')).toContain('至少需要 6')
    expect(validateHiddenPassword('a'.repeat(129), 'a'.repeat(129))).toContain('不能超过 128')
    expect(validateHiddenPassword('secret-1', 'secret-12')).toBe('两次输入的密码不一致')
    expect(validateHiddenPassword('secret-1', 'secret-1')).toBeNull()
    // Count Unicode code points, not UTF-16 code units, so three emoji do not
    // pass this check and then fail the backend's code-point minimum.
    expect(validateHiddenPassword('😀😀', '😀😀')).toContain('至少需要 6')
    expect(validateHiddenPassword('😀😀😀', '😀😀😀')).toContain('至少需要 6')
    expect(validateHiddenPassword('😀😀😀😀😀😀', '😀😀😀😀😀😀')).toBeNull()
  })
})

describe('hidden vault first-time setup', () => {
  it('shows the recovery code exactly once and only continues after the saved checkbox is confirmed', async () => {
    mockBackend.hiddenVaultStatus.mockResolvedValue({ configured: false, unlocked: false })
    mockBackend.hiddenVaultSetup.mockResolvedValue({
      recoveryCode,
      status: unlockedStatus,
    })
    const hidden = useHiddenStore()

    await hidden.open()
    expect(hidden.dialog).toBe('setup')
    expect(hidden.unlocked).toBe(false)

    await expect(hidden.submitSetup('123', '123')).resolves.toBe(false)
    expect(hidden.error).toContain('至少需要 6')
    expect(mockBackend.hiddenVaultSetup).not.toHaveBeenCalled()

    await expect(hidden.submitSetup('secret-1', 'secret-1')).resolves.toBe(true)
    expect(mockBackend.hiddenVaultSetup).toHaveBeenCalledWith('secret-1', 'secret-1')
    expect(hidden.dialog).toBe('recovery')
    expect(hidden.recoveryCode).toBe(recoveryCode)
    expect(hidden.recoverySaved).toBe(false)
    expect(hidden.unlocked).toBe(true)

    // The one-time code step cannot be dismissed and cannot be skipped unchecked.
    expect(hidden.cancelDialog()).toBe(false)
    expect(hidden.dialog).toBe('recovery')
    await expect(hidden.finishRecovery()).resolves.toBe(false)
    expect(hidden.dialog).toBe('recovery')
    expect(hidden.recoveryCode).toBe(recoveryCode)

    hidden.recoverySaved = true
    await expect(hidden.finishRecovery()).resolves.toBe(true)
    expect(hidden.dialog).toBeNull()
    expect(hidden.recoveryCode).toBe('')
    expect(hidden.recoverySaved).toBe(false)
    // The code is gone from state; the recovery step cannot be reopened from it.
    await expect(hidden.finishRecovery()).resolves.toBe(false)
    expect(hidden.recoveryCode).toBe('')
  })
})

describe('hidden vault unlock', () => {
  it('surfaces the backend error string and opens the hidden view after a successful unlock', async () => {
    mockBackend.hiddenVaultStatus.mockResolvedValue(lockedStatus)
    const hidden = useHiddenStore()
    await hidden.open()
    expect(hidden.dialog).toBe('unlock')

    mockBackend.hiddenVaultUnlock.mockRejectedValueOnce('隐藏密码不正确')
    await expect(hidden.submitUnlock('wrong-password')).resolves.toBe(false)
    expect(hidden.error).toBe('隐藏密码不正确')
    expect(hidden.unlocked).toBe(false)
    expect(hidden.dialog).toBe('unlock')

    mockBackend.hiddenVaultUnlock.mockResolvedValueOnce(view([hiddenItem]))
    await expect(hidden.submitUnlock('secret-1')).resolves.toBe(true)
    expect(mockBackend.hiddenVaultUnlock).toHaveBeenLastCalledWith('secret-1')
    expect(hidden.unlocked).toBe(true)
    expect(hidden.dialog).toBeNull()
    expect(hidden.unlocked).toBe(true)
    expect(hidden.items.map((item) => item.id)).toEqual(['item-hidden'])
    expect(useUiStore().catalogItems.find((item) => item.id === 'item-hidden')?.hidden).toBe(true)
  })

  it('asks for a password before unlocking when a hide request is pending', async () => {
    mockBackend.hiddenVaultStatus.mockResolvedValue(lockedStatus)
    mockBackend.hiddenVaultUnlock.mockResolvedValue(view([]))
    mockBackend.hiddenVaultAdd.mockResolvedValue(view([hiddenItem]))
    const hidden = useHiddenStore()

    await hidden.requestHide(hiddenItem)
    expect(hidden.dialog).toBe('unlock')
    expect(hidden.pendingHide?.id).toBe('item-hidden')

    await expect(hidden.submitUnlock('secret-1')).resolves.toBe(true)
    expect(mockBackend.hiddenVaultAdd).toHaveBeenCalledWith(hiddenItem)
    expect(hidden.pendingHide).toBeNull()
    expect(hidden.dialog).toBeNull()
    expect(hidden.items.map((item) => item.id)).toEqual(['item-hidden'])
  })
})

describe('hidden vault recovery', () => {
  it('resets the password with the recovery code, unlocks and announces the reset', async () => {
    mockBackend.hiddenVaultStatus.mockResolvedValue(lockedStatus)
    mockBackend.hiddenVaultRecover.mockResolvedValue(view([hiddenItem]))
    const hidden = useHiddenStore()
    await hidden.open()
    hidden.switchToRecover()
    expect(hidden.dialog).toBe('recover')

    await expect(hidden.submitRecover('code', '123', '123')).resolves.toBe(false)
    expect(hidden.error).toContain('至少需要 6')
    expect(mockBackend.hiddenVaultRecover).not.toHaveBeenCalled()

    await expect(
      hidden.submitRecover('  aaaa-bbbb  ', 'new-password', 'new-password'),
    ).resolves.toBe(true)
    expect(mockBackend.hiddenVaultRecover).toHaveBeenCalledWith(
      'aaaa-bbbb',
      'new-password',
      'new-password',
    )
    expect(hidden.unlocked).toBe(true)
    expect(hidden.dialog).toBeNull()
    expect(hidden.unlocked).toBe(true)
    expect(hidden.items.map((item) => item.id)).toEqual(['item-hidden'])
    expect(useUiStore().catalogItems.find((item) => item.id === 'item-hidden')?.hidden).toBe(true)
    expect(useToastStore().messages.some((message) => message.message === '隐藏密码已重置')).toBe(true)
  })
})

describe('hiding and restoring items', () => {
  it('hides a library item through the vault, removes it from the library and persists', async () => {
    mockBackend.hiddenVaultStatus.mockResolvedValue(unlockedStatus)
    mockBackend.hiddenVaultAdd.mockResolvedValue(view([visibleItem]))
    const hidden = useHiddenStore()
    const library = useLibraryStore()
    const ui = useUiStore()
    hidden.unlocked = true
    ui.openDetail(visibleItem.id)
    expect(ui.detailId).toBe(visibleItem.id)

    await hidden.requestHide(visibleItem)

    expect(mockBackend.hiddenVaultAdd).toHaveBeenCalledWith(visibleItem)
    expect(hidden.items.map((item) => item.id)).toEqual(['item-visible'])
    expect(library.items).toEqual([])
    await library.flush()
    expect(mockBackend.saveLibrary).toHaveBeenCalledWith([])
    expect(ui.detailId).toBeNull()
    expect(useToastStore().messages.at(-1)?.message).toBe('已隐藏「资料条目」')
  })

  it('hides the pending item after first-time setup finishes', async () => {
    mockBackend.hiddenVaultStatus.mockResolvedValue({ configured: false, unlocked: false })
    mockBackend.hiddenVaultSetup.mockResolvedValue({ recoveryCode, status: unlockedStatus })
    mockBackend.hiddenVaultAdd.mockResolvedValue(view([visibleItem]))
    const hidden = useHiddenStore()

    await hidden.requestHide(visibleItem)
    expect(hidden.dialog).toBe('setup')
    expect(hidden.pendingHide?.id).toBe('item-visible')

    await hidden.submitSetup('secret-1', 'secret-1')
    hidden.recoverySaved = true
    await hidden.finishRecovery()

    expect(mockBackend.hiddenVaultAdd).toHaveBeenCalledWith(visibleItem)
    expect(hidden.pendingHide).toBeNull()
    expect(hidden.dialog).toBeNull()
    expect(hidden.recoveryCode).toBe('')
    expect(useLibraryStore().items).toEqual([])
    expect(useUiStore().catalogItems.find((item) => item.id === 'item-visible')?.hidden).toBe(true)
  })

  it('restores an unhidden item into the library and persists it', async () => {
    mockBackend.hiddenVaultRemove.mockResolvedValue(view([]))
    const hidden = useHiddenStore()
    const library = useLibraryStore()
    hidden.unlocked = true
    hidden.items = [hiddenItem]

    await expect(hidden.unhide('item-hidden')).resolves.toBe(true)

    expect(mockBackend.hiddenVaultRemove).toHaveBeenCalledWith('item-hidden')
    expect(hidden.items).toEqual([])
    expect(library.items.map((item) => item.id)).toEqual(['item-hidden', 'item-visible'])
    await library.flush()
    expect(mockBackend.saveLibrary).toHaveBeenLastCalledWith(
      expect.arrayContaining([expect.objectContaining({ id: 'item-hidden' })]),
    )
    expect(useToastStore().messages.at(-1)?.message).toBe('已恢复显示「隐藏条目」')
  })

  it('deletes a hidden item without restoring it to the library', async () => {
    mockBackend.hiddenVaultRemove.mockResolvedValue(view([]))
    const hidden = useHiddenStore()
    hidden.unlocked = true
    hidden.items = [hiddenItem]

    await expect(hidden.removeHidden('item-hidden')).resolves.toBe(true)

    expect(hidden.items).toEqual([])
    expect(useLibraryStore().items.map((item) => item.id)).toEqual(['item-visible'])
  })
})

describe('locking the hidden vault', () => {
  it('clears in-memory hidden state even when the backend lock call fails', async () => {
    mockBackend.hiddenVaultLock.mockRejectedValue(new Error('backend unavailable'))
    const hidden = useHiddenStore()
    hidden.configured = true
    hidden.unlocked = true
    hidden.items = [hiddenItem]
    hidden.dialog = 'unlock'
    hidden.pendingHide = visibleItem
    hidden.recoveryCode = recoveryCode
    hidden.recoverySaved = true

    await expect(hidden.lockNow()).resolves.toBeUndefined()

    expect(mockBackend.hiddenVaultLock).toHaveBeenCalledTimes(1)
    expect(hidden.configured).toBe(true)
    expect(hidden.unlocked).toBe(false)
    expect(hidden.items).toEqual([])
    expect(hidden.dialog).toBeNull()
    expect(hidden.pendingHide).toBeNull()
    expect(useUiStore().catalogItems.map((item) => item.id)).toEqual(['item-visible'])
    expect(hidden.recoveryCode).toBe('')
    expect(hidden.recoverySaved).toBe(false)
  })

  it('ignores an in-flight unlock result that resolves after locking', async () => {
    let resolveUnlock: (value: HiddenVaultView) => void = () => {}
    mockBackend.hiddenVaultUnlock.mockReturnValue(
      new Promise<HiddenVaultView>((resolve) => {
        resolveUnlock = resolve
      }),
    )
    mockBackend.hiddenVaultLock.mockResolvedValue(lockedStatus)
    const hidden = useHiddenStore()
    hidden.dialog = 'unlock'

    const pending = hidden.submitUnlock('secret-1')
    await hidden.lockNow()
    resolveUnlock(view([hiddenItem]))
    await expect(pending).resolves.toBe(false)

    expect(hidden.unlocked).toBe(false)
    expect(hidden.items).toEqual([])
    expect(useUiStore().catalogItems.map((item) => item.id)).toEqual(['item-visible'])
  })
})

describe('hidden items as a property of the unified catalog', () => {
  it('merges unlocked hidden items into the catalog and finds them with the 已隐藏 search keyword', () => {
    const hidden = useHiddenStore()
    const ui = useUiStore()
    const library = useLibraryStore()
    hidden.unlocked = true
    hidden.items = [makeItem({ id: 'item-hidden', title: '隐藏条目', tags: ['图片'] })]

    expect(ui.catalogItems.map((item) => item.id)).toEqual(['item-visible', 'item-hidden'])
    expect(ui.catalogItems.find((item) => item.id === 'item-hidden')?.hidden).toBe(true)
    expect(ui.filteredItems.map((item) => item.id)).toEqual(
      expect.arrayContaining(['item-visible', 'item-hidden']),
    )

    ui.setSearch('已隐藏')
    expect(ui.filteredItems.map((item) => item.id)).toEqual(['item-hidden'])
    ui.setSearch('')
    ui.toggleFacet('tags', '图片')
    expect(hidden.unlocked).toBe(true)
    expect(ui.filteredItems.map((item) => item.id)).toEqual(['item-hidden'])
    ui.clearAllFilters()

    ui.openDetail('item-hidden')
    expect(ui.detailId).toBe('item-hidden')
    expect(ui.selectedItem?.hidden).toBe(true)
    expect(library.items.some((item) => item.id === 'item-hidden')).toBe(false)
    expect(ui.filters.quick).toBe('all')
  })

  it('offers the hidden quick filter after unlocking and clears its result when locked again', async () => {
    const hidden = useHiddenStore()
    const ui = useUiStore()
    mockBackend.hiddenVaultLock.mockResolvedValue(lockedStatus)
    hidden.unlocked = true
    hidden.items = [hiddenItem]
    ui.setQuick('hidden')
    expect(ui.filters.quick).toBe('hidden')
    expect(ui.filteredItems.map((item) => item.id)).toEqual(['item-hidden'])
    expect(ui.quickCounts.hidden).toBe(1)
    expect(ui.anyFilter).toBe(true)

    await hidden.lockNow()
    expect(ui.filters.quick).toBe('hidden')
    expect(ui.filteredItems).toEqual([])
    expect(ui.quickCounts.hidden).toBe(0)
  })

  it('removes hidden items from the same catalog when the hidden lock is engaged', async () => {
    const hidden = useHiddenStore()
    const ui = useUiStore()
    mockBackend.hiddenVaultLock.mockResolvedValue(lockedStatus)
    hidden.unlocked = true
    hidden.items = [hiddenItem]
    ui.setSearch('已隐藏')
    expect(ui.filteredItems.map((item) => item.id)).toEqual(['item-hidden'])

    await hidden.lockNow()
    expect(ui.catalogItems.map((item) => item.id)).toEqual(['item-visible'])
    expect(ui.filteredItems).toEqual([])
    expect(ui.detailId).toBeNull()
  })

  it('updates hidden metadata, favorites and deletion through the unified ui actions', async () => {
    const hidden = useHiddenStore()
    const ui = useUiStore()
    const library = useLibraryStore()
    hidden.unlocked = true
    hidden.items = [hiddenItem]
    mockBackend.hiddenVaultAdd.mockImplementation(async (item: MediaItem) => view([item]))

    const updated = await ui.updateCatalogItem('item-hidden', { title: '改名隐藏' })
    expect(updated?.title).toBe('改名隐藏')
    expect(updated?.hidden).toBe(true)
    expect(mockBackend.hiddenVaultAdd).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'item-hidden', title: '改名隐藏' }),
    )
    expect(hidden.items.find((item) => item.id === 'item-hidden')?.title).toBe('改名隐藏')
    expect(library.items.some((item) => item.id === 'item-hidden')).toBe(false)

    await ui.toggleFavorite('item-hidden')
    expect(hidden.items.find((item) => item.id === 'item-hidden')?.favorite).toBe(true)
    expect(library.items.find((item) => item.id === 'item-hidden')).toBeUndefined()

    mockBackend.hiddenVaultRemove.mockResolvedValue(view([]))
    ui.requestDelete(hidden.items[0]!)
    expect(ui.deleteTarget?.hidden).toBe(true)
    await expect(ui.confirmDelete()).resolves.toBe(true)
    expect(hidden.items).toEqual([])
    expect(library.items.map((item) => item.id)).toEqual(['item-visible'])
  })

  it('queues a hidden update during another write instead of dropping it', async () => {
    const hidden = useHiddenStore()
    hidden.unlocked = true
    hidden.items = [hiddenItem]
    let releaseFirst: () => void = () => {}
    mockBackend.hiddenVaultAdd.mockImplementationOnce(
      (item: MediaItem) =>
        new Promise<HiddenVaultView>((resolve) => {
          releaseFirst = () => resolve(view([item]))
        }),
    )
    mockBackend.hiddenVaultAdd.mockImplementation(async (item: MediaItem) => view([item]))

    const first = hidden.updateHiddenItem('item-hidden', { title: '第一处修改' })
    const second = hidden.updateHiddenItem('item-hidden', {
      localPath: '/downloads/video.mp4',
      fileName: 'video.mp4',
    })
    await Promise.resolve()
    expect(mockBackend.hiddenVaultAdd).toHaveBeenCalledTimes(1)

    releaseFirst()
    await Promise.all([first, second])
    expect(mockBackend.hiddenVaultAdd).toHaveBeenCalledTimes(2)
    expect(mockBackend.hiddenVaultAdd.mock.calls[1][0]).toMatchObject({
      title: '第一处修改',
      localPath: '/downloads/video.mp4',
      fileName: 'video.mp4',
      addedAt: hiddenItem.addedAt,
    })
    expect(mockBackend.hiddenVaultAdd.mock.calls[1][0].updatedAt).not.toBe(hiddenItem.updatedAt)
    expect(hidden.items[0]).toMatchObject({ title: '第一处修改', localPath: '/downloads/video.mp4' })
    expect(hidden.busy).toBe(false)
  })

  it('keeps edited tags on a hidden item after refreshing source metadata', async () => {
    const hidden = useHiddenStore()
    const ui = useUiStore()
    const library = useLibraryStore()
    hidden.unlocked = true
    hidden.items = [{ ...hiddenItem, tags: ['图片', '新标签'] }]
    mockBackend.hiddenVaultAdd.mockImplementation(async (item: MediaItem) => view([item]))
    mockBackend.resolveUrl.mockResolvedValue({
      source: 'x',
      sourceUrl: hiddenItem.sourceUrl,
      title: '隐藏条目（已刷新）',
      tags: ['来源标签'],
      warnings: [],
    })

    const result = await ui.refreshItem('item-hidden')

    expect(result?.hidden).toBe(true)
    expect(result?.tags).toEqual(['图片', '新标签', '来源标签'])
    expect(hidden.items.find((item) => item.id === 'item-hidden')?.tags).toEqual([
      '图片',
      '新标签',
      '来源标签',
    ])
    expect(ui.catalogItems.find((item) => item.id === 'item-hidden')?.tags).toEqual([
      '图片',
      '新标签',
      '来源标签',
    ])
    expect(library.items.some((item) => item.id === 'item-hidden')).toBe(false)
  })

  it('keeps a hidden tag edit that finishes while source refresh is queued', async () => {
    const hidden = useHiddenStore()
    const ui = useUiStore()
    hidden.unlocked = true
    hidden.items = [{ ...hiddenItem, tags: ['图片'] }]
    let releaseFirst: () => void = () => {}
    mockBackend.hiddenVaultAdd.mockImplementationOnce(
      (item: MediaItem) =>
        new Promise<HiddenVaultView>((resolve) => {
          releaseFirst = () => resolve(view([item]))
        }),
    )
    mockBackend.hiddenVaultAdd.mockImplementation(async (item: MediaItem) => view([item]))
    mockBackend.resolveUrl.mockResolvedValue({
      source: 'x',
      sourceUrl: hiddenItem.sourceUrl,
      title: '隐藏条目',
      tags: ['来源标签'],
      warnings: [],
    })

    const edit = hidden.updateHiddenItem('item-hidden', { tags: ['图片', '新标签'] })
    const refresh = ui.refreshItem('item-hidden')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(mockBackend.hiddenVaultAdd).toHaveBeenCalledTimes(1)
    releaseFirst()
    await Promise.all([edit, refresh])

    expect(hidden.items.find((item) => item.id === 'item-hidden')?.tags).toEqual([
      '图片',
      '新标签',
      '来源标签',
    ])
  })
})
