<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import {
  ArrowUpRight,
  CircleAlert,
  Copy,
  Download,
  Film,
  Images,
  LoaderCircle,
  Magnet,
  Plus,
  Search,
  Sparkles,
  Star,
} from '@lucide/vue'
import type { ItemDraft } from '@/lib/sources'
import { createMediaItem, parseMagnet } from '@/lib/sources'
import type { JavdbCandidate, JavdbMagnet, JavdbLookup, JavdbMovie, MediaItem } from '@/lib/types'
import { copyText, errorMessage, formatDuration } from '@/lib/utils'
import { getBackend } from '@/lib/backend'
import { useUiStore } from '@/stores/ui'
import { useLibraryStore } from '@/stores/library'
import { useToastStore } from '@/stores/toast'
import { useViewerStore } from '@/stores/viewer'
import BaseDialog from '@/components/ui/BaseDialog.vue'
import UiButton from '@/components/ui/UiButton.vue'
import UiInput from '@/components/ui/UiInput.vue'

const ui = useUiStore()
const library = useLibraryStore()
const toast = useToastStore()
const viewer = useViewerStore()
const backend = getBackend()

const query = ref('')
const loading = ref(false)
const error = ref('')
const result = ref<JavdbLookup | null>(null)
const inputRef = ref<InstanceType<typeof UiInput> | null>(null)
const busyHash = ref('')
const busyKind = ref<'import' | 'download' | ''>('')
const coverFailedUrl = ref('')
let lookupSequence = 0

const movie = computed<JavdbMovie | null>(() => result.value?.movie ?? null)
const candidates = computed<JavdbCandidate[]>(() => result.value?.candidates ?? [])
const warnings = computed<string[]>(() => result.value?.warnings ?? [])

const metaEntries = computed<Array<{ label: string; value: string }>>(() => {
  const current = movie.value
  if (!current) return []
  const entries: Array<{ label: string; value: string }> = []
  if (current.releaseDate) entries.push({ label: '发行日期', value: current.releaseDate })
  if (current.durationSec) entries.push({ label: '时长', value: formatDuration(current.durationSec) })
  if (current.maker) entries.push({ label: '制作', value: current.maker })
  if (current.series) entries.push({ label: '系列', value: current.series })
  if (current.director) entries.push({ label: '导演', value: current.director })
  return entries
})

watch(
  () => ui.javdbOpen,
  async (open) => {
    if (!open) {
      lookupSequence += 1
      loading.value = false
      return
    }
    error.value = ''
    const prefill = ui.javdbPrefill.trim()
    if (prefill) {
      query.value = prefill
      await nextTick()
      void submit()
      return
    }
    await nextTick()
    inputRef.value?.focus()
  },
)

watch(query, () => {
  if (error.value) error.value = ''
})

function resetCoverFailure(): void {
  coverFailedUrl.value = ''
}

function markCoverFailed(url: string | undefined): void {
  if (url) coverFailedUrl.value = url
}

function formatRating(value: number): string {
  return Number.isInteger(value) ? value.toFixed(1) : String(Math.round(value * 100) / 100)
}

function formatCount(value: number): string {
  try {
    return new Intl.NumberFormat('zh-CN').format(value)
  } catch {
    return String(value)
  }
}

function magnetHashLabel(magnet: JavdbMagnet): string {
  return `${magnet.hash.slice(0, 10)}…${magnet.hash.slice(-6)}`
}

async function runLookup(input: string): Promise<void> {
  if (loading.value) return
  const lookup = backend.javdbLookup
  if (typeof lookup !== 'function') {
    error.value = '当前环境不支持番号查询，请使用桌面端应用。'
    return
  }
  const sequence = ++lookupSequence
  error.value = ''
  result.value = null
  resetCoverFailure()
  loading.value = true
  try {
    const response = await lookup(input)
    if (sequence !== lookupSequence) return
    result.value = response
  } catch (lookupError) {
    if (sequence !== lookupSequence) return
    error.value = errorMessage(lookupError) || '番号查询失败，请稍后重试'
  } finally {
    if (sequence === lookupSequence) loading.value = false
  }
}

async function submit(): Promise<void> {
  if (loading.value) return
  const input = query.value.trim()
  if (!input) {
    error.value = '请输入番号、关键词或 JavDB / MissAV 链接'
    return
  }
  await runLookup(input)
}

async function chooseCandidate(candidate: JavdbCandidate): Promise<void> {
  if (loading.value) return
  query.value = candidate.code
  if (error.value) error.value = ''
  await runLookup(candidate.pageUrl)
}

function openPreview(index: number): void {
  const current = movie.value
  if (!current || !current.previewImages.length) return
  const target = createMediaItem({
    title: `${current.code} ${current.title}`.trim(),
    source: 'missav',
    sourceUrl: current.pageUrl,
    coverUrl: current.coverUrl,
    images: current.previewImages,
  })
  viewer.openImages(target, index)
}

async function openJavdbPage(): Promise<void> {
  if (!movie.value) return
  try {
    await backend.openExternal(movie.value.pageUrl)
  } catch (lookupError) {
    toast.error(lookupError, '打开 JavDB 页面失败')
  }
}

function buildDraft(current: JavdbMovie, magnet: JavdbMagnet): ItemDraft {
  const details = [`JavDB 影片页：${current.pageUrl}`]
  if (current.maker) details.push(`制作：${current.maker}`)
  if (current.series) details.push(`系列：${current.series}`)
  if (current.director) details.push(`导演：${current.director}`)
  details.push(`磁力：${magnet.name}${magnet.sizeLabel ? ` · ${magnet.sizeLabel}` : ''}`)
  const yearText = current.releaseDate?.slice(0, 4)
  const year = yearText && /^\d{4}$/.test(yearText) ? Number(yearText) : undefined
  return {
    title: `${current.code} ${current.title}`.trim(),
    source: 'magnet',
    sourceUrl: magnet.uri,
    downloadUrl: magnet.uri,
    coverUrl: current.coverUrl,
    images: current.previewImages,
    author: current.maker,
    performers: current.performers,
    tags: [...current.tags, 'JavDB'],
    description: details.join(' · '),
    durationSec: current.durationSec,
    year,
  }
}

function existingForMagnet(magnet: JavdbMagnet): MediaItem | undefined {
  const wanted = magnet.hash.toLowerCase()
  return ui.catalogItems.find((item: MediaItem) => {
    for (const raw of [item.sourceUrl, item.downloadUrl]) {
      const parsed = raw ? parseMagnet(raw) : null
      if (parsed && parsed.hash.toLowerCase() === wanted) return true
    }
    return false
  })
}

async function copyMagnet(magnet: JavdbMagnet): Promise<void> {
  const ok = await copyText(magnet.uri)
  if (ok) toast.success('磁力链接已复制')
  else toast.error('复制失败，请手动选择链接')
}

async function importMagnet(magnet: JavdbMagnet): Promise<void> {
  const current = movie.value
  if (!current || busyHash.value) return
  busyHash.value = magnet.hash
  busyKind.value = 'import'
  try {
    if (existingForMagnet(magnet)) {
      toast.info('这条磁力已经在资料库中')
      return
    }
    library.createItemFromDraft(buildDraft(current, magnet))
    toast.success(`${current.code} 的磁力已导入资料库`)
  } catch (importError) {
    toast.error(importError, '导入资料库失败')
  } finally {
    busyHash.value = ''
    busyKind.value = ''
  }
}

async function downloadMagnet(magnet: JavdbMagnet): Promise<void> {
  const current = movie.value
  if (!current || busyHash.value) return
  busyHash.value = magnet.hash
  busyKind.value = 'download'
  try {
    let entry = existingForMagnet(magnet)
    if (!entry) {
      entry = library.createItemFromDraft(buildDraft(current, magnet))
      toast.success(`${current.code} 的磁力已导入资料库，开始下载`)
    }
    const outcome = await ui.downloadItem(entry)
    if (outcome.ok || outcome.jobId) {
      ui.closeJavdbLookup()
      ui.openQueue()
    }
  } catch (downloadError) {
    toast.error(downloadError, '无法开始下载')
  } finally {
    busyHash.value = ''
    busyKind.value = ''
  }
}
</script>

<template>
  <BaseDialog
    :open="ui.javdbOpen"
    title="番号查询"
    description="输入番号，从 JavDB 获取影片资料、磁力链接与预览图。"
    size="xl"
    :icon="Search"
    :prevent-outside-dismiss="viewer.open"
    :modal="!viewer.open"
    @update:open="(value) => !value && ui.closeJavdbLookup()"
  >
    <div class="space-y-4">
      <div>
        <form class="flex flex-wrap items-center gap-2" @submit.prevent="submit()">
          <label for="vv-javdb-query" class="sr-only">番号、关键词或链接</label>
          <UiInput
            id="vv-javdb-query"
            ref="inputRef"
            v-model="query"
            class="min-w-[180px] flex-1"
            :invalid="Boolean(error)"
            placeholder="输入番号（如 SSIS-348），或粘贴 JavDB / MissAV 链接"
            autocomplete="off"
            spellcheck="false"
            :disabled="loading"
            data-vv-javdb-input
          />
          <UiButton type="submit" :disabled="loading || !query.trim()" data-vv-javdb-submit>
            <LoaderCircle v-if="loading" class="size-3.5 animate-spin" />
            <Search v-else class="size-3.5" />
            {{ loading ? '查询中…' : '查询' }}
          </UiButton>
        </form>
        <p class="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] leading-[17px] text-muted-foreground">
          <Sparkles class="size-3 shrink-0 text-primary" />
          支持番号、JavDB 影片链接与 MissAV 链接。通过 Jina Reader 读取 JavDB，首次查询可能需要 10–30 秒。
        </p>
      </div>

      <div
        v-if="error"
        class="flex items-start gap-2 rounded-[5px] border border-destructive/25 bg-destructive/6 px-3 py-2.5 text-[12px] leading-[18px] text-destructive"
        role="alert"
        data-vv-javdb-error
      >
        <CircleAlert class="mt-0.5 size-3.5 shrink-0" />
        <div class="min-w-0">
          <p class="break-words">{{ error }}</p>
          <p class="mt-1 text-[11px] leading-[17px] text-muted-foreground">
            如果一直失败，请在“设置 → 网络与代理”检查网络或代理节点后重试。
          </p>
        </div>
      </div>

      <div
        v-if="loading"
        class="flex flex-col items-center justify-center gap-3 rounded-[6px] border border-border bg-muted/25 px-5 py-10 text-center"
        role="status"
        data-vv-javdb-loading
      >
        <LoaderCircle class="size-5 animate-spin text-primary" />
        <div>
          <p class="text-[13px] font-medium text-foreground">正在查询 JavDB…</p>
          <p class="mt-1 text-[11.5px] leading-[18px] text-muted-foreground">
            正在获取「{{ query.trim() }}」的影片资料、磁力与预览图。Jina Reader 读取页面通常需要 10–30 秒，请耐心等待。
          </p>
        </div>
      </div>

      <div
        v-if="!loading && !result && !error"
        class="flex flex-col items-center justify-center gap-2 rounded-[6px] border border-dashed border-border px-5 py-12 text-center"
      >
        <div class="flex size-11 items-center justify-center rounded-full bg-primary/10 text-primary">
          <Search class="size-5" />
        </div>
        <p class="text-[13px] font-medium text-foreground">输入番号即可查询 JavDB</p>
        <p class="max-w-[440px] text-[11.5px] leading-[18px] text-muted-foreground">
          例如 SSIS-348。查询后会显示影片资料、预览图以及多条磁力链接，可选择复制、导入资料库或直接开始下载。
        </p>
      </div>

      <div
        v-if="warnings.length"
        class="flex items-start gap-2 rounded-[5px] border border-amber-500/25 bg-amber-500/6 px-3 py-2.5 text-[12px] leading-[18px] text-amber-800 dark:text-amber-300"
        data-vv-javdb-warnings
      >
        <CircleAlert class="mt-0.5 size-3.5 shrink-0" />
        <div class="min-w-0 space-y-1">
          <p v-for="warning in warnings" :key="warning">{{ warning }}</p>
        </div>
      </div>

      <div v-if="!loading && result && !result.matched" class="space-y-3" data-vv-javdb-candidates>
        <div v-if="candidates.length">
          <div class="mb-2 flex items-baseline justify-between gap-2">
            <h3 class="text-[12px] font-semibold text-foreground">相关候选</h3>
            <span class="text-[11px] text-muted-foreground">共 {{ candidates.length }} 条 · 点击查看详情</span>
          </div>
          <div class="grid gap-2 sm:grid-cols-2">
            <button
              v-for="candidate in candidates"
              :key="candidate.id"
              type="button"
              class="flex w-full items-start gap-3 rounded-[6px] border border-border bg-card p-2.5 text-left transition-colors hover:border-primary/35 hover:bg-muted/35 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:cursor-wait disabled:opacity-70"
              :disabled="loading"
              data-vv-javdb-candidate
              @click="chooseCandidate(candidate)"
            >
              <div class="relative aspect-[3/2] w-[102px] shrink-0 overflow-hidden rounded-[4px] bg-muted">
                <img
                  v-if="candidate.coverUrl && coverFailedUrl !== candidate.coverUrl"
                  :src="candidate.coverUrl"
                  alt=""
                  loading="lazy"
                  class="size-full object-cover"
                  @error="markCoverFailed(candidate.coverUrl)"
                />
                <div v-else class="flex size-full items-center justify-center text-muted-foreground">
                  <Film class="size-5" />
                </div>
              </div>
              <div class="min-w-0 flex-1">
                <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span class="font-mono text-[11.5px] font-semibold text-primary">{{ candidate.code }}</span>
                  <span v-if="candidate.rating !== undefined" class="inline-flex items-center gap-0.5 text-[11.5px] text-amber-600 dark:text-amber-400">
                    <Star class="size-3 fill-current" />{{ formatRating(candidate.rating) }}
                  </span>
                </div>
                <p class="mt-1 line-clamp-2 text-[12px] leading-[18px] text-foreground">{{ candidate.title }}</p>
                <div class="mt-1.5 flex flex-wrap gap-x-2 text-[11px] text-muted-foreground">
                  <span v-if="candidate.releaseDate">{{ candidate.releaseDate }}</span>
                  <span v-if="candidate.ratingCount !== undefined">{{ formatCount(candidate.ratingCount) }} 人评分</span>
                </div>
              </div>
              <ArrowUpRight class="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
            </button>
          </div>
        </div>
        <div v-else class="rounded-[6px] border border-border bg-muted/25 px-4 py-6 text-center text-[12px] text-muted-foreground">
          没有找到相关影片，请检查番号是否正确，或尝试只输入番号的字母和数字部分，例如 SSIS-348。
        </div>
      </div>

      <div v-if="!loading && movie" class="space-y-4" data-vv-javdb-movie>
        <section class="overflow-hidden rounded-[7px] border border-border">
          <div class="grid gap-4 p-4 sm:grid-cols-[190px_minmax(0,1fr)]">
            <div class="relative aspect-[3/2] w-full overflow-hidden rounded-[6px] border border-border bg-muted">
              <img
                v-if="movie.coverUrl && coverFailedUrl !== movie.coverUrl"
                :src="movie.coverUrl"
                :alt="`${movie.title} 封面`"
                class="size-full object-cover"
                @error="markCoverFailed(movie.coverUrl)"
              />
              <div v-else class="flex size-full items-center justify-center bg-gradient-to-br from-primary/15 via-muted to-muted text-muted-foreground">
                <Film class="size-8 opacity-60" />
              </div>
            </div>

            <div class="min-w-0">
              <div class="flex flex-wrap items-center gap-1.5">
                <span class="rounded-[4px] bg-primary/10 px-2 py-0.5 font-mono text-[11.5px] font-semibold text-primary">{{ movie.code }}</span>
                <span
                  v-if="movie.rating !== undefined"
                  class="inline-flex items-center gap-1 rounded-[4px] bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-400"
                >
                  <Star class="size-3 fill-current" />
                  {{ formatRating(movie.rating) }}
                  <span v-if="movie.ratingCount !== undefined" class="font-normal text-amber-700/75 dark:text-amber-400/75">
                    · {{ formatCount(movie.ratingCount) }} 人评分
                  </span>
                </span>
                <span class="inline-flex items-center gap-1 rounded-[4px] bg-secondary px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                  <Magnet class="size-3" /> {{ movie.magnets.length }} 条磁力
                </span>
                <span v-if="movie.previewImages.length" class="inline-flex items-center gap-1 rounded-[4px] bg-secondary px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                  <Images class="size-3" /> {{ movie.previewImages.length }} 张预览
                </span>
              </div>

              <h3 class="mt-2 text-[15px] font-semibold leading-[22px] tracking-[-0.01em] text-foreground">{{ movie.title }}</h3>

              <dl v-if="metaEntries.length" class="mt-3 grid grid-cols-1 gap-x-4 gap-y-1.5 text-[12px] sm:grid-cols-2">
                <div v-for="entry in metaEntries" :key="entry.label" class="flex min-w-0 gap-2">
                  <dt class="shrink-0 text-muted-foreground">{{ entry.label }}</dt>
                  <dd class="min-w-0 break-words text-foreground">{{ entry.value }}</dd>
                </div>
              </dl>

              <div v-if="movie.performers.length" class="mt-2.5 flex flex-wrap items-center gap-1.5">
                <span class="text-[11.5px] text-muted-foreground">演员</span>
                <span
                  v-for="name in movie.performers"
                  :key="name"
                  class="rounded-[4px] bg-secondary px-1.5 py-0.5 text-[11px] font-medium text-secondary-foreground"
                >
                  {{ name }}
                </span>
              </div>

              <div v-if="movie.tags.length" class="mt-2 flex flex-wrap gap-1">
                <span
                  v-for="tag in movie.tags"
                  :key="tag"
                  class="rounded-[4px] bg-primary/10 px-1.5 py-0.5 text-[11px] font-medium text-primary"
                >
                  #{{ tag }}
                </span>
              </div>

              <div class="mt-3.5">
                <UiButton variant="outline" size="sm" data-vv-javdb-open @click="openJavdbPage()">
                  <ArrowUpRight class="size-3" />
                  在 JavDB 打开
                </UiButton>
              </div>
            </div>
          </div>
        </section>

        <section
          v-if="movie.previewImages.length"
          class="overflow-hidden rounded-[6px] border border-border"
          data-vv-javdb-previews
        >
          <div class="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 px-3 py-2.5">
            <div>
              <h3 class="text-[12px] font-semibold text-foreground">预览图</h3>
              <p class="mt-0.5 text-[11px] text-muted-foreground">共 {{ movie.previewImages.length }} 张 · 点击放大，左右切换</p>
            </div>
            <span class="text-[10.5px] text-muted-foreground" title="JavDB 的图片 CDN 在部分网络会返回 403，因此图片经 wsrv.nl 图片代理加载">
              图片经 wsrv.nl 代理加载
            </span>
          </div>
          <div class="grid grid-cols-2 gap-2 p-3 sm:grid-cols-3 lg:grid-cols-4">
            <button
              v-for="(imageUrl, index) in movie.previewImages"
              :key="`${index}-${imageUrl}`"
              type="button"
              class="group relative aspect-[4/3] overflow-hidden rounded-[5px] border border-border bg-muted text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
              :aria-label="`放大查看 ${movie.code} 第 ${index + 1} 张预览图`"
              data-vv-javdb-preview
              @click="openPreview(index)"
            >
              <img
                :src="imageUrl"
                :alt="`${movie.code} 第 ${index + 1} 张预览图`"
                loading="lazy"
                class="size-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
              />
              <span class="absolute left-1.5 top-1.5 rounded-[4px] bg-black/60 px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-white backdrop-blur-sm">
                {{ index + 1 }} / {{ movie.previewImages.length }}
              </span>
            </button>
          </div>
        </section>

        <section v-if="movie.magnets.length" class="overflow-hidden rounded-[6px] border border-border" data-vv-javdb-magnets>
          <div class="border-b border-border/70 px-3 py-2.5">
            <h3 class="text-[12px] font-semibold text-foreground">磁力链接</h3>
            <p class="mt-0.5 text-[11px] text-muted-foreground">共 {{ movie.magnets.length }} 条 · 可按需复制、导入资料库或直接开始下载</p>
          </div>
          <div class="space-y-2 p-3">
            <div
              v-for="magnet in movie.magnets"
              :key="magnet.hash"
              class="rounded-[6px] border border-border/80 bg-muted/20 p-3"
              data-vv-javdb-magnet
            >
              <div class="flex flex-wrap items-start justify-between gap-2.5">
                <div class="min-w-0 flex-1 basis-[220px]">
                  <div class="flex flex-wrap items-center gap-1.5">
                    <span
                      v-if="magnet.hd"
                      class="rounded-[4px] bg-sky-500/10 px-1.5 py-0.5 text-[10.5px] font-semibold text-sky-700 dark:text-sky-400"
                    >HD</span>
                    <span
                      v-if="magnet.subtitled"
                      class="rounded-[4px] bg-emerald-500/10 px-1.5 py-0.5 text-[10.5px] font-semibold text-emerald-700 dark:text-emerald-400"
                    >字幕</span>
                    <span class="break-words text-[12.5px] font-medium leading-[19px] text-foreground">{{ magnet.name }}</span>
                  </div>
                  <div class="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                    <span v-if="magnet.sizeLabel">{{ magnet.sizeLabel }}</span>
                    <span v-if="magnet.fileCount !== undefined">{{ magnet.fileCount }} 个文件</span>
                    <span v-if="magnet.publishedAt">{{ magnet.publishedAt }}</span>
                    <span class="font-mono" :title="magnet.hash">{{ magnetHashLabel(magnet) }}</span>
                  </div>
                </div>
                <div class="flex shrink-0 flex-wrap items-center gap-1.5">
                  <UiButton variant="ghost" size="sm" :disabled="Boolean(busyHash)" @click="copyMagnet(magnet)">
                    <Copy class="size-3" />
                    复制
                  </UiButton>
                  <UiButton
                    variant="outline"
                    size="sm"
                    :disabled="Boolean(busyHash)"
                    data-vv-javdb-import
                    @click="importMagnet(magnet)"
                  >
                    <LoaderCircle v-if="busyHash === magnet.hash && busyKind === 'import'" class="size-3 animate-spin" />
                    <Plus v-else class="size-3" />
                    导入资料库
                  </UiButton>
                  <UiButton
                    size="sm"
                    :disabled="Boolean(busyHash)"
                    data-vv-javdb-download
                    @click="downloadMagnet(magnet)"
                  >
                    <LoaderCircle v-if="busyHash === magnet.hash && busyKind === 'download'" class="size-3 animate-spin" />
                    <Download v-else class="size-3" />
                    下载
                  </UiButton>
                </div>
              </div>
            </div>
          </div>
        </section>
        <div v-else class="rounded-[6px] border border-border bg-muted/25 px-4 py-4 text-center text-[12px] text-muted-foreground">
          这个 JavDB 页面暂时没有可用的磁力链接，可以点击“在 JavDB 打开”查看页面详情。
        </div>
      </div>
    </div>

    <template #footer>
      <p class="mr-auto hidden text-[11px] text-muted-foreground sm:block">
        影片资料与磁力来自 JavDB
      </p>
      <UiButton variant="outline" @click="ui.closeJavdbLookup()">关闭</UiButton>
    </template>
  </BaseDialog>
</template>
