import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import type { DownloadJob, DownloadRequest, DownloadStatus } from '@/lib/types'
import { getBackend } from '@/lib/backend'
import { useLibraryStore } from './library'
import { useToastStore } from './toast'
import { useHiddenStore } from './hidden'
import { buildDownloadGroups, galleryDownloadSummary } from '@/lib/download-groups'

export const useDownloadsStore = defineStore('downloads', () => {
  const jobs = ref<DownloadJob[]>([])
  const loaded = ref(false)
  const backend = getBackend()
  const library = useLibraryStore()
  const toast = useToastStore()
  const hidden = useHiddenStore()
  let initPromise: Promise<void> | null = null
  let unsubscribe: (() => void) | null = null
  // A removed job ID is never reused. Ignore in-flight events from that job
  // so a slow IPC progress event cannot add a removed row back to the queue.
  const removedIds = new Set<string>()

  function isActive(status: DownloadStatus): boolean {
    return status === 'queued' || status === 'downloading'
  }

  function isTerminal(status: DownloadStatus): boolean {
    return !isActive(status)
  }

  /** Record downloaded localPath on whichever catalog side owns the item. */
  function markItemDownloaded(itemId: string, destPath: string | undefined, suggestedName?: string): void {
    if (!destPath) return
    const hiddenTarget = hidden.items.find((item) => item.id === itemId)
    if (!hiddenTarget) {
      library.markDownloaded(itemId, destPath, suggestedName)
      return
    }
    const fileName = destPath.split(/[\\/]/).pop() || suggestedName || hiddenTarget.fileName
    void hidden.updateHiddenItem(itemId, {
      localPath: destPath,
      fileName,
      updatedAt: new Date().toISOString(),
    })
  }

  /** Clear a downloaded path on a hidden item without restoring it to the library. */
  async function clearItemDownloaded(itemId: string, destPath: string): Promise<boolean> {
    const hiddenTarget = hidden.items.find((item) => item.id === itemId)
    if (!hiddenTarget) return library.clearDownloaded(itemId, destPath)
    if (hiddenTarget.localPath !== destPath) return false
    const updated = await hidden.updateHiddenItem(itemId, {
      localPath: undefined,
      fileName: undefined,
      updatedAt: new Date().toISOString(),
    })
    return Boolean(updated)
  }

  /**
   * `startDownload` may resolve with the initial queued snapshot after progress
   * events have already arrived, and cancel can race with an in-flight update.
   * Never let such an older snapshot move a job backwards.
   */
  function isStaleUpdate(previous: DownloadJob, incoming: DownloadJob): boolean {
    if (isTerminal(previous.status)) return true
    if (!isActive(incoming.status)) return false
    const previousTime = Date.parse(previous.updatedAt)
    const incomingTime = Date.parse(incoming.updatedAt)
    if (Number.isFinite(previousTime) && Number.isFinite(incomingTime)) {
      if (incomingTime < previousTime) return true
      if (incomingTime === previousTime) {
        const previousStep = previous.status === 'downloading' ? 1 : 0
        const incomingStep = incoming.status === 'downloading' ? 1 : 0
        return incomingStep < previousStep
      }
    }
    return false
  }

  function itemTitle(itemId: string): string | undefined {
    return library.getItem(itemId)?.title || hidden.items.find((item) => item.id === itemId)?.title
  }

  function upsert(job: DownloadJob): void {
    if (removedIds.has(job.id)) return
    const galleryJob = job.kind === 'gallery'
    const beforeGroup = galleryJob && job.itemId
      ? galleryDownloadSummary(jobs.value, job.itemId, itemTitle)
      : undefined
    const index = jobs.value.findIndex((entry) => entry.id === job.id)
    if (index >= 0) {
      const previous = jobs.value[index]
      if (isStaleUpdate(previous, job)) return
      jobs.value[index] = { ...job }
      if (!galleryJob && previous.status !== 'completed' && job.status === 'completed' && job.itemId) {
        markItemDownloaded(job.itemId, job.destPath, job.suggestedName)
        toast.success(`下载完成：${job.suggestedName}`)
      }
      if (!galleryJob && previous.status !== 'failed' && job.status === 'failed') {
        toast.error(job.error || `下载失败：${job.suggestedName}`)
      }
    } else {
      jobs.value.unshift({ ...job })
      if (!galleryJob && job.status === 'completed' && job.itemId) {
        markItemDownloaded(job.itemId, job.destPath, job.suggestedName)
        toast.success(`下载完成：${job.suggestedName}`)
      }
      if (!galleryJob && job.status === 'failed') {
        toast.error(job.error || `下载失败：${job.suggestedName}`)
      }
    }
    if (!galleryJob || !job.itemId) return
    // Gallery files are originals, not the item's playable local file: never
    // write one of them into item.localPath. Report only once when the whole
    // project reaches a terminal state.
    const afterGroup = galleryDownloadSummary(jobs.value, job.itemId, itemTitle)
    if (!afterGroup) return
    if (afterGroup.status === 'completed' && beforeGroup?.status !== 'completed') {
      toast.success(`项目原图已下载完成：${afterGroup.title}`)
    } else if (afterGroup.status === 'failed' && beforeGroup && (beforeGroup.status === 'downloading' || beforeGroup.status === 'queued')) {
      toast.error(afterGroup.error || `项目原图有 ${afterGroup.totalCount - afterGroup.completedCount} 张未能下载`)
    }
  }

  async function init(): Promise<void> {
    if (loaded.value) return
    if (initPromise) return initPromise
    initPromise = (async () => {
      let buffering = false
      const buffered: DownloadJob[] = []
      try {
        // Subscribe before reading the snapshot. Progress can overtake the
        // initial list call; buffer those events and reconcile them afterwards
        // so a completion isn't lost between the two IPC calls.
        const ownedUnsubscribe = await backend.subscribeDownloads((job) => {
          if (buffering) buffered.push(job)
          else upsert(job)
        })
        unsubscribe = ownedUnsubscribe
        buffering = true
        const existing = await backend.listDownloads()
        jobs.value = existing.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        // Restore local paths already recorded before this session. Only the
        // newest completion per item may claim it, and snapshot loading stays
        // silent so restarting does not replay old toast notifications.
        const latestCompleted = new Map<string, DownloadJob>()
        for (const job of existing) {
          if (job.status !== 'completed' || !job.itemId || job.kind === 'gallery') continue
          const previous = latestCompleted.get(job.itemId)
          if (!previous || job.updatedAt > previous.updatedAt) latestCompleted.set(job.itemId, job)
        }
        for (const job of latestCompleted.values()) {
          const hiddenTarget = hidden.items.find((item) => item.id === job.itemId)
          const hasPath = hiddenTarget ? Boolean(hiddenTarget.localPath) : Boolean(library.getItem(job.itemId!)?.localPath)
          // Never replace a newer path already recorded on the item with an
          // older snapshot entry; startup recovery only fills a missing path.
          if (hasPath) continue
          markItemDownloaded(job.itemId!, job.destPath, job.suggestedName)
        }
        buffering = false
        for (const job of buffered) upsert(job)
        loaded.value = true
      } catch (error) {
        buffering = false
        if (unsubscribe) {
          const release = unsubscribe
          unsubscribe = null
          try {
            release()
          } catch {
            // The original read error is the actionable failure to report.
          }
        }
        toast.error(error, '无法读取下载队列')
      } finally {
        // A failed attempt (for example, a transient IPC error) must be
        // retryable instead of leaving callers waiting on a settled promise.
        initPromise = null
      }
    })()
    return initPromise
  }

  const activeIds = computed(() => {
    const set = new Set<string>()
    for (const job of jobs.value) {
      if (job.status === 'queued' || job.status === 'downloading') set.add(job.id)
    }
    return set
  })

  const activeItemIds = computed(() => {
    const set = new Set<string>()
    for (const job of jobs.value) {
      if (job.itemId && (job.status === 'queued' || job.status === 'downloading')) set.add(job.itemId)
    }
    return set
  })

  const activeCount = computed(() => activeIds.value.size)
  const finishedCount = computed(() => jobs.value.filter((job) => !activeIds.value.has(job.id)).length)

  function activeJobForItem(itemId: string): DownloadJob | undefined {
    return jobs.value.find(
      (job) => job.itemId === itemId && (job.status === 'queued' || job.status === 'downloading'),
    )
  }

  async function start(request: DownloadRequest): Promise<DownloadJob> {
    const job = await backend.startDownload(request)
    if (removedIds.has(job.id)) return job
    upsert(job)
    return jobs.value.find((entry) => entry.id === job.id) || job
  }

  async function cancel(id: string): Promise<void> {
    try {
      await backend.cancelDownload(id)
    } catch (error) {
      toast.error(error, '取消下载失败')
    }
  }

  async function removeJobRecord(id: string, deleteFile = false): Promise<void> {
    await backend.removeDownload(id, deleteFile)
    const job = jobs.value.find((entry) => entry.id === id)
    if (deleteFile && job?.status === 'completed' && job.destPath && job.itemId && job.kind !== 'gallery') {
      await clearItemDownloaded(job.itemId, job.destPath)
    }
    removedIds.add(id)
    jobs.value = jobs.value.filter((job) => job.id !== id)
  }

  async function remove(id: string, deleteFile = false): Promise<boolean> {
    try {
      await removeJobRecord(id, deleteFile)
      return true
    } catch (error) {
      toast.error(error, '移除任务失败')
      return false
    }
  }

  /**
   * Delete the local file recorded on an item. Prefer the completed queue job
   * when there is one so its row is removed in the same step. A manually set or
   * legacy localPath still works without requiring a queue record.
   */
  async function deleteLocalFileForItem(itemId: string, path: string): Promise<void> {
    const localPath = path.trim()
    if (!localPath) return
    const matchingJobs = jobs.value.filter(
      (job) => job.itemId === itemId && job.destPath?.trim() === localPath,
    )
    if (matchingJobs.length > 0) {
      for (const job of matchingJobs) await removeJobRecord(job.id, true)
    } else {
      await backend.deleteLocalFile(localPath)
    }
    await clearItemDownloaded(itemId, localPath)
  }

  async function clearFinished(): Promise<boolean> {
    const finished = jobs.value.filter((job) => !activeIds.value.has(job.id))
    let allRemoved = true
    for (const job of finished) {
      if (!(await remove(job.id, false))) allRemoved = false
    }
    return allRemoved
  }

  async function dispose(): Promise<void> {
    if (unsubscribe) unsubscribe()
    unsubscribe = null
  }

  return {
    jobs,
    loaded,
    itemTitle,
    backendKind: backend.kind,
    activeIds,
    activeItemIds,
    activeCount,
    finishedCount,
    init,
    upsert,
    activeJobForItem,
    start,
    cancel,
    remove,
    deleteLocalFileForItem,
    clearFinished,
    dispose,
  }
})
