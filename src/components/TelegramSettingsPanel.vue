<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { ChevronDown, CircleAlert, CircleCheck, CircleHelp, LoaderCircle, LogOut, Send, ShieldCheck } from '@lucide/vue'
import { getBackend } from '@/lib/backend'
import type { TelegramStatus } from '@/lib/types'
import { errorMessage } from '@/lib/utils'
import UiButton from '@/components/ui/UiButton.vue'
import UiInput from '@/components/ui/UiInput.vue'

const backend = getBackend()
const status = ref<TelegramStatus | null>(null)
const loading = ref(true)
const busy = ref<'request' | 'code' | 'password' | 'logout' | null>(null)
const error = ref('')
const apiId = ref('')
const apiHash = ref('')
const phone = ref('')
const code = ref('')
const password = ref('')
const editingCredentials = ref(false)

const stage = computed(() => status.value?.stage ?? 'idle')
const authorized = computed(() => Boolean(status.value?.authorized))
const hasCredentials = computed(() => Boolean(apiId.value.trim() && apiHash.value.trim() && phone.value.trim()))

async function refreshStatus(options: { quiet?: boolean } = {}) {
  if (!options.quiet) {
    loading.value = true
    error.value = ''
  }
  try {
    status.value = await backend.getTelegramStatus()
  } catch (cause) {
    if (!options.quiet) error.value = errorMessage(cause)
  } finally {
    if (!options.quiet) loading.value = false
  }
}

onMounted(() => {
  void refreshStatus()
})

async function openTelegramSite() {
  try {
    await backend.openExternal('https://my.telegram.org')
  } catch (cause) {
    error.value = errorMessage(cause)
  }
}

async function sendCode(resend = false) {
  if (busy.value) return
  const rawId = apiId.value.trim()
  const id = Number(rawId)
  if (!hasCredentials.value) {
    error.value = '请填写 API ID、API Hash 和手机号（含国家码）。'
    return
  }
  if (!/^\d+$/.test(rawId) || !Number.isSafeInteger(id) || id <= 0) {
    error.value = 'API ID 必须是正整数。'
    return
  }
  busy.value = 'request'
  error.value = ''
  try {
    status.value = await backend.requestTelegramCode({
      apiId: id,
      apiHash: apiHash.value.trim(),
      phone: phone.value.trim(),
    })
    code.value = ''
    password.value = ''
    editingCredentials.value = false
  } catch (cause) {
    const message = errorMessage(cause)
    await refreshStatus({ quiet: true })
    error.value = message
  } finally {
    busy.value = null
  }
}

async function submitCode() {
  if (busy.value) return
  if (!code.value.trim()) {
    error.value = '请输入 Telegram 发来的验证码。'
    return
  }
  busy.value = 'code'
  error.value = ''
  try {
    status.value = await backend.submitTelegramCode(code.value.trim())
    code.value = ''
  } catch (cause) {
    const message = errorMessage(cause)
    await refreshStatus({ quiet: true })
    error.value = message
  } finally {
    busy.value = null
  }
}

async function submitPassword() {
  if (busy.value) return
  const candidate = password.value
  if (!candidate) {
    error.value = '请输入 Telegram 两步验证密码。'
    return
  }
  // 不把两步验证密码保留在输入框中，提交后无论成败都立即清空。
  password.value = ''
  busy.value = 'password'
  error.value = ''
  try {
    status.value = await backend.submitTelegramPassword(candidate)
  } catch (cause) {
    const message = errorMessage(cause)
    await refreshStatus({ quiet: true })
    error.value = message
  } finally {
    busy.value = null
  }
}

async function logout() {
  if (busy.value) return
  busy.value = 'logout'
  error.value = ''
  try {
    const result = await backend.logoutTelegram()
    status.value = result
    apiId.value = ''
    apiHash.value = ''
    phone.value = ''
    code.value = ''
    password.value = ''
    editingCredentials.value = false
    error.value = result.error ?? ''
  } catch (cause) {
    error.value = errorMessage(cause)
    await refreshStatus({ quiet: true })
  } finally {
    busy.value = null
  }
}
</script>

<template>
  <div class="space-y-4" data-vv-telegram>
    <div>
      <h3 class="text-[14px] font-semibold text-foreground">Telegram 账号</h3>
      <p class="mt-1 text-[11.5px] leading-[18px] text-muted-foreground">
        登录属于你本人的 Telegram 账号后，VV 可通过 MTProto 读取受限频道中链接指向的单条消息，并下载其中的图片、视频或文件。公开频道无需登录也可在导入链接时解析。
      </p>
    </div>

    <div v-if="loading && !status" class="flex items-center gap-2 rounded-[7px] border border-border bg-muted/20 p-4 text-[12px] text-muted-foreground" data-vv-telegram-loading>
      <LoaderCircle class="size-4 animate-spin" />
      正在检查 Telegram 登录状态…
    </div>
    <div v-else-if="!status" class="rounded-[7px] border border-destructive/30 bg-destructive/5 p-4" role="alert">
      <p class="text-[12px] text-destructive">{{ error || '无法读取 Telegram 登录状态。' }}</p>
      <UiButton class="mt-3" variant="outline" size="sm" @click="refreshStatus()">重试</UiButton>
    </div>

    <template v-else>
      <div v-if="status.error" class="flex items-start gap-2 rounded-[7px] border border-amber-500/30 bg-amber-500/5 p-3 text-[11.5px] leading-[18px] text-amber-700 dark:text-amber-300" role="alert" data-vv-telegram-status-error>
        <CircleAlert class="mt-0.5 size-3.5 shrink-0" />
        <span class="min-w-0 break-words">{{ status.error }}</span>
      </div>

      <div v-if="authorized" class="flex items-start justify-between gap-3 rounded-[7px] border border-emerald-500/30 bg-emerald-500/5 p-4" data-vv-telegram-authorized>
        <div class="flex min-w-0 items-start gap-2.5">
          <CircleCheck class="mt-0.5 size-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
          <div class="min-w-0">
            <p class="text-[12.5px] font-medium text-foreground">已登录 Telegram</p>
            <p v-if="status.username" class="mt-0.5 break-all text-[11.5px] text-muted-foreground">@{{ status.username }}</p>
            <p v-else class="mt-0.5 text-[11.5px] text-muted-foreground">账号已授权</p>
            <p v-if="status.phoneMasked" class="mt-0.5 text-[11.5px] text-muted-foreground">手机号 {{ status.phoneMasked }}</p>
          </div>
        </div>
        <UiButton variant="outline" size="sm" :disabled="busy !== null" data-vv-telegram-logout @click="logout()">
          <LoaderCircle v-if="busy === 'logout'" class="size-3.5 animate-spin" />
          <LogOut v-else class="size-3.5" />
          {{ busy === 'logout' ? '退出中…' : '退出登录' }}
        </UiButton>
      </div>

      <div v-else-if="stage === 'code'" class="space-y-3 rounded-[7px] border border-border bg-muted/20 p-4" data-vv-telegram-code-step>
        <div class="flex items-start gap-2.5">
          <Send class="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <div>
            <p class="text-[12.5px] font-medium text-foreground">验证码已发送</p>
            <p class="mt-1 text-[11.5px] leading-[18px] text-muted-foreground">
              请查看 Telegram 官方客户端发到 {{ status.phoneMasked || '你的手机号' }} 的登录验证码。若开启了两步验证，下一步还会要求输入两步验证密码。
            </p>
          </div>
        </div>
        <div>
          <label for="vv-telegram-code" class="text-[11.5px] font-medium text-foreground">验证码</label>
          <div class="mt-1 flex gap-2">
            <UiInput id="vv-telegram-code" v-model="code" class="min-w-0 flex-1 font-mono text-[13px]" inputmode="numeric" autocomplete="one-time-code" spellcheck="false" placeholder="Telegram 发来的验证码" :disabled="busy !== null" data-vv-telegram-code-input @keydown.enter.prevent="submitCode()" />
            <UiButton :disabled="busy !== null" data-vv-telegram-submit-code @click="submitCode()">
              <LoaderCircle v-if="busy === 'code'" class="size-3.5 animate-spin" />
              {{ busy === 'code' ? '验证中…' : '提交验证码' }}
            </UiButton>
          </div>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <UiButton v-if="hasCredentials" variant="outline" size="sm" :disabled="busy !== null" data-vv-telegram-resend @click="sendCode(true)">
            <LoaderCircle v-if="busy === 'request'" class="size-3.5 animate-spin" />
            重新发送验证码
          </UiButton>
          <UiButton variant="ghost" size="sm" :disabled="busy !== null" data-vv-telegram-edit-credentials @click="editingCredentials = !editingCredentials">
            {{ editingCredentials ? '收起账号信息' : '重新填写账号 / 更换账号' }}
          </UiButton>
        </div>
        <p v-if="!hasCredentials" class="text-[11.5px] leading-[18px] text-muted-foreground">
          如果设置页刚被重新打开，需要重新填写 API ID、API Hash 和手机号才能重新发送验证码；当前已收到的验证码仍可直接填写。
        </p>
      </div>

      <div v-else-if="stage === 'password'" class="space-y-3 rounded-[7px] border border-border bg-muted/20 p-4" data-vv-telegram-password-step>
        <p class="text-[12.5px] font-medium text-foreground">需要两步验证密码</p>
        <p class="text-[11.5px] leading-[18px] text-muted-foreground">
          你的 Telegram 账号开启了两步验证。请输入只由你本人设置的密码，密码不会保存，也不会发送到任何服务器。
        </p>
        <p v-if="status.passwordHint" class="text-[11.5px] leading-[18px] text-muted-foreground">提示：{{ status.passwordHint }}</p>
        <div>
          <label for="vv-telegram-password" class="text-[11.5px] font-medium text-foreground">两步验证密码</label>
          <div class="mt-1 flex gap-2">
            <UiInput id="vv-telegram-password" v-model="password" type="password" class="min-w-0 flex-1 text-[13px]" autocomplete="off" spellcheck="false" placeholder="Telegram 两步验证密码" :disabled="busy !== null" data-vv-telegram-password-input @keydown.enter.prevent="submitPassword()" />
            <UiButton :disabled="busy !== null" data-vv-telegram-submit-password @click="submitPassword()">
              <LoaderCircle v-if="busy === 'password'" class="size-3.5 animate-spin" />
              {{ busy === 'password' ? '验证中…' : '提交密码' }}
            </UiButton>
          </div>
        </div>
        <UiButton variant="ghost" size="sm" :disabled="busy !== null" data-vv-telegram-edit-credentials @click="editingCredentials = !editingCredentials">
          {{ editingCredentials ? '收起账号信息' : '重新填写账号 / 重新发送验证码' }}
        </UiButton>
      </div>

      <div v-else class="rounded-[7px] border border-border bg-muted/20 p-4">
        <p v-if="status.configured" class="text-[12px] leading-[19px] text-muted-foreground">已保存 Telegram 账号信息，但当前尚未登录。请重新填写下方凭据并发送验证码。</p>
        <p v-else class="text-[12px] leading-[19px] text-muted-foreground">尚未登录 Telegram 账号。</p>
      </div>

      <details v-if="!authorized && (stage === 'idle' || editingCredentials)" open class="group rounded-[7px] border border-border/70 p-3" data-vv-telegram-api-guide>
        <summary class="flex cursor-pointer list-none items-center gap-2 text-[12px] font-medium text-foreground">
          <CircleHelp class="size-3.5 shrink-0 text-muted-foreground" />
          如何获取 API ID 和 API Hash？
          <ChevronDown class="ml-auto size-3.5 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" />
        </summary>
        <div class="mt-3 space-y-2.5 text-[11.5px] leading-[18px] text-muted-foreground">
          <ol class="list-decimal space-y-1.5 pl-4">
            <li>在浏览器打开 <button type="button" class="font-medium text-primary underline underline-offset-2" data-vv-telegram-open-site @click="openTelegramSite">my.telegram.org</button>，用你的 Telegram 手机号登录（带国家码）；验证码会发到 Telegram 官方客户端。</li>
            <li>进入 <span class="font-mono text-foreground">API development tools</span>。如果已经有应用，直接使用现有的 API ID 与 API Hash，不必重复创建。</li>
            <li>新建应用时参考：App title 填 <span class="font-mono text-foreground">VV Desktop</span>，Short name 填 <span class="font-mono text-foreground">vvdesktop</span>，Platform 选 <span class="font-mono text-foreground">Desktop</span>；URL 和 Description 可留空（若 URL 必填，填自己的 GitHub 仓库等 HTTPS 地址）。</li>
            <li>创建成功后复制页面显示的 <span class="font-mono text-foreground">App api_id</span> 和 <span class="font-mono text-foreground">App api_hash</span>，填到上方；手机号填带国家码的完整号码，再点击「发送验证码」。</li>
          </ol>
          <div class="space-y-1.5 border-t border-border/70 pt-2.5 text-[11px] leading-[17px]">
            <p><span class="font-medium text-foreground">提示 At least 5 characters</span>：App title 或 Short name 不足 5 个字符。改用上面的 <span class="font-mono">VV Desktop</span> 与 <span class="font-mono">vvdesktop</span> 即可。</p>
            <p><span class="font-medium text-foreground">提示 Too many attempts. Please try again later.</span>：这是 Telegram 的临时频率限制。请停止重试并关闭页面，等待约 30 分钟到几小时（必要时隔天再试）；恢复后先查看是否已有应用，已有就直接使用，不要重复创建。不要使用第三方代申请服务，也不要换网络反复尝试。</p>
            <p>API ID 和 API Hash 是你本人 Telegram 用户账号的 API 凭据，不是 BotFather 的 bot token。API Hash 属于敏感凭据，不要发给他人或截图分享；VV 不内置任何 API 凭据。</p>
          </div>
        </div>
      </details>

      <div v-if="!authorized && (stage === 'idle' || editingCredentials)" class="rounded-[7px] border border-border bg-muted/20 p-4" data-vv-telegram-credentials @keydown.enter.prevent="sendCode(false)">
        <div class="space-y-3">
          <div class="grid gap-3 sm:grid-cols-2">
            <div>
              <label for="vv-telegram-api-id" class="text-[11.5px] font-medium text-foreground">API ID</label>
              <UiInput id="vv-telegram-api-id" v-model="apiId" class="mt-1 font-mono text-[12px]" inputmode="numeric" autocomplete="off" spellcheck="false" placeholder="从 my.telegram.org 获取的正整数" :disabled="busy !== null" data-vv-telegram-api-id />
            </div>
            <div>
              <label for="vv-telegram-phone" class="text-[11.5px] font-medium text-foreground">手机号（含国家码）</label>
              <UiInput id="vv-telegram-phone" v-model="phone" class="mt-1 font-mono text-[12px]" type="tel" inputmode="tel" autocomplete="off" spellcheck="false" placeholder="例如 +8613800000000" :disabled="busy !== null" data-vv-telegram-phone />
            </div>
          </div>
          <div>
            <label for="vv-telegram-api-hash" class="text-[11.5px] font-medium text-foreground">API Hash</label>
            <UiInput id="vv-telegram-api-hash" v-model="apiHash" class="mt-1 font-mono text-[12px]" type="password" autocomplete="off" spellcheck="false" placeholder="my.telegram.org 的 32 位 API Hash" :disabled="busy !== null" data-vv-telegram-api-hash />
            <p class="mt-1 text-[11px] leading-[17px] text-muted-foreground">API ID 与 API Hash 是个人应用凭据，不会写入设置、媒体库、导出数据或备份。</p>
          </div>
          <UiButton :disabled="busy !== null || !hasCredentials" data-vv-telegram-request-code @click="sendCode(false)">
            <LoaderCircle v-if="busy === 'request'" class="size-3.5 animate-spin" />
            <Send v-else class="size-3.5" />
            {{ busy === 'request' ? '发送中…' : '发送验证码' }}
          </UiButton>
        </div>
      </div>

      <div v-if="!authorized && (status.configured || status.hasSession)" class="flex items-start justify-between gap-3 rounded-[7px] border border-border p-3" data-vv-telegram-clear-block>
        <div class="min-w-0">
          <p class="text-[11.5px] leading-[18px] text-muted-foreground">
            {{ status.error ? '连接出错时，可检查 设置 → 网络与代理 中的 telegram 规则（需要 socks5://）。' : '可以清除本机保存的 Telegram 凭据与会话后再重新登录。' }}
          </p>
        </div>
        <UiButton variant="outline" size="sm" :disabled="busy !== null" data-vv-telegram-clear @click="logout()">清除本地登录</UiButton>
      </div>
    </template>

    <p v-if="error" class="break-words text-[11.5px] leading-[18px] text-destructive" role="alert" data-vv-telegram-error>{{ error }}</p>

    <div class="flex items-start gap-2 rounded-[7px] border border-border/70 p-3 text-[11px] leading-[17px] text-muted-foreground" data-vv-telegram-help>
      <ShieldCheck class="mt-0.5 size-3.5 shrink-0" />
      <div class="min-w-0 space-y-1">
        <p>
          在 <button type="button" class="font-medium text-primary underline underline-offset-2" data-vv-telegram-open-site @click="openTelegramSite">my.telegram.org</button> 的 <span class="font-mono">API development tools</span> 创建应用，获得该账号专用的 API ID 与 API Hash。VV 不内置任何 API 凭据。
        </p>
        <p>登录会话与账号信息只保存在本机应用数据目录的 <span class="font-mono">telegram/</span> 中，不会写入设置、媒体库或备份。VV 不会代为注册账号或自动加入频道；仅能读取当前账号本来就有权限查看的消息。</p>
        <p>如遇连接问题，请在 设置 → 网络与代理 为 Telegram 配置 socks5:// 代理；VV 不会在代理失败时静默绕过代理。</p>
      </div>
    </div>
  </div>
</template>
