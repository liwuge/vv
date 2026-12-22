<script setup lang="ts">
import { computed } from 'vue'
import { CircleAlert, Trash2 } from '@lucide/vue'
import { useUiStore } from '@/stores/ui'
import { useDownloadsStore } from '@/stores/downloads'
import BaseDialog from '@/components/ui/BaseDialog.vue'
import UiButton from '@/components/ui/UiButton.vue'

const ui = useUiStore()
const downloads = useDownloadsStore()

const activeDownload = computed(() =>
  ui.deleteTarget ? Boolean(downloads.activeJobForItem(ui.deleteTarget.id)) : false,
)
</script>

<template>
  <BaseDialog
    :open="Boolean(ui.deleteTarget)"
    title="从资料库移除？"
    description="只移除资料库条目与浏览记录，不会删除硬盘中的本地文件。"
    size="sm"
    :icon="Trash2"
    @update:open="(open) => !open && ui.cancelDelete()"
  >
    <template v-if="ui.deleteTarget">
      <p class="text-[13px] leading-6 text-foreground">
        确定移除「<span class="font-semibold">{{ ui.deleteTarget.title }}</span>」吗？
      </p>
      <div class="mt-3 flex items-start gap-2 rounded-[6px] border border-amber-500/25 bg-amber-500/6 px-3 py-2.5 text-[12px] leading-5 text-amber-700 dark:text-amber-300">
        <CircleAlert class="mt-0.5 size-3.5 shrink-0" />
        <div class="min-w-0 space-y-1">
          <p v-if="activeDownload">正在进行的下载任务会取消，但不会影响其他项目。</p>
          <p>已下载到硬盘的文件和文件夹会保持不变；此操作无法在 VV 内撤销。</p>
        </div>
      </div>
    </template>
    <template #footer>
      <UiButton variant="outline" @click="ui.cancelDelete()">保留项目</UiButton>
      <UiButton variant="destructive" data-vv-confirm-delete @click="ui.confirmDelete()">
        <Trash2 class="size-3.5" />
        移除项目
      </UiButton>
    </template>
  </BaseDialog>
</template>
