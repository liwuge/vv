import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { UpdateInfo, UpdateProgressEvent } from '@/lib/types'

const mockBackend = vi.hoisted(() => ({
  kind: 'tauri' as 'tauri' | 'web',
  getAppVersion: vi.fn(),
  checkForUpdate: vi.fn(),
  installUpdate: vi.fn(),
  subscribeUpdateProgress: vi.fn(),
}))

vi.mock('@/lib/backend', () => ({ getBackend: () => mockBackend }))

import { useUpdatesStore } from './updates'
import { useToastStore } from './toast'

const offered: UpdateInfo = {
  currentVersion: '1.2.3',
  version: '1.4.0',
  date: '2026-12-22',
  notes: '播放器改进与安全修复',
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

let progressListener: ((event: UpdateProgressEvent) => void) | null = null
let unsubscribeProgress: ReturnType<typeof vi.fn>

beforeEach(() => {
  vi.clearAllMocks()
  setActivePinia(createPinia())
  mockBackend.kind = 'tauri'
  mockBackend.getAppVersion.mockResolvedValue('1.2.3')
  mockBackend.checkForUpdate.mockResolvedValue(null)
  mockBackend.installUpdate.mockResolvedValue(undefined)
  progressListener = null
  unsubscribeProgress = vi.fn()
  mockBackend.subscribeUpdateProgress.mockImplementation(async (listener: (event: UpdateProgressEvent) => void) => {
    progressListener = listener
    return unsubscribeProgress
  })
})

function emitProgress(event: UpdateProgressEvent) {
  expect(progressListener).not.toBeNull()
  progressListener?.(event)
}

describe('update state transitions', () => {
  it('initializes the version and progress subscription only once, and cleans up on dispose', async () => {
    const updates = useUpdatesStore()
    await Promise.all([updates.init(), updates.init()])

    expect(updates.appVersion).toBe('1.2.3')
    expect(updates.supported).toBe(true)
    expect(mockBackend.getAppVersion).toHaveBeenCalledTimes(1)
    expect(mockBackend.subscribeUpdateProgress).toHaveBeenCalledTimes(1)
    expect(progressListener).not.toBeNull()

    await updates.dispose()
    expect(unsubscribeProgress).toHaveBeenCalledTimes(1)
  })

  it('keeps automatic checks silent and exposes an available update for the UI entry', async () => {
    mockBackend.checkForUpdate.mockResolvedValue(offered)
    const updates = useUpdatesStore()
    await updates.init()

    const found = await updates.check({ silent: true })
    expect(found).toEqual(offered)
    expect(updates.info).toEqual(offered)
    expect(updates.phase).toBe('available')
    expect(updates.hasUpdateAvailable).toBe(true)
    expect(updates.error).toBe('')
    expect(useToastStore().messages).toHaveLength(0)
  })

  it('reports up-to-date, network failures and malformed manifests with retryable errors', async () => {
    mockBackend.checkForUpdate
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error('网络连接超时'))
      .mockResolvedValueOnce({ version: '   ' } as UpdateInfo)
    const updates = useUpdatesStore()
    const toast = useToastStore()
    await updates.init()

    expect(await updates.check()).toBeNull()
    expect(updates.phase).toBe('up-to-date')
    expect(updates.hasUpdateAvailable).toBe(false)
    expect(toast.messages.at(-1)?.message).toBe('当前已是最新版本')

    expect(await updates.check()).toBeNull()
    expect(updates.phase).toBe('error')
    expect(updates.error).toContain('网络连接超时')
    expect(updates.info).toBeNull()
    expect(toast.messages.at(-1)?.message).toContain('检查更新失败')

    expect(await updates.check()).toBeNull()
    expect(updates.phase).toBe('error')
    expect(updates.error).toContain('无效的版本信息')
    expect(updates.hasUpdateAvailable).toBe(false)
  })

  it('ignores duplicate checks while one is pending', async () => {
    const pending = deferred<UpdateInfo | null>()
    mockBackend.checkForUpdate.mockReturnValueOnce(pending.promise)
    const updates = useUpdatesStore()
    await updates.init()

    const first = updates.check()
    expect(updates.phase).toBe('checking')
    expect(await updates.check()).toBeNull()
    expect(mockBackend.checkForUpdate).toHaveBeenCalledTimes(1)

    pending.resolve(null)
    await first
    expect(updates.phase).toBe('up-to-date')
  })

  it('downloads with monotonic progress, rejects duplicate installs and advances only forward', async () => {
    const pendingInstall = deferred<void>()
    mockBackend.checkForUpdate.mockResolvedValue(offered)
    mockBackend.installUpdate.mockReturnValueOnce(pendingInstall.promise)
    const updates = useUpdatesStore()
    await updates.init()
    await updates.check({ silent: true })

    // Progress before an install starts must not leak into idle state.
    emitProgress({ stage: 'restarting' })
    expect(updates.phase).toBe('available')

    const attempt = updates.install()
    expect(updates.phase).toBe('downloading')
    expect(updates.hasUpdateAvailable).toBe(false)
    expect(updates.isInstalling).toBe(true)
    expect(await updates.install()).toBe(false)
    expect(await updates.check({ silent: true })).toBeNull()
    expect(mockBackend.installUpdate).toHaveBeenCalledTimes(1)
    expect(mockBackend.installUpdate).toHaveBeenCalledWith('1.4.0')

    emitProgress({ stage: 'downloading', downloaded: 50, total: 100 })
    expect(updates.downloaded).toBe(50)
    expect(updates.total).toBe(100)
    expect(updates.progressPercent).toBe(50)

    emitProgress({ stage: 'downloading', downloaded: 20, total: 100 })
    expect(updates.downloaded).toBe(50)

    emitProgress({ stage: 'verifying', downloaded: 100, total: 100 })
    expect(updates.phase).toBe('verifying')
    expect(updates.progressPercent).toBe(100)

    emitProgress({ stage: 'downloading', downloaded: 10, total: 100 })
    expect(updates.phase).toBe('verifying')
    expect(updates.downloaded).toBe(100)

    emitProgress({ stage: 'installing' })
    expect(updates.phase).toBe('installing')
    emitProgress({ stage: 'restarting' })
    expect(updates.phase).toBe('restarting')
    emitProgress({ stage: 'downloading', downloaded: 1, total: 100 })
    expect(updates.phase).toBe('restarting')
    expect(updates.downloaded).toBe(100)

    pendingInstall.resolve()
    expect(await attempt).toBe(true)
    expect(updates.phase).toBe('restarting')
  })

  it('retains the offered version after an install failure and ignores late native events', async () => {
    const failedInstall = deferred<void>()
    mockBackend.checkForUpdate.mockResolvedValue(offered)
    mockBackend.installUpdate.mockReturnValueOnce(failedInstall.promise).mockResolvedValueOnce(undefined)
    const updates = useUpdatesStore()
    const toast = useToastStore()
    await updates.init()
    await updates.check({ silent: true })

    const firstAttempt = updates.install()
    emitProgress({ stage: 'downloading', downloaded: 40, total: 100 })
    failedInstall.reject(new Error('安装包签名校验失败'))
    expect(await firstAttempt).toBe(false)
    expect(updates.phase).toBe('error')
    expect(updates.error).toContain('安装包签名校验失败')
    expect(updates.info).toEqual(offered)
    expect(updates.hasUpdateAvailable).toBe(true)
    expect(updates.isInstalling).toBe(false)
    expect(toast.messages.at(-1)?.message).toContain('更新失败')

    emitProgress({ stage: 'installing' })
    emitProgress({ stage: 'restarting' })
    expect(updates.phase).toBe('error')

    expect(await updates.install()).toBe(true)
    expect(mockBackend.installUpdate).toHaveBeenCalledTimes(2)
    expect(updates.phase).toBe('restarting')
    expect(updates.hasUpdateAvailable).toBe(false)
  })

  it('keeps browser preview inert and explains that updates require the desktop app', async () => {
    mockBackend.kind = 'web'
    const updates = useUpdatesStore()
    const toast = useToastStore()
    await updates.init()

    expect(updates.supported).toBe(false)
    expect(await updates.check()).toBeNull()
    expect(updates.phase).toBe('error')
    expect(updates.error).toContain('浏览器预览不支持在线更新')
    expect(mockBackend.checkForUpdate).not.toHaveBeenCalled()
    expect(await updates.install()).toBe(false)
    expect(mockBackend.installUpdate).not.toHaveBeenCalled()
    expect(toast.messages.at(-1)?.message).toContain('浏览器预览不支持在线更新')
  })
})
