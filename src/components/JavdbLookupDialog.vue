<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import {
  ArrowLeft,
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
import { createMediaItem, missavUrlForCode, parseMagnet } from '@/lib/sources'
import type { JavdbCandidate, JavdbMagnet, JavdbLookup, JavdbMovie, MediaItem, ResolveResult } from '@/lib/types'
import { copyText, errorMessage, formatDuration } from '@/lib/utils'
import { getBackend } from '@/lib/backend'
import { useUiStore } from '@/stores/ui'
import { useLibraryStore } from '@/stores/library'
import { useToastStore } from '@/stores/toast'
import { useViewerStore } from '@/stores/viewer'
import BaseDialog from '@/components/ui/BaseDialog.vue'
import UiButton from '@/components/ui/UiButton.vue'
import UiTextarea from '@/components/ui/UiTextarea.vue'

type BatchItemStatus = 'pending' | 'loading' | 'ready' | 'unresolved' | 'error'
type BatchImportState =
  | 'imported'
  | 'imported-magnet-only'
  | 'upgraded'
  | 'existing'
  | 'existing-unresolved'
  | 'importing'
  | 'failed'

interface BatchLookupItem {
  id: number
  query: string
  status: BatchItemStatus
  movie?: JavdbMovie
  candidates?: JavdbCandidate[]
  error?: string
  selected: boolean
  magnetIndex: number
  importState?: BatchImportState
  importError?: string
}

type MagnetImportOutcome =
  | { kind: 'existing' }
  | { kind: 'existing-unresolved'; error: string }
  | { kind: 'upgraded' }
  | { kind: 'imported' }
  | { kind: 'imported-magnet-only'; error: string }

const ui = useUiStore()
const library = useLibraryStore()
const toast = useToastStore()
const viewer = useViewerStore()
const backend = getBackend()

const query = ref('')
const loading = ref(false)
const error = ref('')
const result = ref<JavdbLookup | null>(null)
const inputRef = ref<InstanceType<typeof UiTextarea> | null>(null)
const busyHash = ref('')
const busyKind = ref<'import' | 'download' | ''>('')
const coverFailedUrl = ref('')
const batchItems = ref<BatchLookupItem[]>([])
const batchRunning = ref(false)
const batchImporting = ref(false)
const batchProgress = ref({ current: 0, total: 0, query: '' })
const batchImportProgress = ref({ current: 0, total: 0 })
const batchImportSummary = ref('')
const batchInput = ref('')
let batchItemId = 0
let lookupSequence = 0

const movie = computed<JavdbMovie | null>(() => result.value?.movie ?? null)
const candidates = computed<JavdbCandidate[]>(() => result.value?.candidates ?? [])
const warnings = computed<string[]>(() => result.value?.warnings ?? [])
const querying = computed(() => loading.value || batchRunning.value)
const lookupBusy = computed(() => querying.value || batchImporting.value)
const batchProgressPercent = computed(() =>
  batchProgress.value.total
    ? Math.round((batchProgress.value.current / batchProgress.value.total) * 100)
    : 0,
)
const batchImportPercent = computed(() =>
  batchImportProgress.value.total
    ? Math.round((batchImportProgress.value.current / batchImportProgress.value.total) * 100)
    : 0,
)
const batchReadyCount = computed(() => batchItems.value.filter((item) => item.status === 'ready').length)
const batchIssueCount = computed(
  () =>
    batchItems.value.filter(
      (item) => item.status === 'unresolved' || item.status === 'error' || item.importState === 'failed',
    ).length,
)
const batchSelectableItems = computed(() => batchItems.value.filter(isBatchItemSelectable))
const batchSelectableCount = computed(() => batchSelectableItems.value.length)
const selectedCount = computed(() => batchSelectableItems.value.filter((item) => item.selected).length)
const batchAllSelected = computed(
  () => batchSelectableItems.value.length > 0 && batchSelectableItems.value.every((item) => item.selected),
)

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
      batchRunning.value = false
      // 批量导入一旦开始就让它完成：关闭后重开不应允许下一轮导入同时运行。
      for (const item of batchItems.value) {
        if (item.status === 'pending' || item.status === 'loading') {
          item.status = 'error'
          item.error = '查询已取消'
        }
      }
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

function preferredMagnetIndex(magnets: JavdbMagnet[]): number {
  let bestIndex = 0
  let bestScore = -1
  for (const [index, magnet] of magnets.entries()) {
    const score = (magnet.hd ? 2 : 0) + (magnet.subtitled ? 1 : 0)
    if (score > bestScore) {
      bestIndex = index
      bestScore = score
    }
  }
  return bestIndex
}

function batchMagnet(item: BatchLookupItem): JavdbMagnet | undefined {
  return item.movie?.magnets[item.magnetIndex]
}

function isBatchItemSelectable(item: BatchLookupItem): boolean {
  return item.status === 'ready' && (!item.importState || item.importState === 'failed')
}

function setBatchSelected(item: BatchLookupItem, selected: boolean): void {
  if (!isBatchItemSelectable(item)) return
  item.selected = selected
}

function setBatchSelectedFromEvent(item: BatchLookupItem, event: Event): void {
  setBatchSelected(item, (event.target as HTMLInputElement).checked)
}

function toggleAllBatch(selected: boolean): void {
  for (const item of batchSelectableItems.value) item.selected = selected
}

function toggleAllBatchFromEvent(event: Event): void {
  toggleAllBatch((event.target as HTMLInputElement).checked)
}

function canReviewBatchItem(item: BatchLookupItem): boolean {
  if (item.movie) return item.status === 'ready' || item.status === 'unresolved'
  return item.status === 'unresolved' && Boolean(item.candidates?.length)
}

function batchImportLabel(item: BatchLookupItem): string {
  switch (item.importState) {
    case 'imported':
      return '已导入资料库'
    case 'imported-magnet-only':
      return `已按 JavDB 磁力导入资料库；未获取 MissAV 播放链接（${item.importError ?? '解析失败'}）`
    case 'upgraded':
      return '已补充 MissAV 播放链接，并更新 JavDB 资料'
    case 'existing':
      return '已在资料库中，跳过重复导入'
    case 'existing-unresolved':
      return `已在资料库中；未获取 MissAV 播放链接（${item.importError ?? '解析失败'}）`
    case 'failed':
      return `导入失败：${item.importError ?? '请稍后重试'}`
    case 'importing':
      return '正在导入…'
    default:
      return ''
  }
}

function batchImportTone(item: BatchLookupItem): string {
  if (item.importState === 'failed') return 'text-destructive'
  if (item.importState === 'importing') return 'text-primary'
  if (item.importState === 'existing' || item.importState === 'existing-unresolved') return 'text-muted-foreground'
  if (item.importState) return 'text-emerald-700 dark:text-emerald-400'
  return 'text-muted-foreground'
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
  if (lookupBusy.value) return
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


function splitLookupInput(value: string): string[] {
  const blocks = value
    .split(/[\n\r,，;；]+/)
    .map((part) => part.trim())
    .filter(Boolean)
  const tokens: string[] = []
  for (const block of blocks) {
    const words = block.split(/\s+/).filter(Boolean)
    const codeWords =
      words.length > 1 &&
      words.every(
        (word) => /^[A-Za-z0-9]+(?:[-_][A-Za-z0-9]+)+$/.test(word) || /^\d{3,}$/.test(word),
      )
    if (codeWords) tokens.push(...words)
    else tokens.push(block)
  }
  const seen = new Set<string>()
  return tokens.filter((token) => {
    const key = token.toLowerCase()
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

async function runBatchLookup(tokens: string[]): Promise<void> {
  const lookup = backend.javdbLookup
  if (typeof lookup !== 'function') {
    error.value = '当前环境不支持番号查询，请使用桌面端应用。'
    return
  }
  const sequence = ++lookupSequence
  error.value = ''
  result.value = null
  resetCoverFailure()
  batchImportSummary.value = ''
  batchItems.value = tokens.map((input) => {
    batchItemId += 1
    return {
      id: batchItemId,
      query: input,
      status: 'pending' as const,
      selected: true,
      magnetIndex: 0,
    }
  })
  batchRunning.value = true
  batchProgress.value = { current: 0, total: tokens.length, query: '' }
  try {
    for (let index = 0; index < batchItems.value.length; index += 1) {
      if (sequence !== lookupSequence) return
      const item = batchItems.value[index]!
      item.status = 'loading'
      batchProgress.value = { current: index + 1, total: tokens.length, query: item.query }
      try {
        const response = await lookup(item.query)
        if (sequence !== lookupSequence) return
        if (response.matched && response.movie) {
          item.movie = response.movie
          if (response.movie.magnets.length) {
            item.magnetIndex = preferredMagnetIndex(response.movie.magnets)
            item.status = 'ready'
          } else {
            item.status = 'unresolved'
            item.error = '这个 JavDB 页面暂时没有可用的磁力链接'
          }
        } else {
          item.candidates = response.candidates ?? []
          item.status = 'unresolved'
          item.error = item.candidates.length
            ? '未找到完全匹配的番号，有 ' + item.candidates.length + ' 条候选'
            : '未找到匹配的影片'
        }
      } catch (lookupError) {
        if (sequence !== lookupSequence) return
        item.status = 'error'
        item.error = errorMessage(lookupError) || '番号查询失败，请稍后重试'
      }
    }
  } finally {
    if (sequence === lookupSequence) {
      batchRunning.value = false
      batchProgress.value = { current: tokens.length, total: tokens.length, query: '' }
    }
  }
}

async function submit(): Promise<void> {
  if (lookupBusy.value) return
  const tokens = splitLookupInput(query.value)
  if (!tokens.length) {
    error.value = '请输入番号、关键词或 JavDB / MissAV 链接'
    return
  }
  batchInput.value = query.value.trim()
  if (tokens.length === 1) {
    batchItems.value = []
    batchImportSummary.value = ''
    await runLookup(tokens[0]!)
    return
  }
  await runBatchLookup(tokens)
}

function handleQueryKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return
  event.preventDefault()
  void submit()
}

function reviewBatchItem(item: BatchLookupItem): void {
  if (lookupBusy.value) return
  if (item.movie) {
    result.value = { query: item.query, matched: true, movie: item.movie, candidates: [] }
  } else if (item.candidates?.length) {
    result.value = {
      query: item.query,
      matched: false,
      candidates: item.candidates,
      warnings: item.error ? [item.error] : [],
    }
  } else {
    return
  }
  error.value = ''
  query.value = item.query
  resetCoverFailure()
}

function returnToBatch(): void {
  if (lookupBusy.value || !batchItems.value.length) return
  result.value = null
  error.value = ''
  resetCoverFailure()
  query.value = batchInput.value
}
async function chooseCandidate(candidate: JavdbCandidate): Promise<void> {
  if (lookupBusy.value) return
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

function dedupeTagGroups(...groups: Array<string[] | undefined>): string[] {
  const seen = new Set<string>()
  const tags: string[] = []
  for (const group of groups) {
    for (const raw of group ?? []) {
      const tag = raw.trim()
      const key = tag.toLowerCase()
      if (!tag || seen.has(key)) continue
      seen.add(key)
      tags.push(tag)
    }
  }
  return tags
}

async function resolveMissavPage(current: JavdbMovie): Promise<{ result: ResolveResult | null; error: string }> {
  const pageUrl = missavUrlForCode(current.code)
  if (!pageUrl) return { result: null, error: '番号无法转换为 MissAV 链接' }
  try {
    const result = await backend.resolveUrl(pageUrl)
    if (!result.playbackUrl?.trim()) {
      return { result: null, error: 'MissAV 页面中未找到播放地址' }
    }
    return { result, error: '' }
  } catch (resolveError) {
    return { result: null, error: errorMessage(resolveError) || 'MissAV 解析失败' }
  }
}

function buildDraft(current: JavdbMovie, magnet: JavdbMagnet, resolved?: ResolveResult): ItemDraft {
  const resolvedMeta = resolved ?? null
  const missavPlayback = resolvedMeta?.playbackUrl?.trim()
  const missavPageUrl = missavPlayback ? resolvedMeta?.sourceUrl.trim() || missavUrlForCode(current.code) : null
  const details = [`JavDB 影片页：${current.pageUrl}`]
  if (missavPageUrl) details.push(`MissAV 播放页：${missavPageUrl}`)
  if (current.maker) details.push(`制作：${current.maker}`)
  if (current.series) details.push(`系列：${current.series}`)
  if (current.director) details.push(`导演：${current.director}`)
  details.push(`磁力：${magnet.name}${magnet.sizeLabel ? ` · ${magnet.sizeLabel}` : ''}`)
  const yearText = current.releaseDate?.slice(0, 4)
  const year = yearText && /^\d{4}$/.test(yearText) ? Number(yearText) : undefined
  return {
    title: `${current.code} ${current.title}`.trim(),
    source: missavPageUrl ? 'missav' : 'magnet',
    sourceUrl: missavPageUrl || magnet.uri,
    playbackUrl: missavPageUrl ? missavPlayback : undefined,
    downloadUrl: magnet.uri,
    coverUrl: current.coverUrl || resolvedMeta?.coverUrl,
    images: current.previewImages.length ? current.previewImages : resolvedMeta?.images ?? [],
    author: current.maker || resolvedMeta?.author,
    performers: current.performers.length ? current.performers : resolvedMeta?.performers ?? [],
    tags: dedupeTagGroups(current.tags, ['JavDB'], resolvedMeta?.tags),
    description: details.join(' · '),
    durationSec: current.durationSec ?? resolvedMeta?.durationSec,
    year,
  }
}

/** Fill MissAV playback into a previously imported magnet-only item without losing user edits. */
function upgradeDraftForMissav(
  existing: MediaItem,
  current: JavdbMovie,
  magnet: JavdbMagnet,
  resolved: ResolveResult,
): Partial<MediaItem> {
  const draft = buildDraft(current, magnet, resolved)
  const pageUrl = draft.sourceUrl || missavUrlForCode(current.code) || ''
  const previousDescription = existing.description?.trim() || ''
  const description =
    pageUrl && !previousDescription.includes(pageUrl)
      ? [previousDescription, `MissAV 播放页：${pageUrl}`].filter(Boolean).join(' · ')
      : previousDescription || draft.description
  return {
    source: draft.source,
    sourceUrl: draft.sourceUrl,
    playbackUrl: draft.playbackUrl,
    downloadUrl: existing.downloadUrl || draft.downloadUrl,
    coverUrl: existing.coverUrl || draft.coverUrl,
    images: existing.images?.length ? existing.images : draft.images,
    author: existing.author || draft.author,
    performers: existing.performers?.length ? existing.performers : draft.performers,
    tags: dedupeTagGroups(existing.tags, draft.tags),
    description,
    durationSec: existing.durationSec ?? draft.durationSec,
    year: existing.year ?? draft.year,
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

async function importMovieMagnet(current: JavdbMovie, magnet: JavdbMagnet): Promise<MagnetImportOutcome> {
  const existing = existingForMagnet(magnet)
  if (existing?.playbackUrl?.trim()) return { kind: 'existing' }
  const missav = await resolveMissavPage(current)
  if (existing) {
    if (!missav.result) return { kind: 'existing-unresolved', error: missav.error }
    await ui.updateCatalogItem(existing.id, upgradeDraftForMissav(existing, current, magnet, missav.result))
    return { kind: 'upgraded' }
  }
  library.createItemFromDraft(buildDraft(current, magnet, missav.result ?? undefined))
  if (missav.result) return { kind: 'imported' }
  return { kind: 'imported-magnet-only', error: missav.error }
}

async function importMagnet(magnet: JavdbMagnet): Promise<void> {
  const current = movie.value
  if (!current || busyHash.value || lookupBusy.value) return
  busyHash.value = magnet.hash
  busyKind.value = 'import'
  try {
    const outcome = await importMovieMagnet(current, magnet)
    switch (outcome.kind) {
      case 'existing':
        toast.info('这条磁力已经在资料库中')
        break
      case 'existing-unresolved':
        toast.info(`这条磁力已经在资料库中，但未能获取 MissAV 播放链接（${outcome.error}）`)
        break
      case 'upgraded':
        toast.success(`${current.code} 已补充 MissAV 播放链接，并更新 JavDB 资料`)
        break
      case 'imported':
        toast.success(`${current.code} 已导入资料库（MissAV 播放 + JavDB 磁力）`)
        break
      case 'imported-magnet-only':
        toast.info(`未能获取 MissAV 播放链接（${outcome.error}），已按 JavDB 磁力导入资料库`)
        break
    }
  } catch (importError) {
    toast.error(importError, '导入资料库失败')
  } finally {
    busyHash.value = ''
    busyKind.value = ''
  }
}

async function importSelectedBatch(): Promise<void> {
  if (lookupBusy.value || !batchSelectableCount.value) return
  const selected = batchSelectableItems.value.filter((item) => item.selected)
  if (!selected.length) return
  batchImporting.value = true
  batchImportSummary.value = ''
  batchImportProgress.value = { current: 0, total: selected.length }
  let imported = 0
  let magnetOnly = 0
  let upgraded = 0
  let existing = 0
  let failed = 0
  try {
    for (const [index, item] of selected.entries()) {
      const current = item.movie
      const magnet = batchMagnet(item)
      if (!current || !magnet) {
        item.importState = 'failed'
        item.importError = '缺少可导入的影片或磁力链接'
        failed += 1
        continue
      }
      batchImportProgress.value = { current: index + 1, total: selected.length }
      item.importState = 'importing'
      item.importError = undefined
      try {
        const outcome = await importMovieMagnet(current, magnet)
        if (outcome.kind === 'imported') {
          item.importState = 'imported'
          imported += 1
        } else if (outcome.kind === 'imported-magnet-only') {
          item.importState = 'imported-magnet-only'
          item.importError = outcome.error
          imported += 1
          magnetOnly += 1
        } else if (outcome.kind === 'upgraded') {
          item.importState = 'upgraded'
          upgraded += 1
        } else {
          item.importState = outcome.kind
          if (outcome.kind === 'existing-unresolved') item.importError = outcome.error
          existing += 1
        }
      } catch (importError) {
        item.importState = 'failed'
        item.importError = errorMessage(importError) || '导入失败，请稍后重试'
        failed += 1
      }
    }
  } finally {
    batchImporting.value = false
    batchImportProgress.value = { current: selected.length, total: selected.length }
  }
  const parts: string[] = []
  if (imported) parts.push(`成功导入 ${imported} 个`)
  if (magnetOnly) parts.push(`其中 ${magnetOnly} 个未获取 MissAV 播放链接，已按磁力导入`)
  if (upgraded) parts.push(`补充播放链接 ${upgraded} 个`)
  if (existing) parts.push(`已在资料库 ${existing} 个`)
  if (failed) parts.push(`${failed} 个导入失败，可重新勾选后重试`)
  batchImportSummary.value = parts.join('，')
  if (failed) toast.error(batchImportSummary.value)
  else if (imported || upgraded) toast.success(`${batchImportSummary.value}，批量导入完成`)
  else toast.info(`${batchImportSummary.value}，没有新增项目`)
}

async function downloadMagnet(magnet: JavdbMagnet): Promise<void> {
  const current = movie.value
  if (!current || busyHash.value || lookupBusy.value) return
  busyHash.value = magnet.hash
  busyKind.value = 'download'
  try {
    let entry = existingForMagnet(magnet)
    if (!entry) {
      const missav = await resolveMissavPage(current)
      entry = library.createItemFromDraft(buildDraft(current, magnet, missav.result ?? undefined))
      if (missav.result) {
        toast.success(`${current.code} 已导入资料库，开始下载`)
      } else {
        toast.info(`未能获取 MissAV 播放链接（${missav.error}），已按 JavDB 磁力导入并开始下载`)
      }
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
          <UiTextarea
            id="vv-javdb-query"
            ref="inputRef"
            v-model="query"
            class="min-w-[180px] flex-1"
            :rows="2"
            :invalid="Boolean(error)"
            placeholder="输入番号（每行一个，也可用逗号分隔），或粘贴 JavDB / MissAV 链接"
            autocomplete="off"
            spellcheck="false"
            :disabled="lookupBusy"
            data-vv-javdb-input
            @keydown="handleQueryKeydown"
          />
          <UiButton type="submit" :disabled="lookupBusy || !query.trim()" data-vv-javdb-submit>
            <LoaderCircle v-if="querying" class="size-3.5 animate-spin" />
            <Search v-else class="size-3.5" />
            {{ querying ? '查询中…' : '查询' }}
          </UiButton>
        </form>
        <p class="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] leading-[17px] text-muted-foreground">
          <Sparkles class="size-3 shrink-0 text-primary" />
          支持一次输入多个番号（每行一个或用逗号分隔，Enter 查询、Shift+Enter 换行），也可输入关键词、JavDB 影片链接与 MissAV 链接。通过 Jina Reader 读取 JavDB，首次查询可能需要 10–30 秒。
        </p>
      </div>

      <div
        v-if="batchItems.length && (result || error)"
        class="flex flex-wrap items-center justify-between gap-2"
      >
        <UiButton
          variant="outline"
          size="sm"
          :disabled="lookupBusy"
          data-vv-javdb-batch-back
          @click="returnToBatch()"
        >
          <ArrowLeft class="size-3.5" />
          返回批量结果
        </UiButton>
        <span class="text-[11px] text-muted-foreground">正在查看 {{ query.trim() }} 的单条详情</span>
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
        v-if="!lookupBusy && !result && !error && !batchItems.length"
        class="flex flex-col items-center justify-center gap-2 rounded-[6px] border border-dashed border-border px-5 py-12 text-center"
      >
        <div class="flex size-11 items-center justify-center rounded-full bg-primary/10 text-primary">
          <Search class="size-5" />
        </div>
        <p class="text-[13px] font-medium text-foreground">输入番号即可查询 JavDB</p>
        <p class="max-w-[440px] text-[11.5px] leading-[18px] text-muted-foreground">
          例如 SSIS-348。查询后会显示影片资料、预览图以及多条磁力链接；导入资料库时会同时保存 MissAV 播放链接、JavDB 磁力、预览图和出演等资料。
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

      <section
        v-if="batchItems.length && !result"
        class="space-y-3"
        data-vv-javdb-batch
        aria-label="批量查询结果"
      >
        <div class="overflow-hidden rounded-[7px] border border-border">
          <div class="border-b border-border/70 bg-muted/20 px-3 py-2.5">
            <div class="flex flex-wrap items-start justify-between gap-2">
              <div class="min-w-0">
                <h3 class="text-[12.5px] font-semibold text-foreground">
                  {{ batchRunning ? '正在批量查询…' : '批量查询结果' }}
                </h3>
                <p class="mt-0.5 text-[11px] leading-[17px] text-muted-foreground">
                  <template v-if="batchRunning">
                    正在查询第 {{ batchProgress.current }} / {{ batchProgress.total }} 个：{{ batchProgress.query }}
                  </template>
                  <template v-else>
                    共 {{ batchItems.length }} 个番号，{{ batchSelectableCount }} 个可导入，{{ batchIssueCount }} 个需要处理
                  </template>
                </p>
              </div>
              <span v-if="batchRunning" class="text-[11px] text-muted-foreground">{{ batchProgressPercent }}%</span>
            </div>
            <div
              v-if="batchRunning"
              class="mt-2 h-1.5 overflow-hidden rounded-full bg-border/70"
              role="progressbar"
              :aria-valuemin="0"
              :aria-valuemax="batchProgress.total"
              :aria-valuenow="batchProgress.current"
              aria-label="批量查询进度"
            >
              <div class="h-full rounded-full bg-primary transition-[width] duration-200" :style="{ width: batchProgressPercent + '%' }" />
            </div>
          </div>

          <div
            v-if="batchSelectableCount"
            class="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 px-3 py-2"
          >
            <label class="inline-flex items-center gap-2 text-[11.5px] text-foreground">
              <input
                type="checkbox"
                class="size-3.5 accent-primary"
                :checked="batchAllSelected"
                :disabled="lookupBusy"
                data-vv-javdb-batch-select-all
                @change="toggleAllBatchFromEvent"
              />
              全选可导入项
            </label>
            <span class="text-[11px] text-muted-foreground">已选 {{ selectedCount }} / {{ batchSelectableCount }}</span>
          </div>

          <ul class="divide-y divide-border/70">
            <li
              v-for="item in batchItems"
              :key="item.id"
              class="flex items-start gap-2.5 px-3 py-3"
              :data-vv-javdb-batch-item="item.query"
              :data-status="item.status"
            >
              <input
                v-if="isBatchItemSelectable(item)"
                type="checkbox"
                class="mt-0.5 size-3.5 shrink-0 accent-primary"
                :checked="item.selected"
                :disabled="lookupBusy"
                :aria-label="'选择 ' + item.query"
                data-vv-javdb-batch-select
                @change="setBatchSelectedFromEvent(item, $event)"
              />
              <span v-else class="mt-0.5 size-3.5 shrink-0" />
              <div class="min-w-0 flex-1">
                <div class="flex flex-wrap items-center gap-1.5">
                  <span class="rounded-[4px] bg-primary/10 px-1.5 py-0.5 font-mono text-[11.5px] font-semibold text-primary">
                    {{ item.movie?.code ?? item.query }}
                  </span>
                  <span v-if="item.status === 'pending'" class="text-[10.5px] text-muted-foreground">等待查询</span>
                  <span v-else-if="item.status === 'loading'" class="inline-flex items-center gap-1 text-[10.5px] text-primary">
                    <LoaderCircle class="size-3 animate-spin" /> 查询中…
                  </span>
                  <span v-else-if="item.status === 'unresolved'" class="text-[10.5px] font-medium text-amber-700 dark:text-amber-400">需要处理</span>
                  <span v-else-if="item.status === 'error'" class="text-[10.5px] font-medium text-destructive">查询失败</span>
                  <span
                    v-else-if="item.status === 'ready' && !item.importState"
                    class="text-[10.5px] font-medium text-emerald-700 dark:text-emerald-400"
                  >可导入</span>
                  <button
                    v-if="canReviewBatchItem(item)"
                    type="button"
                    class="ml-auto rounded-[4px] px-1.5 py-0.5 text-[11px] font-medium text-primary hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:cursor-wait disabled:opacity-55"
                    :disabled="lookupBusy"
                    data-vv-javdb-batch-review
                    @click="reviewBatchItem(item)"
                  >
                    {{ item.status === 'ready' ? '查看详情' : '查看候选' }}
                  </button>
                </div>
                <p v-if="item.movie" class="mt-1 text-[12px] leading-[18px] text-foreground">{{ item.movie.title }}</p>
                <p
                  v-if="item.importState"
                  class="mt-1 break-words text-[11px] leading-[17px]"
                  :class="batchImportTone(item)"
                  data-vv-javdb-batch-state
                >
                  {{ batchImportLabel(item) }}
                </p>
                <p
                  v-else-if="item.error"
                  class="mt-1 break-words text-[11px] leading-[17px] text-destructive"
                  data-vv-javdb-batch-error
                >
                  {{ item.error }}
                </p>
                <div
                  v-if="item.status === 'ready' && item.movie && (!item.importState || item.importState === 'failed')"
                  class="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground"
                >
                  <span class="shrink-0">磁力</span>
                  <select
                    v-if="item.movie.magnets.length > 1"
                    v-model="item.magnetIndex"
                    class="h-7 min-w-0 max-w-full rounded-[4px] border border-input bg-background px-1.5 text-[11px] text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25 disabled:cursor-not-allowed disabled:opacity-55"
                    :disabled="lookupBusy"
                    :aria-label="item.query + ' 的可用磁力'"
                    data-vv-javdb-batch-magnet
                  >
                    <option v-for="(magnet, index) in item.movie.magnets" :key="magnet.hash" :value="index">
                      {{ index + 1 }}. {{ magnet.name }}{{ magnet.sizeLabel ? ' · ' + magnet.sizeLabel : '' }}
                    </option>
                  </select>
                  <template v-else>
                    <span class="break-words">{{ batchMagnet(item)?.name }}</span>
                    <span v-if="batchMagnet(item)?.sizeLabel">· {{ batchMagnet(item)?.sizeLabel }}</span>
                  </template>
                  <span v-if="batchMagnet(item)?.hd" class="rounded-[4px] bg-sky-500/10 px-1.5 py-0.5 text-[10.5px] font-semibold text-sky-700 dark:text-sky-400">HD</span>
                  <span v-if="batchMagnet(item)?.subtitled" class="rounded-[4px] bg-emerald-500/10 px-1.5 py-0.5 text-[10.5px] font-semibold text-emerald-700 dark:text-emerald-400">字幕</span>
                </div>
              </div>
            </li>
          </ul>

          <div v-if="batchSelectableCount" class="border-t border-border/70 bg-muted/15 px-3 py-2.5">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <p class="text-[11px] leading-[17px] text-muted-foreground">
                <template v-if="batchImporting">
                  正在导入 {{ batchImportProgress.current }} / {{ batchImportProgress.total }}，请稍候…
                </template>
                <template v-else-if="selectedCount">
                  将按所选磁力导入；会自动尝试匹配 MissAV 播放链接。
                </template>
                <template v-else>勾选至少一个番号后再导入。</template>
              </p>
              <UiButton
                size="sm"
                :disabled="lookupBusy || !selectedCount"
                data-vv-javdb-batch-import
                @click="importSelectedBatch()"
              >
                <LoaderCircle v-if="batchImporting" class="size-3 animate-spin" />
                <Plus v-else class="size-3" />
                {{ batchImporting ? '导入中…' : selectedCount ? `导入选中 ${selectedCount} 个` : '导入选中' }}
              </UiButton>
            </div>
            <div
              v-if="batchImporting"
              class="mt-2 h-1.5 overflow-hidden rounded-full bg-border/70"
              role="progressbar"
              :aria-valuemin="0"
              :aria-valuemax="batchImportProgress.total"
              :aria-valuenow="batchImportProgress.current"
              aria-label="批量导入进度"
            >
              <div class="h-full rounded-full bg-primary transition-[width] duration-200" :style="{ width: batchImportPercent + '%' }" />
            </div>
          </div>
        </div>
        <p
          v-if="batchImportSummary"
          class="rounded-[5px] border border-border bg-muted/20 px-3 py-2 text-[11.5px] leading-[18px] text-foreground"
          role="status"
          aria-live="polite"
          data-vv-javdb-batch-summary
        >
          {{ batchImportSummary }}
        </p>
      </section>

      <div v-if="!querying && result && !result.matched" class="space-y-3" data-vv-javdb-candidates>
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
              :disabled="lookupBusy"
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

      <div v-if="!querying && movie" class="space-y-4" data-vv-javdb-movie>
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
            <p class="mt-0.5 text-[11px] text-muted-foreground">共 {{ movie.magnets.length }} 条 · 导入和下载时会匹配 MissAV 播放链接，并保存 JavDB 磁力、预览图和出演等资料</p>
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
                  <UiButton variant="ghost" size="sm" :disabled="Boolean(busyHash) || lookupBusy" @click="copyMagnet(magnet)">
                    <Copy class="size-3" />
                    复制
                  </UiButton>
                  <UiButton
                    variant="outline"
                    size="sm"
                    :disabled="Boolean(busyHash) || lookupBusy"
                    data-vv-javdb-import
                    @click="importMagnet(magnet)"
                  >
                    <LoaderCircle v-if="busyHash === magnet.hash && busyKind === 'import'" class="size-3 animate-spin" />
                    <Plus v-else class="size-3" />
                    {{ busyHash === magnet.hash && busyKind === 'import' ? '解析 MissAV…' : '导入资料库' }}
                  </UiButton>
                  <UiButton
                    size="sm"
                    :disabled="Boolean(busyHash) || lookupBusy"
                    data-vv-javdb-download
                    @click="downloadMagnet(magnet)"
                  >
                    <LoaderCircle v-if="busyHash === magnet.hash && busyKind === 'download'" class="size-3 animate-spin" />
                    <Download v-else class="size-3" />
                    {{ busyHash === magnet.hash && busyKind === 'download' ? '解析并下载…' : '下载' }}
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
        播放链接来自 MissAV，影片资料与磁力来自 JavDB
      </p>
      <UiButton variant="outline" @click="ui.closeJavdbLookup()">关闭</UiButton>
    </template>
  </BaseDialog>
</template>
