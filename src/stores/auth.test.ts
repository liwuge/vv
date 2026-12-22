import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

const mockBackend = vi.hoisted(() => ({
  kind: 'tauri' as const,
  accessConfigured: vi.fn(),
  setupAccess: vi.fn(),
  unlockAccess: vi.fn(),
  changeAccessPassword: vi.fn(),
}))

vi.mock('@/lib/backend', () => ({ getBackend: () => mockBackend }))

import { useAuthStore } from './auth'

beforeEach(() => {
  vi.clearAllMocks()
  setActivePinia(createPinia())
  mockBackend.accessConfigured.mockResolvedValue(true)
  mockBackend.setupAccess.mockResolvedValue(undefined)
  mockBackend.unlockAccess.mockResolvedValue(undefined)
  mockBackend.changeAccessPassword.mockResolvedValue(undefined)
})

describe('access state transitions', () => {
  it('uses locked mode for an existing password and unlocks only after backend verification', async () => {
    mockBackend.unlockAccess.mockRejectedValueOnce(new Error('密码不正确，请再试一次'))
    const auth = useAuthStore()
    await auth.init()
    expect(auth.mode).toBe('locked')
    expect(auth.isUnlocked).toBe(false)

    expect(await auth.unlock('wrong password')).toBe(false)
    expect(auth.mode).toBe('locked')
    expect(auth.error).toContain('密码不正确')
    expect(auth.busy).toBe(false)

    expect(await auth.unlock('correct password')).toBe(true)
    expect(auth.mode).toBe('unlocked')
    expect(auth.error).toBe('')
    auth.lockNow()
    expect(auth.mode).toBe('locked')
  })

  it('starts in setup mode for a fresh install and validates before calling the backend', async () => {
    mockBackend.accessConfigured.mockResolvedValue(false)
    const auth = useAuthStore()
    await auth.init()
    expect(auth.mode).toBe('setup')
    expect(auth.needsSetup).toBe(true)

    expect(await auth.setup('short', 'short')).toBe(false)
    expect(await auth.setup('correct horse', 'different')).toBe(false)
    expect(mockBackend.setupAccess).not.toHaveBeenCalled()
    expect(await auth.setup('correct horse', 'correct horse')).toBe(true)
    expect(mockBackend.setupAccess).toHaveBeenCalledWith('correct horse')
    expect(auth.mode).toBe('unlocked')
  })

  it('shows a retryable error when access configuration cannot be read', async () => {
    mockBackend.accessConfigured
      .mockRejectedValueOnce(new Error('本地存储不可用'))
      .mockResolvedValueOnce(true)
    const auth = useAuthStore()
    await auth.init()
    expect(auth.mode).toBe('error')
    expect(auth.error).toContain('本地存储不可用')

    await auth.init()
    expect(auth.mode).toBe('locked')
    expect(auth.error).toBe('')
  })

  it('ignores concurrent verification attempts while a password call is pending', async () => {
    let finishUnlock!: () => void
    mockBackend.unlockAccess.mockReturnValue(new Promise<void>((resolve) => {
      finishUnlock = resolve
    }))
    const auth = useAuthStore()
    await auth.init()

    const first = auth.unlock('first password')
    expect(auth.busy).toBe(true)
    expect(await auth.unlock('second password')).toBe(false)
    expect(await auth.changePassword('first password', 'new password', 'new password')).toBe(false)
    expect(mockBackend.unlockAccess).toHaveBeenCalledTimes(1)
    expect(mockBackend.changeAccessPassword).not.toHaveBeenCalled()
    finishUnlock()
    expect(await first).toBe(true)
    expect(auth.mode).toBe('unlocked')
  })

  it('keeps the unlocked session on a failed password change and accepts a successful one', async () => {
    mockBackend.changeAccessPassword.mockRejectedValueOnce(new Error('当前密码不正确'))
    const auth = useAuthStore()
    await auth.init()
    expect(await auth.unlock('original password')).toBe(true)

    expect(await auth.changePassword('wrong', 'new password', 'new password')).toBe(false)
    expect(auth.mode).toBe('unlocked')
    expect(auth.error).toContain('当前密码不正确')
    expect(await auth.changePassword('original password', 'new password', 'new password')).toBe(true)
    expect(mockBackend.changeAccessPassword).toHaveBeenLastCalledWith('original password', 'new password')
  })

  it('keeps a pending credential write exclusive if the session locks midway', async () => {
    let finishChange!: () => void
    mockBackend.changeAccessPassword.mockReturnValueOnce(new Promise<void>((resolve) => {
      finishChange = resolve
    }))
    const auth = useAuthStore()
    await auth.init()
    expect(await auth.unlock('original password')).toBe(true)

    const changing = auth.changePassword('original password', 'new password', 'new password')
    expect(auth.busy).toBe(true)
    auth.lockNow()
    expect(auth.mode).toBe('locked')
    expect(auth.busy).toBe(true)
    expect(await auth.unlock('original password')).toBe(false)
    expect(mockBackend.unlockAccess).toHaveBeenCalledTimes(1)

    finishChange()
    expect(await changing).toBe(true)
    expect(auth.mode).toBe('locked')
    expect(auth.busy).toBe(false)
  })
})
