import { ref } from 'vue'
import { defineStore } from 'pinia'
import type { LibraryPersisted, MediaItem } from '@/lib/types'
import { createMediaItem, newId, type ItemDraft } from '@/lib/sources'
import type { TelegramMedia } from '@/lib/types'
import { isLegacyDemoItem } from '@/lib/legacySamples'
import { getBackend } from '@/lib/backend'
import { createDemoItems, DEMO_MODE } from '@/lib/demo'

const EMPTY_LIBRARY: LibraryPersisted = { version: 1, items: [] }

export const useLibraryStore = defineStore('library', () => {
  const items = ref<MediaItem[]>([])
  const loaded = ref(false)
  const loading = ref(false)
  const loadFailed = ref(false)
  const storageError = ref('')
  const backend = getBackend()

  let initPromise: Promise<void> | null = null
  let pendingPersist: Promise<void> = Promise.resolve()

  function persist(): Promise<void> {
    // A failed read leaves storage untouched: writing a partial or empty
    // snapshot here would permanently overwrite the user's recoverable data.
    if (backend.kind === 'remote' || loadFailed.value) return pendingPersist
    const snapshot = JSON.parse(JSON.stringify(items.value)) as MediaItem[]
    // Serialize writes: a slower earlier IPC call must never finish after a
    // newer one and replace the latest library on disk.
    pendingPersist = pendingPersist
      .then(() => backend.saveLibrary(snapshot))
      .then(() => {
        storageError.value = ''
      })
      .catch((error: unknown) => {
        storageError.value = error instanceof Error ? error.message : '资料库保存失败'
      })
    return pendingPersist
  }

  async function init(): Promise<void> {
    if (loaded.value) return
    if (initPromise) return initPromise
    initPromise = (async () => {
      loading.value = true
      try {
        const stored = await backend.loadLibrary()
        if (stored === null) {
          items.value = DEMO_MODE ? createDemoItems() : []
          await persist()
        } else {
          const seenIds = new Set<string>()
          let repairedIds = false
          const restored = stored.map((entry) => {
            const item = createMediaItem(entry)
            // Hand-edited or older backups can contain the same id twice.
            // Keep both records, but give the later one an identity so edits,
            // delete confirmation, and Vue's keyed list never target the wrong item.
            if (seenIds.has(item.id)) {
              let uniqueId = newId()
              while (seenIds.has(uniqueId)) uniqueId = newId()
              item.id = uniqueId
              repairedIds = true
            }
            seenIds.add(item.id)
            return item
          })
          const cleaned = restored.filter((item) => !isLegacyDemoItem(item))
          items.value = cleaned
          if (repairedIds || cleaned.length !== restored.length) {
            await persist()
          }
        }
      } catch (error) {
        loadFailed.value = true
        storageError.value = error instanceof Error ? error.message : '读取资料库失败'
        items.value = []
      } finally {
        loading.value = false
        loaded.value = true
      }
    })()
    return initPromise
  }

  function getItem(id: string): MediaItem | undefined {
    return items.value.find((item) => item.id === id)
  }

  function createItemFromDraft(draft: ItemDraft): MediaItem {
    const item = createMediaItem(draft)
    items.value.unshift(item)
    void persist()
    return item
  }

  function importResolved(resolved: {
    title: string
    source: MediaItem['source']
    sourceUrl: string
    playbackUrl?: string
    downloadUrl?: string
    coverUrl?: string
    images?: string[]
    author?: string
    performers?: string[]
    tags?: string[]
    description?: string
    durationSec?: number
    year?: number
    telegramMedia?: TelegramMedia
  }): MediaItem {
    return createItemFromDraft({
      title: resolved.title.trim() || '未命名项目',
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
    })
  }

  function updateItem(id: string, patch: Partial<Omit<MediaItem, 'id' | 'addedAt'>>): MediaItem | undefined {
    const target = getItem(id)
    if (!target) return undefined
    const next = {
      ...target,
      ...patch,
      id: target.id,
      addedAt: target.addedAt,
      performers: patch.performers ? [...new Set(patch.performers.map((v) => v.trim()).filter(Boolean))] : target.performers,
      tags: patch.tags ? [...new Set(patch.tags.map((v) => v.trim()).filter(Boolean))] : target.tags,
      updatedAt: new Date().toISOString(),
    }
    const index = items.value.findIndex((item) => item.id === id)
    items.value[index] = next
    void persist()
    return next
  }

  function removeItem(id: string): boolean {
    const index = items.value.findIndex((item) => item.id === id)
    if (index < 0) return false
    items.value.splice(index, 1)
    void persist()
    return true
  }

  /** Put a hidden item back into the library. Replaces an existing entry with the same id. */
  function restoreItem(item: MediaItem): MediaItem {
    const restored: MediaItem = { ...item }
    const index = items.value.findIndex((existing) => existing.id === item.id)
    if (index >= 0) items.value.splice(index, 1, restored)
    else items.value.unshift(restored)
    void persist()
    return restored
  }

  function markDownloaded(itemId: string, destPath: string | undefined, suggestedName?: string): void {
    const target = getItem(itemId)
    if (!target || !destPath) return
    const fileName = destPath.split(/[\\/]/).pop()
    target.localPath = destPath
    target.fileName = fileName || suggestedName || target.fileName
    target.updatedAt = new Date().toISOString()
    void persist()
  }

  /**
   * Clear the local copy after its queue record and file were removed.
   * Match the path so an older task cannot detach a newer download of the same item.
   */
  function clearDownloaded(itemId: string, destPath: string): boolean {
    const target = getItem(itemId)
    if (!target || target.localPath !== destPath) return false
    target.localPath = undefined
    target.fileName = undefined
    target.updatedAt = new Date().toISOString()
    void persist()
    return true
  }

  function markViewed(id: string): void {
    if (backend.kind === 'remote' || loadFailed.value) return
    const target = getItem(id)
    if (!target) return
    target.lastViewedAt = new Date().toISOString()
    void persist()
  }

  async function clearLibrary(): Promise<void> {
    items.value = []
    await persist()
  }

  /** 供未来从外部文件或 API 批量导入时使用，按来源地址去重。 */
  function importMany(drafts: ItemDraft[]): MediaItem[] {
    const existing = new Set(items.value.map((item) => item.sourceUrl).filter(Boolean))
    const usedIds = new Set(items.value.map((item) => item.id))
    const added: MediaItem[] = []
    for (const draft of drafts) {
      if (draft.sourceUrl && existing.has(draft.sourceUrl)) continue
      // A caller-provided ID is accepted only when it is unused. Colliding IDs
      // would make edits and deletes target the wrong media item.
      const item = createMediaItem({ ...draft, id: draft.id && !usedIds.has(draft.id) ? draft.id : newId() })
      items.value.unshift(item)
      added.push(item)
      usedIds.add(item.id)
      if (item.sourceUrl) existing.add(item.sourceUrl)
    }
    if (added.length) void persist()
    return added
  }

  function flush(): Promise<void> {
    return pendingPersist
  }

  return {
    items,
    loaded,
    loading,
    storageError,
    backendKind: backend.kind,
    init,
    getItem,
    createItemFromDraft,
    importResolved,
    updateItem,
    removeItem,
    restoreItem,
    markDownloaded,
    clearDownloaded,
    markViewed,
    clearLibrary,
    importMany,
    flush,
    emptyLibrarySnapshot: EMPTY_LIBRARY,
  }
})
