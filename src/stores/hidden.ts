import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import { getBackend } from '@/lib/backend'
import type { HiddenVaultStatus, HiddenVaultView, MediaItem } from '@/lib/types'
import { errorMessage } from '@/lib/utils'
import { useLibraryStore } from './library'
import { useToastStore } from './toast'

export type HiddenVaultDialog = 'setup' | 'unlock' | 'recover' | 'recovery' | null

export const HIDDEN_PASSWORD_MIN_LENGTH = 6
export const HIDDEN_PASSWORD_MAX_LENGTH = 128

export interface HiddenBatchResult {
  ok: boolean
  changed: number
  skipped: number
  failed: number
  pending?: boolean
  error?: string
}

export function validateHiddenPassword(password: string, confirmation: string): string | null {
  const length = [...password].length
  if (length < HIDDEN_PASSWORD_MIN_LENGTH) {
    return `隐藏密码至少需要 ${HIDDEN_PASSWORD_MIN_LENGTH} 个字符`
  }
  if (length > HIDDEN_PASSWORD_MAX_LENGTH) {
    return `隐藏密码不能超过 ${HIDDEN_PASSWORD_MAX_LENGTH} 个字符`
  }
  if (password !== confirmation) return '两次输入的密码不一致'
  return null
}

export const useHiddenStore = defineStore('hidden', () => {
  const configured = ref(false)
  const unlocked = ref(false)
  const items = ref<MediaItem[]>([])
  const dialog = ref<HiddenVaultDialog>(null)
  const pendingHide = ref<MediaItem | null>(null)
  const pendingHideBatch = ref<MediaItem[]>([])
  const recoveryCode = ref('')
  const recoverySaved = ref(false)
  const busy = ref(false)
  const error = ref('')

  // Bumped on lock: async work started before a lock must not restore state.
  let epoch = 0
  const busyWaiters: Array<() => void> = []

  /** Release the shared busy flag and wake operations waiting to run next. */
  function releaseBusy(): void {
    busy.value = false
    busyWaiters.splice(0).forEach((wake) => wake())
  }

  function waitForBusyClear(): Promise<void> {
    if (!busy.value) return Promise.resolve()
    return new Promise((resolve) => busyWaiters.push(resolve))
  }

  const itemCount = computed(() => items.value.length)

  function applyStatus(status: HiddenVaultStatus): void {
    configured.value = Boolean(status.configured)
    unlocked.value = Boolean(status.unlocked)
    if (!unlocked.value) {
      items.value = []
    }
  }

  function applyView(view: HiddenVaultView): void {
    items.value = Array.isArray(view.items) ? [...view.items] : []
    applyStatus(view.status)
  }

  function clearError(): void {
    error.value = ''
  }

  async function closeDetailIfOpen(id: string): Promise<void> {
    const { useUiStore } = await import('./ui')
    const ui = useUiStore()
    if (ui.detailId === id) ui.closeDetail()
  }

  /** Sidebar entry: set up the hidden lock or unlock hidden items into the catalog. */
  async function open(): Promise<void> {
    if (busy.value) return
    pendingHide.value = null
    pendingHideBatch.value = []
    error.value = ''
    const token = epoch
    busy.value = true
    try {
      const status = await getBackend().hiddenVaultStatus()
      if (token !== epoch) return
      applyStatus(status)
      if (!status.configured) {
        dialog.value = 'setup'
        return
      }
      if (!status.unlocked) {
        dialog.value = 'unlock'
        return
      }
      const view = await getBackend().hiddenVaultList()
      if (token !== epoch) return
      applyView(view)
      if (unlocked.value) {
        dialog.value = null
      } else {
        dialog.value = 'unlock'
      }
    } catch (err) {
      if (token !== epoch) return
      useToastStore().error(err, '无法打开隐藏项目')
    } finally {
      if (token === epoch) releaseBusy()
    }
  }

  /** Hide action from a card or detail dialog. May ask for setup/unlock first. */
  async function requestHide(item: MediaItem): Promise<void> {
    if (busy.value) return
    if (items.value.some((entry) => entry.id === item.id)) return
    pendingHide.value = item
    pendingHideBatch.value = []
    error.value = ''
    const token = epoch
    busy.value = true
    try {
      const status = await getBackend().hiddenVaultStatus()
      if (token !== epoch) return
      applyStatus(status)
      if (status.configured && status.unlocked) {
        await addToVault(item)
        return
      }
      dialog.value = status.configured ? 'unlock' : 'setup'
    } catch (err) {
      if (token !== epoch) return
      pendingHide.value = null
      useToastStore().error(err, '无法打开隐藏项目')
    } finally {
      if (token === epoch) releaseBusy()
    }
  }

  async function addToVault(item: MediaItem): Promise<boolean> {
    const token = epoch
    busy.value = true
    error.value = ''
    try {
      const view = await getBackend().hiddenVaultAdd(item)
      if (token !== epoch) return false
      applyView(view)
      useLibraryStore().removeItem(item.id)
      if (pendingHide.value?.id === item.id) pendingHide.value = null
      useToastStore().success(`已隐藏「${item.title}」`)
      await closeDetailIfOpen(item.id)
      return true
    } catch (err) {
      if (token !== epoch) return false
      error.value = errorMessage(err)
      useToastStore().error(err, '隐藏失败')
      return false
    } finally {
      if (token === epoch) releaseBusy()
    }
  }

  /** Split a batch selection into items that can still be hidden and items that are already hidden. */
  function collectHideTargets(input: MediaItem[]): { targets: MediaItem[]; skipped: number } {
    const seen = new Set<string>()
    const targets: MediaItem[] = []
    let skipped = 0
    for (const item of input) {
      if (seen.has(item.id)) continue
      seen.add(item.id)
      if (item.hidden || items.value.some((entry) => entry.id === item.id)) {
        skipped += 1
        continue
      }
      targets.push(item)
    }
    return { targets, skipped }
  }

  /** Hide a list of already-validated targets, keeping partial progress on failure. */
  async function addManyToVault(targets: MediaItem[]): Promise<HiddenBatchResult> {
    const token = epoch
    let changed = 0
    let failed = 0
    let firstError = ''
    const changedIds: string[] = []
    for (const item of targets) {
      try {
        const view = await getBackend().hiddenVaultAdd(item)
        if (token !== epoch) {
          return { ok: false, changed, skipped: 0, failed, error: '隐藏项目已锁定' }
        }
        applyView(view)
        useLibraryStore().removeItem(item.id)
        if (pendingHide.value?.id === item.id) pendingHide.value = null
        changedIds.push(item.id)
        changed += 1
        await closeDetailIfOpen(item.id)
      } catch (err) {
        failed += 1
        if (!firstError) firstError = errorMessage(err)
      }
    }
    if (changedIds.length) {
      const { useUiStore } = await import('./ui')
      useUiStore().dropBatchSelection(changedIds)
    }
    return {
      ok: failed === 0,
      changed,
      skipped: 0,
      failed,
      error: failed ? firstError || `有 ${failed} 个项目未能隐藏` : undefined,
    }
  }

  /**
   * Hide a batch of selected items. When the hidden lock is locked (or not set up yet)
   * the dialog opens first and the pending batch is applied after unlocking.
   */
  async function requestHideMany(input: MediaItem[]): Promise<HiddenBatchResult> {
    const base: HiddenBatchResult = { ok: false, changed: 0, skipped: 0, failed: 0 }
    if (busy.value) return { ...base, error: '隐藏项目正在处理中，请稍候' }
    const { targets, skipped } = collectHideTargets(input)
    if (!targets.length) return { ok: true, changed: 0, skipped, failed: 0 }
    pendingHide.value = null
    pendingHideBatch.value = targets
    error.value = ''
    const token = epoch
    busy.value = true
    try {
      if (!unlocked.value) {
        const status = await getBackend().hiddenVaultStatus()
        if (token !== epoch) return { ...base, skipped }
        applyStatus(status)
        if (!status.configured) {
          dialog.value = 'setup'
          return { ok: true, changed: 0, skipped, failed: 0, pending: true }
        }
        if (!status.unlocked) {
          dialog.value = 'unlock'
          return { ok: true, changed: 0, skipped, failed: 0, pending: true }
        }
      }
      pendingHideBatch.value = []
      const result = await addManyToVault(targets)
      return { ...result, skipped }
    } catch (err) {
      if (token !== epoch) return { ...base, skipped }
      pendingHideBatch.value = []
      error.value = errorMessage(err)
      return { ...base, skipped, error: errorMessage(err) }
    } finally {
      if (token === epoch) releaseBusy()
    }
  }

  /** Restore several hidden items back into the normal catalog. */
  async function unhideMany(ids: string[]): Promise<HiddenBatchResult> {
    const base: HiddenBatchResult = { ok: false, changed: 0, skipped: 0, failed: 0 }
    if (busy.value) return { ...base, error: '隐藏项目正在处理中，请稍候' }
    if (!unlocked.value) return { ...base, error: '隐藏项目已锁定，请先解锁' }
    const unique = [...new Set(ids)]
    const targets = unique.filter((id) => items.value.some((entry) => entry.id === id))
    const skipped = unique.length - targets.length
    if (!targets.length) return { ok: true, changed: 0, skipped, failed: 0 }
    const token = epoch
    busy.value = true
    error.value = ''
    let changed = 0
    let failed = 0
    let firstError = ''
    const changedIds: string[] = []
    for (const id of targets) {
      const target = items.value.find((entry) => entry.id === id)
      try {
        const view = await getBackend().hiddenVaultRemove(id)
        if (token !== epoch) return { ...base, changed, skipped, failed, error: '隐藏项目已锁定' }
        applyView(view)
        if (target) useLibraryStore().restoreItem(target)
        changedIds.push(id)
        changed += 1
      } catch (err) {
        failed += 1
        if (!firstError) firstError = errorMessage(err)
      }
    }
    if (changedIds.length) {
      const { useUiStore } = await import('./ui')
      useUiStore().dropBatchSelection(changedIds)
    }
    return {
      ok: failed === 0,
      changed,
      skipped,
      failed,
      error: failed ? firstError || `有 ${failed} 个项目未能取消隐藏` : undefined,
    }
  }

  /** Replace one hidden item's metadata without restoring it to the library. */
  async function updateHiddenItem(
    id: string,
    patch: Partial<MediaItem> | ((current: MediaItem) => Partial<MediaItem>),
  ): Promise<MediaItem | undefined> {
    const token = epoch
    while (busy.value) await waitForBusyClear()
    if (token !== epoch || !unlocked.value) return undefined
    const target = items.value.find((entry) => entry.id === id)
    if (!target) {
      error.value = '未找到该隐藏项目'
      return undefined
    }
    busy.value = true
    error.value = ''
    try {
      const resolvedPatch = typeof patch === 'function' ? patch(target) : patch
      const next: MediaItem = {
        ...target,
        ...resolvedPatch,
        id: target.id,
        addedAt: target.addedAt,
        updatedAt: new Date().toISOString(),
      }
      delete next.hidden
      const view = await getBackend().hiddenVaultAdd(next)
      if (token !== epoch) return undefined
      applyView(view)
      return items.value.find((entry) => entry.id === id)
    } catch (err) {
      if (token !== epoch) return undefined
      error.value = errorMessage(err)
      useToastStore().error(err, '更新隐藏项目失败')
      return undefined
    } finally {
      if (token === epoch) releaseBusy()
    }
  }
  async function hideItem(item: MediaItem): Promise<boolean> {
    if (!unlocked.value) {
      error.value = '隐藏项目已锁定，请先解锁'
      return false
    }
    return addToVault(item)
  }

  async function submitSetup(password: string, confirmation: string): Promise<boolean> {
    if (busy.value) return false
    error.value = ''
    const problem = validateHiddenPassword(password, confirmation)
    if (problem) {
      error.value = problem
      return false
    }
    const token = epoch
    busy.value = true
    try {
      const result = await getBackend().hiddenVaultSetup(password, confirmation)
      if (token !== epoch) return false
      configured.value = Boolean(result.status.configured)
      unlocked.value = Boolean(result.status.unlocked)
      items.value = []
      recoveryCode.value = result.recoveryCode
      recoverySaved.value = false
      dialog.value = 'recovery'
      return true
    } catch (err) {
      if (token !== epoch) return false
      error.value = errorMessage(err)
      return false
    } finally {
      if (token === epoch) releaseBusy()
    }
  }

  async function finishRecovery(): Promise<boolean> {
    if (dialog.value !== 'recovery' || !recoveryCode.value || !recoverySaved.value) return false
    // The recovery code is only ever shown once: drop it before leaving the step.
    recoveryCode.value = ''
    recoverySaved.value = false
    dialog.value = null
    await continueAfterUnlock()
    return true
  }

  async function continueAfterUnlock(): Promise<void> {
    const pending = pendingHide.value
    const batch = pendingHideBatch.value
    pendingHide.value = null
    pendingHideBatch.value = []
    if (pending) {
      await addToVault(pending)
      return
    }
    if (batch.length) {
      const result = await addManyToVault(batch)
      if (result.changed > 0) useToastStore().success(`已隐藏 ${result.changed} 个项目`)
      if (!result.ok) useToastStore().error(result.error || `有 ${result.failed} 个项目未能隐藏`)
    }
  }

  async function submitUnlock(password: string): Promise<boolean> {
    if (busy.value) return false
    error.value = ''
    if (!password) {
      error.value = '请输入隐藏密码'
      return false
    }
    const token = epoch
    busy.value = true
    try {
      const view = await getBackend().hiddenVaultUnlock(password)
      if (token !== epoch) return false
      applyView(view)
      if (!unlocked.value) {
        dialog.value = 'unlock'
        return false
      }
      dialog.value = null
      await continueAfterUnlock()
      return true
    } catch (err) {
      if (token !== epoch) return false
      error.value = errorMessage(err)
      return false
    } finally {
      if (token === epoch) releaseBusy()
    }
  }

  async function submitRecover(code: string, newPassword: string, confirmation: string): Promise<boolean> {
    if (busy.value) return false
    error.value = ''
    const trimmed = code.trim()
    if (!trimmed) {
      error.value = '请输入恢复码'
      return false
    }
    const problem = validateHiddenPassword(newPassword, confirmation)
    if (problem) {
      error.value = problem
      return false
    }
    const token = epoch
    busy.value = true
    try {
      const view = await getBackend().hiddenVaultRecover(trimmed, newPassword, confirmation)
      if (token !== epoch) return false
      applyView(view)
      if (!unlocked.value) {
        dialog.value = 'recover'
        return false
      }
      dialog.value = null
      useToastStore().success('隐藏密码已重置')
      await continueAfterUnlock()
      return true
    } catch (err) {
      if (token !== epoch) return false
      error.value = errorMessage(err)
      return false
    } finally {
      if (token === epoch) releaseBusy()
    }
  }

  function switchToRecover(): void {
    if (busy.value) return
    error.value = ''
    dialog.value = 'recover'
  }

  function switchToUnlock(): void {
    if (busy.value) return
    error.value = ''
    dialog.value = 'unlock'
  }

  /** Returns false while the one-time recovery code is on screen: it must be confirmed first. */
  function cancelDialog(): boolean {
    if (dialog.value === 'recovery' || busy.value) return false
    dialog.value = null
    pendingHide.value = null
    pendingHideBatch.value = []
    error.value = ''
    return true
  }

  async function refresh(): Promise<boolean> {
    if (!unlocked.value) return false
    const token = epoch
    while (busy.value) await waitForBusyClear()
    if (token !== epoch || !unlocked.value) return false
    busy.value = true
    try {
      const view = await getBackend().hiddenVaultList()
      if (token !== epoch) return false
      applyView(view)
      return true
    } catch (err) {
      if (token !== epoch) return false
      error.value = errorMessage(err)
      return false
    } finally {
      if (token === epoch) releaseBusy()
    }
  }

  async function unhide(id: string): Promise<boolean> {
    if (busy.value) return false
    const target = items.value.find((entry) => entry.id === id)
    if (!target) {
      error.value = '未找到该隐藏项目'
      return false
    }
    const token = epoch
    busy.value = true
    error.value = ''
    try {
      const view = await getBackend().hiddenVaultRemove(id)
      if (token !== epoch) return false
      applyView(view)
      useLibraryStore().restoreItem(target)
      useToastStore().success(`已恢复显示「${target.title}」`)
      return true
    } catch (err) {
      if (token !== epoch) return false
      error.value = errorMessage(err)
      useToastStore().error(err, '取消隐藏失败')
      return false
    } finally {
      if (token === epoch) releaseBusy()
    }
  }

  async function removeHidden(id: string, options?: { silent?: boolean }): Promise<boolean> {
    if (busy.value) return false
    const target = items.value.find((entry) => entry.id === id)
    const token = epoch
    busy.value = true
    error.value = ''
    try {
      const view = await getBackend().hiddenVaultRemove(id)
      if (token !== epoch) return false
      applyView(view)
      if (!options?.silent) useToastStore().success(`已从隐藏项目永久删除「${target?.title ?? '该项目'}」`)
      await closeDetailIfOpen(id)
      return true
    } catch (err) {
      if (token !== epoch) return false
      error.value = errorMessage(err)
      useToastStore().error(err, '删除失败')
      return false
    } finally {
      if (token === epoch) releaseBusy()
    }
  }

  /** Clear all in-memory hidden data and ask the backend to drop its session. */
  async function lockNow(): Promise<void> {
    epoch += 1
    unlocked.value = false
    items.value = []
    dialog.value = null
    pendingHide.value = null
    pendingHideBatch.value = []
    recoveryCode.value = ''
    recoverySaved.value = false
    releaseBusy()
    error.value = ''
    try {
      await getBackend().hiddenVaultLock()
    } catch {
      // Locking is best-effort: the in-memory copy is cleared regardless.
    }
  }

  return {
    configured,
    unlocked,
    items,
    dialog,
    pendingHide,
    pendingHideBatch,
    recoveryCode,
    recoverySaved,
    busy,
    error,
    itemCount,
    open,
    requestHide,
    requestHideMany,
    unhideMany,
    submitSetup,
    finishRecovery,
    submitUnlock,
    submitRecover,
    switchToRecover,
    switchToUnlock,
    cancelDialog,
    hideItem,
    updateHiddenItem,
    refresh,
    unhide,
    removeHidden,
    lockNow,
    clearError,
  }
})
