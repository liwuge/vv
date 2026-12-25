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
import { fittedVideoStyle, rotateClockwise, type QuarterTurn } from '@/lib/media-rotation'
import { getBackend } from '@/lib/backend'
import { useUiStore } from '@/stores/ui'
import { useDownloadsStore } from '@/stores/downloads'
import { useLibraryStore } from '@/stores/library'
import { useSettingsStore } from '@/stores/settings'
import { useToastStore } from '@/stores/toast'
import { useHiddenStore } from '@/stores/hidden'
import { useViewerStore } from '@/stores/viewer'
import { useMediaCacheStore } from '@/stores/mediaCache'
import { DEMO_MODE } from '@/lib/demo'
import BaseDialog from '@/components/ui/BaseDialog.vue'
import UiButton from '@/components/ui/UiButton.vue'
import SourceIcon from '@/components/ui/SourceIcon.vue'

const ui = useUiStore()
const downloads = useDownloadsStore()
const library = useLibraryStore()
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
const deleting = ref(false)
const deleteStage = ref(false)
const deleteLocalFile = ref(false)
const deleteError = ref('')
const downloadStartError = ref('')

const playable = computed(() => (item.value ? Boolean(ui.playableUrlFor(item.value)) : false))
const activeJob = computed(() => (item.value ? downloads.activeJobForItem(item.value.id) : undefined))
const latestJob = computed(() => (item.value ? downloads.jobs.find((job) => job.itemId === item.value?.id) : undefined))
const progressJob = computed(() => activeJob.value ?? latestJob.value)
const imageOnly = computed(() => (item.value ? isImageOnlyMedia(item.value) : false))
const galleryImages = computed<string[]>(() => {
  const current = item.value
  if (!current) return []
  if (current.images?.length) return current.images
  return imageOnly.value && current.coverUrl ? [current.coverUrl] : []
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
    deleting.value = false
    deleteStage.value = false
    deleteLocalFile.value = false
    deleteError.value = ''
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

watch(deleteStage, (open) => {
  if (!open) deleteLocalFile.value = false
})

function resetDialogState(): void {
  downloadStartError.value = ''
  deleteError.value = ''
  deleting.value = false
  deleteStage.value = false
  deleteLocalFile.value = false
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

const GALLERY_IMAGE_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif'])

function galleryStem(target: MediaItem): string {
  let segment = ''
  try {
    const parts = new URL(target.sourceUrl).pathname.split('/').filter(Boolean)
    segment = decodeURIComponent(parts[parts.length - 1] || '')
  } catch {
    segment = ''
  }
  const safe = (segment || target.title || 'gallery')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/\.+$/, '')
    .trim()
  return (safe || 'gallery').slice(0, 80)
}

function galleryDownloadName(target: MediaItem, url: string, index: number): string {
  let extension = 'jpg'
  // Instagram 的 CDN 地址常以 .heic 结尾，但返回的其实是 JPEG。
  if (target.source !== 'instagram') {
    try {
      const candidate = new URL(url).pathname.match(/\.([a-z0-9]+)$/i)?.[1]?.toLowerCase()
      if (candidate && GALLERY_IMAGE_EXTENSIONS.has(candidate)) extension = candidate
    } catch {
      // 无法解析 URL 时沿用 jpg。
    }
  }
  const number = String(index + 1).padStart(2, '0')
  return `${galleryStem(target)}-${number}.${extension}`
}

function openViewerImage(index: number): void {
  const current = item.value
  if (!current) return
  const target = galleryImages.value[index]
  if (!target || !/^https?:\/\//i.test(target.trim())) return
  // The viewer drops non-HTTP entries, so convert the raw gallery index first.
  const viewerIndex = galleryImages.value
    .slice(0, index)
    .filter((url) => /^https?:\/\//i.test(url.trim())).length
  viewer.openImages(current, viewerIndex)
}

const galleryDownloadingIndex = ref<number | null>(null)
const galleryDownloadingAll = ref(false)

async function downloadGalleryImage(imageUrl: string, index: number): Promise<void> {
  const current = item.value
  if (!current || galleryDownloadingAll.value) return
  galleryDownloadingIndex.value = index
  try {
    // 不带 itemId：下载单张原图不能把图片地址写进条目的 localPath。
    await downloads.start({
      url: imageUrl,
      suggestedName: galleryDownloadName(current, imageUrl, index),
      source: current.source,
      kind: 'http',
    })
    toast.success(`已开始下载第 ${index + 1} 张原图，可在下载队列查看进度`)
  } catch (error) {
    toast.error(errorMessage(error))
  } finally {
    if (galleryDownloadingIndex.value === index) galleryDownloadingIndex.value = null
  }
}

async function downloadAllGalleryImages(): Promise<void> {
  const current = item.value
  if (!current || galleryDownloadingAll.value) return
  const images = galleryImages.value
  if (!images.length) return
  galleryDownloadingAll.value = true
  let started = 0
  let firstError = ''
  for (let index = 0; index < images.length; index += 1) {
    try {
      await downloads.start({
        url: images[index],
        suggestedName: galleryDownloadName(current, images[index], index),
        source: current.source,
        kind: 'http',
      })
      started += 1
    } catch (error) {
      if (!firstError) firstError = errorMessage(error)
    }
  }
  galleryDownloadingAll.value = false
  if (started === images.length) {
    toast.success(`已开始下载全部 ${started} 张原图，可在下载队列查看进度`)
  } else if (started > 0) {
    toast.info(`已开始下载 ${started} 张原图，${images.length - started} 张未能加入队列${firstError ? `：${firstError}` : ''}`)
  } else {
    toast.error(firstError || '无法开始下载原图')
  }
}

const inlineVideoEl = ref<HTMLVideoElement | null>(null)
const inlineLoading = ref(false)
const inlineError = ref('')
const inlineActivated = ref(false)
let inlineHls: Hls | null = null
let inlineSetupToken = 0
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
      const localPath = raw.startsWith('file://') ? decodeURIComponent(new URL(raw).pathname) : raw
      src = convertFileSrc(localPath)
    }
    if (token !== inlineSetupToken) return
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
  const latest = downloads.jobs.find((job) => job.itemId === current.id)
  if (!latest || latest.status !== 'failed' || !latest.error) downloadStartError.value = result.error
}

async function viewQueue(): Promise<void> {
  resetDialogState()
  ui.closeDetail()
  ui.openQueue()
}

async function remove(): Promise<void> {
  if (!item.value) return
  const current = item.value
  const deleteFile = deleteLocalFile.value && Boolean(current.localPath?.trim())
  deleting.value = true
  deleteError.value = ''
  try {
    if (deleteFile) {
      await downloads.deleteLocalFileForItem(current.id, current.localPath!)
    }
    if (isHidden.value) {
      const removed = await hidden.removeHidden(current.id)
      if (!removed) {
        deleteError.value = hidden.error || '删除失败'
        return
      }
      resetDialogState()
      return
    }
    await library.removeItem(current.id)
    toast.success(deleteFile ? '已从资料库删除该项目，本地文件已删除' : '已从资料库删除该项目')
    resetDialogState()
    ui.closeDetail()
  } catch (error) {
    deleteError.value = error instanceof Error ? error.message : '删除失败'
  } finally {
    deleting.value = false
  }
}

watch(
  () => [ui.detailOpen, item.value?.id, item.value?.sourceUrl, item.value?.source, inlineRawUrl.value] as const,
  async ([open]) => {
    inlineSetupToken += 1
    inlineActivated.value = false
    inlineRotation.value = 0
    inlineStageSize.value = { width: 0, height: 0 }
    downloadStartError.value = ''
    teardownInlineVideo()
    resetInlineState()
    if (!open || inlineLoadMode.value !== 'detail') return
    // 设置为“打开详情页时加载”时保留原有自动加载行为。
    inlineActivated.value = true
    await nextTick()
    if (!ui.detailOpen || !item.value) return
    await setupInlineVideo()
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
              :title="readonly ? '图片帖：点击图片放大查看' : '图片帖：已保存封面与元数据，可在下方逐张下载原图'"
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
            :title="playable ? '打开内置播放器' : imageOnly ? '图片帖，可在下方逐张下载原图' : '尚未解析到播放地址'"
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
            {{ magnetOnly ? '保存磁力' : '下载' }}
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

      <div v-if="progressJob && !readonly" class="rounded-[6px] border border-border bg-muted/30 p-3">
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
              :title="readonly ? '点击放大，左右滑动查看' : '点击放大，左右滑动查看，可逐张下载原图'"
            >共 {{ galleryImages.length }} 张</p>
          </div>
          <UiButton
            v-if="!readonly"
            variant="outline"
            size="sm"
            data-vv-gallery-download-all
            :disabled="galleryDownloadingAll"
            @click="downloadAllGalleryImages()"
          >
            <LoaderCircle v-if="galleryDownloadingAll" class="size-3 animate-spin" />
            <Download v-else class="size-3" />
            下载全部原图
          </UiButton>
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
            <div v-if="!readonly" class="p-2">
              <UiButton
                variant="outline"
                size="sm"
                class="w-full"
                data-vv-gallery-download
                :disabled="galleryDownloadingAll || galleryDownloadingIndex === index"
                @click="downloadGalleryImage(imageUrl, index)"
              >
                <LoaderCircle v-if="galleryDownloadingIndex === index" class="size-3 animate-spin" />
                <Download v-else class="size-3" />
                下载第 {{ index + 1 }} 张原图
              </UiButton>
            </div>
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
              controls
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

      <div v-if="deleteStage && !readonly" class="rounded-[6px] border border-destructive/25 bg-destructive/5 px-3 py-3">
        <p v-if="isHidden" class="text-[12px] leading-[18px] text-foreground">确定永久删除已隐藏项目“{{ item.title }}”吗？删除后无法恢复。</p>
        <p v-else class="text-[12px] leading-[18px] text-foreground">确定从资料库删除“{{ item.title }}”吗？</p>
        <label
          v-if="item.localPath"
          class="mt-2.5 flex cursor-pointer items-start gap-2 rounded-[5px] border border-border bg-background/60 px-2.5 py-2 text-[11.5px] leading-[18px] text-foreground"
        >
          <input
            v-model="deleteLocalFile"
            type="checkbox"
            class="mt-0.5 size-4 shrink-0 accent-primary"
            :disabled="deleting"
            data-vv-detail-delete-local-file
          />
          <span class="min-w-0">
            <span class="block font-medium">同时删除已下载的本地文件</span>
            <span class="mt-0.5 block break-all font-mono text-[11px] text-muted-foreground">{{ item.localPath }}</span>
            <span class="mt-0.5 block text-destructive">文件会从磁盘删除，无法恢复。</span>
          </span>
        </label>
        <p v-if="deleteError" class="mt-1 break-words text-[11.5px] text-destructive" role="alert" data-vv-detail-delete-error>{{ deleteError }}</p>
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
      <UiButton v-if="!deleteStage && !readonly" variant="ghost" class="mr-auto text-muted-foreground hover:text-destructive" :disabled="deleting" @click="deleteStage = true">
        <Trash2 class="size-3.5" />
        删除项目
      </UiButton>
      <UiButton variant="outline" @click="close()">关闭</UiButton>
    </template>
  </BaseDialog>
</template>
