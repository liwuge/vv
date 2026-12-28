<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { CircleAlert, Copy, Eye, EyeOff, KeyRound, LoaderCircle, ShieldCheck } from '@lucide/vue'
import { useHiddenStore } from '@/stores/hidden'
import { useToastStore } from '@/stores/toast'
import { copyText } from '@/lib/utils'
import BaseDialog from '@/components/ui/BaseDialog.vue'
import UiButton from '@/components/ui/UiButton.vue'
import UiInput from '@/components/ui/UiInput.vue'

const hidden = useHiddenStore()
const toast = useToastStore()

const password = ref('')
const confirmation = ref('')
const unlockPassword = ref('')
const recoveryCodeInput = ref('')
const newPassword = ref('')
const newConfirmation = ref('')
const showPassword = ref(false)
const copied = ref(false)
const blockedClose = ref(false)

const dialogOpen = computed(() => hidden.dialog !== null)
const dialogTitle = computed(() => {
  switch (hidden.dialog) {
    case 'setup':
      return '设置隐藏密码'
    case 'unlock':
      return '解锁隐藏项目'
    case 'recover':
      return '使用恢复码重置隐藏密码'
    case 'recovery':
      return '请保存你的隐藏恢复码'
    default:
      return '隐藏项目'
  }
})
const dialogDescription = computed(() => {
  switch (hidden.dialog) {
    case 'setup':
      return '隐藏项目使用独立于访问密码的二次密码，设置后可从全部项目中隐藏项目。'
    case 'unlock':
      return '输入隐藏密码后，已隐藏项目会在全部项目中显示，也可以搜索“已隐藏”。'
    case 'recover':
      return '输入首次设置时生成的恢复码，并设置新的隐藏密码。'
    case 'recovery':
      return '恢复码只显示一次，请立即保存到安全的地方。'
    default:
      return '隐藏项目'
  }
})
const dialogIcon = computed(() => (hidden.dialog === 'recovery' ? ShieldCheck : KeyRound))
const recoveryGroups = computed(() => hidden.recoveryCode.split('-').filter(Boolean))
const passwordInputType = computed(() => (showPassword.value ? 'text' : 'password'))

watch(
  () => hidden.dialog,
  () => {
    password.value = ''
    confirmation.value = ''
    unlockPassword.value = ''
    recoveryCodeInput.value = ''
    newPassword.value = ''
    newConfirmation.value = ''
    showPassword.value = false
    copied.value = false
    blockedClose.value = false
  },
)

watch(
  () => hidden.recoverySaved,
  (saved) => {
    if (saved) blockedClose.value = false
  },
)

function onOpenChange(value: boolean): void {
  if (value) return
  if (hidden.dialog === 'recovery') {
    // The one-time recovery code must not disappear from an accidental Esc/X.
    blockedClose.value = true
    return
  }
  hidden.cancelDialog()
}

async function submitSetup(): Promise<void> {
  blockedClose.value = false
  await hidden.submitSetup(password.value, confirmation.value)
}

async function submitUnlock(): Promise<void> {
  await hidden.submitUnlock(unlockPassword.value)
}

async function submitRecover(): Promise<void> {
  await hidden.submitRecover(recoveryCodeInput.value, newPassword.value, newConfirmation.value)
}

async function finishRecovery(): Promise<void> {
  if (!hidden.recoverySaved) {
    blockedClose.value = true
    return
  }
  await hidden.finishRecovery()
}

async function copyRecovery(): Promise<void> {
  if (!hidden.recoveryCode) return
  const ok = await copyText(hidden.recoveryCode)
  if (ok) {
    copied.value = true
    toast.success('恢复码已复制')
  } else {
    toast.error('复制失败，请手动选择恢复码并复制')
  }
}

function cancel(): void {
  if (hidden.dialog === 'recovery') {
    blockedClose.value = true
    return
  }
  hidden.cancelDialog()
}
</script>

<template>
  <BaseDialog
    :open="dialogOpen"
    :title="dialogTitle"
    :description="dialogDescription"
    :icon="dialogIcon"
    size="md"
    @update:open="onOpenChange"
  >
    <div v-if="hidden.dialog === 'setup'" class="space-y-4">
      <div class="flex items-start gap-2.5 rounded-[7px] border border-amber-500/35 bg-amber-500/8 p-3 text-[12px] leading-5 text-foreground">
        <CircleAlert class="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
        <p>独立于访问密码的<strong class="font-semibold">二次密码</strong>，设置后不能修改；忘记只能用恢复码重置。</p>
      </div>
      <form class="space-y-3" novalidate @submit.prevent="submitSetup">
        <div>
          <label
            for="vv-hidden-setup-password"
            class="mb-1 block text-[12px] font-medium text-foreground"
            title="6–128 个字符，请使用与访问密码不同的密码"
          >隐藏密码</label>
          <UiInput
            id="vv-hidden-setup-password"
            v-model="password"
            :type="passwordInputType"
            autocomplete="new-password"
            class="h-9"
            :invalid="Boolean(hidden.error)"
            :disabled="hidden.busy"
            data-vv-hidden-password
            title="6–128 个字符，请使用与访问密码不同的密码"
          />
        </div>
        <div>
          <label for="vv-hidden-setup-confirm" class="mb-1 block text-[12px] font-medium text-foreground">确认隐藏密码</label>
          <UiInput
            id="vv-hidden-setup-confirm"
            v-model="confirmation"
            :type="passwordInputType"
            autocomplete="new-password"
            class="h-9"
            :invalid="Boolean(hidden.error)"
            :disabled="hidden.busy"
            data-vv-hidden-confirm
          />
        </div>
        <div class="flex items-center justify-between gap-2">
          <button
            type="button"
            class="inline-flex h-8 items-center gap-1.5 rounded-[5px] px-1.5 text-[12px] text-muted-foreground hover:text-foreground"
            :aria-pressed="showPassword"
            @click="showPassword = !showPassword"
          >
            <EyeOff v-if="showPassword" class="size-3.5" />
            <Eye v-else class="size-3.5" />
            {{ showPassword ? '隐藏密码' : '显示密码' }}
          </button>
        </div>
        <p
          v-if="hidden.error"
          class="rounded-[5px] border border-destructive/20 bg-destructive/6 px-3 py-2 text-[12px] text-destructive"
          role="alert"
          data-vv-hidden-error
        >
          {{ hidden.error }}
        </p>
        <div class="flex justify-end gap-2 pt-1">
          <UiButton variant="outline" :disabled="hidden.busy" @click="cancel">取消</UiButton>
          <UiButton type="submit" :disabled="hidden.busy" data-vv-hidden-setup-submit>
            <LoaderCircle v-if="hidden.busy" class="size-3.5 animate-spin" />
            {{ hidden.busy ? '正在设置…' : '设置隐藏密码' }}
          </UiButton>
        </div>
      </form>
    </div>

    <div v-else-if="hidden.dialog === 'recovery'" class="space-y-4" data-vv-hidden-recovery>
      <div class="flex items-start gap-2.5 rounded-[7px] border border-amber-500/35 bg-amber-500/8 p-3 text-[12px] leading-5 text-foreground">
        <CircleAlert class="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
        <p>
          <strong class="font-semibold">恢复码只显示这一次。</strong>
          关闭此窗口后将无法再次查看。请立即复制或抄写并妥善保管；忘记隐藏密码时，这是唯一的恢复方式。
        </p>
      </div>
      <div class="rounded-[7px] border border-border bg-muted/30 p-3">
        <p class="text-[11.5px] font-medium text-muted-foreground">隐藏恢复码 · 256 位随机</p>
        <div
          class="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 font-mono text-[16px] font-semibold leading-7 tracking-wide text-foreground select-all sm:text-[18px]"
          data-vv-hidden-recovery-code
        >
          <span v-for="(group, index) in recoveryGroups" :key="index" class="whitespace-nowrap">{{ group }}</span>
        </div>
        <UiButton variant="outline" class="mt-3 h-8" data-vv-hidden-copy-recovery @click="copyRecovery">
          <Copy class="size-3.5" />
          {{ copied ? '已复制' : '复制恢复码' }}
        </UiButton>
      </div>
      <label class="flex cursor-pointer items-start gap-2 text-[12.5px] leading-5 text-foreground">
        <input
          v-model="hidden.recoverySaved"
          type="checkbox"
          class="mt-0.5 size-4 shrink-0 accent-primary"
          data-vv-hidden-recovery-saved
        />
        <span>我已保存好恢复码，并明白关闭后无法再次查看</span>
      </label>
      <p
        v-if="blockedClose"
        class="rounded-[5px] border border-amber-500/35 bg-amber-500/8 px-3 py-2 text-[12px] text-foreground"
        role="alert"
        data-vv-hidden-recovery-blocked
      >
        请先保存恢复码、勾选“我已保存好恢复码”，再点击“继续”。
      </p>
      <div class="flex justify-end">
        <UiButton :disabled="!hidden.recoverySaved || hidden.busy" data-vv-hidden-recovery-continue @click="finishRecovery">
          <LoaderCircle v-if="hidden.busy" class="size-3.5 animate-spin" />
          {{ hidden.busy ? '处理中…' : '继续' }}
        </UiButton>
      </div>
    </div>

    <div v-else-if="hidden.dialog === 'unlock'" class="space-y-4">
      <form class="space-y-3" novalidate @submit.prevent="submitUnlock">
        <div>
          <label
            for="vv-hidden-unlock-password"
            class="mb-1 block text-[12px] font-medium text-foreground"
            title="隐藏项目使用独立于访问密码的二次密码"
          >隐藏密码</label>
          <UiInput
            id="vv-hidden-unlock-password"
            v-model="unlockPassword"
            :type="passwordInputType"
            autocomplete="current-password"
            class="h-9"
            :invalid="Boolean(hidden.error)"
            :disabled="hidden.busy"
            data-vv-hidden-password
          />
        </div>
        <p
          v-if="hidden.error"
          class="rounded-[5px] border border-destructive/20 bg-destructive/6 px-3 py-2 text-[12px] text-destructive"
          role="alert"
          data-vv-hidden-error
        >
          {{ hidden.error }}
        </p>
        <button
          type="button"
          class="rounded-[4px] px-1 text-[12px] text-primary underline-offset-2 hover:underline"
          data-vv-hidden-recover-link
          @click="hidden.switchToRecover()"
        >
          忘记密码？使用恢复码
        </button>
        <div class="flex justify-end gap-2 pt-1">
          <UiButton variant="outline" :disabled="hidden.busy" @click="cancel">取消</UiButton>
          <UiButton type="submit" :disabled="hidden.busy" data-vv-hidden-unlock>
            <LoaderCircle v-if="hidden.busy" class="size-3.5 animate-spin" />
            {{ hidden.busy ? '正在解锁…' : '解锁隐藏项目' }}
          </UiButton>
        </div>
      </form>
    </div>

    <div v-else-if="hidden.dialog === 'recover'" class="space-y-4">
      <form class="space-y-3" novalidate @submit.prevent="submitRecover">
        <div>
          <label
            for="vv-hidden-recover-code"
            class="mb-1 block text-[12px] font-medium text-foreground"
            title="输入首次设置隐藏密码时保存的恢复码；原隐藏密码会被重置，恢复码保持不变"
          >恢复码</label>
          <UiInput
            id="vv-hidden-recover-code"
            v-model="recoveryCodeInput"
            autocomplete="off"
            spellcheck="false"
            class="h-9 font-mono"
            placeholder="xxxxxxxx-xxxxxxxx-xxxxxxxx-…"
            :invalid="Boolean(hidden.error)"
            :disabled="hidden.busy"
            data-vv-hidden-recovery-input
            title="输入首次设置隐藏密码时保存的恢复码；原隐藏密码会被重置，恢复码保持不变"
          />
        </div>
        <div>
          <label
            for="vv-hidden-recover-new"
            class="mb-1 block text-[12px] font-medium text-foreground"
            title="6–128 个字符，请使用与访问密码不同的密码"
          >新隐藏密码</label>
          <UiInput
            id="vv-hidden-recover-new"
            v-model="newPassword"
            :type="passwordInputType"
            autocomplete="new-password"
            class="h-9"
            :invalid="Boolean(hidden.error)"
            :disabled="hidden.busy"
            data-vv-hidden-password
            title="6–128 个字符，请使用与访问密码不同的密码"
          />
        </div>
        <div>
          <label for="vv-hidden-recover-confirm" class="mb-1 block text-[12px] font-medium text-foreground">确认新隐藏密码</label>
          <UiInput
            id="vv-hidden-recover-confirm"
            v-model="newConfirmation"
            :type="passwordInputType"
            autocomplete="new-password"
            class="h-9"
            :invalid="Boolean(hidden.error)"
            :disabled="hidden.busy"
            data-vv-hidden-confirm
          />
        </div>
        <button
          type="button"
          class="inline-flex h-8 items-center gap-1.5 rounded-[5px] px-1.5 text-[12px] text-muted-foreground hover:text-foreground"
          :aria-pressed="showPassword"
          @click="showPassword = !showPassword"
        >
          <EyeOff v-if="showPassword" class="size-3.5" />
          <Eye v-else class="size-3.5" />
          {{ showPassword ? '隐藏密码' : '显示密码' }}
        </button>
        <p
          v-if="hidden.error"
          class="rounded-[5px] border border-destructive/20 bg-destructive/6 px-3 py-2 text-[12px] text-destructive"
          role="alert"
          data-vv-hidden-error
        >
          {{ hidden.error }}
        </p>
        <div class="flex flex-wrap items-center justify-between gap-2 pt-1">
          <button
            type="button"
            class="rounded-[4px] px-1 text-[12px] text-primary underline-offset-2 hover:underline"
            :disabled="hidden.busy"
            @click="hidden.switchToUnlock()"
          >
            返回密码解锁
          </button>
          <div class="flex gap-2">
            <UiButton variant="outline" :disabled="hidden.busy" @click="cancel">取消</UiButton>
            <UiButton type="submit" :disabled="hidden.busy" data-vv-hidden-recover-submit>
              <LoaderCircle v-if="hidden.busy" class="size-3.5 animate-spin" />
              {{ hidden.busy ? '正在重置…' : '重置并解锁' }}
            </UiButton>
          </div>
        </div>
      </form>
    </div>
  </BaseDialog>
</template>
