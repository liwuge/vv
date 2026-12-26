<script setup lang="ts">
import { computed } from 'vue'
import { CircleAlert, LoaderCircle, X } from '@lucide/vue'
import { useUiStore } from '@/stores/ui'
import { useImportStore } from '@/stores/import'

const ui = useUiStore()
const importJob = useImportStore()

const headline = computed(() => {
  if (importJob.running) return `正在导入 ${importJob.done} / ${importJob.total}…`
  if (importJob.phase === 'failed') return `导入失败：${importJob.error || '请查看导入窗口'}`
  const parts: string[] = []
  if (importJob.imported > 0) parts.push(`已添加 ${importJob.imported} 个项目`)
  if (importJob.duplicateCount > 0) parts.push(`跳过 ${importJob.duplicateCount} 条已有链接`)
  if (importJob.failures.length > 0) parts.push(`${importJob.failures.length} 条未导入`)
  return `导入结束：${parts.join('，') || '没有导入新项目'}`
})
</script>

<template>
  <div v-if="importJob.visible" class="shrink-0 px-3 pt-3 sm:px-5" data-vv-import-progress-region>
    <div class="mx-auto flex w-full max-w-[1760px] items-center gap-2 rounded-[6px] border border-primary/25 bg-primary/[0.06] px-3 py-2.5">
      <button
        type="button"
        class="group flex min-w-0 flex-1 items-center gap-2.5 rounded-[4px] text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
        data-vv-import-progress
        :aria-label="`${headline}，点击查看导入窗口`"
        @click="ui.openImport()"
      >
        <LoaderCircle v-if="importJob.running" class="size-4 shrink-0 animate-spin text-primary" />
        <CircleAlert v-else class="size-4 shrink-0 text-amber-500" />
        <span class="flex min-w-0 flex-1 flex-col gap-1.5">
          <span class="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span class="text-[12px] font-medium text-foreground" data-vv-import-summary>{{ headline }}</span>
            <span class="text-[11px] text-primary group-hover:underline">点击查看</span>
          </span>
          <span
            v-if="importJob.running"
            class="block h-1.5 w-full overflow-hidden rounded-full bg-muted"
            role="progressbar"
            :aria-label="`导入进度 ${importJob.done} / ${importJob.total}`"
            aria-valuemin="0"
            :aria-valuemax="importJob.total"
            :aria-valuenow="importJob.done"
          >
            <span
              class="block h-full rounded-full bg-primary transition-[width] duration-200"
              :style="{ width: `${importJob.percent}%` }"
              data-vv-import-progress-bar
            />
          </span>
        </span>
      </button>
      <button
        v-if="!importJob.running"
        type="button"
        class="inline-flex size-7 shrink-0 items-center justify-center rounded-[4px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        aria-label="关闭导入进度提示"
        data-vv-import-dismiss
        @click="importJob.dismiss()"
      >
        <X class="size-4" />
      </button>
    </div>
  </div>
</template>
