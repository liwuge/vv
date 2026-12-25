<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { CircleAlert, LoaderCircle, Trash2 } from '@lucide/vue'
import { useUiStore } from '@/stores/ui'
import { useDownloadsStore } from '@/stores/downloads'
import { useHiddenStore } from '@/stores/hidden'
import { errorMessage } from '@/lib/utils'
import BaseDialog from '@/components/ui/BaseDialog.vue'
import UiButton from '@/components/ui/UiButton.vue'

const ui = useUiStore()
const downloads = useDownloadsStore()
const hiddenStore = useHiddenStore()

// Destructive choice is always opt-in and is reset every time a different item is opened.
const deleteLocalFile = ref(false)
const deleting = ref(false)
const deleteError = ref('')

const activeDownload = computed(() =>
  ui.deleteTarget ? Boolean(downloads.activeJobForItem(ui.deleteTarget.id)) : false,
)
const localPath = computed(() => ui.deleteTarget?.localPath?.trim() || '')
const hiddenTarget = computed(() => {
  const target = ui.deleteTarget
  return Boolean(target && (target.hidden || ui.isHiddenItem(target.id)))
})
const description = computed(() => {
  if (hiddenTarget.value) {
    return localPath.value
      ? '从隐藏项目中永久移除，可选择是否同时删除已下载的本地文件。'
      : '从隐藏项目中永久移除，删除后无法恢复。'
  }
  return localPath.value
    ? '移除资料库条目与浏览记录，可选择是否同时删除已下载的本地文件。'
    : '只移除资料库条目与浏览记录。'
})

watch(
  () => ui.deleteTarget?.id,
  () => {
    deleteLocalFile.value = false
    deleting.value = false
    deleteError.value = ''
  },
)

async function confirmDelete(): Promise<void> {
  if (deleting.value) return
  deleting.value = true
  deleteError.value = ''
  try {
    const removed = await ui.confirmDelete(deleteLocalFile.value)
    if (!removed && ui.deleteTarget) {
      deleteError.value = hiddenTarget.value
        ? hiddenStore.error || '无法删除隐藏项目，请重试。'
        : '无法删除本地文件，项目未移除。请重试。'
    }
  } catch (error) {
    deleteError.value = errorMessage(error)
  } finally {
    deleting.value = false
  }
}
</script>

<template>
  <BaseDialog
    :open="Boolean(ui.deleteTarget)"
    :title="hiddenTarget ? '永久删除隐藏项目？' : '从资料库移除？'"
    :description="description"
    size="sm"
    :icon="Trash2"
    @update:open="(open) => !open && !deleting && ui.cancelDelete()"
  >
    <template v-if="ui.deleteTarget">
      <p class="text-[13px] leading-6 text-foreground">
        <template v-if="hiddenTarget">
          确定永久删除已隐藏项目「<span class="font-semibold">{{ ui.deleteTarget.title }}</span>」吗？
        </template>
        <template v-else>
          确定移除「<span class="font-semibold">{{ ui.deleteTarget.title }}</span>」吗？
        </template>
      </p>
      <label
        v-if="localPath"
        class="mt-3 flex cursor-pointer items-start gap-2.5 rounded-[6px] border border-border bg-muted/25 px-3 py-2.5"
      >
        <input
          v-model="deleteLocalFile"
          type="checkbox"
          class="mt-0.5 size-4 shrink-0 accent-primary"
          :disabled="deleting"
          data-vv-delete-local-file
        />
        <span class="min-w-0">
          <span class="block text-[12.5px] font-medium leading-5 text-foreground">同时删除已下载的本地文件</span>
          <span
            class="mt-1 block break-all font-mono text-[11px] leading-[17px] text-muted-foreground"
            :title="localPath"
          >{{ localPath }}</span>
          <span class="mt-1 block text-[11.5px] leading-[18px] text-destructive">文件会从磁盘删除，无法恢复。</span>
        </span>
      </label>
      <div class="mt-3 flex items-start gap-2 rounded-[6px] border border-amber-500/25 bg-amber-500/6 px-3 py-2.5 text-[12px] leading-5 text-amber-700 dark:text-amber-300">
        <CircleAlert class="mt-0.5 size-3.5 shrink-0" />
        <div class="min-w-0 space-y-1">
          <p v-if="activeDownload">正在进行的下载任务会取消，但不会影响其他项目。</p>
          <p v-if="hiddenTarget">此操作会从隐藏项目中永久删除该条目，无法恢复{{ !deleteLocalFile && localPath ? '；已下载的本地文件会保留' : '' }}。</p>
          <p v-else>此操作无法在 VV 内撤销{{ !deleteLocalFile && localPath ? '；已下载的本地文件会保留' : '' }}。</p>
        </div>
      </div>
      <p v-if="deleteError" class="mt-3 break-words text-[11.5px] text-destructive" role="alert" data-vv-delete-error>{{ deleteError }}</p>
    </template>
    <template #footer>
      <UiButton variant="outline" :disabled="deleting" @click="ui.cancelDelete()">保留项目</UiButton>
      <UiButton variant="destructive" data-vv-confirm-delete :disabled="deleting" @click="confirmDelete()">
        <LoaderCircle v-if="deleting" class="size-3.5 animate-spin" />
        <Trash2 v-else class="size-3.5" />
        {{ deleting ? (hiddenTarget ? '删除中…' : '移除中…') : hiddenTarget ? '永久删除' : '移除项目' }}
      </UiButton>
    </template>
  </BaseDialog>
</template>
