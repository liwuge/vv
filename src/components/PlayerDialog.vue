<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import {
  CircleAlert,
  Download,
  Film,
  Folder,
  LoaderCircle,
  Play,
  RefreshCw,
  RotateCw,
  X,
} from '@lucide/vue'
import Hls from 'hls.js'
import type { MediaItem } from '@/lib/types'
import { SOURCE_META, canDownloadMediaItem, isDirectVideoUrl, isHlsUrl, parseMagnet } from '@/lib/sources'
import { fittedVideoStyle, rotateClockwise, type QuarterTurn } from '@/lib/media-rotation'
import { takeVideoHandoff } from '@/lib/video-handoff'
import { getBackend } from '@/lib/backend'
import { errorMessage } from '@/lib/utils'
import { useUiStore } from '@/stores/ui'
import { useDownloadsStore } from '@/stores/downloads'
import { useToastStore } from '@/stores/toast'
import BaseDialog from '@/components/ui/BaseDialog.vue'
import SourceIcon from '@/components/ui/SourceIcon.vue'
import VideoControlBar from '@/components/VideoControlBar.vue'

type PlaybackKind = '' | 'hls' | 'http' | 'local'
type AddressMode = 'media' | 'source'

const ui = useUiStore()
const downloads = useDownloadsStore()
const toast = useToastStore()
const backend = getBackend()
const readonly = ui.backendKind === 'remote'

const item = computed(() => ui.playerItem)
const videoEl = ref<HTMLVideoElement | null>(null)
const stageEl = ref<HTMLElement | null>(null)
const stageSize = ref({ width: 0, height: 0 })
const rotation = ref<QuarterTurn>(0)
let stageObserver: ResizeObserver | null = null
const videoStyle = computed(() => fittedVideoStyle(rotation.value, stageSize.value.width, stageSize.value.height))
const downloadError = ref('')

const loading = ref(false)
const error = ref('')
const emptyReason = ref('')
const localUnsupported = ref(false)
const playbackKind = ref<PlaybackKind>('')
const resolvedUrl = ref('')
const originalUrl = ref('')
const addressMode = ref<AddressMode>('media')
const handoffVideo = ref<HTMLVideoElement | null>(null)
const handoffHostEl = ref<HTMLElement | null>(null)
let handoffCleanup: (() => void) | null = null

let hls: Hls | null = null
let setupToken = 0

const isTauri = computed(() => typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window)

const activeJob = computed(() => (item.value ? downloads.activeJobForItem(item.value.id) : undefined))
const latestJob = computed(() => (item.value ? downloads.jobs.find((job) => job.itemId === item.value?.id) : undefined))
const downloadFailure = computed(() => {
  const latest = latestJob.value
  if (latest && latest.status === 'failed') return latest.error || '下载未能完成'
  return downloadError.value
})
const errorSuggestion = computed(() => {
  if (localUnsupported.value) {
    return '本地路径只能由桌面端读取；浏览器预览仍可播放该项目的在线地址（如果有）。'
  }
  return '可以重试，或在浏览器中打开原始地址。若来源需要登录、地址已失效或服务器限制跨域访问，播放器将无法读取。'
})

function isLocalSource(url: string): boolean {
  return /^(file:\/\/|\/|[A-Za-z]:[\\/]|\.{1,2}\/)/.test(url)
}

function teardown(): void {
  if (handoffCleanup) {
    handoffCleanup()
    handoffCleanup = null
  }
  if (hls) {
    hls.destroy()
    hls = null
  }
  const video = videoEl.value
  if (video) {
    video.pause()
    video.removeAttribute('src')
    video.load()
  }
  handoffVideo.value = null
}

/** Apply the player's fitted/rotated video geometry to the adopted element. */
function applyVideoStyle(video: HTMLVideoElement, style: Record<string, string>): void {
  video.style.position = style.position ?? ''
  video.style.left = style.left ?? ''
  video.style.top = style.top ?? ''
  video.style.maxWidth = style.maxWidth ?? ''
  video.style.maxHeight = style.maxHeight ?? ''
  video.style.width = style.width ?? ''
  video.style.height = style.height ?? ''
  video.style.transform = style.transform ?? ''
}

watch(videoStyle, (style) => {
  if (handoffVideo.value && videoEl.value === handoffVideo.value) applyVideoStyle(handoffVideo.value, style)
})

watch(rotation, (value) => {
  const video = handoffVideo.value
  if (video && videoEl.value === video) video.controls = value === 0
})

/** Re-attach state listeners when the inline <video> is moved into this stage. */
function bindHandoffVideo(video: HTMLVideoElement): void {
  handoffCleanup?.()
  const onMetadata = () => { loading.value = false }
  const onCanPlay = () => { loading.value = false }
  const onPlaying = () => { loading.value = false }
  const onWaiting = () => { loading.value = true }
  const onError = () => onVideoError()
  video.addEventListener('loadedmetadata', onMetadata)
  video.addEventListener('canplay', onCanPlay)
  video.addEventListener('playing', onPlaying)
  video.addEventListener('waiting', onWaiting)
  video.addEventListener('error', onError)
  handoffCleanup = () => {
    video.removeEventListener('loadedmetadata', onMetadata)
    video.removeEventListener('canplay', onCanPlay)
    video.removeEventListener('playing', onPlaying)
    video.removeEventListener('waiting', onWaiting)
    video.removeEventListener('error', onError)
  }
}

/** Move the already-loaded inline video into the fullscreen stage unchanged. */
async function adoptVideoHandoff(
  handoff: NonNullable<ReturnType<typeof takeVideoHandoff>>,
  current: MediaItem,
  token: number,
): Promise<void> {
  originalUrl.value = handoff.originalUrl
  resolvedUrl.value = handoff.resolvedUrl
  playbackKind.value = handoff.playbackKind
  rotation.value = handoff.rotation
  loading.value = handoff.loading
  error.value = ''
  localUnsupported.value = false
  hls = handoff.hls
  handoffVideo.value = handoff.video
  await nextTick()
  if (token !== setupToken) return
  const host = handoffHostEl.value
  const video = handoff.video
  if (!host) {
    error.value = '播放器尚未准备好，请重新打开后再试。'
    return
  }
  video.className = 'size-full object-contain outline-none'
  video.controls = rotation.value === 0
  video.playsInline = true
  video.setAttribute('playsinline', '')
  video.setAttribute('preload', 'metadata')
  const poster = current.coverUrl && !current.coverUrl.startsWith('/') ? current.coverUrl : ''
  if (poster) video.setAttribute('poster', poster)
  else video.removeAttribute('poster')
  video.setAttribute('aria-label', `${current.title} 视频播放器`)
  host.replaceChildren(video)
  videoEl.value = video
  applyVideoStyle(video, videoStyle.value)
  bindHandoffVideo(video)

  if (hls) {
    const instance = hls
    instance.on(Hls.Events.ERROR, (_event, data) => {
      if (!data.fatal || token !== setupToken) return
      loading.value = false
      if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
        error.value = '网络错误：无法加载 HLS 视频流。地址可能已失效或不允许跨域访问。'
      } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
        error.value = 'HLS 视频解码失败。可以重试，或改用外部播放器打开。'
      } else {
        error.value = 'HLS 播放器无法继续读取该视频流。'
      }
      instance.destroy()
      if (hls === instance) hls = null
    })
    instance.on(Hls.Events.MANIFEST_PARSED, () => {
      if (token !== setupToken) return
      loading.value = false
    })
  }

  if (token !== setupToken) return
  if (handoff.shouldPlay) void startPlayback(video, token)
}

function resetState(): void {
  rotation.value = 0
  downloadError.value = ''
  loading.value = false
  error.value = ''
  emptyReason.value = ''
  localUnsupported.value = false
  playbackKind.value = ''
  resolvedUrl.value = ''
  originalUrl.value = ''
}

/** Switch between the parsed video URL and the original source URL. */
function setAddressMode(mode: AddressMode): void {
  if (addressMode.value === mode) return
  addressMode.value = mode
  void setupSource()
}

function measureStage(): void {
  const el = stageEl.value
  if (!el) return
  const rect = el.getBoundingClientRect()
  const width = Math.round(el.clientWidth || rect.width)
  const height = Math.round(el.clientHeight || rect.height)
  if (width <= 0 || height <= 0) return
  if (width === stageSize.value.width && height === stageSize.value.height) return
  stageSize.value = { width, height }
}

watch(stageEl, (el) => {
  stageObserver?.disconnect()
  stageObserver = null
  if (el && typeof ResizeObserver !== 'undefined') {
    stageObserver = new ResizeObserver(measureStage)
    stageObserver.observe(el)
  }
  void nextTick(measureStage)
})

function rotatePlayerVideo(): void {
  measureStage()
  rotation.value = rotateClockwise(rotation.value)
}

async function toPlayableSrc(raw: string, kind: PlaybackKind): Promise<string> {
  if (kind === 'local' && isTauri.value) {
    const { convertFileSrc } = await import('@tauri-apps/api/core')
    let localPath = raw.startsWith('file://') ? decodeURIComponent(new URL(raw).pathname) : raw
    localPath = (await backend.resolveLocalMedia?.(localPath)) ?? localPath
    return convertFileSrc(localPath)
  }
  return raw
}

async function setupSource(): Promise<void> {
  const token = ++setupToken
  const current = item.value
  if (!ui.playerOpen || !current) {
    teardown()
    resetState()
    return
  }

  // 从详情页内嵌播放器进入全屏：直接接管同一个 <video> 和 Hls 实例，
  // 不重新请求地址、不重建或 load() 视频，因此播放进度无缝延续。
  const handoff = takeVideoHandoff(current.id)
  if (handoff) {
    addressMode.value = 'media'
    await adoptVideoHandoff(handoff, current, token)
    return
  }

  teardown()
  resetState()

  // “视频地址”在桌面端优先使用已下载的本地文件，其次使用在线播放地址；
  // “来源地址”则直接使用条目的 sourceUrl，便于尝试来源自身提供的媒体地址。
  let raw = ''
  if (addressMode.value === 'source') {
    raw = current.sourceUrl.trim()
    if (raw && !/^https?:\/\//i.test(raw) && !isLocalSource(raw)) {
      emptyReason.value = '来源地址不是可直接播放的视频地址。'
      return
    }
  } else if (isTauri.value && current.localPath) raw = current.localPath
  else raw = ui.playableUrlFor(current) || ''
  if (!raw) {
    emptyReason.value =
      addressMode.value === 'source'
        ? '这个项目没有保存来源地址。'
        : parseMagnet(current.sourceUrl) || (current.downloadUrl && /^magnet:/i.test(current.downloadUrl))
          ? '磁力条目需要先下载并取得本地媒体文件，当前没有可直接播放的视频流。'
          : '这个项目还没有解析到可播放的媒体地址。它可能只是来源页，或来源没有公开视频直链。'
    return
  }

  originalUrl.value = raw
  const hlsKind = isHlsUrl(raw)
  const local = isLocalSource(raw)
  playbackKind.value = local ? 'local' : hlsKind ? 'hls' : 'http'

  if (local && !isTauri.value) {
    localUnsupported.value = true
    error.value = '这是保存在本机的文件，浏览器预览无法直接读取。'
    return
  }

  await nextTick()
  if (token !== setupToken) return
  const video = videoEl.value
  if (!video) {
    error.value = '播放器尚未准备好，请重新打开后再试。'
    return
  }

  loading.value = true
  try {
    if (hlsKind) {
      let proxied = raw
      try {
        proxied = await backend.getHlsProxyUrl(raw, current.source, current.sourceUrl)
      } catch (cause) {
        if (token !== setupToken) return
        loading.value = false
        error.value = cause instanceof Error ? `无法获取 HLS 代理地址：${cause.message}` : '无法获取 HLS 代理地址'
        return
      }
      if (token !== setupToken) return
      const mod = await import('hls.js')
      if (token !== setupToken) return
      const Hls = mod.default
      const nativeHls = video.canPlayType('application/vnd.apple.mpegurl') !== ''
      if (!nativeHls && Hls.isSupported()) {
        const instance = new Hls({ enableWorker: true, capLevelToPlayerSize: true })
        hls = instance
        resolvedUrl.value = proxied
        instance.on(Hls.Events.ERROR, (_event, data) => {
          if (!data.fatal || token !== setupToken) return
          loading.value = false
          if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
            error.value = '网络错误：无法加载 HLS 视频流。地址可能已失效或不允许跨域访问。'
          } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
            error.value = 'HLS 视频解码失败。可以重试，或改用外部播放器打开。'
          } else {
            error.value = 'HLS 播放器无法继续读取该视频流。'
          }
          hls?.destroy()
          hls = null
        })
        instance.on(Hls.Events.MANIFEST_PARSED, () => {
          if (token !== setupToken) return
          loading.value = false
          void startPlayback(video, token)
        })
        instance.loadSource(proxied)
        instance.attachMedia(video)
        return
      }
      if (nativeHls) {
        resolvedUrl.value = proxied
        video.src = proxied
        video.load()
        void startPlayback(video, token)
        return
      }
      loading.value = false
      error.value = '当前 WebView 不支持 HLS 播放，请在支持 HLS 的浏览器或桌面端中打开。'
      return
    }

    const playable = await toPlayableSrc(raw, playbackKind.value)
    if (token !== setupToken) return
    resolvedUrl.value = playable
    video.src = playable
    video.load()
    void startPlayback(video, token)
  } catch (cause) {
    if (token !== setupToken) return
    loading.value = false
    error.value = cause instanceof Error ? `播放器初始化失败：${cause.message}` : '播放器初始化失败'
  }
}

function onVideoError(): void {
  if (!item.value || error.value) return
  loading.value = false
  const code = videoEl.value?.error?.code
  if (code === 2) error.value = '网络错误：视频地址无法访问，或服务器拒绝了跨域读取。'
  else if (code === 3) error.value = '视频解码失败：文件可能损坏，或编码格式不受当前环境支持。'
  else if (code === 4) error.value = '无法播放：这个地址不是可播放的视频，或该格式不受支持。'
  else error.value = '视频加载失败，请检查地址是否仍然有效。'
  if (playbackKind.value === 'hls' && hls) {
    hls.destroy()
    hls = null
  }
}

async function startPlayback(video: HTMLVideoElement, token: number): Promise<void> {
  if (token !== setupToken) return
  try {
    await video.play()
  } catch (cause) {
    if (token !== setupToken || error.value) return
    const name = cause && typeof cause === 'object' && 'name' in cause ? String((cause as { name?: unknown }).name) : ''
    if (name === 'AbortError') return
    if (name === 'NotAllowedError') {
      video.muted = true
      try {
        await video.play()
        if (token === setupToken) toast.info('浏览器限制了有声自动播放，已静音开始播放；可在视频控制条中开启声音')
      } catch {
        // Keep the video controls available for a manual start.
      }
      return
    }
    loading.value = false
    error.value = `视频播放失败：${errorMessage(cause)}`
  }
}

async function downloadFromPlayer(): Promise<void> {
  const current = item.value
  if (!current) return
  downloadError.value = ''
  const result = await ui.downloadItem(current)
  if (result?.error) downloadError.value = result.error
}

function retry(): void {
  void setupSource()
}

async function openOriginalInBrowser(): Promise<void> {
  const target = originalUrl.value
  if (!/^https?:\/\//i.test(target)) {
    toast.error('这个播放地址无法在浏览器中打开')
    return
  }
  try {
    await backend.openExternal(target)
  } catch (cause) {
    toast.error(cause, '打开外部地址失败')
  }
}

async function revealLocal(): Promise<void> {
  if (!item.value) return
  await ui.revealItem(item.value)
}

function close(): void {
  ui.closePlayer()
}

const subtitle = computed(() => {
  const current = item.value
  if (!current) return ''
  const parts = [SOURCE_META[current.source].label]
  if (current.author) parts.push(current.author)
  if (current.year) parts.push(String(current.year))
  return parts.join(' · ')
})

const kindLabel = computed(() => {
  if (playbackKind.value === 'hls') return 'HLS 流'
  if (playbackKind.value === 'local') return '本地文件'
  if (playbackKind.value === 'http') return '视频直链'
  return ''
})

const displayedSource = computed(() => resolvedUrl.value || originalUrl.value || item.value?.sourceUrl || '')

const canDownload = computed(() => (item.value ? canDownloadMediaItem(item.value) : false))
const canSaveMagnet = computed(() => {
  const current = item.value
  if (!current) return false
  return Boolean(parseMagnet(current.sourceUrl) || (current.downloadUrl && parseMagnet(current.downloadUrl)))
})

const mimeHint = computed(() => {
  const raw = originalUrl.value.split('?')[0].toLowerCase()
  if (playbackKind.value === 'hls') return 'HLS'
  if (raw.endsWith('.webm')) return 'WebM'
  if (raw.endsWith('.mp4') || raw.endsWith('.m4v')) return 'MP4'
  if (isDirectVideoUrl(raw)) return '直链'
  return ''
})

watch(
  () => [ui.playerOpen, item.value?.id, item.value?.playbackUrl, item.value?.localPath, item.value?.downloadUrl, item.value?.sourceUrl] as const,
  async ([open]) => {
    if (open) {
      addressMode.value = 'media'
      await nextTick()
      await setupSource()
    } else {
      setupToken += 1
      teardown()
      addressMode.value = 'media'
      resetState()
    }
  },
  { immediate: true, flush: 'post' },
)

onBeforeUnmount(() => {
  setupToken += 1
  stageObserver?.disconnect()
  stageObserver = null
  teardown()
})
</script>

<template>
  <BaseDialog
    :open="ui.playerOpen && Boolean(item)"
    :title="item?.title || '播放器'"
    :description="item ? `正在播放：${item.title}` : '内置视频播放器'"
    size="fullscreen"
    :hide-header="true"
    :padded="false"
    body-class="overflow-hidden"
    @update:open="(value) => !value && close()"
  >
    <div v-if="item" class="flex h-full min-h-0 flex-col bg-[#0b0b0d] text-zinc-100">
      <div class="flex shrink-0 items-center gap-2.5 border-b border-white/10 px-4 py-2.5">
        <div class="flex size-8 shrink-0 items-center justify-center rounded-[5px] bg-white/8 text-zinc-200">
          <SourceIcon :source="item.source" class="size-4" />
        </div>
        <div class="min-w-0 flex-1">
          <h2 class="truncate text-[13px] font-semibold leading-5 text-zinc-100">{{ item.title }}</h2>
          <p class="truncate text-[11px] leading-4 text-zinc-400">{{ subtitle }}</p>
        </div>
        <button
          v-if="!error && !emptyReason"
          type="button"
          data-vv-player-rotate
          :title="`顺时针旋转 90°，当前 ${rotation} 度`"
          :aria-label="`顺时针旋转视频，当前 ${rotation} 度`"
          class="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[5px] px-2 text-[11.5px] text-zinc-300 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40"
          @click="rotatePlayerVideo()"
        >
          <RotateCw class="size-3.5" />
          旋转
          <span v-if="rotation" class="font-mono text-[10.5px] text-zinc-400">{{ rotation }}°</span>
        </button>
        <button
          type="button"
          class="flex size-8 shrink-0 items-center justify-center rounded-[5px] text-zinc-300 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40"
          aria-label="关闭播放器"
          @click="close()"
        >
          <X class="size-4" />
        </button>
      </div>

      <div ref="stageEl" class="relative flex min-h-0 w-full flex-1 items-center justify-center overflow-hidden bg-black" data-vv-player-stage>
        <video
          v-if="!handoffVideo && !error && !emptyReason"
          ref="videoEl"
          class="size-full object-contain outline-none"
          :style="videoStyle"
          :controls="rotation === 0"
          playsinline
          preload="metadata"
          :poster="item.coverUrl && !item.coverUrl.startsWith('/') ? item.coverUrl : undefined"
          :aria-label="`${item.title} 视频播放器`"
          @loadedmetadata="loading = false"
          @canplay="loading = false"
          @playing="loading = false"
          @waiting="loading = true"
          @error="onVideoError"
        ></video>
        <div
          v-if="handoffVideo"
          ref="handoffHostEl"
          class="absolute inset-0 flex items-center justify-center"
          data-vv-player-handoff-host
        />

        <div
          v-if="emptyReason"
          class="flex max-w-[420px] flex-col items-center px-6 py-10 text-center"
          :title="emptyReason"
        >
          <div
            class="mb-3 flex size-12 items-center justify-center rounded-full bg-white/8 text-zinc-300"
            role="img"
            :aria-label="emptyReason"
          >
            <Film class="size-5" />
          </div>
          <p class="text-[13px] font-medium text-zinc-100" :title="emptyReason">暂无可播放的视频</p>
          <p class="mt-1.5 max-w-[360px] text-[12px] leading-5 text-zinc-400" data-vv-player-empty-reason>
            {{ emptyReason }}
          </p>
        </div>

        <div v-if="error" class="absolute inset-0 flex max-w-none items-center justify-center bg-black/80 px-6 py-8">
          <div class="flex max-w-[460px] flex-col items-center text-center">
            <div
              class="mb-3 flex size-12 items-center justify-center rounded-full bg-red-500/15 text-red-300"
              :title="errorSuggestion"
              role="img"
              :aria-label="errorSuggestion"
            >
              <CircleAlert class="size-5" />
            </div>
            <p class="text-[13px] font-medium text-zinc-100">无法播放这个视频</p>
            <p class="mt-1.5 text-[12px] leading-[19px] text-zinc-300">{{ error }}</p>
            <div class="mt-4 flex flex-wrap items-center justify-center gap-2">
              <button
                v-if="!localUnsupported"
                type="button"
                class="inline-flex h-8 items-center gap-1.5 rounded-[5px] bg-white px-3 text-[12px] font-medium text-zinc-900 transition-colors hover:bg-zinc-200"
                @click="retry()"
              >
                <RefreshCw class="size-3.5" />
                重试
              </button>
              <button
                v-if="/^https?:\/\//i.test(originalUrl)"
                type="button"
                class="inline-flex h-8 items-center gap-1.5 rounded-[5px] border border-white/20 px-3 text-[12px] font-medium text-zinc-100 transition-colors hover:bg-white/10"
                @click="openOriginalInBrowser()"
              >
                在浏览器中打开
              </button>
              <button
                v-if="item.localPath"
                type="button"
                class="inline-flex h-8 items-center gap-1.5 rounded-[5px] border border-white/20 px-3 text-[12px] font-medium text-zinc-100 transition-colors hover:bg-white/10"
                @click="revealLocal()"
              >
                <Folder class="size-3.5" />
                显示本地文件
              </button>
            </div>
          </div>
        </div>

        <div v-if="loading && !error && !emptyReason" class="pointer-events-none absolute inset-0 flex items-center justify-center">
          <span class="inline-flex items-center gap-2 rounded-full bg-black/65 px-3.5 py-1.5 text-[12px] text-zinc-100 backdrop-blur-sm">
            <LoaderCircle class="size-3.5 animate-spin" />
            正在准备视频…
          </span>
        </div>

        <VideoControlBar
          v-if="rotation !== 0 && !error && !emptyReason"
          :video="videoEl"
        />
      </div>

      <div
        v-if="downloadFailure"
        role="alert"
        data-vv-player-download-error
        class="flex shrink-0 items-start gap-1.5 border-t border-white/10 bg-red-950/35 px-4 py-2 text-[11.5px] leading-[17px] text-red-200"
      >
        <CircleAlert class="mt-0.5 size-3.5 shrink-0" />
        <span class="break-words">下载失败：{{ downloadFailure }}</span>
      </div>

      <div class="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-t border-white/10 px-4 py-3">
        <div class="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1.5">
          <div
            role="group"
            aria-label="选择视频播放地址"
            data-vv-player-address-mode
            class="flex shrink-0 items-center gap-0.5 rounded-[5px] border border-white/15 p-0.5 text-[10.5px]"
          >
            <button
              type="button"
              data-vv-player-address-media
              :aria-pressed="addressMode === 'media'"
              class="inline-flex h-5 items-center rounded-[4px] px-2 font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40"
              :class="addressMode === 'media' ? 'bg-white text-zinc-900' : 'text-zinc-300 hover:bg-white/10'"
              title="使用解析得到的视频地址或已下载的本地文件"
              @click="setAddressMode('media')"
            >
              视频地址
            </button>
            <button
              type="button"
              data-vv-player-address-source
              :aria-pressed="addressMode === 'source'"
              class="inline-flex h-5 items-center rounded-[4px] px-2 font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40"
              :class="addressMode === 'source' ? 'bg-white text-zinc-900' : 'text-zinc-300 hover:bg-white/10'"
              title="直接使用条目的来源地址作为播放地址"
              @click="setAddressMode('source')"
            >
              来源地址
            </button>
          </div>
          <span v-if="kindLabel" class="shrink-0 rounded-[4px] bg-white/10 px-1.5 py-0.5 text-[10.5px] font-medium text-zinc-200">
            {{ mimeHint ? `${kindLabel} · ${mimeHint}` : kindLabel }}
          </span>
          <span v-if="displayedSource" class="min-w-0 truncate font-mono text-[11px] text-zinc-500" :title="displayedSource">{{ displayedSource }}</span>
          <span v-else class="truncate text-[11px] text-zinc-500">{{ item.sourceUrl || '未保存来源地址' }}</span>
        </div>
        <div class="flex shrink-0 items-center gap-2">
          <button
            v-if="!readonly && canDownload && !activeJob && !item.localPath"
            type="button"
            data-vv-player-download
            class="inline-flex h-7 items-center gap-1.5 rounded-[5px] border border-white/15 px-2.5 text-[11.5px] font-medium text-zinc-200 transition-colors hover:bg-white/10"
            @click="downloadFromPlayer()"
          >
            <Download class="size-3" />
            {{ canSaveMagnet ? '下载磁力' : '下载视频' }}
          </button>
          <span v-else-if="!readonly && activeJob" class="inline-flex items-center gap-1.5 text-[11.5px] text-zinc-400">
            <LoaderCircle class="size-3 animate-spin" />
            下载中
          </span>
          <button
            type="button"
            class="inline-flex h-7 items-center gap-1.5 rounded-[5px] border border-white/15 px-2.5 text-[11.5px] font-medium text-zinc-200 transition-colors hover:bg-white/10"
            @click="close()"
          >
            关闭播放器
          </button>
        </div>
      </div>
    </div>
  </BaseDialog>
</template>
