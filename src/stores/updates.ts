import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import { getBackend } from '@/lib/backend'
import { errorMessage } from '@/lib/utils'
import type { UpdateInfo, UpdateProgressEvent } from '@/lib/types'
import { useToastStore } from './toast'

export type UpdatePhase =
  | 'idle'
  | 'checking'
  | 'available'
  | 'up-to-date'
  | 'downloading'
  | 'verifying'
  | 'installing'
  | 'restarting'
  | 'error'

const INSTALLING_PHASES: UpdatePhase[] = ['downloading', 'verifying', 'installing', 'restarting']
const UNSUPPORTED_MESSAGE = '浏览器预览不支持在线更新，请在已安装的桌面端中使用'

export const useUpdatesStore = defineStore('updates', () => {
  const backend = getBackend()
  const toast = useToastStore()

  const appVersion = ref('')
  const info = ref<UpdateInfo | null>(null)
  const phase = ref<UpdatePhase>('idle')
  const downloaded = ref(0)
  const total = ref<number | null>(null)
  const error = ref('')
  const lastCheckedAt = ref<string | null>(null)

  const supported = computed(() => backend.kind === 'tauri')
  const isInstalling = computed(() => INSTALLING_PHASES.includes(phase.value))
  const busy = computed(() => phase.value === 'checking' || isInstalling.value)
  const hasUpdateAvailable = computed(
    () => Boolean(info.value) && (phase.value === 'available' || phase.value === 'error'),
  )
  const progressPercent = computed(() => {
    if (total.value === null || total.value <= 0) return null
    return Math.min(100, Math.max(0, Math.round((downloaded.value / total.value) * 100)))
  })

  let initPromise: Promise<void> | null = null
  let unsubscribeProgress: (() => void) | null = null
  let disposed = false
  let checkSequence = 0
  let installSequence = 0

  function handleProgress(event: UpdateProgressEvent): void {
    if (!isInstalling.value) return
    const nextDownloaded =
      typeof event.downloaded === 'number' && Number.isFinite(event.downloaded) && event.downloaded >= 0
        ? event.downloaded
        : null
    const nextTotal =
      typeof event.total === 'number' && Number.isFinite(event.total) && event.total > 0
        ? event.total
        : null

    if (event.stage === 'downloading') {
      if (phase.value !== 'downloading') return
      if (nextDownloaded !== null) downloaded.value = Math.max(downloaded.value, nextDownloaded)
      if (nextTotal !== null) total.value = nextTotal
      return
    }
    if (event.stage === 'verifying') {
      if (phase.value !== 'downloading' && phase.value !== 'verifying') return
      phase.value = 'verifying'
      if (nextDownloaded !== null) downloaded.value = Math.max(downloaded.value, nextDownloaded)
      if (nextTotal !== null) total.value = nextTotal
      return
    }
    if (event.stage === 'installing') {
      if (!['downloading', 'verifying', 'installing'].includes(phase.value)) return
      phase.value = 'installing'
      if (nextDownloaded !== null) downloaded.value = Math.max(downloaded.value, nextDownloaded)
      return
    }
    if (event.stage === 'restarting') {
      if (!['downloading', 'verifying', 'installing', 'restarting'].includes(phase.value)) return
      phase.value = 'restarting'
    }
  }

  async function init(): Promise<void> {
    if (initPromise) return initPromise
    initPromise = (async () => {
      try {
        const version = await backend.getAppVersion().catch(() => '')
        if (typeof version === 'string' && version.trim()) appVersion.value = version.trim()
        const unsubscribe = await backend
          .subscribeUpdateProgress(handleProgress)
          .catch(() => null)
        if (unsubscribe) {
          if (disposed) unsubscribe()
          else unsubscribeProgress = unsubscribe
        }
      } catch {
        // Version display is optional; update commands remain usable.
      }
    })()
    return initPromise
  }

  /** Check the signed release manifest. Silent checks do not show toasts. */
  async function check(options: { silent?: boolean } = {}): Promise<UpdateInfo | null> {
    const silent = options.silent === true
    if (!supported.value) {
      error.value = UNSUPPORTED_MESSAGE
      phase.value = 'error'
      if (!silent) toast.error(error.value)
      return null
    }
    if (isInstalling.value || phase.value === 'checking') return null

    const token = ++checkSequence
    phase.value = 'checking'
    info.value = null
    error.value = ''
    downloaded.value = 0
    total.value = null
    try {
      const result = await backend.checkForUpdate()
      if (token !== checkSequence || isInstalling.value) return null
      lastCheckedAt.value = new Date().toISOString()
      if (result) {
        if (typeof result.version !== 'string' || !result.version.trim()) {
          throw new Error('更新服务返回了无效的版本信息')
        }
        info.value = result
        phase.value = 'available'
        if (!silent) toast.success(`发现新版本 v${result.version}`)
        return result
      }
      info.value = null
      phase.value = 'up-to-date'
      if (!silent) toast.success('当前已是最新版本')
      return null
    } catch (cause) {
      if (token !== checkSequence || isInstalling.value) return null
      error.value = errorMessage(cause)
      phase.value = 'error'
      info.value = null
      if (!silent) toast.error(`检查更新失败：${error.value}`)
      return null
    }
  }

  /** Download, verify and launch the installer for the version currently offered. */
  async function install(): Promise<boolean> {
    if (!supported.value) {
      error.value = UNSUPPORTED_MESSAGE
      phase.value = 'error'
      toast.error(error.value)
      return false
    }
    if (isInstalling.value) return false
    const candidate = info.value
    if (!candidate) {
      toast.info('请先检查更新')
      return false
    }

    // Invalidate any older check result and reject duplicate installer launches
    // while a previous attempt is downloading or opening the installer.
    const token = ++installSequence
    checkSequence += 1
    phase.value = 'downloading'
    downloaded.value = 0
    total.value = null
    error.value = ''
    toast.info(`开始下载 VV ${candidate.version} 更新安装包…`)
    try {
      await backend.installUpdate(candidate.version)
      if (token !== installSequence) return false
      // Normally the process restarts inside the native command and never
      // returns. This also keeps mocked/manual callers out of a download state.
      phase.value = 'restarting'
      toast.info('安装完成，正在重启 VV…')
      return true
    } catch (cause) {
      if (token !== installSequence) return false
      error.value = errorMessage(cause)
      phase.value = 'error'
      toast.error(`更新失败：${error.value}`)
      return false
    }
  }

  async function dispose(): Promise<void> {
    disposed = true
    const unsubscribe = unsubscribeProgress
    unsubscribeProgress = null
    if (unsubscribe) {
      try {
        await unsubscribe()
      } catch {
        // The listener is already gone with the webview; nothing to recover.
      }
    }
  }

  return {
    appVersion,
    info,
    phase,
    downloaded,
    total,
    error,
    lastCheckedAt,
    supported,
    busy,
    isInstalling,
    hasUpdateAvailable,
    progressPercent,
    init,
    check,
    install,
    dispose,
  }
})
