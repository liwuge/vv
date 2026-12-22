<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import {
  ArrowDownToLine,
  CircleAlert,
  CircleCheck,
  Folder,
  LoaderCircle,
  RefreshCw,
  Trash2,
} from '@lucide/vue'
import type { DownloadJob, DownloadStatus } from '@/lib/types'
import { SOURCE_META } from '@/lib/sources'
import { clampPercent, formatBytes, formatSavedAt, formatSpeed } from '@/lib/utils'
import { getBackend } from '@/lib/backend'
import { useUiStore } from '@/stores/ui'
import { useDownloadsStore } from '@/stores/downloads'
import { useLibraryStore } from '@/stores/library'
import { useToastStore } from '@/stores/toast'
import BaseDialog from '@/components/ui/BaseDialog.vue'
import UiButton from '@/components/ui/UiButton.vue'
import SourceIcon from '@/components/ui/SourceIcon.vue'

type QueueTab = 'all' | 'active' | 'finished'

const ui = useUiStore()
const downloads = useDownloadsStore()
const library = useLibraryStore()
const toast = useToastStore()
const backend = getBackend()

const tab = ref<QueueTab>('all')
const deleteConfirmId = ref<string | null>(null)
const removingId = ref<string | null>(null)

watch(
  () => ui.queueOpen,
  (open) => {
    if (open) {
      tab.value = 'all'
      deleteConfirmId.value = null
    }
  },
)

const activeJobs = computed(() =>
  downloads.jobs.filter((job) => job.status === 'queued' || job.status === 'downloading'),
)
const finishedJobs = computed(() => downloads.jobs.filter((job) => !downloads.activeIds.has(job.id)))
const visibleJobs = computed(() => {
  if (tab.value === 'active') return activeJobs.value
  if (tab.value === 'finished') return finishedJobs.value
  return downloads.jobs
})

const tabs = computed(() => [
  { id: 'all' as QueueTab, label: '全部', count: downloads.jobs.length },
  { id: 'active' as QueueTab, label: '进行中', count: activeJobs.value.length },
  { id: 'finished' as QueueTab, label: '已结束', count: finishedJobs.value.length },
])

function statusLabel(status: DownloadStatus): string {
  switch (status) {
    case 'queued':
      return '排队中'
    case 'downloading':
      return '下载中'
    case 'completed':
      return '已完成'
    case 'failed':
      return '失败'
    case 'cancelled':
      return '已取消'
  }
}

function statusClass(status: DownloadStatus): string {
  if (status === 'completed') return 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
  if (status === 'failed') return 'bg-destructive/10 text-destructive'
  if (status === 'cancelled') return 'bg-amber-500/10 text-amber-700 dark:text-amber-400'
  return 'bg-primary/10 text-primary'
}

function percentOf(job: DownloadJob): number {
  if (job.status === 'completed') return 100
  if (!job.totalBytes || job.totalBytes <= 0) return job.status === 'downloading' ? 4 : 0
  return clampPercent((job.bytesDownloaded / job.totalBytes) * 100)
}

function etaOf(job: DownloadJob): string {
  if (!job.speedBps || job.speedBps <= 0 || !job.totalBytes) return ''
  const seconds = Math.max(0, Math.round((job.totalBytes - job.bytesDownloaded) / job.speedBps))
  if (seconds < 60) return `${seconds} 秒`
  if (seconds < 3600) return `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`
  return `${Math.floor(seconds / 3600)} 小时 ${Math.floor((seconds % 3600) / 60)} 分`
}

function isActive(job: DownloadJob): boolean {
  return job.status === 'queued' || job.status === 'downloading'
}

function retryOf(job: DownloadJob): boolean {
  if (!job.itemId) return false
  const item = library.getItem(job.itemId)
  return Boolean(item && (item.sourceUrl || item.downloadUrl))
}

function sourceLabel(source: string): string {
  return SOURCE_META[source as keyof typeof SOURCE_META]?.label || '自定义来源'
}

async function retry(job: DownloadJob): Promise<void> {
  if (!job.itemId) return
  const item = library.getItem(job.itemId)
  if (!item) {
    toast.error('对应的资料库项目已不存在')
    return
  }
  await ui.downloadItem(item)
}

async function remove(job: DownloadJob): Promise<void> {
  deleteConfirmId.value = null
  await downloads.remove(job.id)
}

function askDeleteFile(job: DownloadJob): void {
  if (removingId.value) return
  deleteConfirmId.value = deleteConfirmId.value === job.id ? null : job.id
}

async function removeLocalFile(job: DownloadJob): Promise<void> {
  if (removingId.value) return
  removingId.value = job.id
  try {
    const removed = await downloads.remove(job.id, true)
    if (removed) {
      deleteConfirmId.value = null
      toast.success('任务记录和本地文件已移除')
    }
  } finally {
    removingId.value = null
  }
}

async function reveal(job: DownloadJob): Promise<void> {
  if (!job.destPath) {
    toast.info('这个任务没有本地文件路径')
    return
  }
  try {
    await backend.revealPath(job.destPath)
  } catch (error) {
    toast.error(error, '无法打开文件位置')
  }
}

function openItem(job: DownloadJob): void {
  if (!job.itemId) return
  if (!library.getItem(job.itemId)) {
    toast.info('对应的资料库项目已不存在')
    return
  }
  ui.closeQueue()
  ui.openDetail(job.itemId)
}

async function clearFinished(): Promise<void> {
  if (!finishedJobs.value.length) return
  const allRemoved = await downloads.clearFinished()
  if (allRemoved) toast.success('已清除结束的下载任务')
}

function close(): void {
  ui.closeQueue()
}
</script>

<template>
  <BaseDialog
    :open="ui.queueOpen"
    title="下载队列"
    description="查看传输进度、取消任务并管理已保存的文件。队列会在本次使用期间持续保留。"
    size="lg"
    :icon="ArrowDownToLine"
    @update:open="(value) => !value && close()"
  >
    <div class="space-y-4">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="inline-flex items-center gap-0.5 rounded-[6px] border border-border bg-muted/40 p-0.5" role="tablist" aria-label="下载任务筛选">
          <button
            v-for="entry in tabs"
            :key="entry.id"
            type="button"
            role="tab"
            :aria-selected="tab === entry.id"
            class="inline-flex h-7 items-center gap-1.5 rounded-[4px] px-2.5 text-[12px] font-medium transition-colors"
            :class="tab === entry.id ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'"
            @click="tab = entry.id"
          >
            {{ entry.label }}
            <span class="font-mono text-[10.5px] tabular-nums opacity-65">{{ entry.count }}</span>
          </button>
        </div>
        <UiButton v-if="finishedJobs.length" variant="ghost" size="sm" @click="clearFinished()">
          <Trash2 class="size-3.5" />
          清除已结束
        </UiButton>
      </div>

      <div v-if="!visibleJobs.length" class="flex flex-col items-center rounded-[7px] border border-dashed border-border bg-muted/20 px-6 py-11 text-center">
        <div class="mb-3 flex size-11 items-center justify-center rounded-[7px] border border-border bg-card text-muted-foreground shadow-sm">
          <ArrowDownToLine class="size-5 stroke-[1.5]" />
        </div>
        <p class="text-[13px] font-medium text-foreground">
          {{ downloads.jobs.length ? (tab === 'active' ? '当前没有进行中的下载' : '还没有已结束的任务') : '下载队列为空' }}
        </p>
        <p class="mt-1 max-w-[330px] text-[12px] leading-[19px] text-muted-foreground">
          {{ downloads.jobs.length ? '切换上方筛选可以查看其他任务。' : '在媒体卡片或详情页点击下载，任务和实时进度会出现在这里。' }}
        </p>
      </div>

      <ul v-else class="space-y-2.5">
        <li v-for="job in visibleJobs" :key="job.id" class="rounded-[7px] border border-border bg-card p-3 shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
          <div class="flex items-start gap-3">
            <div class="flex size-9 shrink-0 items-center justify-center rounded-[5px] border border-border bg-muted/40 text-muted-foreground">
              <SourceIcon :source="job.source" class="size-4" />
            </div>
            <div class="min-w-0 flex-1">
              <div class="flex flex-wrap items-start justify-between gap-1.5">
                <p class="min-w-0 break-all text-[12.5px] font-semibold leading-[19px] text-foreground">{{ job.suggestedName }}</p>
                <span class="inline-flex shrink-0 items-center gap-1 rounded-[4px] px-1.5 py-0.5 text-[10.5px] font-medium" :class="statusClass(job.status)">
                  <LoaderCircle v-if="isActive(job)" class="size-3 animate-spin" />
                  <CircleCheck v-else-if="job.status === 'completed'" class="size-3" />
                  <CircleAlert v-else-if="job.status === 'failed'" class="size-3" />
                  {{ statusLabel(job.status) }}
                </span>
              </div>
              <p class="mt-1 truncate text-[11px] text-muted-foreground">
                {{ sourceLabel(job.source) }} · {{ job.kind === 'magnet' ? '磁力任务' : job.kind === 'ytdlp' ? 'X 视频' : 'HTTP 下载' }} · {{ formatSavedAt(job.createdAt) }}
              </p>
            </div>
          </div>

          <div class="mt-2.5 pl-0 sm:pl-12">
            <template v-if="isActive(job)">
              <div class="flex items-center gap-2">
                <div class="h-1.5 flex-1 overflow-hidden rounded-full bg-secondary">
                  <div class="h-full rounded-full bg-primary transition-[width] duration-300" :style="{ width: `${percentOf(job)}%` }" />
                </div>
                <span class="w-10 shrink-0 text-right font-mono text-[11px] font-medium tabular-nums text-foreground">{{ Math.round(percentOf(job)) }}%</span>
              </div>
              <div class="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                <span>
                  {{ job.totalBytes ? `${formatBytes(job.bytesDownloaded)} / ${formatBytes(job.totalBytes)}` : job.bytesDownloaded ? formatBytes(job.bytesDownloaded) : '等待开始' }}
                </span>
                <span v-if="job.speedBps">{{ formatSpeed(job.speedBps) }}</span>
                <span v-if="etaOf(job)">剩余约 {{ etaOf(job) }}</span>
              </div>
            </template>

            <template v-else-if="job.status === 'completed'">
              <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                <span>共 {{ formatBytes(job.totalBytes || job.bytesDownloaded) }}</span>
                <span v-if="job.destPath" class="min-w-0 max-w-full truncate font-mono" :title="job.destPath">{{ job.destPath }}</span>
              </div>
            </template>

            <template v-else>
              <p class="text-[11.5px] leading-[17px]" :class="job.status === 'failed' ? 'text-destructive' : 'text-amber-700 dark:text-amber-400'">
                {{ job.error || (job.status === 'cancelled' ? '任务已被取消，可以重新开始下载。' : '下载未能完成。') }}
              </p>
            </template>

            <div class="mt-2.5 flex flex-wrap items-center gap-1.5">
              <UiButton v-if="isActive(job)" variant="outline" size="sm" @click="downloads.cancel(job.id)">
                取消下载
              </UiButton>
              <UiButton v-else-if="job.status === 'completed' && job.destPath" variant="outline" size="sm" @click="reveal(job)">
                <Folder class="size-3" />
                打开文件位置
              </UiButton>
              <UiButton v-if="!isActive(job) && retryOf(job) && job.status !== 'completed'" variant="outline" size="sm" @click="retry(job)">
                <RefreshCw class="size-3" />
                重新下载
              </UiButton>
              <UiButton v-if="job.itemId" variant="ghost" size="sm" @click="openItem(job)">
                查看项目
              </UiButton>
              <UiButton
                v-if="job.status === 'completed' && job.destPath"
                variant="ghost"
                size="sm"
                class="text-muted-foreground hover:text-destructive"
                :disabled="Boolean(removingId)"
                :aria-expanded="deleteConfirmId === job.id"
                :aria-controls="`delete-file-${job.id}`"
                @click="askDeleteFile(job)"
              >
                <Trash2 class="size-3" />
                删除文件
              </UiButton>
              <UiButton v-if="!isActive(job)" variant="ghost" size="sm" class="ml-auto text-muted-foreground hover:text-destructive" :disabled="Boolean(removingId)" @click="remove(job)">
                <Trash2 class="size-3" />
                移除任务
              </UiButton>
            </div>

            <div
              v-if="deleteConfirmId === job.id && job.status === 'completed' && job.destPath"
              :id="`delete-file-${job.id}`"
              role="alertdialog"
              :aria-labelledby="`delete-file-title-${job.id}`"
              class="mt-2 rounded-[6px] border border-destructive/25 bg-destructive/5 px-3 py-2.5"
            >
              <p :id="`delete-file-title-${job.id}`" class="text-[12px] font-medium text-foreground">永久删除这个本地文件？</p>
              <p class="mt-1 break-all font-mono text-[11px] leading-[17px] text-muted-foreground">{{ job.destPath }}</p>
              <p class="mt-1 text-[11.5px] leading-[17px] text-muted-foreground">任务记录会一并移除，文件不会进入废纸篓。资料库中的其他项目不受影响。</p>
              <div class="mt-2 flex items-center justify-end gap-1.5">
                <UiButton variant="outline" size="sm" :disabled="Boolean(removingId)" @click="deleteConfirmId = null">
                  保留文件
                </UiButton>
                <UiButton variant="destructive" size="sm" :disabled="Boolean(removingId)" @click="removeLocalFile(job)">
                  <LoaderCircle v-if="removingId === job.id" class="size-3 animate-spin" />
                  {{ removingId === job.id ? '删除中…' : '确认删除' }}
                </UiButton>
              </div>
            </div>
          </div>
        </li>
      </ul>
    </div>

    <template #footer>
      <span class="mr-auto text-[11.5px] text-muted-foreground">
        <template v-if="activeJobs.length">正在处理 {{ activeJobs.length }} 个任务</template>
        <template v-else>队列当前空闲</template>
      </span>
      <UiButton variant="outline" @click="close()">关闭</UiButton>
    </template>
  </BaseDialog>
</template>
