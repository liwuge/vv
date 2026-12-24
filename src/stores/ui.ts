import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import type {
  LibraryFilters,
  MediaItem,
  QuickView,
  ResolveResult,
  SettingsTab,
  SortKey,
  SourceId,
} from '@/lib/types'
import { SOURCE_IDS } from '@/lib/types'
import {
  computeFacetCounts,
  computeQuickCounts,
  createDefaultFilters,
  filterItems,
  hasAnyFilter,
  type FacetKey,
} from '@/lib/library'
import {
  downloadableVideoUrl,
  isHttpUrl,
  isImageOnlyMedia,
  isInstagramSourceUrl,
  isMissavSourceUrl,
  isYtDlpSourceUrl,
  isXStatusUrl,
  normalizeLinkInput,
  parseMagnet,
  playableMediaUrl,
  resolveLinkLocally,
  splitLinkInputs,
} from '@/lib/sources'
import type { ItemDraft } from '@/lib/sources'
import { copyText, errorMessage, truncate } from '@/lib/utils'
import { getBackend } from '@/lib/backend'
import { useLibraryStore } from './library'
import { useSettingsStore } from './settings'
import { useDownloadsStore } from './downloads'
import { useToastStore } from './toast'
import { useHiddenStore } from './hidden'

export interface ImportLinkFailure {
  link: string
  message: string
}

export interface ImportBatchResult {
  imported: MediaItem[]
  duplicateCount: number
  failures: ImportLinkFailure[]
}

export const useUiStore = defineStore('ui', () => {
  const library = useLibraryStore()
  const settings = useSettingsStore()
  const downloads = useDownloadsStore()
  const toast = useToastStore()
  const hidden = useHiddenStore()
  const backend = getBackend()

  const filters = ref<LibraryFilters>(createDefaultFilters())
  const sidebarOpen = ref(false)
  const sidebarCollapsed = ref(false)

  const detailId = ref<string | null>(null)
  const playerId = ref<string | null>(null)
  const editorId = ref<string | null>(null)
  const editorOpen = ref(false)
  const importOpen = ref(false)
  const importPrefill = ref('')
  const queueOpen = ref(false)
  const settingsOpen = ref(false)
  const settingsTab = ref<SettingsTab>('appearance')
  const deleteTargetId = ref<string | null>(null)

  const resolving = ref(false)
  const resolvingId = ref<string | null>(null)

  // Library filters operate on media item IDs, while activeIds identifies jobs.
  const downloadingIds = computed(() => downloads.activeItemIds)
  const filteredItems = computed(() => filterItems(library.items, filters.value, downloadingIds.value))
  const quickCounts = computed(() => computeQuickCounts(library.items, filters.value, downloadingIds.value))
  const facets = computed(() => computeFacetCounts(library.items, filters.value, downloadingIds.value))
  // Hidden items are not part of library.items; fall back to the unlocked
  // hidden vault so the detail dialog can inspect them while browsing.
  const selectedItem = computed(() => {
    if (!detailId.value) return undefined
    return library.getItem(detailId.value) ?? hidden.items.find((item) => item.id === detailId.value)
  })
  const playerItem = computed(() => {
    if (!playerId.value) return undefined
    return library.getItem(playerId.value) ?? hidden.items.find((item) => item.id === playerId.value)
  })
  const editorItem = computed(() => (editorId.value ? library.getItem(editorId.value) : undefined))
  const deleteTarget = computed(() => (deleteTargetId.value ? library.getItem(deleteTargetId.value) : undefined))
  const anyFilter = computed(() => hasAnyFilter(filters.value))
  const detailOpen = computed({
    get: () => Boolean(selectedItem.value),
    set: (open: boolean) => {
      if (!open) closeDetail()
    },
  })
  const playerOpen = computed({
    get: () => Boolean(playerItem.value),
    set: (open: boolean) => {
      if (!open) closePlayer()
    },
  })

  function closeMobileSidebar(): void {
    sidebarOpen.value = false
  }

  function toggleSidebarCollapsed(): void {
    sidebarCollapsed.value = !sidebarCollapsed.value
  }

  function setQuick(quick: QuickView): void {
    filters.value.quick = quick
    hidden.browsing = false
    closeMobileSidebar()
  }

  function setSearch(search: string): void {
    filters.value.search = search
    hidden.browsing = false
  }

  function setSort(sort: SortKey): void {
    filters.value.sort = sort
    filters.value.sortDirection = sort === 'title' || sort === 'viewed' ? 'asc' : 'desc'
  }

  function toggleSortDirection(): void {
    filters.value.sortDirection = filters.value.sortDirection === 'asc' ? 'desc' : 'asc'
  }

  function toggleFacet(kind: FacetKey, value: string): void {
    hidden.browsing = false
    if (kind === 'sources') {
      const source = value as SourceId
      const current = filters.value.sources
      filters.value.sources = current.includes(source)
        ? current.filter((entry) => entry !== source)
        : [...current, source]
    } else {
      const current = filters.value[kind]
      filters.value[kind] = current.includes(value)
        ? current.filter((entry) => entry !== value)
        : [...current, value]
    }
  }

  function clearFacet(kind: FacetKey): void {
    hidden.browsing = false
    if (kind === 'sources') filters.value.sources = []
    else filters.value[kind] = []
  }

  function clearAllFilters(): void {
    hidden.browsing = false
    filters.value = createDefaultFilters()
  }

  function clearSearch(): void {
    hidden.browsing = false
    filters.value.search = ''
  }

  function openDetail(id: string): void {
    const inLibrary = Boolean(library.getItem(id))
    const inHidden = !inLibrary && hidden.items.some((item) => item.id === id)
    if (!inLibrary && !inHidden) return
    if (inLibrary) library.markViewed(id)
    detailId.value = id
  }

  function closeDetail(): void {
    detailId.value = null
  }

  function openPlayer(id: string): void {
    const inLibrary = Boolean(library.getItem(id))
    const inHidden = !inLibrary && hidden.items.some((item) => item.id === id)
    if (!inLibrary && !inHidden) return
    if (inLibrary) library.markViewed(id)
    playerId.value = id
  }

  function closePlayer(): void {
    playerId.value = null
  }

  function openEditor(id?: string | null): void {
    if (id && !library.getItem(id)) return
    editorId.value = id || null
    editorOpen.value = true
  }

  function closeEditor(): void {
    editorOpen.value = false
    editorId.value = null
  }

  function openImport(prefill = ''): void {
    importPrefill.value = prefill
    importOpen.value = true
  }

  function closeImport(): void {
    importOpen.value = false
    importPrefill.value = ''
  }

  function openQueue(): void {
    queueOpen.value = true
  }

  function closeQueue(): void {
    queueOpen.value = false
  }

  function openSettings(target: SettingsTab = 'appearance'): void {
    settingsTab.value = target
    settingsOpen.value = true
  }

  function closeSettings(): void {
    settingsOpen.value = false
  }

  function closeAllOverlays(): void {
    detailId.value = null
    playerId.value = null
    closeEditor()
    closeImport()
    closeQueue()
    closeSettings()
    sidebarOpen.value = false
    deleteTargetId.value = null
  }

  function requestDelete(item: MediaItem): void {
    if (!library.getItem(item.id)) return
    deleteTargetId.value = item.id
  }

  function cancelDelete(): void {
    deleteTargetId.value = null
  }

  async function confirmDelete(deleteLocalFile = false): Promise<boolean> {
    const id = deleteTargetId.value
    const target = id ? library.getItem(id) : undefined
    if (!id || !target) {
      deleteTargetId.value = null
      return false
    }
    for (const job of downloads.jobs.filter(
      (entry) => entry.itemId === id && (entry.status === 'queued' || entry.status === 'downloading'),
    )) {
      await downloads.cancel(job.id)
    }
    const localPath = target.localPath?.trim() || ''
    const deleteFile = deleteLocalFile && Boolean(localPath)
    if (deleteFile) {
      try {
        await downloads.deleteLocalFileForItem(id, localPath)
      } catch (error) {
        toast.error(error, '删除本地文件失败')
        return false
      }
    }
    const removed = library.removeItem(id)
    if (!removed) return false
    if (detailId.value === id) closeDetail()
    if (playerId.value === id) closePlayer()
    if (editorId.value === id) closeEditor()
    deleteTargetId.value = null
    toast.success(deleteFile ? '项目已从资料库移除，本地文件已删除' : '项目已从资料库移除，本地已下载的文件保持不变')
    return true
  }

  function toggleFavorite(id: string): void {
    const item = library.getItem(id)
    if (!item) return
    const next = !item.favorite
    library.updateItem(id, { favorite: next || undefined })
    toast.success(next ? '已加入收藏' : '已取消收藏')
  }

  async function resolvePreview(raw: string): Promise<ResolveResult | null> {
    const input = normalizeLinkInput(raw)
    if (!input) return null
    resolving.value = true
    try {
      return await backend.resolveUrl(input)
    } catch (error) {
      const fallback = resolveLinkLocally(input)
      fallback.warnings = [`${error instanceof Error ? error.message : '解析服务不可用'}；已保留链接并生成本地占位信息。`]
      return fallback
    } finally {
      resolving.value = false
    }
  }

  function assertImportableSource(sourceUrl: string): void {
    if (/^magnet:/i.test(sourceUrl) && !parseMagnet(sourceUrl)) {
      throw new Error('磁力链接格式不完整：缺少 btih 哈希或参数')
    }
  }

  async function resolveImportSource(
    sourceUrl: string,
    preResolved?: ResolveResult,
  ): Promise<ResolveResult> {
    let resolved = preResolved || resolveLinkLocally(sourceUrl)
    if (!preResolved && settings.settings.autoResolveOnImport) {
      try {
        resolved = await backend.resolveUrl(sourceUrl)
      } catch (error) {
        resolved = resolveLinkLocally(sourceUrl)
        resolved.warnings = [
          `${error instanceof Error ? error.message : '来源解析失败'}；已使用本地占位信息导入。`,
        ]
      }
    }

    resolved.sourceUrl = normalizeLinkInput(resolved.sourceUrl || sourceUrl)
    resolved.title = resolved.title?.trim() || '未命名项目'
    return resolved
  }

  function toImportDraft(resolved: ResolveResult): ItemDraft {
    return {
      title: resolved.title,
      source: resolved.source,
      sourceUrl: resolved.sourceUrl,
      playbackUrl: resolved.playbackUrl,
      downloadUrl: resolved.downloadUrl,
      coverUrl: resolved.coverUrl,
      images: resolved.images,
      author: resolved.author,
      performers: resolved.performers || [],
      tags: resolved.tags || [],
      description: resolved.description,
      durationSec: resolved.durationSec,
      year: resolved.year,
    }
  }

  async function importLink(raw: string, preResolved?: ResolveResult): Promise<MediaItem> {
    const sourceUrl = normalizeLinkInput(raw)
    if (!sourceUrl) throw new Error('请先粘贴一个链接')
    assertImportableSource(sourceUrl)
    const resolved = await resolveImportSource(sourceUrl, preResolved)

    const duplicate = library.items.find(
      (item) => item.sourceUrl && item.sourceUrl === resolved.sourceUrl,
    )
    if (duplicate) {
      closeImport()
      openDetail(duplicate.id)
      toast.info('该链接已在资料库中，已为你打开对应项目')
      return duplicate
    }

    const item = library.importResolved(resolved)
    closeImport()
    toast.success(`已添加到资料库：${truncate(item.title, 26)}`)
    if (resolved.warnings?.length && backend.kind === 'tauri') {
      toast.info('来源站点未能完整解析，已保留链接；可在详情页稍后重新解析')
    }
    return item
  }

  /**
   * Import every line of pasted input in one batch. Resolution runs in order
   * so the progress callback is stable and only one library save is issued.
   * A bad link is reported without discarding the rest of the batch.
   */
  async function importLinks(
    raw: string,
    onProgress?: (done: number, total: number) => void,
  ): Promise<ImportBatchResult> {
    const links = splitLinkInputs(raw)
    if (links.length === 0) throw new Error('请先粘贴至少一个链接')

    const failures: ImportLinkFailure[] = []
    const drafts: ItemDraft[] = []
    const seenUrls = new Set(
      library.items.map((entry) => entry.sourceUrl).filter((url): url is string => Boolean(url)),
    )
    let duplicateCount = 0
    let done = 0
    onProgress?.(done, links.length)

    for (const sourceUrl of links) {
      try {
        assertImportableSource(sourceUrl)
        const resolved = await resolveImportSource(sourceUrl)
        if (seenUrls.has(resolved.sourceUrl)) {
          duplicateCount += 1
          continue
        }
        seenUrls.add(resolved.sourceUrl)
        drafts.push(toImportDraft(resolved))
      } catch (error) {
        failures.push({ link: sourceUrl, message: errorMessage(error) })
      } finally {
        done += 1
        onProgress?.(done, links.length)
      }
    }

    const imported = drafts.length ? library.importMany(drafts) : []
    // importMany also deduplicates against the latest library (for example if
    // another action added one of these links while resolution was in flight).
    duplicateCount += drafts.length - imported.length

    if (imported.length) {
      let message = `已添加 ${imported.length} 个项目到资料库`
      if (duplicateCount) message += `，跳过 ${duplicateCount} 条已有链接`
      if (failures.length) message += `，${failures.length} 条未导入`
      toast.success(message)
    } else if (duplicateCount && !failures.length) {
      toast.info(duplicateCount === 1 ? '该链接已在资料库中' : `这 ${duplicateCount} 条链接已在资料库中`)
    }

    return { imported, duplicateCount, failures }
  }

  async function refreshItem(id: string): Promise<MediaItem | undefined> {
    const item = library.getItem(id)
    if (!item) return undefined
    resolvingId.value = id
    try {
      const result = await backend.resolveUrl(item.sourceUrl)
      const current = library.getItem(id)
      if (!current) return undefined
      const hasResolvedMediaMetadata = Boolean(
        result.playbackUrl ||
          result.downloadUrl ||
          result.coverUrl ||
          result.images?.length ||
          result.description?.trim() ||
          result.tags?.length ||
          result.performers?.length ||
          result.durationSec ||
          result.year,
      )
      if (result.warnings?.length && !hasResolvedMediaMetadata) {
        // A failed lookup returns a useful link plus a generated title (for
        // example "X 帖子 #123"). Do not replace the user's title or other
        // curated metadata with that placeholder.
        toast.info(result.warnings[0])
        return current
      }
      const mergedPerformers = [...new Set([...(result.performers || []), ...current.performers])]
      const mergedTags = [...new Set([...current.tags, ...(result.tags || [])])]
      const updated = library.updateItem(id, {
        title: result.title?.trim() || current.title,
        source: isKnownSource(result.source) ? result.source : current.source,
        sourceUrl: result.sourceUrl || current.sourceUrl,
        author: result.author || current.author,
        performers: mergedPerformers,
        tags: mergedTags,
        description: result.description || current.description,
        coverUrl: result.coverUrl || current.coverUrl,
        images: result.images?.length ? result.images : current.images,
        playbackUrl: result.playbackUrl || current.playbackUrl,
        downloadUrl: result.downloadUrl || current.downloadUrl,
        durationSec: result.durationSec ?? current.durationSec,
        year: result.year ?? current.year,
      })
      if (result.warnings?.length) {
        toast.info(result.warnings[0])
      } else {
        toast.success('来源信息已刷新')
      }
      return updated
    } catch (error) {
      toast.error(error, '来源解析失败，原有信息未改动')
      return item
    } finally {
      resolvingId.value = null
    }
  }

  function isKnownSource(value: string): value is SourceId {
    return SOURCE_IDS.includes(value as SourceId)
  }

  function playableUrlFor(item: MediaItem): string | undefined {
    return playableMediaUrl(item)
  }

  function suggestedDownloadName(item: MediaItem, url: string): string {
    const urlExtension = new URL(url).pathname.match(/\.(mp4|webm|mov|m4v|ogv|mkv)$/i)?.[1]?.toLowerCase()
    const existingName = item.fileName?.trim()
    const existingExtension = existingName?.match(/\.(mp4|webm|mov|m4v|ogv|mkv)$/i)?.[1]?.toLowerCase()
    if (urlExtension) {
      // The extension must describe the bytes we are about to request, not a
      // previous local copy or a blanket ".mp4" guess for every direct video.
      if (existingName && existingExtension === urlExtension) return existingName
      const stem = item.title.trim().replace(/\.(mp4|webm|mov|m4v|ogv|mkv)$/i, '').trim() || 'vv-download'
      return `${stem}.${urlExtension}`
    }
    return existingName || `${item.title}.mp4`
  }

  function getDownloadRequest(item: MediaItem): { url: string; kind: 'http' | 'magnet' | 'ytdlp'; suggestedName: string } {
    const magnet = parseMagnet(item.sourceUrl) || (item.downloadUrl ? parseMagnet(item.downloadUrl) : null)
    if (magnet) {
      const base = magnet.displayName || item.fileName?.replace(/\.magnet$/i, '') || item.title
      return {
        url: magnet.uri,
        kind: 'magnet',
        suggestedName: `${base}.magnet`,
      }
    }
    // X 帖子、Instagram 与 yt-dlp 白名单站点的媒体直链往往带签名、会过期；
    // 桌面端统一把来源链接交给 yt-dlp，下载时重新解析并选择最佳格式。
    const normalizedSourceUrl = normalizeLinkInput(item.sourceUrl)
    const wantsYtDlp =
      isXStatusUrl(item.sourceUrl) ||
      isInstagramSourceUrl(item.sourceUrl) ||
      isYtDlpSourceUrl(item.sourceUrl) ||
      isMissavSourceUrl(item.sourceUrl) ||
      item.source === 'instagram' ||
      item.source === 'ytdlp' ||
      item.source === 'missav'
    if (wantsYtDlp && isImageOnlyMedia(item)) {
      throw new Error('该帖子是纯图片内容，已保存封面与元数据，暂不支持下载')
    }
    if (wantsYtDlp && isHttpUrl(normalizedSourceUrl)) {
      const stem = (item.fileName?.trim() || item.title.trim() || 'video')
        .replace(/\.(mp4|webm|mov|m4v|ogv|mkv)$/i, '')
        .trim() || 'video'
      return {
        url: normalizedSourceUrl,
        kind: 'ytdlp',
        suggestedName: `${stem}.mp4`,
      }
    }
    const httpUrl = downloadableVideoUrl(item)
    if (!httpUrl) {
      throw new Error('该来源没有直接的下载地址，请先在详情中重新解析')
    }
    return {
      url: httpUrl,
      kind: 'http',
      suggestedName: suggestedDownloadName(item, httpUrl),
    }
  }

  async function downloadItem(item: MediaItem): Promise<void> {
    const active = downloads.activeJobForItem(item.id)
    if (active) {
      openQueue()
      toast.info('这个项目已经在下载队列中')
      return
    }
    try {
      const request = getDownloadRequest(item)
      const started = await downloads.start({
        itemId: item.id,
        url: request.url,
        suggestedName: request.suggestedName,
        source: item.source,
        kind: request.kind,
      })
      if (started.status !== 'queued' && started.status !== 'downloading') return
      if (request.kind === 'magnet') {
        toast.success('磁力任务已开始保存')
      } else if (request.kind === 'ytdlp') {
        toast.success('已开始通过 yt-dlp 下载，可在下载队列查看进度')
      } else {
        toast.success('已开始下载，可在下载队列查看进度')
      }
    } catch (error) {
      toast.error(error, '无法开始下载')
    }
  }

  async function openExternalItem(item: MediaItem): Promise<void> {
    const target = /^https?:\/\//i.test(item.sourceUrl)
      ? item.sourceUrl
      : item.downloadUrl && /^https?:\/\//i.test(item.downloadUrl)
        ? item.downloadUrl
        : null
    if (!target) {
      toast.error('该条目没有可在浏览器中打开的网页地址')
      return
    }
    try {
      await backend.openExternal(target)
    } catch (error) {
      toast.error(error, '打开链接失败')
    }
  }

  async function copySource(item: MediaItem): Promise<void> {
    const ok = await copyText(item.sourceUrl || item.downloadUrl || item.playbackUrl || '')
    if (ok) toast.success('链接已复制')
    else toast.error('复制失败，请手动选择链接')
  }

  async function revealItem(item: MediaItem): Promise<void> {
    if (!item.localPath) {
      toast.info('尚未下载到本地，没有可显示的文件')
      return
    }
    try {
      await backend.revealPath(item.localPath)
    } catch (error) {
      toast.error(error, '无法打开文件位置')
    }
  }

  async function clearLibrary(): Promise<void> {
    await library.clearLibrary()
    clearAllFilters()
    closeDetail()
    closePlayer()
    toast.success('已清空资料库')
  }

  function exportLibrary(): void {
    const payload = { version: 1, exportedAt: new Date().toISOString(), items: library.items }
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    const stamp = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '')
    anchor.href = url
    anchor.download = `vv-library-${stamp}.json`
    document.body.appendChild(anchor)
    anchor.click()
    anchor.remove()
    setTimeout(() => URL.revokeObjectURL(url), 2000)
    toast.success('资料库 JSON 已导出')
  }

  return {
    filters,
    sidebarOpen,
    sidebarCollapsed,
    detailId,
    playerId,
    editorId,
    editorOpen,
    importOpen,
    importPrefill,
    queueOpen,
    settingsOpen,
    settingsTab,
    deleteTargetId,
    resolving,
    resolvingId,
    filteredItems,
    quickCounts,
    facets,
    selectedItem,
    playerItem,
    editorItem,
    deleteTarget,
    anyFilter,
    detailOpen,
    playerOpen,
    backendKind: backend.kind,
    setQuick,
    setSearch,
    setSort,
    toggleSortDirection,
    toggleFacet,
    clearFacet,
    clearAllFilters,
    clearSearch,
    closeMobileSidebar,
    toggleSidebarCollapsed,
    openDetail,
    closeDetail,
    openPlayer,
    closePlayer,
    openEditor,
    closeEditor,
    openImport,
    closeImport,
    openQueue,
    closeQueue,
    openSettings,
    closeSettings,
    closeAllOverlays,
    requestDelete,
    cancelDelete,
    confirmDelete,
    toggleFavorite,
    resolvePreview,
    importLink,
    importLinks,
    refreshItem,
    playableUrlFor,
    getDownloadRequest,
    downloadItem,
    openExternalItem,
    copySource,
    revealItem,
    clearLibrary,
    exportLibrary,
  }
})
