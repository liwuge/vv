import { describe, expect, it } from 'vitest'
import type { DownloadJob } from '@/lib/types'
import { buildDownloadGroups, galleryDownloadSummary, isDownloadActive } from './download-groups'

function galleryJob(overrides: Partial<DownloadJob> = {}): DownloadJob {
  return {
    id: 'gallery-1',
    itemId: 'post-1',
    url: 'https://cdn.example/post/one.jpg',
    suggestedName: 'post-01.jpg',
    source: 'instagram',
    kind: 'gallery',
    status: 'queued',
    bytesDownloaded: 0,
    totalBytes: 1000,
    speedBps: 0,
    createdAt: '2026-12-29T00:00:00.000Z',
    updatedAt: '2026-12-29T00:00:00.000Z',
    ...overrides,
  }
}

describe('download groups', () => {
  it('groups all originals of one project into a single queue entry', () => {
    const jobs = [
      galleryJob(),
      galleryJob({
        id: 'gallery-2',
        url: 'https://cdn.example/post/two.jpg',
        suggestedName: 'post-02.jpg',
        status: 'downloading',
        bytesDownloaded: 250,
        speedBps: 100,
        updatedAt: '2026-12-29T00:00:01.000Z',
      }),
    ]

    const groups = buildDownloadGroups(jobs, (id) => id === 'post-1' ? ' Original post ' : undefined)

    expect(groups).toHaveLength(1)
    expect(groups[0]).toMatchObject({
      key: 'project:post-1',
      itemId: 'post-1',
      gallery: true,
      title: 'Original post',
      status: 'downloading',
      totalCount: 2,
      completedCount: 0,
      bytesDownloaded: 250,
      totalBytes: 2000,
      speedBps: 100,
    })
    expect(groups[0]?.jobs.map((job) => job.id).sort()).toEqual(['gallery-1', 'gallery-2'])
    expect(galleryDownloadSummary(jobs, 'post-1')?.status).toBe('downloading')
    expect(galleryDownloadSummary(jobs, 'other')).toBeUndefined()
  })

  it('keeps ordinary downloads as separate single-file queue entries', () => {
    const single = galleryJob({
      id: 'video-job',
      itemId: 'video-1',
      url: 'https://cdn.example/video.mp4',
      suggestedName: 'video.mp4',
      source: 'web',
      kind: 'http',
    })
    const groups = buildDownloadGroups([galleryJob(), single])

    expect(groups.map((group) => group.key).sort()).toEqual(['job:video-job', 'project:post-1'])
    const video = groups.find((group) => group.key === 'job:video-job')
    expect(video).toMatchObject({ gallery: false, title: 'video.mp4', totalCount: 1 })
    expect(video?.jobs.map((job) => job.id)).toEqual(['video-job'])
  })

  it('uses the latest attempt per original while retaining older attempts for cleanup', () => {
    const old = galleryJob({
      id: 'attempt-1',
      status: 'failed',
      error: '上次超时',
      createdAt: '2026-12-29T00:00:00.000Z',
    })
    const completed = galleryJob({
      id: 'attempt-2-a',
      status: 'completed',
      bytesDownloaded: 1000,
      destPath: '/downloads/Post/post-01.jpg',
      createdAt: '2026-12-29T00:01:00.000Z',
    })
    const queued = galleryJob({
      id: 'attempt-2-b',
      url: 'https://cdn.example/post/two.jpg',
      suggestedName: 'post-02.jpg',
      createdAt: '2026-12-29T00:01:00.000Z',
    })

    const [group] = buildDownloadGroups([old, completed, queued], () => 'Post')

    expect(group).toMatchObject({
      status: 'queued',
      totalCount: 2,
      completedCount: 1,
      destPaths: ['/downloads/Post/post-01.jpg'],
    })
    expect(group?.jobs.map((job) => job.id).sort()).toEqual(['attempt-2-a', 'attempt-2-b'])
    expect(group?.allJobs.map((job) => job.id).sort()).toEqual(['attempt-1', 'attempt-2-a', 'attempt-2-b'])
    expect(group?.error).toBeUndefined()
  })

  it('only reports completed once every original succeeds and exposes failed errors otherwise', () => {
    const completed = galleryJob({
      id: 'done',
      status: 'completed',
      bytesDownloaded: 1000,
      destPath: '/downloads/Post/post-01.jpg',
    })
    const failed = galleryJob({
      id: 'failed',
      url: 'https://cdn.example/post/two.jpg',
      suggestedName: 'post-02.jpg',
      status: 'failed',
      error: '磁盘已满',
    })

    expect(buildDownloadGroups([completed, failed], () => 'Post')[0]).toMatchObject({
      status: 'failed',
      error: '磁盘已满',
      completedCount: 1,
      totalCount: 2,
    })
    expect(buildDownloadGroups([completed], () => 'Post')[0]).toMatchObject({
      status: 'completed',
      percent: 100,
    })
    expect(isDownloadActive('queued')).toBe(true)
    expect(isDownloadActive('failed')).toBe(false)
  })

  it("keeps a magnet without metadata in an explicit waiting state", () => {
    const [pending] = buildDownloadGroups([
      galleryJob({
        kind: "magnet",
        source: "magnet",
        status: "downloading",
        bytesDownloaded: 0,
        totalBytes: undefined,
      }),
    ])
    expect(pending?.metadataPending).toBe(true)
    expect(pending?.percent).toBe(0)

    const [known] = buildDownloadGroups([
      galleryJob({
        kind: "magnet",
        source: "magnet",
        status: "downloading",
        bytesDownloaded: 250,
        totalBytes: 1000,
      }),
    ])
    expect(known?.metadataPending).toBe(false)
    expect(known?.percent).toBe(25)

    const [http] = buildDownloadGroups([
      galleryJob({
        kind: "http",
        source: "web",
        status: "downloading",
        bytesDownloaded: 0,
        totalBytes: undefined,
      }),
    ])
    expect(http?.metadataPending).toBe(false)
    expect(http?.percent).toBe(4)
  })
})
