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
    expect(hidden.browsing).toBe(false)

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
    expect(hidden.browsing).toBe(true)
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
    expect(hidden.browsing).toBe(true)
    expect(hidden.items.map((item) => item.id)).toEqual(['item-hidden'])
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
    expect(hidden.browsing).toBe(true)
    expect(hidden.items.map((item) => item.id)).toEqual(['item-hidden'])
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
    expect(useToastStore().messages.at(-1)?.message).toBe('已隐藏「资料条目」（在“隐藏”中查看）')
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
    expect(hidden.browsing).toBe(false)
    expect(useLibraryStore().items).toEqual([])
  })

  it('restores an unhidden item into the library and persists it', async () => {
    mockBackend.hiddenVaultRemove.mockResolvedValue(view([]))
    const hidden = useHiddenStore()
    const library = useLibraryStore()
    hidden.unlocked = true
    hidden.items = [hiddenItem]
    hidden.browsing = true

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
    hidden.browsing = true
    hidden.dialog = 'unlock'
    hidden.pendingHide = visibleItem
    hidden.recoveryCode = recoveryCode
    hidden.recoverySaved = true

    await expect(hidden.lockNow()).resolves.toBeUndefined()

    expect(mockBackend.hiddenVaultLock).toHaveBeenCalledTimes(1)
    expect(hidden.configured).toBe(true)
    expect(hidden.unlocked).toBe(false)
    expect(hidden.items).toEqual([])
    expect(hidden.browsing).toBe(false)
    expect(hidden.dialog).toBeNull()
    expect(hidden.pendingHide).toBeNull()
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
    expect(hidden.browsing).toBe(false)
  })
})

describe('hidden vault browsing integration with ui', () => {
  it('resolves a hidden item for the detail dialog and leaves hidden browsing on quick view switch', () => {
    const hidden = useHiddenStore()
    const ui = useUiStore()
    hidden.unlocked = true
    hidden.items = [hiddenItem]
    hidden.browsing = true

    ui.openDetail(hiddenItem.id)
    expect(ui.detailId).toBe('item-hidden')
    expect(ui.selectedItem?.id).toBe('item-hidden')
    expect(useLibraryStore().items.some((item) => item.id === 'item-hidden')).toBe(false)

    ui.setQuick('favorites')
    expect(hidden.browsing).toBe(false)
    expect(ui.filters.quick).toBe('favorites')
  })

  it('leaves hidden browsing when a facet or search filter is changed', () => {
    const hidden = useHiddenStore()
    const ui = useUiStore()

    hidden.browsing = true
    ui.toggleFacet('tags', '图片')
    expect(hidden.browsing).toBe(false)

    hidden.browsing = true
    ui.clearFacet('tags')
    expect(hidden.browsing).toBe(false)

    hidden.browsing = true
    ui.clearAllFilters()
    expect(hidden.browsing).toBe(false)

    hidden.browsing = true
    ui.clearSearch()
    expect(hidden.browsing).toBe(false)
  })
})
