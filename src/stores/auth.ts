import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import { getBackend } from '@/lib/backend'
import { validateNewPassword } from '@/lib/auth'
import { DEMO_MODE } from '@/lib/demo'

export type AccessMode = 'loading' | 'setup' | 'locked' | 'unlocked' | 'error'

export const useAuthStore = defineStore('auth', () => {
  const backend = getBackend()
  const mode = ref<AccessMode>('loading')
  const busy = ref(false)
  const error = ref('')
  const isUnlocked = computed(() => mode.value === 'unlocked')
  const needsSetup = computed(() => mode.value === 'setup')

  let initPromise: Promise<void> | null = null
  let pendingLogout: Promise<void> | null = null

  async function init(): Promise<void> {
    if (mode.value !== 'loading' && mode.value !== 'error') return
    if (DEMO_MODE) {
      // 在线示例不需要访问密码：直接进入资料库，并跳过所有锁定流程。
      mode.value = 'unlocked'
      return
    }
    if (initPromise) return initPromise
    initPromise = (async () => {
      mode.value = 'loading'
      error.value = ''
      try {
        if (backend.accessSessionActive && (await backend.accessSessionActive())) {
          // 局域网页面用桌面端签发的 HttpOnly 会话进入，无需再次输入电脑的访问密码。
          mode.value = 'unlocked'
          return
        }
        const configured = await backend.accessConfigured()
        mode.value = configured ? 'locked' : 'setup'
      } catch (cause) {
        error.value = cause instanceof Error ? cause.message : '无法读取访问密码状态'
        mode.value = 'error'
      } finally {
        initPromise = null
      }
    })()
    return initPromise
  }

  async function setup(password: string, confirmation: string): Promise<boolean> {
    if (busy.value) return false
    const validation = validateNewPassword(password, confirmation)
    if (validation) {
      error.value = validation
      return false
    }
    busy.value = true
    error.value = ''
    try {
      await backend.setupAccess(password)
      mode.value = 'unlocked'
      return true
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : '访问密码设置失败'
      return false
    } finally {
      busy.value = false
    }
  }

  async function unlock(password: string): Promise<boolean> {
    if (busy.value) return false
    if (!password) {
      error.value = '请输入访问密码'
      return false
    }
    busy.value = true
    error.value = ''
    try {
      if (pendingLogout) {
        await pendingLogout
        pendingLogout = null
      }
      await backend.unlockAccess(password)
      mode.value = 'unlocked'
      return true
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : '解锁失败，请重试'
      return false
    } finally {
      busy.value = false
    }
  }

  async function changePassword(currentPassword: string, newPassword: string, confirmation: string): Promise<boolean> {
    if (busy.value) return false
    if (!currentPassword) {
      error.value = '请输入当前密码'
      return false
    }
    const validation = validateNewPassword(newPassword, confirmation)
    if (validation) {
      error.value = validation
      return false
    }
    busy.value = true
    error.value = ''
    try {
      await backend.changeAccessPassword(currentPassword, newPassword)
      return true
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : '访问密码修改失败'
      return false
    } finally {
      busy.value = false
    }
  }

  function clearError(): void {
    error.value = ''
  }

  function lockNow(): void {
    if (DEMO_MODE) return
    if (mode.value === 'unlocked') {
      mode.value = 'locked'
      error.value = ''
      if (backend.kind === 'remote' && backend.logoutAccess) {
        pendingLogout = backend.logoutAccess().catch(() => {})
      }
      // Do not clear busy here: an in-flight password change/unlock owns that
      // flag and will release it in its own finally block. Resetting it would
      // let a second credential operation overlap with the first.
    }
  }

  return { mode, busy, error, isUnlocked, needsSetup, init, setup, unlock, changePassword, clearError, lockNow }
})
