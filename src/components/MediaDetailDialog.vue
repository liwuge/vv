<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import {
  CircleAlert,
  CircleCheck,
  Clock,
  Copy,
  Download,
  ExternalLink,
  Film,
  Folder,
  LoaderCircle,
  Pencil,
  Play,
  RefreshCw,
  Trash2,
  Users,
} from '@lucide/vue'
import type { DownloadJob, MediaItem } from '@/lib/types'
import { SOURCE_META, downloadableVideoUrl, isImageOnlyMedia, isInstagramSourceUrl, isXStatusUrl, isYtDlpSourceUrl, parseMagnet } from '@/lib/sources'
import { clampPercent, formatBytes, formatDuration, formatSavedAt, formatSpeed } from '@/lib/utils'
import { useUiStore } from '@/stores/ui'
import { useDownloadsStore } from '@/stores/downloads'
import { useLibraryStore } from '@/stores/library'
import { useToastStore } from '@/stores/toast'
import BaseDialog from '@/components/ui/BaseDialog.vue'
import UiButton from '@/components/ui/UiButton.vue'
import SourceIcon from '@/components/ui/SourceIcon.vue'

const ui = useUiStore()
const downloads = useDownloadsStore()
const library = useLibraryStore()
const toast = useToastStore()

const item = computed(() => ui.selectedItem)
const coverFailed = ref(false)
const deleting = ref(false)
const deleteStage = ref(false)
const deleteError = ref('')

const playable = computed(() => (item.value ? Boolean(ui.playableUrlFor(item.value)) : false))
const activeJob = computed(() => (item.value ? downloads.activeJobForItem(item.value.id) : undefined))
const latestJob = computed(() => (item.value ? downloads.jobs.find((job) => job.itemId === item.value?.id) : undefined))
const progressJob = computed(() => activeJob.value ?? latestJob.value)
const imageOnly = computed(() => (item.value ? isImageOnlyMedia(item.value) : false))
const canDownload = computed(() => {
  const current = item.value
  if (!current) return false
  const ytDlpCapable =
    isXStatusUrl(current.sourceUrl) ||
    isInstagramSourceUrl(current.sourceUrl) ||
    isYtDlpSourceUrl(current.sourceUrl) ||
    ['instagram', 'ytdlp'].includes(current.source)
  return Boolean(
    parseMagnet(current.sourceUrl) ||
      parseMagnet(current.downloadUrl || '') ||
      downloadableVideoUrl(current) ||
      (ytDlpCapable && !imageOnly.value),
  )
})
const magnetOnly = computed(() => {
  const current = item.value
  if (!current) return false
  return Boolean(parseMagnet(current.sourceUrl) || parseMagnet(current.downloadUrl || ''))
})
const hasExternal = computed(() => Boolean(item.value && /^https?:\/\//i.test(item.value.sourceUrl)))

watch(
  () => item.value?.id,
  () => {
    coverFailed.value = false
    deleting.value = false
    deleteStage.value = false
    deleteError.value = ''
  },
)

function resetDialogState(): void {
  deleteError.value = ''
  deleting.value = false
  deleteStage.value = false
}

function close(): void {
  resetDialogState()
  ui.closeDetail()
}

function jobPercent(job: DownloadJob): number {
  if (job.status === 'completed') return 100
  if (!job.totalBytes || job.totalBytes <= 0) return job.status === 'downloading' ? 4 : 0
  return clampPercent((job.bytesDownloaded / job.totalBytes) * 100)
}

function jobMinutes(job: DownloadJob): string {
  if (!job.totalBytes || !job.speedBps || job.speedBps <= 0) return ''
  const remaining = Math.max(0, job.totalBytes - job.bytesDownloaded)
  const seconds = Math.round(remaining / job.speedBps)
  if (seconds < 60) return `约 ${seconds} 秒`
  const minutes = Math.round(seconds / 60)
  return `约 ${minutes} 分钟`
}

function jobTitle(job: DownloadJob): string {
  if (job.status === 'queued') return '排队等待下载'
  if (job.status === 'downloading') return magnetOnly.value ? '正在保存磁力任务' : '正在下载到本地'
  if (job.status === 'completed') return '已保存到本地'
  if (job.status === 'failed') return '上次下载未完成'
  return '下载已取消'
}

function playFromDetail(): void {
  if (!item.value || !playable.value) return
  const id = item.value.id
  resetDialogState()
  ui.closeDetail()
  ui.openPlayer(id)
}

function editFromDetail(): void {
  if (!item.value) return
  const id = item.value.id
  resetDialogState()
  ui.closeDetail()
  ui.openEditor(id)
}

async function viewQueue(): Promise<void> {
  resetDialogState()
  ui.closeDetail()
  ui.openQueue()
}

async function remove(): Promise<void> {
  if (!item.value) return
  deleting.value = true
  deleteError.value = ''
  try {
    await library.removeItem(item.value.id)
    toast.success('已从资料库删除该项目')
    resetDialogState()
    ui.closeDetail()
  } catch (error) {
    deleteError.value = error instanceof Error ? error.message : '删除失败'
  } finally {
    deleting.value = false
  }
}
</script>

<template>
  <BaseDialog
    :open="ui.detailOpen && Boolean(item)"
    :title="item?.title || '项目详情'"
    :description="item ? `${SOURCE_META[item.source].label} · 入库于 ${formatSavedAt(item.addedAt)}` : undefined"
    size="lg"
    :icon="Film"
    @update:open="(value) => !value && close()"
  >
    <div v-if="item" class="space-y-5">
      <div class="grid grid-cols-1 gap-4 sm:grid-cols-[220px_minmax(0,1fr)]">
        <div class="relative aspect-video w-full overflow-hidden rounded-[7px] border border-border bg-muted sm:w-[220px]">
          <img
            v-if="item.coverUrl && !coverFailed"
            :src="item.coverUrl"
            :alt="`${item.title} 封面`"
            class="size-full object-cover"
            @error="coverFailed = true"
          />
          <div v-else class="flex size-full items-center justify-center bg-gradient-to-br from-primary/18 via-muted to-muted text-muted-foreground">
            <Film class="size-8 opacity-60" />
          </div>
          <div class="absolute inset-x-2 bottom-2 flex items-end justify-between gap-2">
            <span class="inline-flex items-center gap-1 rounded-[4px] bg-black/55 px-1.5 py-0.5 text-[10.5px] font-medium text-white backdrop-blur-sm">
              <SourceIcon :source="item.source" class="size-3" />
              {{ SOURCE_META[item.source].label }}
            </span>
            <span v-if="item.durationSec" class="rounded-[4px] bg-black/55 px-1.5 py-0.5 font-mono text-[10.5px] text-white backdrop-blur-sm">
              {{ formatDuration(item.durationSec) }}
            </span>
          </div>
        </div>

        <div class="min-w-0">
          <div class="mb-2 flex flex-wrap items-center gap-1.5">
            <span v-if="playable" class="inline-flex items-center gap-1 rounded-[4px] bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
              <circle class="size-1.5 rounded-full bg-emerald-500" />
              可播放
            </span>
            <span v-else class="inline-flex items-center gap-1 rounded-[4px] bg-secondary px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
              仅保存链接
            </span>
            <span v-if="item.localPath" class="inline-flex items-center gap-1 rounded-[4px] bg-sky-500/10 px-2 py-0.5 text-[11px] font-medium text-sky-700 dark:text-sky-400">
              <CircleCheck class="size-3" />
              本地已缓存
            </span>
          </div>

          <p v-if="item.description" class="text-[12.5px] leading-[20px] text-foreground/85">{{ item.description }}</p>
          <p v-else class="text-[12.5px] leading-[20px] text-muted-foreground">暂无简介，可通过编辑补充。</p>

          <dl class="mt-3.5 grid grid-cols-[56px_minmax(0,1fr)] gap-x-2 gap-y-2 text-[12px]">
            <dt class="text-muted-foreground">作者</dt>
            <dd class="min-w-0 break-words text-foreground">{{ item.author || '—' }}</dd>

            <dt class="text-muted-foreground">年份</dt>
            <dd class="text-foreground">{{ item.year || '—' }}</dd>

            <dt class="inline-flex items-center gap-1 text-muted-foreground"><Users class="size-3" />出演</dt>
            <dd class="min-w-0">
              <div v-if="item.performers.length" class="flex flex-wrap gap-1">
                <span v-for="name in item.performers" :key="name" class="rounded-[4px] bg-secondary px-1.5 py-0.5 text-[11px] font-medium text-secondary-foreground">{{ name }}</span>
              </div>
              <span v-else class="text-muted-foreground">—</span>
            </dd>

            <dt class="text-muted-foreground">标签</dt>
            <dd class="min-w-0">
              <div v-if="item.tags.length" class="flex flex-wrap gap-1">
                <span v-for="tag in item.tags" :key="tag" class="rounded-[4px] bg-primary/10 px-1.5 py-0.5 text-[11px] font-medium text-primary">#{{ tag }}</span>
              </div>
              <span v-else class="text-muted-foreground">—</span>
            </dd>
          </dl>
        </div>
      </div>

      <div>
        <div class="flex flex-wrap gap-2">
          <UiButton class="min-w-[112px]" :disabled="!playable" :title="playable ? '打开内置播放器' : '尚未解析到播放地址'" @click="playFromDetail()">
            <Play class="size-3.5 fill-current" />
            播放
          </UiButton>
          <UiButton v-if="activeJob" variant="outline" @click="viewQueue()">
            <LoaderCircle class="size-3.5 animate-spin" />
            查看进度
          </UiButton>
          <UiButton v-else-if="canDownload && !item.localPath" variant="outline" @click="ui.downloadItem(item)">
            <Download class="size-3.5" />
            {{ magnetOnly ? '保存磁力' : '下载' }}
          </UiButton>
          <UiButton variant="outline" :disabled="Boolean(ui.resolvingId)" @click="editFromDetail()">
            <Pencil class="size-3.5" />
            编辑
          </UiButton>
          <UiButton variant="outline" :disabled="Boolean(ui.resolvingId)" @click="ui.refreshItem(item.id)">
            <LoaderCircle v-if="ui.resolvingId === item.id" class="size-3.5 animate-spin" />
            <RefreshCw v-else class="size-3.5" />
            刷新来源
          </UiButton>
        </div>
        <p v-if="!playable && imageOnly" class="mt-2 text-[11.5px] leading-[17px] text-muted-foreground" data-vv-image-only-note>
          这是图片帖：已保存封面与元数据；当前版本不支持图片下载或浏览相册。
        </p>
        <p v-else-if="!playable" class="mt-2 text-[11.5px] leading-[17px] text-muted-foreground">
          该条目还没有可用的媒体地址。可尝试“刷新来源”，或先把文件下载到本地。
        </p>
      </div>

      <div v-if="progressJob" class="rounded-[6px] border border-border bg-muted/30 p-3">
        <div class="flex items-start justify-between gap-3">
          <div class="flex min-w-0 items-center gap-2 text-[12px] font-medium text-foreground">
            <LoaderCircle v-if="progressJob.status === 'queued' || progressJob.status === 'downloading'" class="size-3.5 shrink-0 animate-spin text-primary" />
            <CircleCheck v-else-if="progressJob.status === 'completed'" class="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
            <CircleAlert v-else class="size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
            <span class="truncate">{{ jobTitle(progressJob) }}</span>
          </div>
          <span v-if="progressJob.status === 'downloading'" class="shrink-0 font-mono text-[11.5px] font-medium text-foreground">{{ Math.round(jobPercent(progressJob)) }}%</span>
        </div>
        <div class="mt-2 h-1.5 overflow-hidden rounded-full bg-secondary">
          <div
            class="h-full rounded-full transition-[width] duration-300"
            :class="progressJob.status === 'completed' ? 'bg-emerald-500' : progressJob.status === 'failed' || progressJob.status === 'cancelled' ? 'bg-amber-500' : 'bg-primary'"
            :style="{ width: `${jobPercent(progressJob)}%` }"
          />
        </div>
        <div class="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
          <span v-if="progressJob.totalBytes">{{ formatBytes(progressJob.bytesDownloaded) }} / {{ formatBytes(progressJob.totalBytes) }}</span>
          <span v-else-if="progressJob.bytesDownloaded">{{ formatBytes(progressJob.bytesDownloaded) }}</span>
          <span v-if="progressJob.status === 'downloading' && progressJob.speedBps">{{ formatSpeed(progressJob.speedBps) }}</span>
          <span v-if="progressJob.status === 'downloading' && jobMinutes(progressJob)" class="inline-flex items-center gap-1"><Clock class="size-3" />{{ jobMinutes(progressJob) }}</span>
          <span v-if="progressJob.status === 'completed' && progressJob.destPath" class="min-w-0 truncate font-mono">{{ progressJob.destPath }}</span>
        </div>
        <p v-if="progressJob.error" class="mt-2 break-words text-[11.5px] leading-[17px] text-destructive">{{ progressJob.error }}</p>
        <div class="mt-2.5 flex flex-wrap gap-2">
          <UiButton v-if="progressJob.status === 'queued' || progressJob.status === 'downloading'" variant="outline" size="sm" @click="downloads.cancel(progressJob.id)">
            取消下载
          </UiButton>
          <UiButton v-else-if="(progressJob.status === 'failed' || progressJob.status === 'cancelled') && canDownload" variant="outline" size="sm" @click="ui.downloadItem(item)">
            <RefreshCw class="size-3" />
            重试下载
          </UiButton>
          <UiButton v-if="item.localPath" variant="outline" size="sm" @click="ui.revealItem(item)">
            <Folder class="size-3" />
            在文件夹中显示
          </UiButton>
        </div>
      </div>

      <div class="rounded-[6px] border border-border">
        <div class="flex items-center justify-between border-b border-border/70 px-3 py-2">
          <h3 class="text-[11px] font-semibold tracking-[0.07em] text-muted-foreground uppercase">来源与媒体</h3>
          <div class="flex items-center gap-1">
            <UiButton v-if="item.sourceUrl" variant="ghost" size="sm" @click="ui.copySource(item)">
              <Copy class="size-3" />
              复制链接
            </UiButton>
            <UiButton v-if="hasExternal" variant="ghost" size="sm" @click="ui.openExternalItem(item)">
              <ExternalLink class="size-3" />
              打开来源
            </UiButton>
          </div>
        </div>
        <dl class="divide-y divide-border/60 text-[11.5px]">
          <div class="grid grid-cols-[82px_minmax(0,1fr)] gap-2 px-3 py-2">
            <dt class="text-muted-foreground">来源地址</dt>
            <dd class="min-w-0 break-all font-mono leading-[17px] text-foreground/85">{{ item.sourceUrl || '—' }}</dd>
          </div>
          <div v-if="item.playbackUrl" class="grid grid-cols-[82px_minmax(0,1fr)] gap-2 px-3 py-2">
            <dt class="text-muted-foreground">播放地址</dt>
            <dd class="min-w-0 break-all font-mono leading-[17px] text-foreground/85">{{ item.playbackUrl }}</dd>
          </div>
          <div v-if="item.downloadUrl" class="grid grid-cols-[82px_minmax(0,1fr)] gap-2 px-3 py-2">
            <dt class="text-muted-foreground">下载地址</dt>
            <dd class="min-w-0 break-all font-mono leading-[17px] text-foreground/85">{{ item.downloadUrl }}</dd>
          </div>
          <div v-if="item.localPath" class="grid grid-cols-[82px_minmax(0,1fr)] gap-2 px-3 py-2">
            <dt class="text-muted-foreground">本地文件</dt>
            <dd class="min-w-0 break-all font-mono leading-[17px] text-foreground/85">{{ item.localPath }}</dd>
          </div>
        </dl>
      </div>

      <div v-if="deleteStage" class="rounded-[6px] border border-destructive/25 bg-destructive/5 px-3 py-3">
        <p class="text-[12px] leading-[18px] text-foreground">确定从资料库删除“{{ item.title }}”吗？已下载到本地的文件不会被删除。</p>
        <p v-if="deleteError" class="mt-1 text-[11.5px] text-destructive">{{ deleteError }}</p>
        <div class="mt-2.5 flex justify-end gap-2">
          <UiButton variant="outline" size="sm" :disabled="deleting" @click="deleteStage = false">保留项目</UiButton>
          <UiButton variant="destructive" size="sm" :disabled="deleting" @click="remove()">
            <LoaderCircle v-if="deleting" class="size-3 animate-spin" />
            <Trash2 v-else class="size-3" />
            {{ deleting ? '删除中…' : '确认删除' }}
          </UiButton>
        </div>
      </div>
    </div>

    <template #footer>
      <UiButton v-if="!deleteStage" variant="ghost" class="mr-auto text-muted-foreground hover:text-destructive" :disabled="deleting" @click="deleteStage = true">
        <Trash2 class="size-3.5" />
        删除项目
      </UiButton>
      <UiButton variant="outline" @click="close()">关闭</UiButton>
    </template>
  </BaseDialog>
</template>
