import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { AppSettings } from '@/lib/types'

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

import { useSettingsStore } from './settings'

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
  mockBackend.loadSettings.mockResolvedValue(null)
})

describe('settings store saves', () => {
  it('normalizes stored settings and clamps the auto-lock interval', async () => {
    mockBackend.loadSettings.mockResolvedValue({
      proxyMode: 'custom',
      proxyUrl: 'http://127.0.0.1:7890',
      proxyRules: { x: 'socks5://127.0.0.1:1080' },
      downloadDir: '/tmp/vv-downloads',
      resolverUrl: '',
      autoResolveOnImport: false,
      autoLockMinutes: 99_999,
    })
    const settings = useSettingsStore()
    await settings.init()
    expect(settings.loaded).toBe(true)
    expect(settings.settings.autoLockMinutes).toBe(1440)
    expect(settings.settings.proxyMode).toBe('custom')
    expect(settings.settings.autoResolveOnImport).toBe(false)
  })

  it('serializes overlapping saves and keeps saving set until all finish', async () => {
    const first = deferred<void>()
    const second = deferred<void>()
    const third = deferred<void>()
    const writes = [first, second, third]
    const snapshots: AppSettings[] = []
    mockBackend.saveSettings.mockImplementation((value: AppSettings) => {
      snapshots.push(value)
      return writes.shift()!.promise
    })
    const settings = useSettingsStore()
    await settings.init()

    const saveOne = settings.update({ downloadDir: '/data/one' })
    const saveTwo = settings.update({ proxyUrl: 'socks5://127.0.0.1:1080' })
    await Promise.resolve()
    expect(settings.saving).toBe(true)
    expect(mockBackend.saveSettings).toHaveBeenCalledTimes(1)
    expect(snapshots[0].downloadDir).toBe('/data/one')
    expect(snapshots[0].proxyUrl).toBe('http://127.0.0.1:7890')

    first.resolve(undefined)
    await expect(saveOne).resolves.toBeUndefined()
    await vi.waitFor(() => expect(mockBackend.saveSettings).toHaveBeenCalledTimes(2))
    expect(snapshots[1]).toMatchObject({
      downloadDir: '/data/one',
      proxyUrl: 'socks5://127.0.0.1:1080',
    })
    // First completion must not clear the flag while the second save is pending.
    expect(settings.saving).toBe(true)

    second.reject(new Error('磁盘空间不足'))
    await expect(saveTwo).rejects.toThrow('磁盘空间不足')
    expect(settings.saving).toBe(false)
    expect(settings.saveError).toBe('磁盘空间不足')

    const saveThree = settings.update({ autoResolveOnImport: false })
    await vi.waitFor(() => expect(mockBackend.saveSettings).toHaveBeenCalledTimes(3))
    expect(settings.saving).toBe(true)
    third.resolve(undefined)
    await expect(saveThree).resolves.toBeUndefined()
    expect(settings.saving).toBe(false)
    expect(settings.saveError).toBe('')
    expect(settings.settings.autoResolveOnImport).toBe(false)
  })

  it('clamps incoming setting values before both UI and disk persistence', async () => {
    mockBackend.saveSettings.mockResolvedValue(undefined)
    const settings = useSettingsStore()
    await settings.init()

    await settings.set('autoLockMinutes', 0)
    expect(settings.settings.autoLockMinutes).toBe(1)
    expect(mockBackend.saveSettings).toHaveBeenLastCalledWith(expect.objectContaining({ autoLockMinutes: 1 }))
  })
})
