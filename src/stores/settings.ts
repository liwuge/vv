import { ref } from 'vue'
import { defineStore } from 'pinia'
import type { AppSettings } from '@/lib/types'
import { DEFAULT_SETTINGS, mergeSettings } from '@/lib/settings'
import { getBackend } from '@/lib/backend'

export const useSettingsStore = defineStore('settings', () => {
  const settings = ref<AppSettings>({ ...DEFAULT_SETTINGS, proxyRules: {} })
  const loaded = ref(false)
  const saving = ref(false)
  const saveError = ref('')
  const backend = getBackend()

  let initPromise: Promise<void> | null = null
  let pendingSave: Promise<void> = Promise.resolve()
  let pendingCount = 0

  async function init(): Promise<void> {
    if (loaded.value) return
    if (initPromise) return initPromise
    initPromise = (async () => {
      try {
        const stored = await backend.loadSettings()
        settings.value = mergeSettings(stored || {})
      } catch {
        settings.value = mergeSettings({})
      } finally {
        loaded.value = true
      }
    })()
    return initPromise
  }

  async function update(patch: Partial<AppSettings>): Promise<void> {
    settings.value = mergeSettings({ ...settings.value, ...patch })
    const snapshot = JSON.parse(JSON.stringify(settings.value)) as AppSettings
    pendingCount += 1
    saving.value = true
    saveError.value = ''

    // Keep saves in call order. Without this, a slow earlier save could land
    // after a newer one, and the first completion would clear `saving` while a
    // second save is still in flight.
    const write = pendingSave.then(() => backend.saveSettings(snapshot))
    pendingSave = write
      .then(() => {
        saveError.value = ''
      })
      .catch((error: unknown) => {
        saveError.value = error instanceof Error ? error.message : '设置保存失败'
      })

    try {
      await write
    } catch (error) {
      // Preserve the original rejection for the dialog while still recording
      // the user-visible error; pendingSave itself is recovered by `.catch`.
      throw error
    } finally {
      pendingCount -= 1
      saving.value = pendingCount > 0
    }
  }

  function set(key: keyof AppSettings, value: AppSettings[keyof AppSettings]): Promise<void> {
    return update({ [key]: value } as Partial<AppSettings>)
  }

  return { settings, loaded, saving, saveError, init, update, set }
})
