<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import {
  ArrowDownToLine,
  CircleAlert,
  CircleCheck,
  Folder,
  Gauge,
  LoaderCircle,
  MapPin,
  RefreshCw,
  Trash2,
} from '@lucide/vue'
import type { DownloadJob, DownloadStatus, NetworkInfo, NetworkRoute, SourceId } from '@/lib/types'
import { buildDownloadGroups, type DownloadGroup } from '@/lib/download-groups'
import { SOURCE_META } from '@/lib/sources'
import { clampPercent, errorMessage, formatBytes, formatSavedAt, formatSpeed } from '@/lib/utils'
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

const groups = computed(() => buildDownloadGroups(downloads.jobs, (itemId) => downloads.itemTitle(itemId)))
const activeGroups = computed(() => groups.value.filter((group) => group.activeJobs.length > 0))
const finishedGroups = computed(() => groups.value.filter((group) => group.activeJobs.length === 0))
const visibleGroups = computed(() => {
  if (tab.value === 'active') return activeGroups.value
  if (tab.value === 'finished') return finishedGroups.value
  return groups.value
})
const activeJobs = computed(() =>
  downloads.jobs.filter((job) => job.status === 'queued' || job.status === 'downloading'),
)

const tabs = computed(() => [
  { id: 'all' as QueueTab, label: '全部', count: groups.value.length },
  { id: 'active' as QueueTab, label: '进行中', count: activeGroups.value.length },
  { id: 'finished' as QueueTab, label: '已结束', count: finishedGroups.value.length },
])

const NETWORK_REFRESH_MS = 25_000

const networkInfo = ref<NetworkInfo | null>(null)
const networkError = ref<string | null>(null)
const networkLoading = ref(false)
let networkTimer: ReturnType<typeof setInterval> | null = null
let networkRequestSeq = 0

const totalSpeedBps = computed(() =>
  activeJobs.value.reduce(
    (total, job) => total + (Number.isFinite(job.speedBps) ? Math.max(0, job.speedBps) : 0),
    0,
  ),
)
const totalSpeedLabel = computed(() => formatSpeed(totalSpeedBps.value) || '0 B/s')

// Prefer the newest job that is actually downloading; fall back to the newest active job.
const networkSource = computed<SourceId | null>(() => {
  if (!ui.queueOpen || !activeJobs.value.length) return null
  return (
    activeJobs.value.find((job) => job.status === 'downloading')?.source ??
    activeJobs.value[0]?.source ??
    null
  )
})

const networkMessage = computed(() => {
  if (networkError.value) return networkError.value
  if (networkInfo.value && !networkInfo.value.reachable) return networkInfo.value.error || '网络探测失败'
  return null
})

const networkState = computed<'checking' | 'ok' | 'error'>(() => {
  if (networkMessage.value) return 'error'
  if (networkInfo.value?.reachable) return 'ok'
  return 'checking'
})

const networkStateLabel = computed(() =>
  networkState.value === 'ok' ? '网络正常' : networkState.value === 'error' ? '网络异常' : '检测中',
)

const networkLatencyLabel = computed(() => {
  const latency = networkInfo.value?.latencyMs
  if (networkState.value !== 'ok' || latency == null) return ''
  return `延迟 ${latency} ms`
})

const networkRouteLabel = computed(() => {
  const route = networkInfo.value?.route
  return route ? routeLabel(route) : ''
})

const networkRegionLabel = computed(() => {
  if (networkInfo.value?.region) return networkInfo.value.region
  return networkState.value === 'checking' ? '获取中…' : '未知地区'
})

function routeLabel(route: NetworkRoute): string {
  if (route === 'direct') return '直连'
  if (route === 'proxy') return '代理'
  return '系统'
}

function stopNetworkTimer(): void {
  if (networkTimer !== null) {
    clearInterval(networkTimer)
    networkTimer = null
  }
}

function startNetworkTimer(): void {
  stopNetworkTimer()
  networkTimer = setInterval(() => {
    void refreshNetworkInfo()
  }, NETWORK_REFRESH_MS)
}

function resetNetworkInfo(): void {
  networkRequestSeq += 1
  networkInfo.value = null
  networkError.value = null
  networkLoading.value = false
  stopNetworkTimer()
}

async function refreshNetworkInfo(): Promise<void> {
  const source = networkSource.value
  if (!source) return
  const requestId = ++networkRequestSeq
  networkLoading.value = true
  try {
    const info = await backend.getNetworkInfo(source)
    if (requestId !== networkRequestSeq) return
    networkInfo.value = info
    networkError.value = null
  } catch (error) {
    if (requestId !== networkRequestSeq) return
    networkInfo.value = null
    networkError.value = errorMessage(error) || '网络探测失败'
  } finally {
    if (requestId === networkRequestSeq) networkLoading.value = false
  }
}

watch(
  networkSource,
  (source) => {
    resetNetworkInfo()
    if (!source) return
    void refreshNetworkInfo()
    startNetworkTimer()
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  networkRequestSeq += 1
  stopNetworkTimer()
})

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

function groupActive(group: DownloadGroup): boolean {
  return group.activeJobs.length > 0
}

function groupPercent(group: DownloadGroup): number {
  return clampPercent(group.percent)
}

function etaOfGroup(group: DownloadGroup): string {
  if (!group.speedBps || group.speedBps <= 0 || !group.totalBytes) return ''
  const seconds = Math.max(0, Math.round((group.totalBytes - group.bytesDownloaded) / group.speedBps))
  if (seconds < 60) return `${seconds} 秒`
  if (seconds < 3600) return `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`
  return `${Math.floor(seconds / 3600)} 小时 ${Math.floor((seconds % 3600) / 60)} 分`
}

function kindLabel(group: DownloadGroup): string {
  if (group.gallery) return '项目原图下载'
  if (group.kind === 'magnet') return 'BitTorrent 下载'
  if (group.kind === 'ytdlp') return 'yt-dlp 下载'
  if (group.kind === 'telegram') return 'Telegram 下载'
  return 'HTTP 下载'
}

function sourceLabel(source: string): string {
  return SOURCE_META[source as keyof typeof SOURCE_META]?.label || '自定义来源'
}

function completedPaths(group: DownloadGroup): string[] {
  const paths: string[] = []
  const seen = new Set<string>()
  for (const job of group.allJobs) {
    if (job.status !== 'completed' || !job.destPath || seen.has(job.destPath)) continue
    seen.add(job.destPath)
    paths.push(job.destPath)
  }
  return paths
}

function retryable(group: DownloadGroup): boolean {
  if (!group.itemId) return false
  const item = library.getItem(group.itemId)
  return Boolean(item && (item.sourceUrl || item.downloadUrl))
}

async function retryGroup(group: DownloadGroup): Promise<void> {
  if (!group.itemId) return
  const item = library.getItem(group.itemId)
  if (!item) {
    toast.error('对应的资料库项目已不存在')
    return
  }
  if (group.gallery) await ui.downloadGalleryItem(item, { retry: true })
  else await ui.downloadItem(item)
}

async function cancelGroup(group: DownloadGroup): Promise<void> {
  if (!group.activeJobs.length) return
  await Promise.all(group.activeJobs.map((job) => downloads.cancel(job.id)))
}

async function removeGroup(group: DownloadGroup): Promise<void> {
  if (removingId.value) return
  deleteConfirmId.value = null
  removingId.value = group.key
  try {
    for (const job of [...group.allJobs]) await downloads.remove(job.id)
  } finally {
    removingId.value = null
  }
}

function askDeleteFile(group: DownloadGroup): void {
  if (removingId.value) return
  deleteConfirmId.value = deleteConfirmId.value === group.key ? null : group.key
}

async function removeLocalFiles(group: DownloadGroup): Promise<void> {
  if (removingId.value) return
  removingId.value = group.key
  try {
    let allRemoved = true
    for (const job of [...group.allJobs]) {
      const removed = await downloads.remove(job.id, job.status === 'completed' && Boolean(job.destPath))
      if (!removed) allRemoved = false
    }
    if (allRemoved) {
      deleteConfirmId.value = null
      toast.success(group.gallery ? '项目下载任务和本地原图已移除' : '任务记录和本地文件已移除')
    }
  } finally {
    removingId.value = null
  }
}

async function revealGroup(group: DownloadGroup): Promise<void> {
  const path = completedPaths(group)[0]
  if (!path) {
    toast.info('这个项目没有本地文件路径')
    return
  }
  try {
    await backend.revealPath(path)
  } catch (error) {
    toast.error(error, '无法打开文件位置')
  }
}

function openItem(group: DownloadGroup): void {
  if (!group.itemId) return
  if (!library.getItem(group.itemId)) {
    toast.info('对应的资料库项目已不存在')
    return
  }
  ui.closeQueue()
  ui.openDetail(group.itemId)
}

async function clearFinished(): Promise<void> {
  if (!finishedGroups.value.length) return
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
      <section
        v-if="activeJobs.length"
        data-vv-network-panel
        aria-label="下载网络状态"
        class="rounded-[7px] border border-border bg-muted/25 px-3 py-2"
      >
        <div class="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11.5px] leading-[17px]">
          <div class="flex items-center gap-1.5">
            <Gauge class="size-3.5 text-primary" aria-hidden="true" />
            <span class="text-muted-foreground">合计下载速度</span>
            <span data-vv-network-speed class="font-mono font-medium tabular-nums text-foreground">{{ totalSpeedLabel }}</span>
          </div>
          <span class="hidden h-3.5 w-px bg-border sm:block" aria-hidden="true" />
          <div class="flex items-center gap-1.5" role="status" aria-live="polite">
            <LoaderCircle v-if="networkState === 'checking'" class="size-3.5 animate-spin text-muted-foreground" aria-hidden="true" />
            <CircleCheck v-else-if="networkState === 'ok'" class="size-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
            <CircleAlert v-else class="size-3.5 text-destructive" aria-hidden="true" />
            <span
              data-vv-network-state
              class="font-medium"
              :class="networkState === 'ok' ? 'text-emerald-700 dark:text-emerald-400' : networkState === 'error' ? 'text-destructive' : 'text-muted-foreground'"
            >{{ networkStateLabel }}</span>
            <span v-if="networkLatencyLabel" class="font-mono tabular-nums text-muted-foreground">{{ networkLatencyLabel }}</span>
            <span
              v-if="networkRouteLabel"
              data-vv-network-route
              class="rounded-[4px] border border-border bg-card px-1.5 text-[10px] font-medium leading-[16px] text-muted-foreground"
              :title="`当前网络线路：${networkRouteLabel}`"
            >{{ networkRouteLabel }}</span>
          </div>
          <UiButton
            variant="ghost"
            size="sm"
            class="ml-auto h-6 px-2 text-[11px]"
            data-vv-network-refresh
            :aria-busy="networkLoading"
            aria-label="刷新网络信息"
            @click="refreshNetworkInfo()"
          >
            <RefreshCw class="size-3" :class="{ 'animate-spin': networkLoading }" aria-hidden="true" />
            刷新
          </UiButton>
        </div>
        <div class="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border/60 pt-1.5 text-[11.5px] leading-[17px]">
          <span class="inline-flex min-w-0 items-center gap-1.5">
            <MapPin class="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            <span class="shrink-0 text-muted-foreground">IP 归属地区</span>
            <span data-vv-network-region class="min-w-0 break-all font-medium text-foreground">{{ networkRegionLabel }}</span>
          </span>
          <span v-if="networkInfo?.ip" data-vv-network-ip class="font-mono text-[10.5px] text-muted-foreground">{{ networkInfo.ip }}</span>
          <span class="text-[10.5px] text-muted-foreground/75">来源 myip.ipip.net</span>
        </div>
        <p v-if="networkMessage" data-vv-network-error class="mt-1 text-[11px] leading-[17px] text-destructive">{{ networkMessage }}</p>
      </section>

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
        <UiButton v-if="finishedGroups.length" variant="ghost" size="sm" @click="clearFinished()">
          <Trash2 class="size-3.5" />
          清除已结束
        </UiButton>
      </div>

      <div v-if="!visibleGroups.length" class="flex flex-col items-center rounded-[7px] border border-dashed border-border bg-muted/20 px-6 py-11 text-center">
        <div class="mb-3 flex size-11 items-center justify-center rounded-[7px] border border-border bg-card text-muted-foreground shadow-sm">
          <ArrowDownToLine class="size-5 stroke-[1.5]" />
        </div>
        <p
          class="text-[13px] font-medium text-foreground"
          :title="downloads.jobs.length ? '切换上方筛选可以查看其他任务' : '在媒体卡片或详情页点击下载，任务和实时进度会出现在这里'"
        >
          {{ groups.length ? (tab === 'active' ? '当前没有进行中的下载' : '还没有已结束的任务') : '下载队列为空' }}
        </p>
      </div>

      <ul v-else class="space-y-2.5">
        <li
          v-for="group in visibleGroups"
          :key="group.key"
          data-vv-queue-group
          :data-group-kind="group.gallery ? 'gallery' : 'job'"
          class="rounded-[7px] border border-border bg-card p-3 shadow-[0_1px_2px_rgba(0,0,0,0.03)]"
        >
          <div class="flex items-start gap-3">
            <div class="flex size-9 shrink-0 items-center justify-center rounded-[5px] border border-border bg-muted/40 text-muted-foreground">
              <SourceIcon :source="group.source" class="size-4" />
            </div>
            <div class="min-w-0 flex-1">
              <div class="flex flex-wrap items-start justify-between gap-1.5">
                <p class="min-w-0 break-all text-[12.5px] font-semibold leading-[19px] text-foreground" data-vv-queue-title>{{ group.title }}</p>
                <span class="inline-flex shrink-0 items-center gap-1 rounded-[4px] px-1.5 py-0.5 text-[10.5px] font-medium" :class="statusClass(group.status)">
                  <LoaderCircle v-if="groupActive(group)" class="size-3 animate-spin" />
                  <CircleCheck v-else-if="group.status === 'completed'" class="size-3" />
                  <CircleAlert v-else-if="group.status === 'failed'" class="size-3" />
                  {{ statusLabel(group.status) }}
                </span>
              </div>
              <p class="mt-1 truncate text-[11px] text-muted-foreground">
                {{ sourceLabel(group.source) }} · {{ kindLabel(group) }} · {{ formatSavedAt(group.createdAt) }}
              </p>
            </div>
          </div>
          <div class="mt-2.5 pl-0 sm:pl-12">
            <template v-if="groupActive(group)">
              <div class="flex items-center gap-2">
                <div class="h-1.5 flex-1 overflow-hidden rounded-full bg-secondary">
                  <div class="h-full rounded-full bg-primary transition-[width] duration-300" :style="{ width: `${groupPercent(group)}%` }" />
                </div>
                <span class="w-10 shrink-0 text-right font-mono text-[11px] font-medium tabular-nums text-foreground">{{ Math.round(groupPercent(group)) }}%</span>
              </div>
              <div class="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                <span v-if="group.gallery" data-vv-group-progress-count>已保存 {{ group.completedCount }} / {{ group.totalCount }} 张</span>
                <span>
                  {{ group.totalBytes ? `${formatBytes(group.bytesDownloaded)} / ${formatBytes(group.totalBytes)}` : group.bytesDownloaded ? formatBytes(group.bytesDownloaded) : group.metadataPending ? '正在获取磁力元数据…' : '等待开始' }}
                </span>
                <span data-vv-job-speed>下载速度 {{ formatSpeed(group.speedBps) || '—' }}</span>
                <span v-if="etaOfGroup(group)">剩余约 {{ etaOfGroup(group) }}</span>
              </div>
            </template>
            <template v-else-if="group.status === 'completed'">
              <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                <span v-if="group.gallery">共 {{ group.totalCount }} 张原图 · {{ formatBytes(group.totalBytes || group.bytesDownloaded) }}</span>
                <span v-else>共 {{ formatBytes(group.totalBytes || group.bytesDownloaded) }}</span>
                <span v-if="completedPaths(group)[0]" class="min-w-0 max-w-full truncate font-mono" :title="completedPaths(group)[0]">{{ completedPaths(group)[0] }}</span>
                <span v-if="group.gallery && completedPaths(group).length > 1">等 {{ completedPaths(group).length }} 个文件</span>
              </div>
            </template>
            <template v-else>
              <p class="text-[11.5px] leading-[17px]" :class="group.status === 'failed' ? 'text-destructive' : 'text-amber-700 dark:text-amber-400'">
                {{ group.error || (group.status === 'cancelled' ? (group.gallery ? '项目下载已取消，可以重新开始下载。' : '任务已被取消，可以重新开始下载。') : (group.gallery ? `还有 ${group.totalCount - group.completedCount} 张原图未能下载。` : '下载未能完成。')) }}
              </p>
              <p v-if="group.gallery" class="mt-1 text-[11px] text-muted-foreground">
                已保存 {{ group.completedCount }} / {{ group.totalCount }} 张原图
              </p>
            </template>
            <div class="mt-2.5 flex flex-wrap items-center gap-1.5">
              <UiButton v-if="groupActive(group)" variant="outline" size="sm" @click="cancelGroup(group)">
                取消下载
              </UiButton>
              <UiButton v-if="!groupActive(group) && completedPaths(group).length" variant="outline" size="sm" @click="revealGroup(group)">
                <Folder class="size-3" />
                打开文件位置
              </UiButton>
              <UiButton v-if="!groupActive(group) && retryable(group) && group.status !== 'completed'" variant="outline" size="sm" @click="retryGroup(group)">
                <RefreshCw class="size-3" />
                重新下载
              </UiButton>
              <UiButton v-if="group.itemId" variant="ghost" size="sm" @click="openItem(group)">
                查看项目
              </UiButton>
              <UiButton
                v-if="!groupActive(group) && completedPaths(group).length"
                variant="ghost"
                size="sm"
                class="text-muted-foreground hover:text-destructive"
                :disabled="Boolean(removingId)"
                :aria-expanded="deleteConfirmId === group.key"
                :aria-controls="`delete-file-${group.key}`"
                @click="askDeleteFile(group)"
              >
                <Trash2 class="size-3" />
                删除文件
              </UiButton>
              <UiButton v-if="!groupActive(group)" variant="ghost" size="sm" class="ml-auto text-muted-foreground hover:text-destructive" :disabled="Boolean(removingId)" @click="removeGroup(group)">
                <Trash2 class="size-3" />
                移除任务
              </UiButton>
            </div>
            <div
              v-if="deleteConfirmId === group.key && !groupActive(group) && completedPaths(group).length"
              :id="`delete-file-${group.key}`"
              role="alertdialog"
              :aria-labelledby="`delete-file-title-${group.key}`"
              class="mt-2 rounded-[6px] border border-destructive/25 bg-destructive/5 px-3 py-2.5"
            >
              <p :id="`delete-file-title-${group.key}`" class="text-[12px] font-medium text-foreground">
                {{ group.gallery ? '永久删除这个项目的全部本地原图？' : '永久删除这个本地文件？' }}
              </p>
              <template v-if="group.gallery">
                <div class="mt-1 max-h-24 space-y-0.5 overflow-y-auto break-all font-mono text-[11px] leading-[17px] text-muted-foreground">
                  <p v-for="path in completedPaths(group)" :key="path">{{ path }}</p>
                </div>
                <p class="mt-1 text-[11.5px] leading-[17px] text-muted-foreground">任务记录会一并移除，这 {{ completedPaths(group).length }} 个文件不会进入废纸篓。资料库中的其他项目不受影响。</p>
              </template>
              <template v-else>
                <p class="mt-1 break-all font-mono text-[11px] leading-[17px] text-muted-foreground">{{ completedPaths(group)[0] }}</p>
                <p class="mt-1 text-[11.5px] leading-[17px] text-muted-foreground">任务记录会一并移除，文件不会进入废纸篓。资料库中的其他项目不受影响。</p>
              </template>
              <div class="mt-2 flex items-center justify-end gap-1.5">
                <UiButton variant="outline" size="sm" :disabled="Boolean(removingId)" @click="deleteConfirmId = null">
                  保留文件
                </UiButton>
                <UiButton variant="destructive" size="sm" :disabled="Boolean(removingId)" @click="removeLocalFiles(group)">
                  <LoaderCircle v-if="removingId === group.key" class="size-3 animate-spin" />
                  {{ removingId === group.key ? '删除中…' : '确认删除' }}
                </UiButton>
              </div>
            </div>
          </div>
        </li>
      </ul>
    </div>

    <template #footer>
      <span class="mr-auto text-[11.5px] text-muted-foreground">
        <template v-if="activeGroups.length">正在处理 {{ activeGroups.length }} 个项目</template>
        <template v-else>队列当前空闲</template>
      </span>
      <UiButton variant="outline" @click="close()">关闭</UiButton>
    </template>
  </BaseDialog>
</template>