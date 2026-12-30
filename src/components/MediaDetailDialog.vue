<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import {
  CircleAlert,
  CircleCheck,
  Clock,
  Copy,
  Download,
  EyeOff,
  ExternalLink,
  Film,
  Folder,
  Images,
  LoaderCircle,
  Maximize2,
  Pencil,
  Play,
  RefreshCw,
  RotateCw,
  Trash2,
  Users,
} from '@lucide/vue'
import Hls from 'hls.js'
import type { DownloadJob, MediaItem, VideoLoadMode } from '@/lib/types'
import {
  SOURCE_META,
  canDownloadMediaItem,
  isHlsUrl,
  isImageOnlyMedia,
  parseMagnet,
} from '@/lib/sources'
import { clampPercent, errorMessage, formatBytes, formatDuration, formatSavedAt, formatSpeed } from '@/lib/utils'
import { galleryDownloadSummary, isDownloadActive, type DownloadGroup } from '@/lib/download-groups'
import { galleryImagesOf } from '@/lib/gallery-download'
import { fittedVideoStyle, rotateClockwise, type QuarterTurn } from '@/lib/media-rotation'
import { clearVideoHandoff, setVideoHandoff } from '@/lib/video-handoff'
import { getBackend } from '@/lib/backend'
import { useUiStore } from '@/stores/ui'
import { useDownloadsStore } from '@/stores/downloads'
import { useSettingsStore } from '@/stores/settings'
import { useToastStore } from '@/stores/toast'
import { useHiddenStore } from '@/stores/hidden'
import { useViewerStore } from '@/stores/viewer'
import { useMediaCacheStore } from '@/stores/mediaCache'
import { DEMO_MODE } from '@/lib/demo'
import BaseDialog from '@/components/ui/BaseDialog.vue'
import UiButton from '@/components/ui/UiButton.vue'
import SourceIcon from '@/components/ui/SourceIcon.vue'
import VideoControlBar from '@/components/VideoControlBar.vue'

const ui = useUiStore()
const downloads = useDownloadsStore()
const settings = useSettingsStore()
const toast = useToastStore()
const hidden = useHiddenStore()
const viewer = useViewerStore()
const mediaCache = useMediaCacheStore()
const backend = getBackend()
const readonly = ui.backendKind === 'remote'

const item = computed(() => ui.selectedItem)
const isHidden = computed(() =>
  Boolean(
    item.value && (item.value.hidden || hidden.items.some((entry) => entry.id === item.value?.id)),
  ),
)
const isTauri = computed(() => typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window)
const coverFailed = ref(false)
const coverSrc = computed(() => {
  const url = item.value?.coverUrl
  if (!url) return ''
  return mediaCache.srcFor(url) || url
})
function gallerySrc(url: string): string {
  return mediaCache.srcFor(url) || url
}
const downloadStartError = ref('')
const galleryDownloadStarting = ref(false)
const galleryCancelling = ref(false)

const playable = computed(() => (item.value ? Boolean(ui.playableUrlFor(item.value)) : false))
const imageOnly = computed(() => (item.value ? isImageOnlyMedia(item.value) : false))
const galleryImages = computed<string[]>(() => (item.value ? galleryImagesOf(item.value) : []))
const galleryGroup = computed<DownloadGroup | undefined>(() => {
  const current = item.value
  if (!current || !galleryImages.value.length) return undefined
  return galleryDownloadSummary(downloads.jobs, current.id, () => current.title)
})
const activeJob = computed(() => (item.value ? downloads.activeJobForItem(item.value.id) : undefined))
const latestJob = computed(() => (item.value ? downloads.jobs.find((job) => job.itemId === item.value?.id && job.kind !== 'gallery') : undefined))
const progressJob = computed(() => {
  if (activeJob.value && activeJob.value.kind !== 'gallery') return activeJob.value
  if (galleryGroup.value) return undefined
  return latestJob.value
})
const canDownload = computed(() => (item.value ? canDownloadMediaItem(item.value) : false))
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
  },
)

watch(coverSrc, () => {
  // A cached cover can become available after the remote image already errored; retry it.
  coverFailed.value = false
})

watch(
  () => [ui.detailOpen, item.value?.id] as const,
  ([open]) => {
    if (!open || !item.value) return
    void mediaCache.prepareItem(item.value)
  },
  { immediate: true },
)

function resetDialogState(): void {
  downloadStartError.value = ''
}

function close(): void {
  resetDialogState()
  ui.closeDetail()
}

function isFetchingMagnetMetadata(job: DownloadJob): boolean {
  return job.kind === 'magnet' && job.status === 'downloading' && !(job.totalBytes && job.totalBytes > 0) && job.bytesDownloaded === 0
}

function jobPercent(job: DownloadJob): number {
  if (job.status === 'completed') return 100
  if (isFetchingMagnetMetadata(job)) return 0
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
  if (job.status === 'downloading') {
    if (isFetchingMagnetMetadata(job)) return '正在获取磁力元数据…'
    return magnetOnly.value ? '正在通过 BitTorrent 下载' : '正在下载到本地'
  }
  if (job.status === 'completed') return '已保存到本地'
  if (job.status === 'failed') return '上次下载未完成'
  return '下载已取消'
}

function galleryPercent(group: DownloadGroup): number {
  if (group.status === 'completed') return 100
  if (!group.totalBytes || group.totalBytes <= 0) return group.status === 'downloading' ? 4 : 0
  return clampPercent(group.percent)
}

function galleryMinutes(group: DownloadGroup): string {
  if (!group.totalBytes || !group.speedBps || group.speedBps <= 0) return ''
  const remaining = Math.max(0, group.totalBytes - group.bytesDownloaded)
  const seconds = Math.round(remaining / group.speedBps)
  if (seconds < 60) return `约 ${seconds} 秒`
  const minutes = Math.round(seconds / 60)
  return `约 ${minutes} 分钟`
}

function galleryTitle(group: DownloadGroup): string {
  if (group.status === 'queued') return '排队等待下载项目原图'
  if (group.status === 'downloading') return '正在下载项目原图'
  if (group.status === 'completed') return '项目原图已全部保存到本地'
  if (group.status === 'failed') return '项目原图下载未完成'
  return '项目原图下载已取消'
}

function galleryGroupError(group: DownloadGroup): string {
  if (group.status !== 'failed') return ''
  return group.error || `还有 ${group.totalCount - group.completedCount} 张原图未能下载`
}

const galleryDestFolder = computed(() => {
  const first = galleryGroup.value?.destPaths[0] || ''
  if (!first) return ''
  const cut = Math.max(first.lastIndexOf('/'), first.lastIndexOf('\\'))
  return cut >= 0 ? first.slice(0, cut + 1) : first
})

function openViewerImage(index: number): void {
  const current = item.value
  const url = galleryImages.value[index]
  if (!current || !url) return
  const viewerIndex = galleryImages.value.slice(0, index).filter((entry) => /^https?:\/\//i.test(entry.trim())).length
  if (!/^https?:\/\//i.test(url.trim())) return
  viewer.openImages(current, viewerIndex)
}

function playFromDetail(): void {
  if (!item.value || !playable.value) return
  const current = item.value
  const id = current.id
  const video = inlineVideoEl.value
  if (video && inlineActivated.value && !inlineError.value && inlineRawUrl.value) {
    // 小窗已经把同一个 <video>（以及 Hls.js 实例）准备好了：移交给全屏播放器，
    // 不重建元素、不重设 src、不调用 load()，保留播放进度和旋转角度。
    const raw = inlineRawUrl.value
    const local = inlineIsLocalSource(raw)
    const playbackKind: 'hls' | 'http' | 'local' = local ? 'local' : isHlsUrl(raw) ? 'hls' : 'http'
    setVideoHandoff({
      itemId: id,
      video,
      hls: inlineHls,
      playbackKind,
      originalUrl: raw,
      resolvedUrl: inlineResolvedUrl.value || raw,
      rotation: inlineRotation.value,
      shouldPlay: !video.paused || inlineLoading.value,
      loading: inlineLoading.value,
    })
    inlineHandedOff = true
    inlineHls = null
  }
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

/** Ask the hidden store to hide this item (setup/unlock flow when needed). */
async function hideFromDetail(): Promise<void> {
  const current = item.value
  if (!current) return
  resetDialogState()
  // Close the detail dialog first so only the setup/unlock dialog is stacked
  // on screen; the hidden store closes it again after a successful hide.
  ui.closeDetail()
  await hidden.requestHide(current)
}


const inlineVideoEl = ref<HTMLVideoElement | null>(null)
const inlineLoading = ref(false)
const inlineError = ref('')
const inlineActivated = ref(false)
let inlineHls: Hls | null = null
let inlineHandedOff = false
let inlineSetupToken = 0
const inlineResolvedUrl = ref('')
const inlineRotation = ref<QuarterTurn>(0)
const inlineStageEl = ref<HTMLElement | null>(null)
const inlineStageSize = ref({ width: 0, height: 0 })
let inlineStageObserver: ResizeObserver | null = null

const inlineRawUrl = computed(() => {
  const current = item.value
  if (!current || !playable.value || imageOnly.value) return ''
  if (isTauri.value && current.localPath) return current.localPath
  return ui.playableUrlFor(current) || ''
})

/** 默认（click）只在显式点击后才把 <video> 挂载并设置 src。 */
const inlineLoadMode = computed<VideoLoadMode>(() =>
  settings.settings.videoLoadMode === 'detail' ? 'detail' : 'click',
)
const inlineWaitingForClick = computed(
  () => Boolean(inlineRawUrl.value) && inlineLoadMode.value === 'click' && !inlineActivated.value,
)
const inlineVideoStyle = computed(() =>
  fittedVideoStyle(inlineRotation.value, inlineStageSize.value.width, inlineStageSize.value.height),
)

function measureInlineStage(): void {
  const el = inlineStageEl.value
  if (!el) return
  const rect = el.getBoundingClientRect()
  const width = Math.round(el.clientWidth || rect.width)
  const height = Math.round(el.clientHeight || rect.height)
  if (width > 0 && height > 0 && (inlineStageSize.value.width !== width || inlineStageSize.value.height !== height)) {
    inlineStageSize.value = { width, height }
  }
}

watch(inlineStageEl, (el) => {
  inlineStageObserver?.disconnect()
  inlineStageObserver = null
  if (el && typeof ResizeObserver !== 'undefined') {
    inlineStageObserver = new ResizeObserver(measureInlineStage)
    inlineStageObserver.observe(el)
  }
  void nextTick(measureInlineStage)
})

function rotateInlineVideo(): void {
  measureInlineStage()
  inlineRotation.value = rotateClockwise(inlineRotation.value)
}

function inlineIsLocalSource(url: string): boolean {
  return /^(file:\/\/|\/|[A-Za-z]:[\\/]|\.{1,2}\/)/.test(url)
}

function teardownInlineVideo(): void {
  if (inlineHls) {
    inlineHls.destroy()
    inlineHls = null
  }
  const video = inlineVideoEl.value
  if (video) {
    video.pause()
    video.removeAttribute('src')
    video.load()
  }
}

function resetInlineState(): void {
  inlineLoading.value = false
  inlineError.value = ''
  inlineResolvedUrl.value = ''
}

async function setupInlineVideo(autoPlay = false): Promise<void> {
  if (!inlineActivated.value && inlineLoadMode.value !== 'detail') return
  const token = ++inlineSetupToken
  teardownInlineVideo()
  resetInlineState()

  const current = item.value
  if (!ui.detailOpen || !current) return
  const raw = inlineRawUrl.value
  if (!raw) return

  const hlsKind = isHlsUrl(raw)
  const local = inlineIsLocalSource(raw)
  if (local && !isTauri.value) {
    inlineError.value = '这是保存在本机的文件，浏览器预览无法直接读取。'
    return
  }

  await nextTick()
  if (token !== inlineSetupToken) return
  const video = inlineVideoEl.value
  if (!video) return

  inlineLoading.value = true
  try {
    if (hlsKind) {
      let proxied = raw
      try {
        proxied = await backend.getHlsProxyUrl(raw, current.source, current.sourceUrl)
      } catch (cause) {
        if (token !== inlineSetupToken) return
        inlineLoading.value = false
        inlineError.value = `无法获取 HLS 代理地址：${errorMessage(cause)}`
        return
      }
      if (token !== inlineSetupToken) return
      inlineResolvedUrl.value = proxied
      const nativeHls = video.canPlayType('application/vnd.apple.mpegurl') !== ''
      if (!nativeHls && Hls.isSupported()) {
        const instance = new Hls({ enableWorker: true, capLevelToPlayerSize: true })
        inlineHls = instance
        instance.on(Hls.Events.ERROR, (_event, data) => {
          if (!data.fatal || token !== inlineSetupToken) return
          inlineLoading.value = false
          if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
            inlineError.value = '网络错误：无法加载 HLS 视频流。地址可能已失效或不允许跨域访问。'
          } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
            inlineError.value = 'HLS 视频解码失败。可以重试，或改用内置播放器打开。'
          } else {
            inlineError.value = 'HLS 播放器无法继续读取该视频流。'
          }
          inlineHls?.destroy()
          inlineHls = null
        })
        instance.on(Hls.Events.MANIFEST_PARSED, () => {
          if (token !== inlineSetupToken) return
          inlineLoading.value = false
          if (autoPlay) void startInlinePlayback(video, token)
        })
        instance.loadSource(proxied)
        instance.attachMedia(video)
        return
      }
      if (nativeHls) {
        video.src = proxied
        video.load()
        if (autoPlay) void startInlinePlayback(video, token)
        return
      }
      inlineLoading.value = false
      inlineError.value = '当前 WebView 不支持 HLS 播放，请在支持 HLS 的浏览器或桌面端中打开。'
      return
    }

    let src = raw
    if (local && isTauri.value) {
      const { convertFileSrc } = await import('@tauri-apps/api/core')
      if (token !== inlineSetupToken) return
      let localPath = raw.startsWith('file://') ? decodeURIComponent(new URL(raw).pathname) : raw
      localPath = (await backend.resolveLocalMedia?.(localPath)) ?? localPath
      if (token !== inlineSetupToken) return
      src = convertFileSrc(localPath)
    }
    if (token !== inlineSetupToken) return
    inlineResolvedUrl.value = src
    video.src = src
    video.load()
    if (autoPlay) void startInlinePlayback(video, token)
  } catch (cause) {
    if (token !== inlineSetupToken) return
    inlineLoading.value = false
    inlineError.value = `视频初始化失败：${errorMessage(cause)}`
  }
}

function onInlineVideoError(): void {
  if (!item.value || inlineError.value) return
  inlineLoading.value = false
  const code = inlineVideoEl.value?.error?.code
  if (code === 2) inlineError.value = '网络错误：视频地址无法访问，或服务器拒绝了跨域读取。'
  else if (code === 3) inlineError.value = '视频解码失败：文件可能损坏，或编码格式不受当前环境支持。'
  else if (code === 4) inlineError.value = '无法播放：这个地址不是可播放的视频，或该格式不受支持。'
  else inlineError.value = '视频加载失败，请检查地址是否仍然有效。'
  if (inlineHls) {
    inlineHls.destroy()
    inlineHls = null
  }
}

async function startInlinePlayback(video: HTMLVideoElement, token: number): Promise<void> {
  if (token !== inlineSetupToken) return
  try {
    await video.play()
  } catch (cause) {
    if (token !== inlineSetupToken || inlineError.value) return
    const name = cause && typeof cause === 'object' && 'name' in cause ? String((cause as { name?: unknown }).name) : ''
    if (name === 'AbortError') return
    if (name === 'NotAllowedError') {
      // Browsers can still block audible playback after a click; muted playback
      // degrades gracefully without requiring another click. The controls can unmute.
      video.muted = true
      try {
        await video.play()
        if (token === inlineSetupToken) {
          toast.info('浏览器限制了有声自动播放，已静音开始播放；可在视频控制条中开启声音')
        }
      } catch {
        // Leave the native controls visible so the user can start playback manually.
      }
      return
    }
    inlineLoading.value = false
    inlineError.value = `视频播放失败：${errorMessage(cause)}`
  }
}

async function activateInlineVideo(): Promise<void> {
  if (inlineActivated.value || !inlineRawUrl.value) return
  inlineActivated.value = true
  await nextTick()
  if (!ui.detailOpen || !item.value || !inlineRawUrl.value) return
  await setupInlineVideo(true)
}

function retryInlineVideo(): void {
  inlineActivated.value = true
  void setupInlineVideo(true)
}

async function downloadFromDetail(): Promise<void> {
  const current = item.value
  if (!current) return
  downloadStartError.value = ''
  const result = await ui.downloadItem(current)
  if (!result.error) return
  const latest = downloads.jobs.find((job) => job.itemId === current.id && job.kind !== 'gallery')
  if (!latest || latest.status !== 'failed' || !latest.error) downloadStartError.value = result.error
}

async function downloadGalleryFromDetail(retry = false): Promise<void> {
  const current = item.value
  if (!current || galleryDownloadStarting.value) return
  downloadStartError.value = ''
  galleryDownloadStarting.value = true
  try {
    const result = await ui.downloadGalleryItem(current, { retry })
    if (result.error) downloadStartError.value = result.error
  } finally {
    galleryDownloadStarting.value = false
  }
}

async function cancelGalleryDownload(): Promise<void> {
  const activeJobs = galleryGroup.value?.activeJobs ?? []
  if (!activeJobs.length || galleryCancelling.value) return
  galleryCancelling.value = true
  try {
    await Promise.all(activeJobs.map((job) => downloads.cancel(job.id)))
  } finally {
    galleryCancelling.value = false
  }
}

async function viewQueue(): Promise<void> {
  resetDialogState()
  ui.closeDetail()
  ui.openQueue()
}

/** Close the detail dialog and hand the deletion off to the shared confirm dialog. */
function deleteFromDetail(): void {
  const current = item.value
  if (!current) return
  resetDialogState()
  ui.closeDetail()
  ui.requestDelete(current)
}

watch(
  () => [ui.detailOpen, item.value?.id, item.value?.sourceUrl, item.value?.source, inlineRawUrl.value] as const,
  async ([open]) => {
    const handedOff = inlineHandedOff
    inlineSetupToken += 1
    inlineActivated.value = false
    inlineRotation.value = 0
    inlineStageSize.value = { width: 0, height: 0 }
    downloadStartError.value = ''
    if (handedOff) {
      // The <video> now belongs to the fullscreen player; do not pause or unload it.
      inlineHls = null
      inlineVideoEl.value = null
    } else {
      teardownInlineVideo()
    }
    resetInlineState()
    if (open) {
      inlineHandedOff = false
      clearVideoHandoff()
      if (inlineLoadMode.value !== 'detail') return
      // 设置为“打开详情页时加载”时保留原有自动加载行为。
      inlineActivated.value = true
      await nextTick()
      if (!ui.detailOpen || !item.value) return
      await setupInlineVideo()
      return
    }
    // Keep a pending handoff for the fullscreen player until it adopts the video.
    if (!handedOff) clearVideoHandoff()
  },
  { immediate: true, flush: 'post' },
)

watch(inlineLoadMode, async (mode) => {
  if (mode !== 'detail' || !ui.detailOpen || !item.value || !inlineRawUrl.value) return
  if (inlineActivated.value || inlineLoading.value || inlineError.value) return
  inlineActivated.value = true
  await nextTick()
  if (!ui.detailOpen || !item.value) return
  await setupInlineVideo()
})

onBeforeUnmount(() => {
  inlineSetupToken += 1
  inlineStageObserver?.disconnect()
  inlineStageObserver = null
  teardownInlineVideo()
})
</script>

<template>
  <BaseDialog
    :open="ui.detailOpen && Boolean(item)"
    :title="item?.title || '项目详情'"
    :description="item ? `${SOURCE_META[item.source].label} · 入库于 ${formatSavedAt(item.addedAt)}` : undefined"
    size="lg"
    :icon="Film"
    :prevent-outside-dismiss="viewer.open"
    :modal="!viewer.open"
    @update:open="(value) => !value && close()"
  >
    <div v-if="item" class="space-y-5">
      <div class="grid grid-cols-1 gap-4 sm:grid-cols-[220px_minmax(0,1fr)]">
        <div class="relative aspect-video w-full overflow-hidden rounded-[7px] border border-border bg-muted sm:w-[220px]">
          <img
            v-if="item.coverUrl && !coverFailed"
            :src="coverSrc"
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
            <span
              v-if="imageOnly"
              class="inline-flex items-center gap-1 rounded-[4px] bg-secondary px-2 py-0.5 text-[11px] font-medium text-muted-foreground"
              data-vv-image-only-note
              :title="readonly ? '图片帖：点击图片放大查看' : '图片帖：点击下方图片放大查看，可下载整个项目的原图'"
            >
              <Images class="size-3" />
              图片帖
            </span>
            <span v-if="item.localPath" class="inline-flex items-center gap-1 rounded-[4px] bg-sky-500/10 px-2 py-0.5 text-[11px] font-medium text-sky-700 dark:text-sky-400">
              <CircleCheck class="size-3" />
              本地已缓存
            </span>
            <span
              v-if="isHidden"
              class="inline-flex items-center gap-1 rounded-[4px] bg-fuchsia-500/12 px-2 py-0.5 text-[11px] font-medium text-fuchsia-700 dark:text-fuchsia-300"
              data-vv-hidden-badge
            >
              <EyeOff class="size-3" />
              已隐藏
            </span>
          </div>

          <p v-if="item.description" class="text-[12.5px] leading-[20px] text-foreground/85">{{ item.description }}</p>
          <p
            v-else
            class="text-[12.5px] leading-[20px] text-muted-foreground"
            title="可通过编辑补充简介"
          >—</p>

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
          <UiButton
            class="min-w-[112px]"
            :disabled="!playable"
            :title="playable ? '打开内置播放器' : imageOnly ? '图片帖，请点击下方图片放大查看' : '尚未解析到播放地址'"
            @click="playFromDetail()"
          >
            <Play class="size-3.5 fill-current" />
            播放
          </UiButton>
          <UiButton v-if="!readonly && activeJob" variant="outline" @click="viewQueue()">
            <LoaderCircle class="size-3.5 animate-spin" />
            查看进度
          </UiButton>
          <UiButton v-else-if="!readonly && canDownload && !item.localPath" variant="outline" @click="downloadFromDetail()">
            <Download class="size-3.5" />
            {{ magnetOnly ? '下载磁力' : '下载' }}
          </UiButton>
          <UiButton
            v-else-if="!readonly && imageOnly && galleryImages.length"
            variant="outline"
            data-vv-gallery-download-all
            :disabled="galleryDownloadStarting"
            @click="downloadGalleryFromDetail()"
          >
            <LoaderCircle v-if="galleryDownloadStarting" class="size-3.5 animate-spin" />
            <Download v-else class="size-3.5" />
            下载项目原图
          </UiButton>
          <UiButton v-if="!readonly" variant="outline" :disabled="Boolean(ui.resolvingId)" @click="editFromDetail()">
            <Pencil class="size-3.5" />
            编辑
          </UiButton>
          <UiButton v-if="!readonly" variant="outline" :disabled="Boolean(ui.resolvingId)" @click="ui.refreshItem(item.id)">
            <LoaderCircle v-if="ui.resolvingId === item.id" class="size-3.5 animate-spin" />
            <RefreshCw v-else class="size-3.5" />
            刷新来源
          </UiButton>
          <UiButton
            v-if="isHidden && !readonly"
            variant="outline"
            data-vv-unhide-item
            :disabled="hidden.busy"
            @click="hidden.unhide(item.id)"
          >
            <EyeOff class="size-3.5" />
            取消隐藏
          </UiButton>
          <UiButton
            v-else-if="!DEMO_MODE && !readonly"
            variant="outline"
            data-vv-hide-item
            :disabled="hidden.busy"
            @click="hideFromDetail()"
          >
            <EyeOff class="size-3.5" />
            隐藏
          </UiButton>
        </div>
        <p
          v-if="downloadStartError"
          role="alert"
          data-vv-detail-download-error
          class="mt-2 flex items-start gap-1.5 break-words rounded-[6px] border border-destructive/30 bg-destructive/5 px-3 py-2 text-[11.5px] leading-[17px] text-destructive"
        >
          <CircleAlert class="mt-0.5 size-3.5 shrink-0" />
          <span>下载失败：{{ downloadStartError }}</span>
        </p>
      </div>

      <div
        v-if="galleryGroup && !readonly && (!activeJob || activeJob.kind === 'gallery')"
        class="rounded-[6px] border border-border bg-muted/30 p-3"
        data-vv-gallery-progress
      >
        <div class="flex items-start justify-between gap-3">
          <div class="flex min-w-0 items-center gap-2 text-[12px] font-medium text-foreground">
            <LoaderCircle v-if="galleryGroup.status === 'queued' || galleryGroup.status === 'downloading'" class="size-3.5 shrink-0 animate-spin text-primary" />
            <CircleCheck v-else-if="galleryGroup.status === 'completed'" class="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
            <CircleAlert v-else class="size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
            <span class="truncate">{{ galleryTitle(galleryGroup) }}</span>
          </div>
          <span v-if="galleryGroup.status === 'downloading' || galleryGroup.status === 'queued'" class="shrink-0 font-mono text-[11.5px] font-medium text-foreground">
            {{ Math.round(galleryPercent(galleryGroup)) }}%
          </span>
        </div>
        <div class="mt-2 h-1.5 overflow-hidden rounded-full bg-secondary">
          <div
            class="h-full rounded-full transition-[width] duration-300"
            :class="galleryGroup.status === 'completed' ? 'bg-emerald-500' : galleryGroup.status === 'failed' || galleryGroup.status === 'cancelled' ? 'bg-amber-500' : 'bg-primary'"
            :style="{ width: `${galleryPercent(galleryGroup)}%` }"
          />
        </div>
        <div class="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
          <span data-vv-gallery-progress-count>已保存 {{ galleryGroup.completedCount }} / {{ galleryGroup.totalCount }} 张</span>
          <span v-if="galleryGroup.totalBytes">{{ formatBytes(galleryGroup.bytesDownloaded) }} / {{ formatBytes(galleryGroup.totalBytes) }}</span>
          <span v-else-if="galleryGroup.bytesDownloaded">{{ formatBytes(galleryGroup.bytesDownloaded) }}</span>
          <span v-if="galleryGroup.status === 'downloading' && galleryGroup.speedBps">{{ formatSpeed(galleryGroup.speedBps) }}</span>
          <span v-if="galleryGroup.status === 'downloading' && galleryMinutes(galleryGroup)" class="inline-flex items-center gap-1"><Clock class="size-3" />{{ galleryMinutes(galleryGroup) }}</span>
          <span v-if="galleryGroup.status === 'completed' && galleryDestFolder" class="min-w-0 truncate font-mono">{{ galleryDestFolder }}</span>
        </div>
        <p v-if="galleryGroupError(galleryGroup)" role="alert" data-vv-detail-job-error class="mt-2 break-words text-[11.5px] leading-[17px] text-destructive">
          {{ galleryGroupError(galleryGroup) }}
        </p>
        <div class="mt-2.5 flex flex-wrap gap-2">
          <UiButton v-if="galleryGroup.status === 'queued' || galleryGroup.status === 'downloading'" variant="outline" size="sm" :disabled="galleryCancelling" @click="cancelGalleryDownload()">
            <LoaderCircle v-if="galleryCancelling" class="size-3 animate-spin" />
            取消下载
          </UiButton>
          <UiButton v-else-if="galleryGroup.status === 'failed' || galleryGroup.status === 'cancelled'" variant="outline" size="sm" :disabled="galleryDownloadStarting" @click="downloadGalleryFromDetail(true)">
            <RefreshCw class="size-3" />
            重试下载
          </UiButton>
          <UiButton variant="outline" size="sm" @click="viewQueue()">查看下载队列</UiButton>
        </div>
      </div>
      <div v-if="progressJob && !readonly" class="rounded-[6px] border border-border bg-muted/30 p-3">
        <div class="flex items-start justify-between gap-3">
          <div class="flex min-w-0 items-center gap-2 text-[12px] font-medium text-foreground">
            <LoaderCircle v-if="progressJob.status === 'queued' || progressJob.status === 'downloading'" class="size-3.5 shrink-0 animate-spin text-primary" />
            <CircleCheck v-else-if="progressJob.status === 'completed'" class="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
            <CircleAlert v-else class="size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
            <span class="truncate">{{ jobTitle(progressJob) }}</span>
          </div>
          <span v-if="progressJob.status === 'downloading' && !isFetchingMagnetMetadata(progressJob)" class="shrink-0 font-mono text-[11.5px] font-medium text-foreground">{{ Math.round(jobPercent(progressJob)) }}%</span>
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
          <span v-else-if="isFetchingMagnetMetadata(progressJob)" data-vv-magnet-metadata>正在连接 DHT 与公共 Tracker…</span>
          <span v-if="progressJob.status === 'downloading' && progressJob.speedBps">{{ formatSpeed(progressJob.speedBps) }}</span>
          <span v-if="progressJob.status === 'downloading' && jobMinutes(progressJob)" class="inline-flex items-center gap-1"><Clock class="size-3" />{{ jobMinutes(progressJob) }}</span>
          <span v-if="progressJob.status === 'completed' && progressJob.destPath" class="min-w-0 truncate font-mono">{{ progressJob.destPath }}</span>
        </div>
        <p v-if="progressJob.error" role="alert" data-vv-detail-job-error class="mt-2 break-words text-[11.5px] leading-[17px] text-destructive">{{ progressJob.error }}</p>
        <div class="mt-2.5 flex flex-wrap gap-2">
          <UiButton v-if="progressJob.status === 'queued' || progressJob.status === 'downloading'" variant="outline" size="sm" @click="downloads.cancel(progressJob.id)">
            取消下载
          </UiButton>
          <UiButton v-else-if="(progressJob.status === 'failed' || progressJob.status === 'cancelled') && canDownload" variant="outline" size="sm" @click="downloadFromDetail()">
            <RefreshCw class="size-3" />
            重试下载
          </UiButton>
          <UiButton v-if="item.localPath" variant="outline" size="sm" @click="ui.revealItem(item)">
            <Folder class="size-3" />
            在文件夹中显示
          </UiButton>
        </div>
      </div>

      <section v-if="galleryImages.length" data-vv-gallery class="overflow-hidden rounded-[6px] border border-border">
        <div class="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 px-3 py-2.5">
          <div class="min-w-0">
            <h3 class="text-[12px] font-semibold text-foreground">作品图集</h3>
            <p
              class="mt-0.5 text-[11px] text-muted-foreground"
              :title="readonly ? '点击放大，左右滑动查看' : '点击放大，左右滑动查看，下载项目原图'"
            >共 {{ galleryImages.length }} 张</p>
          </div>
        </div>
        <div class="grid grid-cols-2 gap-3 p-3 sm:grid-cols-3">
          <div
            v-for="(imageUrl, index) in galleryImages"
            :key="`${index}-${imageUrl}`"
            class="overflow-hidden rounded-[6px] border border-border bg-muted/40"
          >
            <button
              type="button"
              class="group relative block aspect-[3/4] w-full cursor-zoom-in overflow-hidden bg-muted text-left"
              :aria-label="`放大查看第 ${index + 1} 张图片`"
              data-vv-gallery-open
              @click="openViewerImage(index)"
            >
              <img
                :src="gallerySrc(imageUrl)"
                :alt="`${item.title} 第 ${index + 1} 张`"
                loading="lazy"
                class="size-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
              />
              <span class="absolute left-1.5 top-1.5 rounded-[4px] bg-black/60 px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-white backdrop-blur-sm">
                {{ index + 1 }} / {{ galleryImages.length }}
              </span>
              <span class="absolute right-1.5 top-1.5 inline-flex items-center gap-1 rounded-[4px] bg-black/60 px-1.5 py-0.5 text-[10.5px] font-medium text-white backdrop-blur-sm">
                <Maximize2 class="size-3" />
                放大
              </span>
            </button>
          </div>
        </div>
      </section>

      <section v-if="inlineRawUrl" data-vv-inline-video class="overflow-hidden rounded-[6px] border border-border">
        <div class="flex items-center justify-between gap-2 border-b border-border/70 px-3 py-2">
          <h3 class="text-[11px] font-semibold tracking-[0.07em] text-muted-foreground uppercase">内嵌播放</h3>
          <div class="flex items-center gap-2">
            <span v-if="inlineLoading" class="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground">
              <LoaderCircle class="size-3 animate-spin" />
              正在准备视频…
            </span>
            <UiButton
              v-if="inlineActivated && !inlineError"
              variant="ghost"
              size="sm"
              data-vv-inline-rotate
              :title="`顺时针旋转 90°，当前 ${inlineRotation} 度`"
              :aria-label="`顺时针旋转视频，当前 ${inlineRotation} 度`"
              @click="rotateInlineVideo()"
            >
              <RotateCw class="size-3" />
              旋转
              <span v-if="inlineRotation" class="font-mono text-[10.5px] text-muted-foreground">{{ inlineRotation }}°</span>
            </UiButton>
            <UiButton variant="ghost" size="sm" data-vv-inline-fullscreen @click="playFromDetail()">
              <Maximize2 class="size-3" />
              全屏播放
            </UiButton>
          </div>
        </div>
        <div
          ref="inlineStageEl"
          class="relative flex aspect-video w-full items-center justify-center overflow-hidden bg-black"
          data-vv-inline-stage
        >
          <button
            v-if="inlineWaitingForClick"
            type="button"
            data-vv-inline-play
            class="group relative flex size-full items-center justify-center overflow-hidden bg-black text-white outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
            :aria-label="`点击加载视频：${item.title}`"
            @click="activateInlineVideo()"
          >
            <img
              v-if="item.coverUrl && !coverFailed"
              :src="coverSrc"
              alt=""
              class="absolute inset-0 size-full object-cover opacity-55 transition-opacity group-hover:opacity-65"
            />
            <span class="relative inline-flex items-center gap-2 rounded-full bg-black/75 px-3.5 py-2 text-[12px] font-medium shadow-lg backdrop-blur-sm">
              <Play class="size-4 fill-current" />
              点击加载视频
            </span>
          </button>
          <template v-else>
            <video
              v-if="!inlineError"
              ref="inlineVideoEl"
              class="size-full bg-black object-contain outline-none"
              :style="inlineVideoStyle"
              :controls="inlineRotation === 0"
              playsinline
              preload="metadata"
              :poster="coverSrc || undefined"
              :aria-label="`${item.title} 内嵌播放`"
              @loadedmetadata="inlineLoading = false"
              @canplay="inlineLoading = false"
              @playing="inlineLoading = false"
              @waiting="inlineLoading = true"
              @error="onInlineVideoError"
            ></video>
            <div v-else class="flex flex-col items-center gap-2 px-4 py-8 text-center">
              <p class="text-[12px] leading-[18px] text-destructive">{{ inlineError }}</p>
              <UiButton variant="outline" size="sm" @click="retryInlineVideo()">
                <RefreshCw class="size-3" />
                重试
              </UiButton>
            </div>
            <VideoControlBar v-if="inlineRotation !== 0 && !inlineError" :video="inlineVideoEl" />
          </template>
        </div>
      </section>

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
    </div>

    <template #footer>
      <UiButton v-if="!readonly" variant="ghost" class="mr-auto text-muted-foreground hover:text-destructive" data-vv-detail-delete @click="deleteFromDetail()">
        <Trash2 class="size-3.5" />
        删除项目
      </UiButton>
      <UiButton variant="outline" @click="close()">关闭</UiButton>
    </template>
  </BaseDialog>
</template>
