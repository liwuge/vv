<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import {
  CircleAlert,
  CircleCheck,
  Cookie,
  Download,
  Eye,
  EyeOff,
  FolderOpen,
  Globe,
  KeyRound,
  LoaderCircle,
  Monitor,
  Moon,
  Palette,
  Package,
  RefreshCw,
  RotateCw,
  Settings,
  ShieldCheck,
  Sparkles,
  Sun,
} from '@lucide/vue'
import type { BrowserCookieSource, InstagramCookieStatus, LanAccessStatus, ProxyMode, SettingsTab, SourceId, ThemeMode, XStatus, XToolId, XToolProgressEvent } from '@/lib/types'
import { SOURCE_IDS } from '@/lib/types'
import { SOURCE_META } from '@/lib/sources'
import {
  DEFAULT_SETTINGS,
  validateDownloadDir,
  validateProxyUrl,
  validateResolverUrl,
} from '@/lib/settings'
import { parseAutoLockMinutesDraft } from '@/lib/auth'
import { DEMO_MODE } from '@/lib/demo'
import { getBackend } from '@/lib/backend'
import { errorMessage, formatBytes } from '@/lib/utils'
import { useTheme } from '@/composables/useTheme'
import { useUiStore } from '@/stores/ui'
import { useSettingsStore } from '@/stores/settings'
import { useAuthStore } from '@/stores/auth'
import { useToastStore } from '@/stores/toast'
import { useUpdatesStore } from '@/stores/updates'
import BaseDialog from '@/components/ui/BaseDialog.vue'
import UiButton from '@/components/ui/UiButton.vue'
import UiInput from '@/components/ui/UiInput.vue'
import UiSwitch from '@/components/ui/UiSwitch.vue'
import SourceIcon from '@/components/ui/SourceIcon.vue'

const ui = useUiStore()
const settings = useSettingsStore()
const auth = useAuthStore()
const toast = useToastStore()
const updates = useUpdatesStore()
const backend = getBackend()
const { theme, setTheme } = useTheme()

const tab = ref<SettingsTab>('appearance')
const tabs: { id: SettingsTab; label: string; icon: typeof Sun }[] = [
  { id: 'appearance', label: '外观', icon: Palette },
  { id: 'downloads', label: '下载与解析', icon: Download },
  { id: 'x', label: '依赖和 Cookie', icon: Package },
  { id: 'network', label: '网络与代理', icon: Globe },
  { id: 'updates', label: '在线更新', icon: RotateCw },
  { id: 'security', label: '访问与安全', icon: ShieldCheck },
]
// 在线示例不设访问密码，隐藏密码与锁定相关的入口。
const visibleTabs = computed(() => (DEMO_MODE ? tabs.filter((entry) => entry.id !== 'security') : tabs))

const themeOptions: { value: ThemeMode; label: string; icon: typeof Sun; swatch: string }[] = [
  { value: 'light', label: '浅色', icon: Sun, swatch: '#faf9f7' },
  { value: 'dark', label: '深色', icon: Moon, swatch: '#141413' },
  { value: 'system', label: '跟随系统', icon: Monitor, swatch: 'linear-gradient(135deg, #faf9f7 50%, #141413 50%)' },
]

const proxyModes: { value: ProxyMode; label: string; title: string }[] = [
  { value: 'system', label: '跟随系统', title: '使用操作系统当前的网络代理设置' },
  { value: 'custom', label: '自定义代理', title: '为下载与外部解析请求设置全局代理' },
  { value: 'off', label: '不使用代理', title: '全局直连，分来源规则仍可单独指定代理' },
]

interface SettingsDraft {
  proxyMode: ProxyMode
  proxyUrl: string
  proxyRules: Record<SourceId, string>
  downloadDir: string
  resolverUrl: string
  autoResolveOnImport: boolean
  autoLockMinutes: string
  autoCheckUpdates: boolean
  xYtdlpPath: string
  xFfmpegPath: string
}

const draft = reactive<SettingsDraft>({
  proxyMode: DEFAULT_SETTINGS.proxyMode,
  proxyUrl: DEFAULT_SETTINGS.proxyUrl,
  proxyRules: Object.fromEntries(SOURCE_IDS.map((id) => [id, ''])) as Record<SourceId, string>,
  downloadDir: '',
  resolverUrl: '',
  autoResolveOnImport: DEFAULT_SETTINGS.autoResolveOnImport,
  autoLockMinutes: String(DEFAULT_SETTINGS.autoLockMinutes),
  autoCheckUpdates: DEFAULT_SETTINGS.autoCheckUpdates,
  xYtdlpPath: DEFAULT_SETTINGS.xYtdlpPath,
  xFfmpegPath: DEFAULT_SETTINGS.xFfmpegPath,
})

const formError = ref('')
const saving = ref(false)
const pickingDirectory = ref(false)
const updateStatusTitle = computed(() => {
  const version = updates.info ? ` v${updates.info.version}` : ''
  switch (updates.phase) {
    case 'downloading':
      return `正在下载更新${version}…`
    case 'verifying':
      return '正在校验安装包签名…'
    case 'installing':
      return '正在打开安装程序…'
    case 'restarting':
      return '安装完成，正在重启 VV…'
    default:
      return ''
  }
})
const updateSizeLabel = computed(() => {
  const downloaded = formatBytes(updates.downloaded)
  return updates.total === null ? downloaded : `${downloaded} / ${formatBytes(updates.total)}`
})
const updateProgressStyle = computed(() => ({
  width: `${updates.phase === 'downloading' ? (updates.progressPercent ?? 0) : 100}%`,
}))

const passwordDraft = reactive({ current: '', next: '', confirm: '' })
const showPasswords = ref(false)
const securityError = ref('')
const changingPassword = ref(false)
const lanSupported = computed(
  () => ui.backendKind === 'tauri' && !DEMO_MODE && Boolean(backend.lanAccessStatus && backend.lanAccessStart && backend.lanAccessStop),
)
const lanStatus = ref<LanAccessStatus | null>(null)
const lanPort = ref(String(DEFAULT_SETTINGS.lanServerPort))
const lanLoading = ref(false)
const lanBusy = ref(false)
const lanError = ref('')

const xStatus = ref<XStatus | null>(null)
const xStatusLoading = ref(false)
const xStatusError = ref('')
const xCookieNotice = ref('')
const cookieDraft = ref('')
const savingXCookies = ref(false)
const clearingXCookies = ref(false)
const importingXCookieBrowser = ref<BrowserCookieSource | null>(null)
const installingXTool = ref<XToolId | null>(null)
const xToolProgress = ref<XToolProgressEvent | null>(null)
const instagramStatus = ref<InstagramCookieStatus | null>(null)
const instagramStatusLoading = ref(false)
const instagramStatusError = ref('')
const instagramCookieDraft = ref('')
const savingInstagramCookies = ref(false)
const clearingInstagramCookies = ref(false)
const importingInstagramCookieBrowser = ref<BrowserCookieSource | null>(null)
const instagramCookieNotice = ref('')
let unsubscribeXToolProgress: (() => void) | null = null
let xToolListenerDisposed = false
// 浏览器预览 / 在线示例没有 Tauri 后端，X Cookie 与 yt-dlp 状态不可用。
const xSupported = computed(() => ui.backendKind === 'tauri' && !DEMO_MODE)
// 本机已检测到的工具路径由应用自动写入设置；锁定输入框，避免误改成一个无效路径。
const xYtdlpPathLocked = computed(() => xStatus.value?.ytdlpAvailable === true)
const xFfmpegPathLocked = computed(() => xStatus.value?.ffmpegAvailable === true)
const browserCookieImportBusy = computed(
  () => importingXCookieBrowser.value !== null || importingInstagramCookieBrowser.value !== null,
)

const xToolStageLabel = computed(() => {
  const tool = installingXTool.value
  if (!tool) return ''
  const name = tool === 'ffmpeg' ? 'ffmpeg' : 'yt-dlp'
  const progress = xToolProgress.value
  if (!progress) return `正在下载 ${name}…`
  if (progress.stage === 'error') return progress.message || `${name} 下载失败`
  switch (progress.stage) {
    case 'starting':
      return `正在准备下载 ${name}…`
    case 'downloading':
      return `正在下载 ${name}…`
    case 'verifying':
      return `正在校验 ${name}…`
    case 'done':
      return `${name} 下载完成`
    default:
      return `正在下载 ${name}…`
  }
})

const xToolSizeLabel = computed(() => {
  const progress = xToolProgress.value
  if (!progress) return ''
  if (progress.downloaded === null && progress.total === null) return ''
  if (progress.total === null) return formatBytes(progress.downloaded ?? 0)
  return `${formatBytes(progress.downloaded ?? 0)} / ${formatBytes(progress.total)}`
})

const xToolProgressPercent = computed(() => {
  const progress = xToolProgress.value
  if (!progress || progress.stage !== 'downloading') return null
  if (progress.downloaded === null || progress.total === null || progress.total <= 0) return null
  return Math.min(100, Math.max(0, Math.round((progress.downloaded / progress.total) * 100)))
})

const xToolProgressStyle = computed(() => {
  const progress = xToolProgress.value
  if (!progress) return { width: '0%' }
  if (progress.stage === 'verifying' || progress.stage === 'done') return { width: '100%' }
  if (xToolProgressPercent.value !== null) return { width: `${xToolProgressPercent.value}%` }
  return { width: '100%' }
})

function fillDraft(): void {
  const current = settings.settings
  draft.proxyMode = current.proxyMode || 'system'
  draft.proxyUrl = current.proxyUrl || ''
  draft.downloadDir = current.downloadDir || ''
  draft.resolverUrl = current.resolverUrl || ''
  draft.autoResolveOnImport = current.autoResolveOnImport !== false
  draft.autoLockMinutes = String(current.autoLockMinutes || DEFAULT_SETTINGS.autoLockMinutes)
  draft.autoCheckUpdates = current.autoCheckUpdates !== false
  lanPort.value = String(current.lanServerPort || DEFAULT_SETTINGS.lanServerPort)
  lanStatus.value = null
  lanError.value = ''
  draft.xYtdlpPath = current.xYtdlpPath || ''
  draft.xFfmpegPath = current.xFfmpegPath || ''
  for (const id of SOURCE_IDS) draft.proxyRules[id] = current.proxyRules?.[id] || ''
  passwordDraft.current = ''
  passwordDraft.next = ''
  passwordDraft.confirm = ''
  showPasswords.value = false
  formError.value = ''
  securityError.value = ''
  saving.value = false
  changingPassword.value = false
  cookieDraft.value = ''
  xStatusError.value = ''
  xCookieNotice.value = ''
  instagramCookieDraft.value = ''
  instagramStatusError.value = ''
  instagramCookieNotice.value = ''
}

watch(
  () => ui.settingsOpen,
  (open) => {
    if (!open) return
    tab.value = ui.settingsTab
    fillDraft()
    void refreshXStatus()
    void refreshInstagramStatus()
    void refreshLanAccess()
  },
  { immediate: true },
)

watch(tab, (value) => {
  if (value === 'x' && ui.settingsOpen) void refreshInstagramStatus()
  if (value === 'security' && ui.settingsOpen) void refreshLanAccess()
})

function restoreDefaults(): void {
  draft.proxyMode = DEFAULT_SETTINGS.proxyMode
  draft.proxyUrl = DEFAULT_SETTINGS.proxyUrl
  draft.downloadDir = DEFAULT_SETTINGS.downloadDir
  draft.resolverUrl = DEFAULT_SETTINGS.resolverUrl
  draft.autoResolveOnImport = DEFAULT_SETTINGS.autoResolveOnImport
  draft.autoLockMinutes = String(DEFAULT_SETTINGS.autoLockMinutes)
  draft.autoCheckUpdates = DEFAULT_SETTINGS.autoCheckUpdates
  // 已自动检测到的工具路径属于本机状态，不随“恢复默认值”清空。
  draft.xYtdlpPath = xStatus.value?.ytdlpAvailable ? xStatus.value.ytdlpPath : DEFAULT_SETTINGS.xYtdlpPath
  draft.xFfmpegPath = xStatus.value?.ffmpegAvailable ? xStatus.value.ffmpegPath : DEFAULT_SETTINGS.xFfmpegPath
  for (const id of SOURCE_IDS) draft.proxyRules[id] = DEFAULT_SETTINGS.proxyRules?.[id] || ''
  setTheme('system')
  formError.value = ''
  toast.info('已填入默认值，点击“保存设置”后生效')
}

function validateDraft(): string | null {
  if (draft.proxyMode === 'custom') {
    const error = validateProxyUrl(draft.proxyUrl)
    if (error) return `全局代理：${error}`
  }
  for (const id of SOURCE_IDS) {
    const value = draft.proxyRules[id].trim()
    if (!value) continue
    const error = validateProxyUrl(value)
    if (error) return `${SOURCE_META[id].label} 的分来源代理：${error}`
  }
  const resolverError = validateResolverUrl(draft.resolverUrl)
  if (resolverError) return resolverError
  const dirError = validateDownloadDir(draft.downloadDir)
  if (dirError) return dirError
  if (parseAutoLockMinutesDraft(draft.autoLockMinutes) === null) return '自动锁定时间需要是 1 到 1440 之间的整数分钟'
  return null
}

async function save(): Promise<void> {
  const error = validateDraft()
  if (error) {
    formError.value = error
    return
  }
  saving.value = true
  formError.value = ''
  const proxyRules: Partial<Record<SourceId, string>> = {}
  for (const id of SOURCE_IDS) {
    const value = draft.proxyRules[id].trim()
    if (value) proxyRules[id] = value
  }
  try {
    await settings.update({
      proxyMode: draft.proxyMode,
      proxyUrl: draft.proxyUrl.trim(),
      proxyRules,
      downloadDir: draft.downloadDir.trim(),
      resolverUrl: draft.resolverUrl.trim(),
      autoResolveOnImport: draft.autoResolveOnImport,
      autoLockMinutes: parseAutoLockMinutesDraft(draft.autoLockMinutes)!,
      autoCheckUpdates: draft.autoCheckUpdates,
      xYtdlpPath: draft.xYtdlpPath.trim(),
      xFfmpegPath: draft.xFfmpegPath.trim(),
    })
    toast.success('设置已保存')
    ui.closeSettings()
  } catch (cause) {
    formError.value = cause instanceof Error ? cause.message : '设置保存失败，请重试'
  } finally {
    saving.value = false
  }
}

async function pickDownloadDirectory(): Promise<void> {
  if (pickingDirectory.value) return
  pickingDirectory.value = true
  formError.value = ''
  try {
    const selected = await backend.pickDirectory(draft.downloadDir.trim() || undefined)
    if (selected) {
      draft.downloadDir = selected
      toast.info('已选择文件夹，点击“保存设置”后生效')
    }
  } catch (cause) {
    formError.value = cause instanceof Error ? cause.message : '无法打开文件夹选择器'
  } finally {
    pickingDirectory.value = false
  }
}

async function changeAccessPassword(): Promise<void> {
  if (changingPassword.value) return
  securityError.value = ''
  changingPassword.value = true
  const ok = await auth.changePassword(passwordDraft.current, passwordDraft.next, passwordDraft.confirm)
  changingPassword.value = false
  if (!ok) {
    securityError.value = auth.error
    return
  }
  passwordDraft.current = ''
  passwordDraft.next = ''
  passwordDraft.confirm = ''
  showPasswords.value = false
  toast.success('访问密码已更新')
}

function applyLanStatus(next: LanAccessStatus): void {
  lanStatus.value = next
  settings.settings.lanServerEnabled = next.running
  if (next.port > 0) {
    lanPort.value = String(next.port)
    settings.settings.lanServerPort = next.port
  }
  lanError.value = next.error || ''
}

async function refreshLanAccess(): Promise<void> {
  if (!lanSupported.value || lanLoading.value) return
  lanLoading.value = true
  lanError.value = ''
  try {
    applyLanStatus(await backend.lanAccessStatus!())
  } catch (cause) {
    lanError.value = xFailureMessage(cause, '读取局域网访问状态失败')
  } finally {
    lanLoading.value = false
  }
}

async function toggleLanAccess(): Promise<void> {
  if (lanBusy.value || lanLoading.value || !lanSupported.value) return
  lanError.value = ''
  const wasRunning = lanStatus.value?.running === true
  let port = 0
  if (!wasRunning) {
    const value = Number(lanPort.value.trim())
    if (!/^\d+$/.test(lanPort.value.trim()) || !Number.isInteger(value) || value < 1024 || value > 65535) {
      lanError.value = '局域网端口需要是 1024 到 65535 之间的整数'
      return
    }
    port = value
  }
  lanBusy.value = true
  try {
    const next = wasRunning
      ? await backend.lanAccessStop!()
      : await backend.lanAccessStart!(port)
    applyLanStatus(next)
    if (!next.error) toast.success(wasRunning ? '已停止局域网访问' : '局域网访问已开启')
  } catch (cause) {
    lanError.value = xFailureMessage(cause, wasRunning ? '停止局域网访问失败' : '开启局域网访问失败')
  } finally {
    lanBusy.value = false
  }
}

async function copyLanUrl(url: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(url)
    toast.success('已复制局域网地址')
  } catch {
    toast.error(new Error('无法写入剪贴板，请手动选择地址复制'), '无法复制')
  }
}

function lockNow(): void {
  fillDraft()
  ui.closeAllOverlays()
  auth.lockNow()
}

function close(): void {
  // BaseDialog still handles Escape/overlay clicks while a credential write
  // is in progress; keep the dialog mounted until that operation settles.
  if (saving.value || changingPassword.value) return
  formError.value = ''
  securityError.value = ''
  ui.closeSettings()
}

function xFailureMessage(cause: unknown, fallback: string): string {
  const detail = errorMessage(cause)
  return detail && detail !== '发生未知错误' ? detail : fallback
}

function browserCookieSourceLabel(source: BrowserCookieSource): string {
  return source === 'chrome' ? 'Chrome' : 'Edge'
}

async function refreshXStatus(): Promise<void> {
  if (!xSupported.value || xStatusLoading.value) return
  xStatusLoading.value = true
  xStatusError.value = ''
  try {
    const next = await backend.getXStatus()
    xStatus.value = next
    // The backend persists auto-detected paths while producing the status.
    // Mirror them into the settings store so a later save does not wipe them
    // with this dialog's previously loaded (empty) draft.
    if (next.ytdlpAvailable && next.ytdlpPath) {
      draft.xYtdlpPath = next.ytdlpPath
      settings.settings.xYtdlpPath = next.ytdlpPath
    }
    if (next.ffmpegAvailable && next.ffmpegPath) {
      draft.xFfmpegPath = next.ffmpegPath
      settings.settings.xFfmpegPath = next.ffmpegPath
    }
  } catch (cause) {
    xStatusError.value = xFailureMessage(cause, '读取 X 状态失败')
  } finally {
    xStatusLoading.value = false
  }
}

async function saveXCookies(): Promise<void> {
  if (savingXCookies.value || clearingXCookies.value || browserCookieImportBusy.value) return
  const input = cookieDraft.value.trim()
  if (!input) {
    xStatusError.value = '请先粘贴 X 的 Cookie（Cookie 请求头或 Cookie-Editor 导出的 JSON）'
    return
  }
  savingXCookies.value = true
  xStatusError.value = ''
  xCookieNotice.value = ''
  try {
    const next = await backend.saveXCookies(input)
    xStatus.value = next
    cookieDraft.value = ''
    const keyHint = next.hasAuthToken && next.hasCt0
      ? '，含 auth_token 与 ct0'
      : '，但缺少 auth_token 或 ct0，可能无法访问受限内容'
    xCookieNotice.value = `X Cookie 已保存到本机（${next.cookieCount} 条${keyHint}）。`
    toast.success('X Cookie 已保存到本机')
  } catch (cause) {
    xStatusError.value = xFailureMessage(cause, '保存 X Cookie 失败')
  } finally {
    savingXCookies.value = false
  }
}

async function clearXCookies(): Promise<void> {
  if (savingXCookies.value || clearingXCookies.value || browserCookieImportBusy.value) return
  clearingXCookies.value = true
  xStatusError.value = ''
  xCookieNotice.value = ''
  try {
    xStatus.value = await backend.clearXCookies()
    xCookieNotice.value = 'X Cookie 已清除。'
    toast.success('X Cookie 已清除')
  } catch (cause) {
    xStatusError.value = xFailureMessage(cause, '清除 X Cookie 失败')
  } finally {
    clearingXCookies.value = false
  }
}

async function refreshInstagramStatus(): Promise<void> {
  if (!xSupported.value || instagramStatusLoading.value) return
  instagramStatusLoading.value = true
  instagramStatusError.value = ''
  try {
    instagramStatus.value = await backend.getInstagramCookieStatus()
  } catch (cause) {
    instagramStatusError.value = xFailureMessage(cause, '读取 Instagram Cookie 状态失败')
  } finally {
    instagramStatusLoading.value = false
  }
}

async function saveInstagramCookies(): Promise<void> {
  if (savingInstagramCookies.value || clearingInstagramCookies.value || browserCookieImportBusy.value) return
  const input = instagramCookieDraft.value.trim()
  if (!input) {
    instagramStatusError.value = '请先粘贴 Instagram 的 Cookie（Cookie-Editor JSON、Cookie 请求头或 Netscape 格式）'
    return
  }
  savingInstagramCookies.value = true
  instagramStatusError.value = ''
  instagramCookieNotice.value = ''
  try {
    const next = await backend.saveInstagramCookies(input)
    instagramStatus.value = next
    instagramCookieDraft.value = ''
    const keyHint = next.hasSessionId
      ? next.hasCsrftoken
        ? '，含 sessionid 与 csrftoken'
        : '，含 sessionid，建议同时添加 csrftoken'
      : '，但缺少 sessionid，可能无法访问受限内容'
    instagramCookieNotice.value = `Instagram Cookie 已保存到本机（${next.cookieCount} 条${keyHint}）。`
    toast.success('Instagram Cookie 已保存到本机')
  } catch (cause) {
    instagramStatusError.value = xFailureMessage(cause, '保存 Instagram Cookie 失败')
  } finally {
    savingInstagramCookies.value = false
  }
}

async function clearInstagramCookies(): Promise<void> {
  if (savingInstagramCookies.value || clearingInstagramCookies.value || browserCookieImportBusy.value) return
  clearingInstagramCookies.value = true
  instagramStatusError.value = ''
  instagramCookieNotice.value = ''
  try {
    instagramStatus.value = await backend.clearInstagramCookies()
    instagramCookieNotice.value = 'Instagram Cookie 已清除。'
    toast.success('Instagram Cookie 已清除')
  } catch (cause) {
    instagramStatusError.value = xFailureMessage(cause, '清除 Instagram Cookie 失败')
  } finally {
    clearingInstagramCookies.value = false
  }
}

async function importXCookiesFromBrowser(source: BrowserCookieSource): Promise<void> {
  if (browserCookieImportBusy.value || savingXCookies.value || clearingXCookies.value) return
  const browserName = browserCookieSourceLabel(source)
  importingXCookieBrowser.value = source
  xStatusError.value = ''
  xCookieNotice.value = ''
  try {
    const next = await backend.importXCookiesFromBrowser(source)
    xStatus.value = next
    cookieDraft.value = ''
    const keyHint = next.hasAuthToken && next.hasCt0
      ? '，含 auth_token 与 ct0'
      : '，但缺少 auth_token 或 ct0，可能无法访问受限内容'
    xCookieNotice.value = `已从 ${browserName} 读取并保存 X Cookie（${next.cookieCount} 条${keyHint}）。`
    toast.success(`已从 ${browserName} 读取 X Cookie`)
  } catch (cause) {
    xStatusError.value = xFailureMessage(cause, `从 ${browserName} 读取 X Cookie 失败`)
  } finally {
    importingXCookieBrowser.value = null
  }
}

async function importInstagramCookiesFromBrowser(source: BrowserCookieSource): Promise<void> {
  if (browserCookieImportBusy.value || savingInstagramCookies.value || clearingInstagramCookies.value) return
  const browserName = browserCookieSourceLabel(source)
  importingInstagramCookieBrowser.value = source
  instagramStatusError.value = ''
  instagramCookieNotice.value = ''
  try {
    const next = await backend.importInstagramCookiesFromBrowser(source)
    instagramStatus.value = next
    instagramCookieDraft.value = ''
    const keyHint = next.hasSessionId
      ? next.hasCsrftoken
        ? '，含 sessionid 与 csrftoken'
        : '，含 sessionid，建议同时添加 csrftoken'
      : '，但缺少 sessionid，可能无法访问受限内容'
    instagramCookieNotice.value = `已从 ${browserName} 读取并保存 Instagram Cookie（${next.cookieCount} 条${keyHint}）。`
    toast.success(`已从 ${browserName} 读取 Instagram Cookie`)
  } catch (cause) {
    instagramStatusError.value = xFailureMessage(cause, `从 ${browserName} 读取 Instagram Cookie 失败`)
  } finally {
    importingInstagramCookieBrowser.value = null
  }
}

async function installXTool(tool: XToolId): Promise<void> {
  if (installingXTool.value) return
  installingXTool.value = tool
  xToolProgress.value = null
  xStatusError.value = ''
  try {
    const next = await backend.downloadXTool(tool)
    xStatus.value = next
    if (tool === 'yt-dlp') draft.xYtdlpPath = next.ytdlpPath
    else draft.xFfmpegPath = next.ffmpegPath
    try {
      await settings.update(tool === 'yt-dlp' ? { xYtdlpPath: next.ytdlpPath } : { xFfmpegPath: next.ffmpegPath })
      toast.success(tool === 'yt-dlp' ? 'yt-dlp 已下载并保存路径' : 'ffmpeg 已下载并保存路径')
    } catch (cause) {
      const detail = xFailureMessage(cause, '保存设置失败')
      xStatusError.value = `工具已下载，但保存设置失败：${detail}`
    }
  } catch (cause) {
    xStatusError.value = xFailureMessage(cause, '下载 X 工具失败')
  } finally {
    installingXTool.value = null
    xToolProgress.value = null
  }
}

onMounted(() => {
  if (!xSupported.value) return
  void backend
    .subscribeXToolProgress((event) => {
      if (event.tool === installingXTool.value) xToolProgress.value = event
    })
    .then((unsubscribe) => {
      if (xToolListenerDisposed) unsubscribe()
      else unsubscribeXToolProgress = unsubscribe
    })
    .catch(() => {
      // 进度事件只用于展示；订阅失败不影响下载调用和最终状态。
    })
})

onBeforeUnmount(() => {
  xToolListenerDisposed = true
  unsubscribeXToolProgress?.()
  unsubscribeXToolProgress = null
})
</script>

<template>
  <BaseDialog
    :open="ui.settingsOpen"
    title="设置"
    size="lg"
    :icon="Settings"
    :padded="false"
    @update:open="(value) => !value && close()"
  >
    <div class="grid min-h-0 flex-1 sm:grid-cols-[164px_minmax(0,1fr)]">
      <nav class="flex gap-1 overflow-x-auto border-b border-border bg-muted/25 p-2 sm:flex-col sm:overflow-visible sm:border-r sm:border-b-0" aria-label="设置分类">
        <button
          v-for="entry in visibleTabs"
          :key="entry.id"
          type="button"
          class="flex h-8 shrink-0 items-center gap-2 rounded-[5px] px-2.5 text-left text-[12.5px] font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
          :class="
            tab === entry.id
              ? 'bg-card text-foreground shadow-[0_1px_3px_rgba(0,0,0,0.08)]'
              : 'text-muted-foreground hover:bg-card/60 hover:text-foreground'
          "
          :aria-current="tab === entry.id ? 'page' : undefined"
          :data-vv-settings-tab="entry.id"
          @click="tab = entry.id"
        >
          <component :is="entry.icon" class="size-3.5 shrink-0" :class="tab === entry.id ? 'text-primary' : ''" />
          {{ entry.label }}
        </button>
      </nav>

      <div class="min-h-0 overflow-y-auto px-5 py-5">
        <form v-if="tab !== 'security'" id="vv-settings-form" class="space-y-5" novalidate @submit.prevent="save">
          <div
            v-if="formError"
            class="flex items-start gap-2 rounded-[5px] border border-destructive/25 bg-destructive/6 px-3 py-2.5 text-[12px] leading-[18px] text-destructive"
            role="alert"
          >
            <CircleAlert class="mt-0.5 size-3.5 shrink-0" />
            <span>{{ formError }}</span>
          </div>

          <section v-if="tab === 'appearance'">
            <h3 class="text-[14px] font-semibold text-foreground">界面主题</h3>
            <div class="mt-4 grid grid-cols-3 gap-2.5">
              <button
                v-for="option in themeOptions"
                :key="option.value"
                type="button"
                class="overflow-hidden rounded-[7px] border text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                :class="theme === option.value ? 'border-primary ring-1 ring-primary/20' : 'border-border hover:border-foreground/25'"
                :aria-pressed="theme === option.value"
                @click="setTheme(option.value)"
              >
                <span class="flex h-16 items-end p-2.5" :style="{ background: option.swatch }">
                  <span class="h-5 w-3/5 rounded-[3px]" :style="{ background: option.value === 'dark' ? '#272623' : option.value === 'light' ? '#e9e5dc' : '#918e86' }" />
                </span>
                <span class="flex h-9 items-center gap-2 border-t border-border bg-card px-2.5 text-[12px] font-medium" :class="theme === option.value ? 'text-primary' : 'text-muted-foreground'">
                  <component :is="option.icon" class="size-3.5" />
                  {{ option.label }}
                </span>
              </button>
            </div>
          </section>

          <section v-else-if="tab === 'downloads'" class="space-y-5">
            <div>
              <label
                for="vv-settings-dir"
                class="mb-1.5 flex items-center gap-1.5 text-[12.5px] font-medium text-foreground"
                title="留空保存到系统“下载”目录下的 VV 文件夹；支持绝对路径或 ~/ 开头的路径。浏览器预览仅模拟进度，不向本机写入文件。"
              >
                <Download class="size-3.5 text-muted-foreground" />
                下载目录
              </label>
              <div class="flex gap-2">
                <UiInput id="vv-settings-dir" v-model="draft.downloadDir" class="min-w-0 flex-1 font-mono text-[12px]" spellcheck="false" placeholder="系统下载目录，或输入绝对路径" />
                <UiButton variant="outline" class="h-9 shrink-0" :disabled="pickingDirectory" :title="ui.backendKind === 'tauri' ? '选择文件夹' : '浏览器预览无法访问本地文件夹'" data-vv-pick-dir @click="pickDownloadDirectory()">
                  <LoaderCircle v-if="pickingDirectory" class="size-3.5 animate-spin" />
                  <FolderOpen v-else class="size-3.5" />
                  <span class="hidden sm:inline">选择</span>
                </UiButton>
              </div>
            </div>

            <div class="border-t border-border pt-4">
              <label
                for="vv-settings-resolver"
                class="mb-1.5 block text-[12.5px] font-medium text-foreground"
                title="用于提取来源页的标题、封面与媒体直链；留空使用内置本地解析"
              >外部解析服务地址（可选）</label>
              <UiInput id="vv-settings-resolver" v-model="draft.resolverUrl" class="font-mono text-[12px]" spellcheck="false" placeholder="https://resolver.example.com/v1/resolve" />
            </div>

            <div class="flex items-center justify-between gap-4 rounded-[6px] border border-border bg-muted/25 px-3 py-3">
              <div>
                <label
                  for="vv-settings-auto-resolve"
                  class="block text-[12.5px] font-medium text-foreground"
                  title="开启后尝试从来源页或解析服务获取元数据；关闭则只保存链接与占位信息"
                  @click.prevent="draft.autoResolveOnImport = !draft.autoResolveOnImport"
                >导入链接时自动解析</label>
              </div>
              <UiSwitch id="vv-settings-auto-resolve" v-model="draft.autoResolveOnImport" label="导入链接时自动解析" />
            </div>
          </section>

          <section v-else-if="tab === 'x'" class="space-y-5" data-vv-settings-x>
            <div>
              <h3 class="text-[14px] font-semibold text-foreground">依赖和 Cookie</h3>
            </div>

            <div class="rounded-[7px] border border-border bg-muted/20 p-4" data-vv-x-status>
              <div class="flex items-start justify-between gap-3">
                <div class="min-w-0 flex-1">
                  <p class="text-[12.5px] font-medium text-foreground">X 能力状态</p>
                  <p v-if="!xSupported" class="mt-1 text-[11.5px] leading-[18px] text-muted-foreground">浏览器预览不支持 X / Instagram Cookie 与 yt-dlp；请在桌面端中使用。</p>
                  <p v-else-if="xStatusLoading && !xStatus" class="mt-1 text-[11.5px] text-muted-foreground">正在检测 yt-dlp、ffmpeg 与 Cookie…</p>
                  <ul v-else-if="xStatus" class="mt-2 space-y-1.5 text-[11.5px] leading-[18px] text-muted-foreground">
                    <li class="flex items-start gap-1.5">
                      <CircleCheck v-if="xStatus.cookieSaved" class="mt-0.5 size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                      <CircleAlert v-else class="mt-0.5 size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                      <span v-if="xStatus.cookieSaved">
                        Cookie 已保存（{{ xStatus.cookieCount }} 条{{ xStatus.hasAuthToken && xStatus.hasCt0 ? '，含 auth_token 与 ct0' : '，但缺少 auth_token 或 ct0，可能无法访问受限内容' }}）
                      </span>
                      <span v-else>尚未保存 Cookie（公开帖子仍可解析）</span>
                    </li>
                    <li class="flex items-start gap-1.5">
                      <CircleCheck v-if="xStatus.ytdlpAvailable" class="mt-0.5 size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                      <CircleAlert v-else class="mt-0.5 size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                      <span v-if="xStatus.ytdlpAvailable" class="min-w-0 break-all">
                        yt-dlp 可用{{ xStatus.ytdlpVersion ? ` · ${xStatus.ytdlpVersion}` : '' }} · <span class="font-mono">{{ xStatus.ytdlpPath }}</span>
                      </span>
                      <span v-else>未找到 yt-dlp，请安装或填写下方可执行文件路径</span>
                    </li>
                    <li class="flex items-start gap-1.5">
                      <CircleCheck v-if="xStatus.ffmpegAvailable" class="mt-0.5 size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                      <CircleAlert v-else class="mt-0.5 size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                      <span v-if="xStatus.ffmpegAvailable" class="min-w-0 break-all">
                        ffmpeg 可用，可合并最佳画质与音频{{ xStatus.ffmpegVersion ? ` · ${xStatus.ffmpegVersion}` : '' }} · <span class="font-mono">{{ xStatus.ffmpegPath }}</span>
                      </span>
                      <span v-else>未找到 ffmpeg，将退回到单文件格式下载</span>
                    </li>
                  </ul>
                  <p v-else class="mt-1 text-[11.5px] text-muted-foreground">{{ xStatusError || '尚未检测' }}</p>
                  <p v-if="xStatusError && xStatus" class="mt-1.5 break-words text-[11.5px] text-destructive" role="alert">{{ xStatusError }}</p>
                </div>
                <UiButton v-if="xSupported" variant="outline" size="sm" class="shrink-0" :disabled="xStatusLoading" data-vv-x-refresh @click="refreshXStatus()">
                  <LoaderCircle v-if="xStatusLoading" class="size-3.5 animate-spin" />
                  <RefreshCw v-else class="size-3.5" />
                  重新检测
                </UiButton>
              </div>
            </div>

            <template v-if="xSupported">
              <div class="border-t border-border pt-4" data-vv-x-tool-download>
                <h3 class="text-[13px] font-semibold text-foreground">下载 yt-dlp 和 ffmpeg</h3>
                <div class="mt-3 grid gap-2">
                  <div class="flex items-center justify-between gap-3 rounded-[6px] border border-border bg-muted/20 px-3 py-2.5">
                    <div class="min-w-0">
                      <p
                        class="text-[12.5px] font-medium text-foreground"
                        title="用于解析与下载 X / Instagram 视频与其它 yt-dlp 站点内容"
                      >yt-dlp</p>
                    </div>
                    <UiButton
                      variant="outline"
                      class="h-8 shrink-0"
                      :disabled="installingXTool !== null"
                      data-vv-x-download-ytdlp
                      @click="installXTool('yt-dlp')"
                    >
                      <LoaderCircle v-if="installingXTool === 'yt-dlp'" class="size-3.5 animate-spin" />
                      <Download v-else class="size-3.5" />
                      {{ installingXTool === 'yt-dlp' ? '下载中…' : xStatus?.ytdlpAvailable ? '重新下载' : '下载 yt-dlp' }}
                    </UiButton>
                  </div>
                  <div class="flex items-center justify-between gap-3 rounded-[6px] border border-border bg-muted/20 px-3 py-2.5">
                    <div class="min-w-0">
                      <p
                        class="text-[12.5px] font-medium text-foreground"
                        title="用于合并最佳画质与音频"
                      >ffmpeg</p>
                    </div>
                    <UiButton
                      variant="outline"
                      class="h-8 shrink-0"
                      :disabled="installingXTool !== null"
                      data-vv-x-download-ffmpeg
                      @click="installXTool('ffmpeg')"
                    >
                      <LoaderCircle v-if="installingXTool === 'ffmpeg'" class="size-3.5 animate-spin" />
                      <Download v-else class="size-3.5" />
                      {{ installingXTool === 'ffmpeg' ? '下载中…' : xStatus?.ffmpegAvailable ? '重新下载' : '下载 ffmpeg' }}
                    </UiButton>
                  </div>
                </div>
                <div
                  v-if="installingXTool"
                  class="mt-3 rounded-[6px] border border-border bg-background px-3 py-2.5"
                  data-vv-x-tool-progress
                  role="status"
                  aria-live="polite"
                >
                  <div class="flex items-center justify-between gap-3">
                    <p class="flex min-w-0 items-center gap-2 text-[12px] font-medium text-foreground">
                      <LoaderCircle class="size-3.5 shrink-0 animate-spin text-primary" />
                      <span>{{ xToolStageLabel }}</span>
                    </p>
                    <span v-if="xToolProgressPercent !== null" class="font-mono text-[11.5px] text-muted-foreground tabular-nums">
                      {{ xToolProgressPercent }}%
                    </span>
                  </div>
                  <div
                    class="mt-2.5 h-1.5 overflow-hidden rounded-full bg-border"
                    role="progressbar"
                    aria-label="yt-dlp / ffmpeg 下载进度"
                    aria-valuemin="0"
                    aria-valuemax="100"
                    :aria-valuenow="xToolProgressPercent ?? (xToolProgress?.stage === 'verifying' || xToolProgress?.stage === 'done' ? 100 : undefined)"
                  >
                    <div
                      class="h-full rounded-full bg-primary transition-[width] duration-200"
                      :class="xToolProgressPercent === null ? 'animate-pulse' : ''"
                      :style="xToolProgressStyle"
                    />
                  </div>
                  <p v-if="xToolSizeLabel" class="mt-2 text-[11.5px] text-muted-foreground tabular-nums">{{ xToolSizeLabel }}</p>
                  <p v-if="xToolProgress?.stage === 'error' && xToolProgress.message" class="mt-2 break-words text-[11.5px] leading-[18px] text-destructive">
                    {{ xToolProgress.message }}
                  </p>
                </div>
              </div>

              <div class="border-t border-border pt-4">
                <label
                  for="vv-settings-x-ytdlp"
                  class="mb-1.5 flex items-center gap-1.5 text-[12.5px] font-medium text-foreground"
                  :title="xYtdlpPathLocked ? '已自动检测到 yt-dlp，路径已写入设置并锁定' : '留空会继续在 PATH 和常见位置查找'"
                >
                  <Download class="size-3.5 text-muted-foreground" />
                  yt-dlp 可执行文件路径
                </label>
                <UiInput
                  id="vv-settings-x-ytdlp"
                  v-model="draft.xYtdlpPath"
                  class="font-mono text-[12px]"
                  spellcheck="false"
                  placeholder="自动检测，或填写可执行文件路径"
                  :disabled="xYtdlpPathLocked"
                />
              </div>

              <div class="border-t border-border pt-4">
                <label
                  for="vv-settings-x-ffmpeg"
                  class="mb-1.5 flex items-center gap-1.5 text-[12.5px] font-medium text-foreground"
                  :title="xFfmpegPathLocked ? '已自动检测到 ffmpeg，路径已写入设置并锁定' : '留空会继续在 PATH 和常见位置查找'"
                >
                  <Download class="size-3.5 text-muted-foreground" />
                  ffmpeg 可执行文件路径
                </label>
                <UiInput
                  id="vv-settings-x-ffmpeg"
                  v-model="draft.xFfmpegPath"
                  class="font-mono text-[12px]"
                  spellcheck="false"
                  placeholder="自动检测，或填写可执行文件路径"
                  :disabled="xFfmpegPathLocked"
                />
              </div>

              <div class="border-t border-border pt-4">
                <label
                  for="vv-settings-x-cookies"
                  class="mb-1.5 flex items-center gap-1.5 text-[12.5px] font-medium text-foreground"
                  title="用于访问需要登录的帖子。Cookie 只保存在本机，不写入资料库或上传。"
                >
                  <Cookie class="size-3.5 text-muted-foreground" />
                  X Cookie（可选）
                </label>
                <p class="mb-2 text-[11.5px] leading-[18px] text-muted-foreground" data-vv-x-cookie-status>
                  <template v-if="xStatusLoading && !xStatus">正在读取 X Cookie 状态…</template>
                  <template v-else-if="xStatus?.cookieSaved">
                    X Cookie 已保存（{{ xStatus.cookieCount }} 条{{ xStatus.hasAuthToken && xStatus.hasCt0 ? '，含 auth_token 与 ct0' : '，但缺少 auth_token 或 ct0，可能无法访问受限内容' }}）
                  </template>
                  <template v-else>尚未保存 X Cookie（公开帖子仍可解析）</template>
                </p>
                <div class="mb-2 flex flex-wrap items-center gap-2" data-vv-x-browser-import>
                  <UiButton
                    variant="outline"
                    class="h-8"
                    :disabled="browserCookieImportBusy || savingXCookies || clearingXCookies"
                    data-vv-x-import-chrome
                    @click="importXCookiesFromBrowser('chrome')"
                  >
                    <LoaderCircle v-if="importingXCookieBrowser === 'chrome'" class="size-3.5 animate-spin" />
                    {{ importingXCookieBrowser === 'chrome' ? '正在读取 Chrome…' : '从 Chrome 读取' }}
                  </UiButton>
                  <UiButton
                    variant="outline"
                    class="h-8"
                    :disabled="browserCookieImportBusy || savingXCookies || clearingXCookies"
                    data-vv-x-import-edge
                    @click="importXCookiesFromBrowser('edge')"
                  >
                    <LoaderCircle v-if="importingXCookieBrowser === 'edge'" class="size-3.5 animate-spin" />
                    {{ importingXCookieBrowser === 'edge' ? '正在读取 Edge…' : '从 Edge 读取' }}
                  </UiButton>
                </div>
                <UiInput
                  id="vv-settings-x-cookies"
                  v-model="cookieDraft"
                  class="font-mono text-[11.5px]"
                  spellcheck="false"
                  autocomplete="off"
                  placeholder="粘贴 Cookie 请求头（auth_token=…; ct0=…）或 Cookie-Editor 导出的 JSON"
                  title="支持 Cookie 请求头或 Cookie-Editor 导出的 JSON；访问受限内容至少需要 auth_token 与 ct0"
                  :disabled="savingXCookies || clearingXCookies || browserCookieImportBusy"
                />
                <div class="mt-2 flex flex-wrap items-center gap-2">
                  <UiButton class="h-8" :disabled="savingXCookies || clearingXCookies || browserCookieImportBusy || !cookieDraft.trim()" data-vv-x-save-cookies @click="saveXCookies()">
                    <LoaderCircle v-if="savingXCookies" class="size-3.5 animate-spin" />
                    {{ savingXCookies ? '正在保存…' : '保存 Cookie' }}
                  </UiButton>
                  <UiButton variant="outline" class="h-8" :disabled="savingXCookies || clearingXCookies || browserCookieImportBusy || !xStatus?.cookieSaved" data-vv-x-clear-cookies @click="clearXCookies()">
                    <LoaderCircle v-if="clearingXCookies" class="size-3.5 animate-spin" />
                    清除 Cookie
                  </UiButton>
                </div>
                <p
                  v-if="xCookieNotice"
                  class="mt-2 flex items-start gap-1.5 text-[11.5px] font-medium text-emerald-700 dark:text-emerald-400"
                  role="status"
                  aria-live="polite"
                  data-vv-x-cookie-notice
                >
                  <CircleCheck class="mt-0.5 size-3.5 shrink-0" />
                  <span>{{ xCookieNotice }}</span>
                </p>
              </div>

              <div class="border-t border-border pt-4" data-vv-instagram-cookies>
                <label
                  for="vv-settings-instagram-cookies"
                  class="mb-1.5 flex items-center gap-1.5 text-[12.5px] font-medium text-foreground"
                  title="用于访问需要登录的帖子。Cookie 只保存在本机，不写入资料库或上传。"
                >
                  <Cookie class="size-3.5 text-muted-foreground" />
                  Instagram Cookie（可选）
                </label>
                <p class="mb-2 text-[11.5px] leading-[18px] text-muted-foreground" data-vv-instagram-cookie-status>
                  <template v-if="instagramStatusLoading && !instagramStatus">正在读取 Instagram Cookie 状态…</template>
                  <template v-else-if="instagramStatus?.cookieSaved">
                    Instagram Cookie 已保存（{{ instagramStatus.cookieCount }} 条{{ instagramStatus.hasSessionId ? (instagramStatus.hasCsrftoken ? '，含 sessionid 与 csrftoken' : '，含 sessionid') : '，但缺少 sessionid' }}）
                  </template>
                  <template v-else>尚未保存 Instagram Cookie（公开内容仍可解析）</template>
                </p>
                <div class="mb-2 flex flex-wrap items-center gap-2" data-vv-instagram-browser-import>
                  <UiButton
                    variant="outline"
                    class="h-8"
                    :disabled="browserCookieImportBusy || savingInstagramCookies || clearingInstagramCookies"
                    data-vv-instagram-import-chrome
                    @click="importInstagramCookiesFromBrowser('chrome')"
                  >
                    <LoaderCircle v-if="importingInstagramCookieBrowser === 'chrome'" class="size-3.5 animate-spin" />
                    {{ importingInstagramCookieBrowser === 'chrome' ? '正在读取 Chrome…' : '从 Chrome 读取' }}
                  </UiButton>
                  <UiButton
                    variant="outline"
                    class="h-8"
                    :disabled="browserCookieImportBusy || savingInstagramCookies || clearingInstagramCookies"
                    data-vv-instagram-import-edge
                    @click="importInstagramCookiesFromBrowser('edge')"
                  >
                    <LoaderCircle v-if="importingInstagramCookieBrowser === 'edge'" class="size-3.5 animate-spin" />
                    {{ importingInstagramCookieBrowser === 'edge' ? '正在读取 Edge…' : '从 Edge 读取' }}
                  </UiButton>
                </div>
                <UiInput
                  id="vv-settings-instagram-cookies"
                  v-model="instagramCookieDraft"
                  class="font-mono text-[11.5px]"
                  spellcheck="false"
                  autocomplete="off"
                  placeholder="粘贴 Cookie-Editor 导出的 JSON、Cookie 请求头（sessionid=…; csrftoken=…）或 Netscape cookies.txt"
                  title="支持 Cookie-Editor JSON、Cookie 请求头或 Netscape cookies.txt；需要 sessionid，建议同时提供 csrftoken"
                  :disabled="savingInstagramCookies || clearingInstagramCookies || browserCookieImportBusy"
                />
                <div class="mt-2 flex flex-wrap items-center gap-2">
                  <UiButton class="h-8" :disabled="savingInstagramCookies || clearingInstagramCookies || browserCookieImportBusy || !instagramCookieDraft.trim()" data-vv-instagram-save-cookies @click="saveInstagramCookies()">
                    <LoaderCircle v-if="savingInstagramCookies" class="size-3.5 animate-spin" />
                    {{ savingInstagramCookies ? '正在保存…' : '保存 Cookie' }}
                  </UiButton>
                  <UiButton variant="outline" class="h-8" :disabled="savingInstagramCookies || clearingInstagramCookies || browserCookieImportBusy || !instagramStatus?.cookieSaved" data-vv-instagram-clear-cookies @click="clearInstagramCookies()">
                    <LoaderCircle v-if="clearingInstagramCookies" class="size-3.5 animate-spin" />
                    清除 Cookie
                  </UiButton>
                </div>
                <p
                  v-if="instagramCookieNotice"
                  class="mt-2 flex items-start gap-1.5 text-[11.5px] font-medium text-emerald-700 dark:text-emerald-400"
                  role="status"
                  aria-live="polite"
                  data-vv-instagram-cookie-notice
                >
                  <CircleCheck class="mt-0.5 size-3.5 shrink-0" />
                  <span>{{ instagramCookieNotice }}</span>
                </p>
                <p v-if="instagramStatusError" class="mt-1.5 break-words text-[11.5px] text-destructive" role="alert" data-vv-instagram-cookie-error>{{ instagramStatusError }}</p>
              </div>
            </template>
          </section>
          <section v-else-if="tab === 'network'" class="space-y-4">
            <div>
              <h3 class="text-[14px] font-semibold text-foreground">网络代理</h3>
            </div>
            <div class="grid grid-cols-3 gap-2">
              <button
                v-for="mode in proxyModes"
                :key="mode.value"
                type="button"
                class="rounded-[6px] border px-2 py-2.5 text-[12.5px] font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                :class="draft.proxyMode === mode.value ? 'border-primary bg-primary/8 text-primary' : 'border-border bg-background text-muted-foreground hover:border-foreground/20 hover:bg-accent/50 hover:text-foreground'"
                :aria-pressed="draft.proxyMode === mode.value"
                :title="mode.title"
                @click="draft.proxyMode = mode.value"
              >
                {{ mode.label }}
              </button>
            </div>

            <div v-if="draft.proxyMode === 'custom'">
              <label
                for="vv-settings-proxy"
                class="mb-1.5 block text-[12px] font-medium text-foreground"
                title="支持 http、https、socks5、socks5h、socks4、socks4a；认证信息写在代理 URL 中，仅保存在本机"
              >全局代理地址</label>
              <UiInput id="vv-settings-proxy" v-model="draft.proxyUrl" class="font-mono text-[12px]" spellcheck="false" placeholder="http://127.0.0.1:7890 或 socks5://127.0.0.1:1080" />
            </div>

            <div class="rounded-[6px] border border-border">
              <div class="border-b border-border/70 px-3 py-2.5">
                <p
                  class="text-[12.5px] font-medium text-foreground"
                  title="为特定来源单独指定代理地址；留空则跟随全局模式。桌面端的解析与下载会按规则应用。"
                >分来源代理规则</p>
              </div>
              <div class="grid grid-cols-1 gap-x-4 gap-y-2.5 px-3 py-3 sm:grid-cols-2">
                <div v-for="id in SOURCE_IDS" :key="id" class="grid grid-cols-[78px_minmax(0,1fr)] items-center gap-2">
                  <label :for="`vv-settings-proxy-${id}`" class="inline-flex items-center gap-1.5 text-[11.5px] text-foreground">
                    <SourceIcon :source="id" class="size-3 shrink-0 text-muted-foreground" />
                    {{ SOURCE_META[id].label }}
                  </label>
                  <UiInput
                    :id="`vv-settings-proxy-${id}`"
                    v-model="draft.proxyRules[id]"
                    class="h-8 font-mono text-[11px]"
                    spellcheck="false"
                    :placeholder="draft.proxyMode === 'custom' ? '留空则用全局代理' : '留空则直连/跟随全局'"
                    :aria-label="`${SOURCE_META[id].label} 的代理地址`"
                  />
                </div>
              </div>
            </div>
          </section>

          <section v-else-if="tab === 'updates'" class="space-y-4">
            <div class="rounded-[7px] border border-border bg-muted/20 p-4">
              <div class="flex items-start gap-3">
                <span
                  class="flex size-9 shrink-0 items-center justify-center rounded-[6px] bg-primary/10 text-primary"
                  title="从 GitHub Releases 检查更新。安装包验证签名后交给系统安装器，安装完成自动重启并清理安装包。"
                >
                  <Sparkles class="size-[18px]" />
                </span>
                <div class="min-w-0">
                  <h3 class="text-[13.5px] font-semibold text-foreground">
                    VV
                    <span class="ml-1 font-mono text-[12px] font-medium text-muted-foreground" data-vv-app-version>
                      {{ updates.appVersion ? `v${updates.appVersion}` : '版本读取中…' }}
                    </span>
                  </h3>
                </div>
              </div>
              <div class="mt-4 flex flex-wrap items-center gap-2">
                <UiButton
                  variant="outline"
                  class="h-8"
                  data-vv-update-check
                  :disabled="!updates.supported || updates.busy"
                  :title="!updates.supported ? '仅安装后的桌面端支持在线更新' : '从 GitHub Releases 检查新版本'"
                  @click="updates.check()"
                >
                  <LoaderCircle v-if="updates.phase === 'checking'" class="size-3.5 animate-spin" />
                  <RotateCw v-else class="size-3.5" />
                  {{ updates.phase === 'checking' ? '正在检查…' : '检查更新' }}
                </UiButton>
                <span v-if="updates.supported && updates.phase === 'up-to-date'" class="inline-flex items-center gap-1.5 text-[12px] font-medium text-emerald-600 dark:text-emerald-400">
                  <ShieldCheck class="size-3.5" />
                  当前已是最新版本
                </span>
              </div>
            </div>

            <div
              v-if="updates.phase === 'available' && updates.info"
              class="rounded-[7px] border border-primary/30 bg-primary/5 p-4"
              data-vv-update-card
            >
              <div class="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p class="text-[11.5px] font-medium text-primary">发现新版本</p>
                  <p class="mt-1 font-mono text-[20px] font-bold leading-none tracking-[-0.02em] text-foreground" data-vv-update-version>
                    v{{ updates.info.version }}
                  </p>
                  <p v-if="updates.info.currentVersion" class="mt-2 text-[11.5px] text-muted-foreground">
                    当前版本 v{{ updates.info.currentVersion }}
                    <template v-if="updates.info.date"> · 发布于 {{ updates.info.date }}</template>
                  </p>
                </div>
                <UiButton
                  class="h-8"
                  data-vv-update-install
                  title="下载并验证安装包，随后打开系统安装器；安装完成后自动重启并清理安装包"
                  @click="updates.install()"
                >
                  <Download class="size-3.5" />
                  下载并安装
                </UiButton>
              </div>
              <p v-if="updates.info.notes" class="mt-3 whitespace-pre-line rounded-[5px] bg-background/60 px-3 py-2 text-[12px] leading-[19px] text-foreground/85">
                {{ updates.info.notes }}
              </p>
            </div>

            <div
              v-else-if="updates.isInstalling"
              class="rounded-[7px] border border-border bg-muted/20 p-4"
              data-vv-update-progress
              role="status"
              aria-live="polite"
              :title="updates.phase === 'restarting' ? '应用会自动重新打开' : '安装完成后自动清理下载的安装包；失败时也会清理未使用的缓存'"
            >
              <div class="flex items-center justify-between gap-3">
                <p class="flex min-w-0 items-center gap-2 text-[12.5px] font-medium text-foreground">
                  <LoaderCircle class="size-3.5 shrink-0 animate-spin text-primary" />
                  <span>{{ updateStatusTitle }}</span>
                </p>
                <span v-if="updates.phase === 'downloading' && updates.progressPercent !== null" class="font-mono text-[11.5px] text-muted-foreground tabular-nums" data-vv-update-percent>
                  {{ updates.progressPercent }}%
                </span>
              </div>
              <div class="mt-3 h-1.5 overflow-hidden rounded-full bg-border" role="progressbar" aria-label="更新下载进度" aria-valuemin="0" aria-valuemax="100" :aria-valuenow="updates.phase === 'downloading' ? updates.progressPercent ?? undefined : 100">
                <div class="h-full rounded-full bg-primary transition-[width] duration-200" :style="updateProgressStyle" />
              </div>
              <p v-if="updates.phase === 'downloading' || updates.phase === 'verifying'" class="mt-2 text-[11.5px] text-muted-foreground tabular-nums">
                {{ updateSizeLabel }}
                <template v-if="updates.phase === 'downloading' && updates.total === null"> · 正在获取文件大小</template>
              </p>
            </div>

            <div
              v-else-if="updates.phase === 'error'"
              class="flex items-start gap-2.5 rounded-[7px] border border-destructive/25 bg-destructive/6 p-3.5"
              role="alert"
              data-vv-update-error
            >
              <CircleAlert class="mt-0.5 size-4 shrink-0 text-destructive" />
              <div class="min-w-0">
                <p class="text-[12.5px] font-medium text-foreground">{{ updates.info ? '更新未能完成' : '检查更新失败' }}</p>
                <p class="mt-1 break-words text-[12px] leading-[19px] text-destructive">{{ updates.error }}</p>
                <UiButton v-if="updates.info" variant="outline" class="mt-3 h-8" data-vv-update-retry @click="updates.install()">
                  <RotateCw class="size-3.5" />
                  重试安装
                </UiButton>
              </div>
            </div>

            <div class="flex items-center justify-between gap-4 border-t border-border pt-4">
              <div>
                <label
                  for="vv-settings-auto-update-check"
                  class="block text-[12.5px] font-medium text-foreground"
                  title="默认开启，仅查询版本信息并提示；不会在后台自动下载或安装"
                >启动时自动检查更新</label>
              </div>
              <UiSwitch id="vv-settings-auto-update-check" v-model="draft.autoCheckUpdates" label="启动时自动检查更新" />
            </div>
          </section>
        </form>

        <div v-else class="space-y-5">
          <section class="rounded-[7px] border border-emerald-500/25 bg-emerald-500/5 p-4">
            <div class="flex items-start gap-3">
              <span class="flex size-9 shrink-0 items-center justify-center rounded-[6px] bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
                <ShieldCheck class="size-[18px]" />
              </span>
              <div>
                <h3 class="text-[13.5px] font-semibold text-foreground">访问保护已启用</h3>
              </div>
            </div>
          </section>

          <section v-if="lanSupported" class="border-t border-border pt-4" data-vv-lan-access>
            <div class="flex items-center gap-2">
              <Globe class="size-4 text-muted-foreground" />
              <h3 class="text-[13.5px] font-semibold text-foreground">局域网访问</h3>
              <span
                v-if="lanStatus?.running"
                class="ml-auto inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2 py-0.5 text-[11px] text-emerald-600 dark:text-emerald-400"
              >
                <CircleCheck class="size-3" /> 已开启
              </span>
            </div>
            <p class="mt-1.5 text-[12px] leading-relaxed text-muted-foreground">手机或同一局域网中的电脑，用浏览器打开下方地址，并使用电脑的访问密码登录。局域网浏览器仅可查看和播放。此地址使用 HTTP 明文传输，请只在可信局域网中开启。</p>
            <div v-if="lanStatus?.running && lanStatus.urls.length" class="mt-3 space-y-2">
              <div v-for="url in lanStatus.urls" :key="url" class="flex items-center gap-2 rounded-[6px] border border-border bg-muted/30 py-1.5 pr-1.5 pl-2.5">
                <code class="min-w-0 grow break-all text-[12.5px] text-foreground" data-vv-lan-url>{{ url }}</code>
                <UiButton variant="outline" size="sm" :aria-label="`复制地址 ${url}`" @click="copyLanUrl(url)">复制</UiButton>
              </div>
            </div>
            <div class="mt-3 flex flex-wrap items-end gap-2">
              <div>
                <label for="vv-settings-lan-port" class="mb-1 block text-[12px] font-medium text-foreground">端口</label>
                <UiInput
                  id="vv-settings-lan-port"
                  v-model="lanPort"
                  type="number"
                  min="1024"
                  max="65535"
                  step="1"
                  inputmode="numeric"
                  class="h-9 w-32 tabular-nums"
                  :disabled="lanStatus?.running || lanBusy || lanLoading"
                  title="可设置 1024–65535，默认 17890。端口更改在停止后重新开启时生效。"
                />
              </div>
              <UiButton class="h-9" data-vv-lan-toggle :disabled="lanBusy || lanLoading" @click="toggleLanAccess()">
                <LoaderCircle v-if="lanBusy || lanLoading" class="size-3.5 animate-spin" />
                {{ lanBusy || lanLoading ? '处理中…' : lanStatus?.running ? '停止局域网访问' : '开启局域网访问' }}
              </UiButton>
            </div>
            <p v-if="lanLoading && !lanStatus" class="mt-2 text-[12px] text-muted-foreground">正在读取状态…</p>
            <p v-if="lanError" class="mt-2 rounded-[5px] border border-destructive/20 bg-destructive/6 px-3 py-2 text-[12px] text-destructive" role="alert">{{ lanError }}</p>
            <p v-if="lanStatus?.running" class="mt-2 text-[12px] text-muted-foreground">隐藏窗口后访问仍会继续；退出 VV 后停止。</p>
          </section>

          <section>
            <label for="vv-settings-autolock" class="mb-1.5 block text-[12.5px] font-medium text-foreground">自动锁定时间（分钟）</label>
            <div class="flex items-center gap-3">
              <UiInput
                id="vv-settings-autolock"
                v-model="draft.autoLockMinutes"
                type="number"
                min="1"
                max="1440"
                step="1"
                inputmode="numeric"
                class="h-9 w-32 tabular-nums"
                aria-label="自动锁定分钟数"
                title="可设置 1–1440 分钟，默认 30 分钟。修改后请保存设置；锁屏期间不渲染资料库内容或显示下载进度。"
              />
            </div>
          </section>

          <section class="border-t border-border pt-4">
            <div class="flex items-center gap-2">
              <KeyRound class="size-4 text-muted-foreground" />
              <h3 class="text-[13.5px] font-semibold text-foreground">修改访问密码</h3>
            </div>
            <h3 class="sr-only">修改访问密码，需要验证当前密码；新密码长度 6–128 个字符</h3>
            <form class="mt-3 space-y-3" novalidate @submit.prevent="changeAccessPassword">
              <div>
                <label for="vv-settings-current-password" class="mb-1 block text-[12px] font-medium text-foreground">当前密码</label>
                <UiInput id="vv-settings-current-password" v-model="passwordDraft.current" :type="showPasswords ? 'text' : 'password'" autocomplete="current-password" class="h-9" :invalid="Boolean(securityError)" :disabled="changingPassword" />
              </div>
              <div class="grid gap-3 sm:grid-cols-2">
                <div>
                  <label for="vv-settings-new-password" class="mb-1 block text-[12px] font-medium text-foreground">新密码</label>
                  <UiInput id="vv-settings-new-password" v-model="passwordDraft.next" :type="showPasswords ? 'text' : 'password'" autocomplete="new-password" class="h-9" :invalid="Boolean(securityError)" :disabled="changingPassword" />
                </div>
                <div>
                  <label for="vv-settings-confirm-password" class="mb-1 block text-[12px] font-medium text-foreground">确认新密码</label>
                  <UiInput id="vv-settings-confirm-password" v-model="passwordDraft.confirm" :type="showPasswords ? 'text' : 'password'" autocomplete="new-password" class="h-9" :invalid="Boolean(securityError)" :disabled="changingPassword" />
                </div>
              </div>
              <p v-if="securityError" class="rounded-[5px] border border-destructive/20 bg-destructive/6 px-3 py-2 text-[12px] text-destructive" role="alert">{{ securityError }}</p>
              <div class="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  class="inline-flex h-8 items-center gap-1.5 rounded-[5px] px-1.5 text-[12px] text-muted-foreground hover:text-foreground"
                  :aria-pressed="showPasswords"
                  @click="showPasswords = !showPasswords"
                >
                  <EyeOff v-if="showPasswords" class="size-3.5" />
                  <Eye v-else class="size-3.5" />
                  {{ showPasswords ? '隐藏密码' : '显示密码' }}
                </button>
                <UiButton type="submit" class="h-8" :disabled="changingPassword">
                  <LoaderCircle v-if="changingPassword" class="size-3.5 animate-spin" />
                  {{ changingPassword ? '正在更新…' : '更新访问密码' }}
                </UiButton>
              </div>
            </form>
          </section>

          <section class="border-t border-border pt-4">
            <div class="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 class="text-[12.5px] font-medium text-foreground">离开电脑时立即上锁</h3>
              </div>
              <UiButton
                variant="outline"
                class="h-8"
                :disabled="changingPassword"
                title="关闭当前窗口、播放器与界面状态，下次访问需重新输入密码"
                @click="lockNow()"
              >
                <ShieldCheck class="size-3.5" />
                立即锁定
              </UiButton>
            </div>
          </section>
        </div>
      </div>
    </div>

    <template #footer>
      <UiButton v-if="tab !== 'security'" variant="ghost" class="mr-auto text-muted-foreground" :disabled="saving" @click="restoreDefaults()">
        <RotateCw class="size-3.5" />
        恢复默认值
      </UiButton>
      <UiButton variant="outline" :disabled="saving || changingPassword" @click="close()">{{ tab === 'security' ? '关闭' : '取消' }}</UiButton>
      <UiButton v-if="tab !== 'security'" :disabled="saving" @click="save()">
        <LoaderCircle v-if="saving" class="size-3.5 animate-spin" />
        {{ saving ? '保存中…' : '保存设置' }}
      </UiButton>
    </template>
  </BaseDialog>
</template>
