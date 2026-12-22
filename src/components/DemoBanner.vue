<script setup lang="ts">
import { ArrowUpRight, FlaskConical, RotateCcw } from '@lucide/vue'
import { resetWebLibraryForDemo } from '@/lib/backend'

function resetDemo(): void {
  resetWebLibraryForDemo()
  window.location.reload()
}
</script>

<template>
  <div
    class="relative z-40 flex min-h-9 shrink-0 flex-wrap items-center gap-x-2.5 gap-y-1 border-b border-amber-500/25 bg-amber-100/80 px-3 py-1.5 text-[11.5px] leading-4 text-amber-900 dark:border-amber-300/20 dark:bg-amber-950/35 dark:text-amber-100/90"
    role="region"
    aria-label="在线示例说明"
    data-vv-demo-banner
  >
    <span class="inline-flex items-center gap-1.5 font-semibold tracking-wide text-amber-800 dark:text-amber-200">
      <FlaskConical class="size-3.5" />
      在线示例
    </span>
    <span class="min-w-0">浏览器内运行 · 预置 8 条示例数据 · 下载为模拟过程，改动只保存在当前浏览器</span>
    <span class="ml-auto flex shrink-0 items-center gap-1">
      <a
        href="../"
        class="inline-flex h-6 items-center gap-1 rounded px-1.5 font-medium underline-offset-2 hover:bg-amber-500/10 hover:underline"
      >
        返回官网
        <ArrowUpRight class="size-3" />
      </a>
      <button
        type="button"
        class="inline-flex h-6 items-center gap-1 rounded px-1.5 font-medium underline-offset-2 hover:bg-amber-500/10 hover:underline focus-visible:outline-2 focus-visible:outline-offset-1"
        title="恢复 8 条初始示例数据"
        @click="resetDemo"
      >
        <RotateCcw class="size-3" />
        重置示例
      </button>
    </span>
  </div>
</template>
