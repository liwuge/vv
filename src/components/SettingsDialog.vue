<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import {
  CircleAlert,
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
  RotateCw,
  Settings,
  ShieldCheck,
  Sun,
} from '@lucide/vue'
import type { ProxyMode, SourceId, ThemeMode } from '@/lib/types'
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
import { useTheme } from '@/composables/useTheme'
import { useUiStore } from '@/stores/ui'
import { useSettingsStore } from '@/stores/settings'
import { useAuthStore } from '@/stores/auth'
import { useToastStore } from '@/stores/toast'
import BaseDialog from '@/components/ui/BaseDialog.vue'
import UiButton from '@/components/ui/UiButton.vue'
import UiInput from '@/components/ui/UiInput.vue'
import UiSwitch from '@/components/ui/UiSwitch.vue'
import SourceIcon from '@/components/ui/SourceIcon.vue'

type SettingsTab = 'appearance' | 'downloads' | 'network' | 'security'

const ui = useUiStore()
const settings = useSettingsStore()
const auth = useAuthStore()
const toast = useToastStore()
const backend = getBackend()
const { theme, setTheme } = useTheme()

const tab = ref<SettingsTab>('appearance')
const tabs: { id: SettingsTab; label: string; icon: typeof Sun }[] = [
  { id: 'appearance', label: '外观', icon: Palette },
  { id: 'downloads', label: '下载与解析', icon: Download },
  { id: 'network', label: '网络与代理', icon: Globe },
  { id: 'security', label: '访问与安全', icon: ShieldCheck },
]
// 在线示例不设访问密码，隐藏密码与锁定相关的入口。
const visibleTabs = computed(() => (DEMO_MODE ? tabs.filter((entry) => entry.id !== 'security') : tabs))

const themeOptions: { value: ThemeMode; label: string; icon: typeof Sun; swatch: string }[] = [
  { value: 'light', label: '浅色', icon: Sun, swatch: '#faf9f7' },
  { value: 'dark', label: '深色', icon: Moon, swatch: '#141413' },
  { value: 'system', label: '跟随系统', icon: Monitor, swatch: 'linear-gradient(135deg, #faf9f7 50%, #141413 50%)' },
]

const proxyModes: { value: ProxyMode; label: string; hint: string }[] = [
  { value: 'system', label: '跟随系统', hint: '使用操作系统当前的网络代理设置，不额外覆盖。' },
  { value: 'custom', label: '自定义代理', hint: '全局代理用于下载与外部解析请求；可同时设置分来源规则。' },
  { value: 'off', label: '不使用代理', hint: '全局直连；分来源规则仍可单独为某个来源指定代理。' },
]

interface SettingsDraft {
  proxyMode: ProxyMode
  proxyUrl: string
  proxyRules: Record<SourceId, string>
  downloadDir: string
  resolverUrl: string
  autoResolveOnImport: boolean
  autoLockMinutes: string
}

const draft = reactive<SettingsDraft>({
  proxyMode: DEFAULT_SETTINGS.proxyMode,
  proxyUrl: DEFAULT_SETTINGS.proxyUrl,
  proxyRules: Object.fromEntries(SOURCE_IDS.map((id) => [id, ''])) as Record<SourceId, string>,
  downloadDir: '',
  resolverUrl: '',
  autoResolveOnImport: DEFAULT_SETTINGS.autoResolveOnImport,
  autoLockMinutes: String(DEFAULT_SETTINGS.autoLockMinutes),
})

const formError = ref('')
const saving = ref(false)
const pickingDirectory = ref(false)
const currentModeHint = computed(() => proxyModes.find((mode) => mode.value === draft.proxyMode)?.hint || '')

const passwordDraft = reactive({ current: '', next: '', confirm: '' })
const showPasswords = ref(false)
const securityError = ref('')
const changingPassword = ref(false)

function fillDraft(): void {
  const current = settings.settings
  draft.proxyMode = current.proxyMode || 'system'
  draft.proxyUrl = current.proxyUrl || ''
  draft.downloadDir = current.downloadDir || ''
  draft.resolverUrl = current.resolverUrl || ''
  draft.autoResolveOnImport = current.autoResolveOnImport !== false
  draft.autoLockMinutes = String(current.autoLockMinutes || DEFAULT_SETTINGS.autoLockMinutes)
  for (const id of SOURCE_IDS) draft.proxyRules[id] = current.proxyRules?.[id] || ''
  passwordDraft.current = ''
  passwordDraft.next = ''
  passwordDraft.confirm = ''
  showPasswords.value = false
  formError.value = ''
  securityError.value = ''
  saving.value = false
  changingPassword.value = false
}

watch(
  () => ui.settingsOpen,
  (open) => {
    if (!open) return
    tab.value = 'appearance'
    fillDraft()
  },
  { immediate: true },
)

function restoreDefaults(): void {
  draft.proxyMode = DEFAULT_SETTINGS.proxyMode
  draft.proxyUrl = DEFAULT_SETTINGS.proxyUrl
  draft.downloadDir = DEFAULT_SETTINGS.downloadDir
  draft.resolverUrl = DEFAULT_SETTINGS.resolverUrl
  draft.autoResolveOnImport = DEFAULT_SETTINGS.autoResolveOnImport
  draft.autoLockMinutes = String(DEFAULT_SETTINGS.autoLockMinutes)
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
</script>

<template>
  <BaseDialog
    :open="ui.settingsOpen"
    title="设置"
    description="调整外观、下载、网络代理与访问保护。设置保存在这台设备。"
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
            <p class="mt-1 text-[12px] leading-5 text-muted-foreground">主题立即生效，独立于其他设置保存。</p>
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
            <p class="mt-3 text-[11.5px] leading-5 text-muted-foreground">
              当前为{{ theme === 'system' ? '跟随系统' : theme === 'dark' ? '深色主题' : '浅色主题' }}。界面以墨黑与暖白的中性色板为主，用边框、间距与字重建立层级。
            </p>
          </section>

          <section v-else-if="tab === 'downloads'" class="space-y-5">
            <div>
              <label for="vv-settings-dir" class="mb-1.5 flex items-center gap-1.5 text-[12.5px] font-medium text-foreground">
                <Download class="size-3.5 text-muted-foreground" />
                下载目录
              </label>
              <div class="flex gap-2">
                <UiInput id="vv-settings-dir" v-model="draft.downloadDir" class="min-w-0 flex-1 font-mono text-[12px]" spellcheck="false" placeholder="留空使用系统下载目录 / VV，或填写绝对路径" />
                <UiButton variant="outline" class="h-9 shrink-0" :disabled="pickingDirectory" :title="ui.backendKind === 'tauri' ? '选择文件夹' : '浏览器预览无法访问本地文件夹'" data-vv-pick-dir @click="pickDownloadDirectory()">
                  <LoaderCircle v-if="pickingDirectory" class="size-3.5 animate-spin" />
                  <FolderOpen v-else class="size-3.5" />
                  <span class="hidden sm:inline">选择</span>
                </UiButton>
              </div>
              <p class="mt-1.5 text-[11.5px] leading-[18px] text-muted-foreground">
                桌面端留空会保存到系统“下载”目录下的 VV 文件夹；支持绝对路径或 ~/ 开头的路径。浏览器预览仅模拟进度，不向本机写入文件。
              </p>
            </div>

            <div class="border-t border-border pt-4">
              <label for="vv-settings-resolver" class="mb-1.5 block text-[12.5px] font-medium text-foreground">外部解析服务地址（可选）</label>
              <UiInput id="vv-settings-resolver" v-model="draft.resolverUrl" class="font-mono text-[12px]" spellcheck="false" placeholder="https://resolver.example.com/v1/resolve" />
              <p class="mt-1.5 text-[11.5px] leading-[18px] text-muted-foreground">
                用于尽力提取来源页的标题、封面与媒体直链。留空时使用内置本地解析，无需联网也能保留链接；接口约定见 README。
              </p>
            </div>

            <div class="flex items-center justify-between gap-4 rounded-[6px] border border-border bg-muted/25 px-3 py-3">
              <div>
                <label for="vv-settings-auto-resolve" class="block text-[12.5px] font-medium text-foreground" @click.prevent="draft.autoResolveOnImport = !draft.autoResolveOnImport">导入链接时自动解析</label>
                <p class="mt-0.5 text-[11.5px] leading-[17px] text-muted-foreground">开启后尝试从来源页或解析服务获取真实元数据；关闭则只保存链接与占位信息。</p>
              </div>
              <UiSwitch id="vv-settings-auto-resolve" v-model="draft.autoResolveOnImport" label="导入链接时自动解析" />
            </div>
          </section>

          <section v-else-if="tab === 'network'" class="space-y-4">
            <div>
              <h3 class="text-[14px] font-semibold text-foreground">网络代理</h3>
              <p class="mt-1 text-[12px] leading-5 text-muted-foreground">{{ currentModeHint }}</p>
            </div>
            <div class="grid grid-cols-3 gap-2">
              <button
                v-for="mode in proxyModes"
                :key="mode.value"
                type="button"
                class="rounded-[6px] border px-2 py-2.5 text-[12.5px] font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                :class="draft.proxyMode === mode.value ? 'border-primary bg-primary/8 text-primary' : 'border-border bg-background text-muted-foreground hover:border-foreground/20 hover:bg-accent/50 hover:text-foreground'"
                :aria-pressed="draft.proxyMode === mode.value"
                @click="draft.proxyMode = mode.value"
              >
                {{ mode.label }}
              </button>
            </div>

            <div v-if="draft.proxyMode === 'custom'">
              <label for="vv-settings-proxy" class="mb-1.5 block text-[12px] font-medium text-foreground">全局代理地址</label>
              <UiInput id="vv-settings-proxy" v-model="draft.proxyUrl" class="font-mono text-[12px]" spellcheck="false" placeholder="http://127.0.0.1:7890 或 socks5://127.0.0.1:1080" />
              <p class="mt-1.5 text-[11.5px] leading-[18px] text-muted-foreground">支持 http、https、socks5、socks5h、socks4、socks4a。认证信息请写在代理 URL 中，仅保存在本机。</p>
            </div>

            <div class="rounded-[6px] border border-border">
              <div class="border-b border-border/70 px-3 py-2.5">
                <p class="text-[12.5px] font-medium text-foreground">分来源代理规则</p>
                <p class="mt-0.5 text-[11px] leading-[17px] text-muted-foreground">为特定来源单独指定代理地址；留空则跟随全局模式。桌面端的解析与下载会按规则应用。</p>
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
        </form>

        <div v-else class="space-y-5">
          <section class="rounded-[7px] border border-emerald-500/25 bg-emerald-500/5 p-4">
            <div class="flex items-start gap-3">
              <span class="flex size-9 shrink-0 items-center justify-center rounded-[6px] bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
                <ShieldCheck class="size-[18px]" />
              </span>
              <div>
                <h3 class="text-[13.5px] font-semibold text-foreground">访问保护已启用</h3>
                <p class="mt-1 text-[12px] leading-5 text-muted-foreground">
                  资料库当前已解锁。连续 {{ settings.settings.autoLockMinutes }} 分钟无操作会自动锁定，点击右上角锁图标可随时立即锁定。
                </p>
              </div>
            </div>
          </section>

          <section>
            <label for="vv-settings-autolock" class="mb-1.5 block text-[12.5px] font-medium text-foreground">自动锁定时间（分钟）</label>
            <div class="flex items-center gap-3">
              <UiInput id="vv-settings-autolock" v-model="draft.autoLockMinutes" type="number" min="1" max="1440" step="1" inputmode="numeric" class="h-9 w-32 tabular-nums" aria-label="自动锁定分钟数" />
              <span class="text-[11.5px] text-muted-foreground">可设置 1–1440 分钟，默认 30 分钟</span>
            </div>
            <p class="mt-1.5 text-[11.5px] leading-[18px] text-muted-foreground">修改后请先保存设置。锁屏期间不会渲染资料库内容，也不会显示下载进度。</p>
          </section>

          <section class="border-t border-border pt-4">
            <div class="flex items-center gap-2">
              <KeyRound class="size-4 text-muted-foreground" />
              <h3 class="text-[13.5px] font-semibold text-foreground">修改访问密码</h3>
            </div>
            <p class="mt-1 text-[11.5px] leading-[18px] text-muted-foreground">需要先验证当前密码。新密码至少 6 个字符，最长 128 个字符。</p>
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
                <p class="mt-0.5 text-[11.5px] text-muted-foreground">关闭当前窗口、播放器与界面状态，下次访问需重新输入密码。</p>
              </div>
              <UiButton variant="outline" class="h-8" :disabled="changingPassword" @click="lockNow()">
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
