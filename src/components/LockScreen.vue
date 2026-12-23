<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { ArrowRight, Clapperboard, Eye, EyeOff, LockKeyhole, LoaderCircle, RotateCcw, ShieldCheck } from '@lucide/vue'
import { useAuthStore } from '@/stores/auth'
import UiButton from '@/components/ui/UiButton.vue'
import UiInput from '@/components/ui/UiInput.vue'

const auth = useAuthStore()
const password = ref('')
const confirmation = ref('')
const showPassword = ref(false)
const passwordInput = ref<InstanceType<typeof UiInput> | null>(null)

const isSetup = computed(() => auth.mode === 'setup')
const pending = computed(() => auth.mode === 'loading' || auth.busy)

function focusPassword(): void {
  void nextTick(() => passwordInput.value?.focus())
}

watch(
  () => auth.mode,
  () => {
    password.value = ''
    confirmation.value = ''
    showPassword.value = false
    auth.clearError()
    focusPassword()
  },
)

onMounted(focusPassword)

async function submit(): Promise<void> {
  if (auth.busy || auth.mode === 'loading' || auth.mode === 'error') return
  const succeeded = isSetup.value
    ? await auth.setup(password.value, confirmation.value)
    : await auth.unlock(password.value)
  if (!succeeded) {
    password.value = ''
    if (isSetup.value) confirmation.value = ''
    focusPassword()
  }
}
</script>

<template>
  <div
    class="relative flex min-h-0 flex-1 items-center justify-center overflow-y-auto bg-background px-4 py-10 text-foreground"
    data-vv-lock-screen
  >
    <div
      aria-hidden="true"
      class="pointer-events-none absolute inset-0 opacity-80"
      style="background: radial-gradient(ellipse at 50% 0%, color-mix(in oklab, var(--primary) 12%, transparent), transparent 58%)"
    />
    <div class="relative flex w-full flex-col items-center">
    <div class="mb-8 flex items-center gap-2 text-[11.5px] font-medium tracking-[0.04em] text-muted-foreground/80">
      <span class="flex size-6 items-center justify-center rounded-[5px] bg-primary text-primary-foreground">
        <Clapperboard class="size-3.5" />
      </span>
      VV · 本地资料库
    </div>

    <section class="relative w-full max-w-[408px] rounded-[10px] border border-border bg-card p-6 shadow-[0_18px_55px_-28px_rgba(0,0,0,0.35)] sm:p-8">
      <div v-if="auth.mode === 'loading'" class="flex flex-col items-center py-10 text-center" role="status">
        <LoaderCircle class="size-6 animate-spin text-primary" />
        <p class="mt-4 text-[13px] text-muted-foreground">正在检查访问设置…</p>
      </div>

      <template v-else-if="auth.mode === 'error'">
        <div class="flex size-11 items-center justify-center rounded-[8px] bg-destructive/8 text-destructive">
          <LockKeyhole class="size-5" />
        </div>
        <h1 class="mt-5 text-[21px] font-semibold tracking-[-0.02em]">暂时无法读取访问设置</h1>
        <p class="mt-2 text-[13px] leading-6 text-muted-foreground">{{ auth.error }}</p>
        <UiButton class="mt-6 h-10 w-full" @click="auth.init()">
          <RotateCcw class="size-4" />
          重试
        </UiButton>
      </template>

      <template v-else>
        <div
          class="flex size-11 items-center justify-center rounded-[8px] bg-primary/10 text-primary"
          :title="isSetup
            ? '创建访问密码后进入 VV。默认 30 分钟无操作自动锁定，可在“设置 → 访问与安全”调整。'
            : '输入访问密码解锁资料库。离开片刻后会自动上锁，也可以随时手动锁定。'"
        >
          <ShieldCheck v-if="isSetup" class="size-5" />
          <LockKeyhole v-else class="size-5" />
        </div>
        <p class="mt-5 text-[11px] font-semibold tracking-[0.12em] text-primary uppercase">
          {{ isSetup ? '首次使用' : '访问受保护' }}
        </p>
        <h1 class="mt-1.5 text-[21px] font-semibold leading-7 tracking-[-0.02em]">
          {{ isSetup ? '设置访问密码' : '资料库已锁定' }}
        </h1>
        <form class="mt-6 space-y-4" novalidate @submit.prevent="submit">
          <div>
            <label for="vv-lock-password" class="mb-1.5 block text-[12px] font-medium text-foreground">
              {{ isSetup ? '新访问密码' : '访问密码' }}
            </label>
            <div class="relative">
              <UiInput
                id="vv-lock-password"
                ref="passwordInput"
                v-model="password"
                :type="showPassword ? 'text' : 'password'"
                :autocomplete="isSetup ? 'new-password' : 'current-password'"
                :invalid="Boolean(auth.error)"
                :disabled="auth.busy"
                :aria-describedby="auth.error ? 'vv-lock-error' : undefined"
                class="h-10 pr-10"
                placeholder="至少 6 个字符"
                autocapitalize="off"
                autocorrect="off"
                spellcheck="false"
                data-vv-lock-password
              />
              <button
                type="button"
                class="absolute top-0 right-0 flex size-10 items-center justify-center rounded-r-[5px] text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40"
                :aria-label="showPassword ? '隐藏密码' : '显示密码'"
                :aria-pressed="showPassword"
                @click="showPassword = !showPassword"
              >
                <EyeOff v-if="showPassword" class="size-4" />
                <Eye v-else class="size-4" />
              </button>
            </div>
          </div>

          <div v-if="isSetup">
            <label for="vv-lock-confirm" class="mb-1.5 block text-[12px] font-medium text-foreground">确认访问密码</label>
            <UiInput
              id="vv-lock-confirm"
              v-model="confirmation"
              :type="showPassword ? 'text' : 'password'"
              autocomplete="new-password"
              :invalid="Boolean(auth.error)"
              :disabled="auth.busy"
              :aria-describedby="auth.error ? 'vv-lock-error' : undefined"
              class="h-10"
              placeholder="再次输入密码"
              autocapitalize="off"
              autocorrect="off"
              spellcheck="false"
            />
          </div>

          <p
            v-if="auth.error"
            id="vv-lock-error"
            class="rounded-[5px] border border-destructive/20 bg-destructive/6 px-3 py-2 text-[12px] leading-5 text-destructive"
            role="alert"
          >
            {{ auth.error }}
          </p>

          <UiButton type="submit" class="h-10 w-full" :disabled="pending" :aria-busy="auth.busy">
            <LoaderCircle v-if="auth.busy" class="size-4 animate-spin" />
            <template v-if="isSetup">{{ auth.busy ? '正在创建…' : '创建并进入资料库' }}</template>
            <template v-else>{{ auth.busy ? '正在验证…' : '解锁资料库' }}</template>
            <ArrowRight v-if="!auth.busy" class="size-4" />
          </UiButton>
        </form>

        <div class="mt-5 flex justify-center">
          <span
            class="inline-flex text-muted-foreground"
            role="img"
            aria-label="密码只在这台设备上用于验证，不会上传；请妥善保管且不要与其他账户共用"
            title="密码只在这台设备上用于验证，不会上传；请妥善保管且不要与其他账户共用"
          >
            <LockKeyhole class="size-3.5" />
          </span>
        </div>
      </template>
    </section>
    </div>
  </div>
</template>
