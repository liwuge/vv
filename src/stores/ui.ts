import { computed, ref, watch } from 'vue'
import { defineStore } from 'pinia'
import type {
  LibraryFilters,
  MediaItem,
  QuickView,
  ResolveResult,
  SettingsTab,
  SortKey,
  SourceId,
  DownloadKind,
  TelegramMedia,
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
  isTelegramMessageUrl,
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
import { buildGalleryDownloadRequests } from '@/lib/gallery-download'
import { galleryDownloadSummary } from '@/lib/download-groups'
import { collectTagNames, findTagConflict, normalizeTagName, planTagDelete, planTagEdit, validateTagName } from '@/lib/tags'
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

export interface TagSaveResult {
  ok: boolean
  error?: string
  changed: number
  created: boolean
  name: string
  previousName: string | null
}

export interface TagDeleteResult {
  ok: boolean
  error?: string
  changed: number
}

export interface BatchFavoriteResult {
  ok: boolean
  changed: number
  skipped: number
  failed: number
  error?: string
}

export interface BatchTagResult {
  ok: boolean
  changed: number
  skipped: number
  failed: number
  tag: string
  error?: string
}

export interface BatchDeleteResult {
  ok: boolean
  removed: number
  failed: number
  error?: string
}

export interface BatchHideResult {
  ok: boolean
  changed: number
  skipped: number
  failed: number
  pending?: boolean
  error?: string
}

export interface DownloadStartResult {
  ok: boolean
  jobId?: string
  error?: string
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
  // When non-empty the editor works as a resource carousel over a filtered snapshot.
  const editorQueueIds = ref<string[]>([])
  const duplicateOpen = ref(false)
  const tagEditorOpen = ref(false)
  const tagEditorTag = ref<string | null>(null)
  const importOpen = ref(false)
  const importPrefill = ref('')
  const javdbOpen = ref(false)
  const javdbPrefill = ref('')
  const queueOpen = ref(false)
  const settingsOpen = ref(false)
  const settingsTab = ref<SettingsTab>('appearance')
  const deleteTargetId = ref<string | null>(null)

  const resolving = ref(false)
  const resolvingId = ref<string | null>(null)

  // Library filters operate on media item IDs, while activeIds identifies jobs.
  const downloadingIds = computed(() => downloads.activeItemIds)
  // Hidden is a transient property of a regular library item, not a separate
  // collection. While the hidden vault is unlocked its items join the same
  // search, counts, facets and grid; locking removes them from every view.
  const catalogItems = computed<MediaItem[]>(() => {
    if (!hidden.unlocked || hidden.items.length === 0) return library.items
    const libraryIds = new Set(library.items.map((item) => item.id))
    return [
      ...library.items,
      ...hidden.items
        .filter((item) => !libraryIds.has(item.id))
        .map((item) => ({ ...item, hidden: true })),
    ]
  })
  const filteredItems = computed(() => filterItems(catalogItems.value, filters.value, downloadingIds.value))
  const quickCounts = computed(() => computeQuickCounts(catalogItems.value, filters.value, downloadingIds.value))
  const facets = computed(() => computeFacetCounts(catalogItems.value, filters.value, downloadingIds.value))

  // 批量编辑只保存被选中的目录项目 ID；筛选或锁定隐藏后，不存在的 ID 自动剔除。
  const batchMode = ref(false)
  const batchSelectedIds = ref<Set<string>>(new Set())
  const batchSelectedItems = computed(() => {
    const selected = batchSelectedIds.value
    return catalogItems.value.filter((item) => selected.has(item.id))
  })
  const batchSelectedCount = computed(() => batchSelectedItems.value.length)
  const batchAllFilteredSelected = computed(
    () => filteredItems.value.length > 0 && filteredItems.value.every((item) => batchSelectedIds.value.has(item.id)),
  )
  watch(catalogItems, (items) => {
    if (!batchMode.value) return
    const available = new Set(items.map((item) => item.id))
    const next = new Set([...batchSelectedIds.value].filter((id) => available.has(id)))
    if (next.size !== batchSelectedIds.value.size) batchSelectedIds.value = next
  })

  function getCatalogItem(id: string): MediaItem | undefined {
    return catalogItems.value.find((item) => item.id === id)
  }

  function isHiddenItem(id: string): boolean {
    return hidden.items.some((item) => item.id === id)
  }

  /** Persist a metadata change to whichever side (library or vault) owns the item. */
  async function updateCatalogItem(
    id: string,
    patch: Partial<MediaItem> | ((current: MediaItem) => Partial<MediaItem>),
  ): Promise<MediaItem | undefined> {
    if (isHiddenItem(id)) {
      const updated = await hidden.updateHiddenItem(id, patch)
      return updated ? { ...updated, hidden: true } : undefined
    }
    const current = getCatalogItem(id)
    if (!current) return undefined
    const resolvedPatch = typeof patch === 'function' ? patch(current) : patch
    const { hidden: _transient, ...cleanPatch } = resolvedPatch
    return library.updateItem(id, cleanPatch)
  }

  const selectedItem = computed(() => (detailId.value ? getCatalogItem(detailId.value) : undefined))
  const playerItem = computed(() => (playerId.value ? getCatalogItem(playerId.value) : undefined))
  const editorItem = computed(() => (editorId.value ? getCatalogItem(editorId.value) : undefined))
  const editorQueue = computed<MediaItem[]>(() =>
    editorQueueIds.value.map((id) => getCatalogItem(id)).filter((item): item is MediaItem => Boolean(item)),
  )
  const editorQueueIndex = computed(() => editorQueue.value.findIndex((item) => item.id === editorId.value))
  const deleteTarget = computed(() => (deleteTargetId.value ? getCatalogItem(deleteTargetId.value) : undefined))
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
    closeMobileSidebar()
  }

  function setSearch(search: string): void {
    filters.value.search = search
  }

  function setSort(sort: SortKey): void {
    filters.value.sort = sort
    filters.value.sortDirection = sort === 'title' || sort === 'viewed' ? 'asc' : 'desc'
  }

  function toggleSortDirection(): void {
    filters.value.sortDirection = filters.value.sortDirection === 'asc' ? 'desc' : 'asc'
  }

  function toggleFacet(kind: FacetKey, value: string): void {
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
    if (kind === 'sources') filters.value.sources = []
    else filters.value[kind] = []
  }

  function clearAllFilters(): void {
    filters.value = createDefaultFilters()
  }

  function clearSearch(): void {
    filters.value.search = ''
  }

  function openDetail(id: string): void {
    const item = getCatalogItem(id)
    if (!item) return
    if (!item.hidden) library.markViewed(id)
    detailId.value = id
  }

  function closeDetail(): void {
    detailId.value = null
  }

  function openPlayer(id: string): void {
    const item = getCatalogItem(id)
    if (!item) return
    if (!item.hidden) library.markViewed(id)
    playerId.value = id
  }

  function closePlayer(): void {
    playerId.value = null
  }

  function openEditor(id?: string | null): void {
    if (id && !getCatalogItem(id)) return
    editorQueueIds.value = []
    editorId.value = id || null
    editorOpen.value = true
  }

  /** Open the resource editor as a carousel over the current filtered result. */
  function openResourceEditor(startId?: string | null): void {
    const ids = filteredItems.value.map((item) => item.id)
    if (!ids.length) return
    editorQueueIds.value = ids
    editorId.value = startId && ids.includes(startId) ? startId : ids[0]
    editorOpen.value = true
  }

  function stepEditor(delta: number): boolean {
    const queue = editorQueue.value
    if (!queue.length) return false
    const current = queue.findIndex((item) => item.id === editorId.value)
    const nextIndex = Math.max(0, Math.min(queue.length - 1, current + delta))
    if (nextIndex === current) return false
    editorId.value = queue[nextIndex].id
    return true
  }

  function closeEditor(): void {
    editorOpen.value = false
    editorId.value = null
    editorQueueIds.value = []
  }

  function openDuplicates(): void {
    duplicateOpen.value = true
  }

  function closeDuplicates(): void {
    duplicateOpen.value = false
  }

  function openTagEditor(tag: string | null = null): void {
    if (backend.kind === 'remote') return
    tagEditorTag.value = tag
    tagEditorOpen.value = true
  }

  function closeTagEditor(): void {
    tagEditorOpen.value = false
    tagEditorTag.value = null
  }

  async function saveTagEdit(input: { name: string; selectedIds: Iterable<string> }): Promise<TagSaveResult> {
    const previousName = tagEditorTag.value
    const name = normalizeTagName(input.name)
    const base = { created: previousName === null, name, previousName }

    const invalid = validateTagName(input.name)
    if (invalid) return { ...base, ok: false, changed: 0, error: invalid }

    const conflict = findTagConflict(catalogItems.value, name, previousName)
    if (conflict) {
      return {
        ...base,
        ok: false,
        changed: 0,
        error: previousName === null ? `标签 #${conflict} 已存在，请直接编辑它` : `已有同名标签 #${conflict}，请换一个名称`,
      }
    }

    const selectedIds = new Set(input.selectedIds)
    if (!catalogItems.value.some((item) => selectedIds.has(item.id))) {
      return { ...base, ok: false, changed: 0, error: '请至少选择一个项目' }
    }

    const changes = planTagEdit(catalogItems.value, previousName, name, selectedIds)
    let changed = 0
    try {
      for (const change of changes) {
        const updated = await updateCatalogItem(change.id, { tags: change.tags })
        if (updated) changed += 1
      }
      if (changed < changes.length) {
        return { ...base, ok: false, changed, error: `有 ${changes.length - changed} 个项目保存失败，请重试` }
      }
      if (previousName !== null && previousName !== name && filters.value.tags.includes(previousName)) {
        filters.value.tags = [...new Set(filters.value.tags.map((tag) => (tag === previousName ? name : tag)))]
      }
      return { ...base, ok: true, changed }
    } catch (error) {
      return { ...base, ok: false, changed, error: `标签保存失败：${errorMessage(error)}` }
    }
  }

  async function deleteTag(tag: string): Promise<TagDeleteResult> {
    const changes = planTagDelete(catalogItems.value, tag)
    let changed = 0
    try {
      for (const change of changes) {
        const updated = await updateCatalogItem(change.id, { tags: change.tags })
        if (updated) changed += 1
      }
      if (changed < changes.length) {
        return { ok: false, changed, error: `有 ${changes.length - changed} 个项目保存失败，请重试` }
      }
      filters.value.tags = filters.value.tags.filter((entry) => entry !== tag)
      return { ok: true, changed }
    } catch (error) {
      return { ok: false, changed, error: `删除标签失败：${errorMessage(error)}` }
    }
  }

  function openImport(prefill = ''): void {
    importPrefill.value = prefill
    importOpen.value = true
  }

  function closeImport(): void {
    importOpen.value = false
    importPrefill.value = ''
  }

  function openJavdbLookup(prefill = ''): void {
    javdbPrefill.value = prefill
    javdbOpen.value = true
  }

  function closeJavdbLookup(): void {
    javdbOpen.value = false
    javdbPrefill.value = ''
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
    closeTagEditor()
    closeImport()
    closeJavdbLookup()
    closeQueue()
    closeSettings()
    closeDuplicates()
    sidebarOpen.value = false
    deleteTargetId.value = null
    exitBatchMode()
  }

  function enterBatchMode(): void {
    if (backend.kind === 'remote') return
    closeDetail()
    closePlayer()
    closeEditor()
    closeTagEditor()
    batchMode.value = true
  }

  function exitBatchMode(): void {
    batchMode.value = false
    batchSelectedIds.value = new Set()
  }

  function toggleBatchMode(): void {
    if (batchMode.value) exitBatchMode()
    else enterBatchMode()
  }

  function toggleBatchSelection(id: string): void {
    if (!batchMode.value || !getCatalogItem(id)) return
    const next = new Set(batchSelectedIds.value)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    batchSelectedIds.value = next
  }

  function clearBatchSelection(): void {
    batchSelectedIds.value = new Set()
  }

  /** 全选当前筛选结果；不会选中被筛选隐藏的项目。 */
  function selectAllFilteredBatch(): void {
    if (!batchMode.value) return
    const next = new Set(batchSelectedIds.value)
    for (const item of filteredItems.value) next.add(item.id)
    batchSelectedIds.value = next
  }

  function dropBatchSelection(ids: Iterable<string>): void {
    const dropped = new Set(ids)
    batchSelectedIds.value = new Set([...batchSelectedIds.value].filter((id) => !dropped.has(id)))
  }

  async function batchFavorite(next: boolean): Promise<BatchFavoriteResult> {
    const items = batchSelectedItems.value
    if (!items.length) return { ok: false, changed: 0, skipped: 0, failed: 0, error: '请先选择项目' }
    const targets = items.filter((item) => Boolean(item.favorite) !== next)
    let changed = 0
    let failed = 0
    let firstError = ''
    for (const item of targets) {
      try {
        const updated = await updateCatalogItem(item.id, { favorite: next ? true : undefined })
        if (updated) changed += 1
        else failed += 1
      } catch (error) {
        failed += 1
        if (!firstError) firstError = errorMessage(error)
      }
    }
    return {
      ok: failed === 0,
      changed,
      skipped: items.length - targets.length,
      failed,
      error: failed ? firstError || `有 ${failed} 个项目未能更新` : undefined,
    }
  }

  /** 给所有选中项目添加标签；若已有同名（不区分大小写）标签则沿用现有写法。 */
  async function batchAddTag(raw: string): Promise<BatchTagResult> {
    const name = normalizeTagName(raw)
    const invalid = validateTagName(name)
    const base = { changed: 0, skipped: 0, failed: 0, tag: name }
    if (invalid) return { ...base, ok: false, error: invalid }
    const items = batchSelectedItems.value
    if (!items.length) return { ...base, ok: false, error: '请先选择项目' }
    const existing = collectTagNames(catalogItems.value).find(
      (tag) => tag.toLocaleLowerCase() === name.toLocaleLowerCase(),
    )
    const tag = existing ?? name
    let changed = 0
    let skipped = 0
    let failed = 0
    let firstError = ''
    for (const item of items) {
      if (item.tags.includes(tag)) {
        skipped += 1
        continue
      }
      try {
        const updated = await updateCatalogItem(item.id, { tags: [...item.tags, tag] })
        if (updated) changed += 1
        else failed += 1
      } catch (error) {
        failed += 1
        if (!firstError) firstError = errorMessage(error)
      }
    }
    return {
      ok: failed === 0,
      changed,
      skipped,
      failed,
      tag,
      error: failed ? firstError || `有 ${failed} 个项目未能更新` : undefined,
    }
  }

  /** 从选中项目中移除指定标签，其余标签和项目保持不变。 */
  async function batchRemoveTag(tag: string): Promise<BatchTagResult> {
    const value = tag.trim()
    const base = { changed: 0, skipped: 0, failed: 0, tag: value }
    if (!value) return { ...base, ok: false, error: '请选择要移除的标签' }
    const items = batchSelectedItems.value
    if (!items.length) return { ...base, ok: false, error: '请先选择项目' }
    let changed = 0
    let skipped = 0
    let failed = 0
    let firstError = ''
    for (const item of items) {
      if (!item.tags.includes(value)) {
        skipped += 1
        continue
      }
      try {
        const updated = await updateCatalogItem(item.id, {
          tags: item.tags.filter((entry) => entry !== value),
        })
        if (updated) changed += 1
        else failed += 1
      } catch (error) {
        failed += 1
        if (!firstError) firstError = errorMessage(error)
      }
    }
    return {
      ok: failed === 0,
      changed,
      skipped,
      failed,
      tag: value,
      error: failed ? firstError || `有 ${failed} 个项目未能更新` : undefined,
    }
  }

  /** 批量删除选中的项目（隐藏项目从其加密保险库中删除）；可选同时删除已下载本地文件。 */
  async function deleteBatchSelected(deleteLocalFile = false): Promise<BatchDeleteResult> {
    const items = [...batchSelectedItems.value]
    if (!items.length) return { ok: false, removed: 0, failed: 0, error: '请先选择项目' }
    let removed = 0
    let failed = 0
    let firstError = ''
    for (const item of items) {
      const id = item.id
      try {
        for (const job of downloads.jobs.filter(
          (entry) => entry.itemId === id && (entry.status === 'queued' || entry.status === 'downloading'),
        )) {
          await downloads.cancel(job.id)
        }
        const localPath = item.localPath?.trim() || ''
        if (deleteLocalFile && localPath) await downloads.deleteLocalFileForItem(id, localPath)
        const wasHidden = Boolean(item.hidden)
        const ok = wasHidden
          ? await hidden.removeHidden(id, { silent: true })
          : library.removeItem(id)
        if (!ok) {
          failed += 1
          continue
        }
        removed += 1
        if (detailId.value === id) closeDetail()
        if (playerId.value === id) closePlayer()
        if (editorId.value === id) closeEditor()
      } catch (error) {
        failed += 1
        if (!firstError) firstError = errorMessage(error)
      }
    }
    dropBatchSelection(items.map((item) => item.id))
    return {
      ok: failed === 0,
      removed,
      failed,
      error: failed ? firstError || `有 ${failed} 个项目未能删除` : undefined,
    }
  }

  /** 批量隐藏选中项目；隐藏锁未解锁时先弹出解锁或设置隐藏密码的对话框。 */
  async function batchHideSelected(): Promise<BatchHideResult> {
    const items = [...batchSelectedItems.value]
    if (!items.length) return { ok: false, changed: 0, skipped: 0, failed: 0, error: '请先选择项目' }
    try {
      return await hidden.requestHideMany(items)
    } catch (error) {
      return { ok: false, changed: 0, skipped: 0, failed: 0, error: errorMessage(error) }
    }
  }

  /** 批量取消隐藏选中的隐藏项目，把它们放回普通资料库。 */
  async function batchUnhideSelected(): Promise<BatchHideResult> {
    const items = [...batchSelectedItems.value]
    if (!items.length) return { ok: false, changed: 0, skipped: 0, failed: 0, error: '请先选择项目' }
    const ids = items.filter((item) => item.hidden).map((item) => item.id)
    const skipped = items.length - ids.length
    if (!ids.length) return { ok: true, changed: 0, skipped, failed: 0 }
    try {
      const result = await hidden.unhideMany(ids)
      return { ...result, skipped: skipped + result.skipped }
    } catch (error) {
      return { ok: false, changed: 0, skipped, failed: 0, error: errorMessage(error) }
    }
  }

  /** Delete selected duplicate IDs whichever collection owns them (local files are kept). */
  async function removeDuplicateItems(ids: string[]): Promise<BatchDeleteResult> {
    const uniqueIds = [...new Set(ids)].filter((id) => Boolean(getCatalogItem(id)))
    if (!uniqueIds.length) return { ok: false, removed: 0, failed: 0, error: '请选择要去重的项目' }
    let removed = 0
    let failed = 0
    let firstError = ''
    for (const id of uniqueIds) {
      const item = getCatalogItem(id)
      if (!item) continue
      try {
        for (const job of downloads.jobs.filter(
          (entry) => entry.itemId === id && (entry.status === 'queued' || entry.status === 'downloading'),
        )) {
          await downloads.cancel(job.id)
        }
        const wasHidden = Boolean(item.hidden)
        const ok = wasHidden ? await hidden.removeHidden(id, { silent: true }) : library.removeItem(id)
        if (!ok) {
          failed += 1
          continue
        }
        removed += 1
        if (detailId.value === id) closeDetail()
        if (playerId.value === id) closePlayer()
        if (editorId.value === id) closeEditor()
        dropBatchSelection([id])
      } catch (error) {
        failed += 1
        if (!firstError) firstError = errorMessage(error)
      }
    }
    return {
      ok: failed === 0,
      removed,
      failed,
      error: failed ? firstError || '有 ' + failed + ' 个项目未能删除' : undefined,
    }
  }

  function requestDelete(item: MediaItem): void {
    if (!getCatalogItem(item.id)) return
    deleteTargetId.value = item.id
  }

  function cancelDelete(): void {
    deleteTargetId.value = null
  }

  async function confirmDelete(deleteLocalFile = false): Promise<boolean> {
    const id = deleteTargetId.value
    const target = id ? getCatalogItem(id) : undefined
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
    const wasHidden = Boolean(target.hidden)
    const removed = wasHidden ? await hidden.removeHidden(id) : library.removeItem(id)
    if (!removed) return false
    if (detailId.value === id) closeDetail()
    if (playerId.value === id) closePlayer()
    if (editorId.value === id) closeEditor()
    deleteTargetId.value = null
    // removeHidden reports its own confirmation toast for hidden items.
    if (!wasHidden) {
      toast.success(deleteFile ? '项目已从资料库移除，本地文件已删除' : '项目已从资料库移除，本地已下载的文件保持不变')
    }
    return true
  }

  async function toggleFavorite(id: string): Promise<void> {
    const item = getCatalogItem(id)
    if (!item) return
    const next = !item.favorite
    const updated = await updateCatalogItem(id, { favorite: next || undefined })
    if (!updated) return
    toast.success(next ? '已加入收藏' : '已取消收藏')
  }

  async function resolvePreview(raw: string): Promise<ResolveResult | null> {
    const input = normalizeLinkInput(raw)
    if (!input) return null
    resolving.value = true
    try {
      let result: ResolveResult
      try {
        result = await backend.resolveUrl(input)
      } catch (error) {
        result = resolveLinkLocally(input)
        result.warnings = [`${error instanceof Error ? error.message : '解析服务不可用'}；已保留链接并生成本地占位信息。`]
      }
      const inspectMagnet = backend.inspectMagnet
      if (result.source === 'magnet' && inspectMagnet) {
        try {
          const content = await inspectMagnet(input)
          result = {
            ...result,
            title: content.name?.trim() || result.title,
            magnetContent: content,
          }
        } catch (error) {
          result = {
            ...result,
            warnings: [...(result.warnings ?? []), `读取磁力内容失败：${errorMessage(error)}`],
          }
        }
      }
      return result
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
      telegramMedia: resolved.telegramMedia,
    }
  }

  async function importLink(raw: string, preResolved?: ResolveResult): Promise<MediaItem> {
    const sourceUrl = normalizeLinkInput(raw)
    if (!sourceUrl) throw new Error('请先粘贴一个链接')
    assertImportableSource(sourceUrl)
    const resolved = await resolveImportSource(sourceUrl, preResolved)

    const duplicate = catalogItems.value.find(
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
      catalogItems.value.map((entry) => entry.sourceUrl).filter((url): url is string => Boolean(url)),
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
    const item = getCatalogItem(id)
    if (!item) return undefined
    resolvingId.value = id
    try {
      const result = await backend.resolveUrl(item.sourceUrl)
      const current = getCatalogItem(id)
      if (!current) return undefined
      const hasResolvedMediaMetadata = Boolean(
        result.playbackUrl ||
          result.downloadUrl ||
          result.telegramMedia ||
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
      // A queued vault write (or another edit) may land while the lookup is
      // running. Merge into the latest state at apply time so an older tag
      // snapshot cannot clobber those changes.
      const updated = await updateCatalogItem(id, (current) => {
        const mergedPerformers = [...new Set([...(result.performers || []), ...current.performers])]
        const mergedTags = [...new Set([...current.tags, ...(result.tags || [])])]
        const telegramMedia = result.telegramMedia
        const telegramPatch = telegramMedia
          ? {
              playbackUrl: result.playbackUrl,
              downloadUrl: result.downloadUrl,
              coverUrl: result.coverUrl || current.coverUrl,
              images: result.images?.length ? result.images : undefined,
              telegramMedia,
            }
          : {
              playbackUrl: result.playbackUrl || current.playbackUrl,
              downloadUrl: result.downloadUrl || current.downloadUrl,
              coverUrl: result.coverUrl || current.coverUrl,
              images: result.images?.length ? result.images : current.images,
              telegramMedia: current.telegramMedia,
            }
        return {
          title: result.title?.trim() || current.title,
          source: isKnownSource(result.source) ? result.source : current.source,
          sourceUrl: result.sourceUrl || current.sourceUrl,
          author: result.author || current.author,
          performers: mergedPerformers,
          tags: mergedTags,
          description: result.description || current.description,
          ...telegramPatch,
          durationSec: result.durationSec ?? current.durationSec,
          year: result.year ?? current.year,
        }
      })
      if (!updated) return current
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

  function suggestedTelegramDownloadName(item: MediaItem, media: TelegramMedia): string {
    const originalName = media.fileName?.trim() || item.fileName?.trim()
    if (originalName) return originalName
    const mime = (media.mimeType || '').toLowerCase()
    const mimeExtensions: Record<string, string> = {
      'video/mp4': 'mp4',
      'video/webm': 'webm',
      'video/quicktime': 'mov',
      'video/x-matroska': 'mkv',
      'image/jpeg': 'jpg',
      'image/png': 'png',
      'image/webp': 'webp',
      'image/gif': 'gif',
      'audio/mpeg': 'mp3',
      'audio/mp4': 'm4a',
      'audio/ogg': 'ogg',
      'audio/wav': 'wav',
      'audio/x-wav': 'wav',
    }
    const extension = mimeExtensions[mime] || ({ video: 'mp4', photo: 'jpg', audio: 'mp3', file: 'bin' }[media.kind] ?? 'bin')
    const stem = item.title.trim().replace(/\.(?:mp4|webm|mov|m4v|mkv|jpg|jpeg|png|webp|gif|mp3|m4a|ogg|wav)$/i, '').trim() || 'telegram-download'
    return `${stem}.${extension}`
  }

  function getDownloadRequest(item: MediaItem): { url: string; kind: DownloadKind; suggestedName: string } {
    const magnet = parseMagnet(item.sourceUrl) || (item.downloadUrl ? parseMagnet(item.downloadUrl) : null)
    if (magnet) {
      const base = (magnet.displayName || item.fileName || item.title)
        .replace(/\.magnet$/i, '')
        .trim() || 'video'
      const hasMediaExtension = /\.(?:mp4|webm|mov|m4v|mkv|ogv|ts)$/i.test(base)
      return {
        url: magnet.uri,
        kind: 'magnet',
        suggestedName: hasMediaExtension ? base : `${base}.mp4`,
      }
    }
    if (item.telegramMedia) {
      const telegramUrl = normalizeLinkInput(item.sourceUrl)
      if (!isTelegramMessageUrl(telegramUrl)) {
        throw new Error('Telegram 下载需要有效的消息链接，请重新解析后再试')
      }
      return {
        url: telegramUrl,
        kind: 'telegram',
        suggestedName: suggestedTelegramDownloadName(item, item.telegramMedia),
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

  async function downloadItem(item: MediaItem): Promise<DownloadStartResult> {
    const active = downloads.activeJobForItem(item.id)
    if (active) {
      openQueue()
      toast.info('这个项目已经在下载队列中')
      return { ok: false, jobId: active.id }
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
      if (started.status === 'failed' || started.status === 'cancelled') {
        const message = started.error?.trim() || (started.status === 'cancelled' ? '下载已取消' : '下载未能开始')
        toast.error(message, '无法开始下载')
        return { ok: false, jobId: started.id, error: message }
      }
      // A very fast download can complete before its initial snapshot arrives;
      // the queue already records that completion, so just report success.
      if (started.status === 'completed') return { ok: true, jobId: started.id }
      if (request.kind === 'magnet') {
        toast.success('已开始通过 BitTorrent 下载，可在下载队列查看进度')
      } else if (request.kind === 'telegram') {
        toast.success('已开始通过 Telegram 下载，可在下载队列查看进度')
      } else if (request.kind === 'ytdlp') {
        toast.success('已开始通过 yt-dlp 下载，可在下载队列查看进度')
      } else {
        toast.success('已开始下载，可在下载队列查看进度')
      }
      return { ok: true, jobId: started.id }
    } catch (error) {
      const message = errorMessage(error) || '无法开始下载'
      toast.error(error, '无法开始下载')
      return { ok: false, error: message }
    }
  }

  /** Download every original image as one project download in the queue. */
  async function downloadGalleryItem(item: MediaItem, options: { retry?: boolean } = {}): Promise<DownloadStartResult> {
    const active = downloads.activeJobForItem(item.id)
    if (active) {
      openQueue()
      toast.info('这个项目已经在下载队列中')
      return { ok: false, jobId: active.id }
    }
    let requests = buildGalleryDownloadRequests(item)
    if (options.retry) {
      const group = galleryDownloadSummary(downloads.jobs, item.id, () => item.title)
      const unfinished = new Set((group?.jobs ?? []).filter((job) => job.status !== 'completed').map((job) => job.suggestedName))
      requests = requests.filter((request) => unfinished.has(request.suggestedName))
    }
    if (!requests.length) {
      toast.error('这个项目没有可下载的原图')
      return { ok: false, error: '这个项目没有可下载的原图' }
    }
    let startedCount = 0
    let firstError = ''
    let firstJobId: string | undefined
    for (const request of requests) {
      try {
        const started = await downloads.start(request)
        firstJobId ??= started.id
        if (started.status === 'failed' || started.status === 'cancelled') {
          firstError ||= started.error?.trim() || (started.status === 'cancelled' ? '下载已取消' : '下载未能开始')
          continue
        }
        startedCount += 1
      } catch (error) {
        firstError ||= errorMessage(error) || '无法开始下载'
      }
    }
    if (startedCount === 0) {
      const message = firstError || '无法开始下载原图'
      toast.error(message, '无法开始下载')
      return { ok: false, jobId: firstJobId, error: message }
    }
    if (firstError) {
      toast.error(`已开始 ${startedCount} 张原图，${requests.length - startedCount} 张未能加入下载队列：${firstError}`, '部分原图未能下载')
      return { ok: true, jobId: firstJobId, error: firstError }
    }
    toast.success(`已开始${options.retry ? '重试' : '下载'}项目原图（${startedCount} 张），可在下载队列查看进度`)
    return { ok: true, jobId: firstJobId }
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
    editorQueue,
    editorQueueIndex,
    duplicateOpen,
    tagEditorOpen,
    tagEditorTag,
    importOpen,
    importPrefill,
    javdbOpen,
    javdbPrefill,
    queueOpen,
    settingsOpen,
    settingsTab,
    deleteTargetId,
    resolving,
    resolvingId,
    batchMode,
    batchSelectedIds,
    batchSelectedItems,
    batchSelectedCount,
    batchAllFilteredSelected,
    catalogItems,
    filteredItems,
    quickCounts,
    facets,
    getCatalogItem,
    isHiddenItem,
    updateCatalogItem,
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
    openResourceEditor,
    stepEditor,
    closeEditor,
    openDuplicates,
    closeDuplicates,
    removeDuplicateItems,
    openTagEditor,
    closeTagEditor,
    saveTagEdit,
    deleteTag,
    openImport,
    closeImport,
    openJavdbLookup,
    closeJavdbLookup,
    openQueue,
    closeQueue,
    openSettings,
    closeSettings,
    closeAllOverlays,
    enterBatchMode,
    exitBatchMode,
    toggleBatchMode,
    toggleBatchSelection,
    clearBatchSelection,
    selectAllFilteredBatch,
    dropBatchSelection,
    batchFavorite,
    batchAddTag,
    batchRemoveTag,
    deleteBatchSelected,
    batchHideSelected,
    batchUnhideSelected,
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
    downloadGalleryItem,
    openExternalItem,
    copySource,
    revealItem,
    clearLibrary,
    exportLibrary,
  }
})
