import type { DownloadJob, DownloadKind, DownloadStatus, SourceId } from '@/lib/types'

export interface DownloadGroup {
  key: string
  itemId?: string
  gallery: boolean
  title: string
  source: SourceId
  kind: DownloadKind
  status: DownloadStatus
  jobs: DownloadJob[]
  allJobs: DownloadJob[]
  activeJobs: DownloadJob[]
  createdAt: string
  updatedAt: string
  bytesDownloaded: number
  totalBytes?: number
  speedBps: number
  percent: number
  /** A magnet is still waiting for its metadata (no size/progress yet). */
  metadataPending: boolean
  completedCount: number
  totalCount: number
  destPaths: string[]
  destPath?: string
  error?: string
}

export function isDownloadActive(status: DownloadStatus): boolean {
  return status === 'queued' || status === 'downloading'
}

/**
 * A project's original images are stored as separate transfer jobs (so each
 * file has its own destination and progress), but grouped here as one project
 * entry for the download queue and the detail page.
 */
export function buildDownloadGroups(
  jobs: DownloadJob[],
  titleForItem: (itemId: string) => string | undefined = () => undefined,
): DownloadGroup[] {
  const galleries = new Map<string, DownloadJob[]>()
  const singles: DownloadJob[][] = []
  for (const job of jobs) {
    if (job.kind === 'gallery' && job.itemId) {
      const list = galleries.get(job.itemId) ?? []
      list.push(job)
      galleries.set(job.itemId, list)
    } else {
      singles.push([job])
    }
  }

  const groups: DownloadGroup[] = singles.map((allJobs) => summarize(allJobs, allJobs, false, allJobs[0]?.suggestedName ?? ''))
  for (const [itemId, allJobs] of galleries) {
    // A retry creates new jobs for the same filenames. Show the latest attempt
    // for each original; the older records remain available for clean-up.
    const newestFirst = [...allJobs].sort((a, b) => {
      const created = b.createdAt.localeCompare(a.createdAt)
      return created !== 0 ? created : b.updatedAt.localeCompare(a.updatedAt)
    })
    const current: DownloadJob[] = []
    const seenNames = new Set<string>()
    for (const job of newestFirst) {
      if (seenNames.has(job.suggestedName)) continue
      seenNames.add(job.suggestedName)
      current.push(job)
    }
    const title = titleForItem(itemId)?.trim() || current[0]?.suggestedName || '项目原图'
    groups.push(summarize(current, allJobs, true, title))
  }
  return groups.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

/** Aggregate one project from the latest job for each of its original images. */
export function galleryDownloadSummary(
  jobs: DownloadJob[],
  itemId: string,
  titleForItem?: (itemId: string) => string | undefined,
): DownloadGroup | undefined {
  return buildDownloadGroups(
    jobs.filter((job) => job.kind === 'gallery' && job.itemId === itemId),
    titleForItem,
  )[0]
}

function summarize(
  jobs: DownloadJob[],
  allJobs: DownloadJob[],
  gallery: boolean,
  title: string,
): DownloadGroup {
  const activeJobs = allJobs.filter((job) => isDownloadActive(job.status))
  const completed = jobs.filter((job) => job.status === 'completed')
  const failed = jobs.find((job) => job.status === 'failed')
  const cancelled = jobs.find((job) => job.status === 'cancelled')
  let status: DownloadStatus = 'completed'
  if (activeJobs.length) status = activeJobs.some((job) => job.status === 'downloading') ? 'downloading' : 'queued'
  else if (completed.length === jobs.length) status = 'completed'
  else if (failed) status = 'failed'
  else if (cancelled) status = 'cancelled'
  const bytesDownloaded = jobs.reduce((total, job) => total + job.bytesDownloaded, 0)
  const hasEveryTotal = jobs.length > 0 && jobs.every((job) => job.totalBytes && job.totalBytes > 0)
  const totalBytes = hasEveryTotal ? jobs.reduce((total, job) => total + (job.totalBytes ?? 0), 0) : undefined
  // While a magnet resolves its metadata there is no total size yet. Keep the
  // UI in an explicit waiting state instead of showing a fake 4%.
  const metadataPending =
    jobs.length === 1 && jobs[0].kind === 'magnet' && status === 'downloading' && !totalBytes && bytesDownloaded === 0
  let percent = 0
  if (status === 'completed') {
    percent = 100
  } else if (jobs.length === 1) {
    const job = jobs[0]
    percent = totalBytes
      ? Math.min(100, Math.max(0, (bytesDownloaded / totalBytes) * 100))
      : status === 'downloading' && !metadataPending
        ? 4
        : 0
  } else if (totalBytes) {
    percent = Math.min(100, Math.max(0, (bytesDownloaded / totalBytes) * 100))
  } else {
    percent = (completed.length / jobs.length) * 100
    if (status === 'downloading' && percent === 0) percent = 4
  }
  const latest = jobs[0]
  const destPaths = completed.map((job) => job.destPath).filter((path): path is string => Boolean(path))
  return {
    key: gallery ? `project:${latest?.itemId}` : `job:${latest?.id}`,
    itemId: latest?.itemId,
    gallery,
    title,
    source: latest?.source ?? allJobs[0]?.source ?? 'web',
    kind: latest?.kind ?? 'http',
    status,
    jobs,
    allJobs,
    activeJobs,
    createdAt: latest?.createdAt ?? '',
    updatedAt: jobs.reduce((latestTime, job) => job.updatedAt > latestTime ? job.updatedAt : latestTime, ''),
    bytesDownloaded,
    totalBytes,
    speedBps: jobs.reduce((total, job) => total + (isDownloadActive(job.status) ? Math.max(0, job.speedBps) : 0), 0),
    percent,
    metadataPending,
    completedCount: completed.length,
    totalCount: jobs.length,
    destPaths,
    destPath: destPaths[0],
    error: failed?.error,
  }
}