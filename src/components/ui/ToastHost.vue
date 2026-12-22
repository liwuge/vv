<script setup lang="ts">
import { CircleAlert, CircleCheck, Info, X } from '@lucide/vue'
import { useToastStore } from '@/stores/toast'

const toast = useToastStore()
</script>

<template>
  <div
    class="pointer-events-none fixed right-4 bottom-4 z-[120] flex w-[min(380px,calc(100vw-32px))] flex-col gap-2"
    aria-live="polite"
    aria-atomic="false"
  >
    <TransitionGroup name="vv-toast">
      <div
        v-for="entry in toast.messages"
        :key="entry.id"
        class="pointer-events-auto flex items-start gap-2.5 rounded-[6px] border border-border bg-popover px-3.5 py-3 text-[13px] leading-5 text-popover-foreground shadow-[0_12px_32px_rgba(0,0,0,0.16)]"
        role="status"
      >
        <span
          :class="[
            'mt-0.5 shrink-0',
            entry.tone === 'success' ? 'text-emerald-600 dark:text-emerald-400' : '',
            entry.tone === 'error' ? 'text-destructive' : '',
            entry.tone === 'info' ? 'text-primary' : '',
          ]"
        >
          <CircleCheck v-if="entry.tone === 'success'" class="size-4" />
          <CircleAlert v-else-if="entry.tone === 'error'" class="size-4" />
          <Info v-else class="size-4" />
        </span>
        <span class="min-w-0 flex-1 break-words">{{ entry.message }}</span>
        <button
          type="button"
          class="-mr-1 flex size-5 shrink-0 items-center justify-center rounded-[4px] text-muted-foreground hover:bg-accent hover:text-foreground"
          aria-label="关闭提示"
          @click="toast.dismiss(entry.id)"
        >
          <X class="size-3.5" />
        </button>
      </div>
    </TransitionGroup>
  </div>
</template>

<style scoped>
.vv-toast-enter-active,
.vv-toast-leave-active {
  transition:
    opacity 180ms ease,
    transform 180ms ease;
}
.vv-toast-enter-from,
.vv-toast-leave-to {
  opacity: 0;
  transform: translateY(8px) scale(0.98);
}
.vv-toast-move {
  transition: transform 180ms ease;
}
</style>
