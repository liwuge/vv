import { createApp, defineComponent, h, nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DownloadJob, DownloadRequest, MediaItem } from '@/lib/types'
import { createMediaItem } from '@/lib/sources'

const backend = vi.hoisted(() => ({
  kind: 'tauri' as const,
  loadLibrary: vi.fn(),
  saveLibrary: vi.fn(),
  loadSettings: vi.fn(),
  saveSettings: vi.fn(),
  resolveUrl: vi.fn(),
  getHlsProxyUrl: vi.fn(),
  startDownload: vi.fn(),
  listDownloads: vi.fn(),
  deleteLocalFile: vi.fn(),
  subscribeDownloads: vi.fn(),
}))

vi.mock('@/lib/backend', () => ({ getBackend: () => backend }))

import MediaDetailDialog from './MediaDetailDialog.vue'
import DeleteConfirmDialog from './DeleteConfirmDialog.vue'
import PlayerDialog from './PlayerDialog.vue'
import { useLibraryStore } from '@/stores/library'
import { useSettingsStore } from '@/stores/settings'
import { useToastStore } from '@/stores/toast'
import { useUiStore } from '@/stores/ui'
import { useViewerStore } from '@/stores/viewer'

const mounted: Array<{ unmount: () => void; host: HTMLElement }> = []

const galleryImages = [
  'https://cdn.example/gallery/one.jpg',
  'https://cdn.example/gallery/two.png',
  'https://cdn.example/gallery/three.webp',
]

function makeItem(overrides: Partial<MediaItem> = {}): MediaItem {
  return createMediaItem({
    id: 'item-video',
    title: 'Clip',
    source: 'web',
    sourceUrl: 'https://example.com/watch',
    updatedAt: '2026-12-23T00:00:00.000Z',
    ...overrides,
  })
}

function makeGalleryItem(): MediaItem {
  return makeItem({
    id: 'gallery-item',
    title: 'Post by yasal_170',
    source: 'instagram',
    sourceUrl: 'https://www.instagram.com/p/gallery-demo/',
    tags: ['图片'],
    coverUrl: 'https://cdn.example/gallery/cover.jpg',
    images: galleryImages,
  })
}

function makeJob(request: DownloadRequest): DownloadJob {
  return {
    id: `job-${request.suggestedName}`,
    ...request,
    status: 'queued',
    bytesDownloaded: 0,
    speedBps: 0,
    createdAt: '2026-12-23T00:00:00.000Z',
    updatedAt: '2026-12-23T00:00:00.000Z',
  }
}

async function settle(rounds = 6): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve()
    await nextTick()
  }
}

async function mountDialog(items: MediaItem[], withDeleteConfirm = false, withPlayer = false): Promise<void> {
  backend.loadLibrary.mockResolvedValue(items)
  const host = document.createElement('div')
  document.body.appendChild(host)
  const pinia = createPinia()
  setActivePinia(pinia)
  await useLibraryStore().init()
  await useSettingsStore().init()
  const root = withDeleteConfirm || withPlayer
    ? defineComponent({
        name: 'DetailFlowRoot',
        setup: () => () =>
          h('div', [
            h(MediaDetailDialog),
            ...(withDeleteConfirm ? [h(DeleteConfirmDialog)] : []),
            ...(withPlayer ? [h(PlayerDialog)] : []),
          ]),
      })
    : MediaDetailDialog
  const app = createApp(root)
  app.use(pinia)
  app.mount(host)
  mounted.push({ unmount: () => app.unmount(), host })
}

function click(target: Element): void {
  target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
}

function buttonByText(root: ParentNode, text: string): HTMLButtonElement | undefined {
  return Array.from(root.querySelectorAll<HTMLButtonElement>('button')).find((button) =>
    button.textContent?.includes(text),
  )
}

beforeEach(() => {
  backend.loadLibrary.mockReset().mockResolvedValue([])
  backend.saveLibrary.mockReset().mockResolvedValue(undefined)
  backend.loadSettings.mockReset().mockResolvedValue(null)
  backend.saveSettings.mockReset().mockResolvedValue(undefined)
  backend.resolveUrl.mockReset()
  backend.getHlsProxyUrl.mockReset().mockImplementation(async (url: string) => url)
  backend.startDownload.mockReset().mockImplementation(async (request: DownloadRequest) => makeJob(request))
  backend.listDownloads.mockReset().mockResolvedValue([])
  backend.deleteLocalFile.mockReset().mockResolvedValue(undefined)
  backend.subscribeDownloads.mockReset().mockResolvedValue(() => {})
})

afterEach(() => {
  for (const { unmount, host } of mounted.splice(0)) {
    unmount()
    host.remove()
  }
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('MediaDetailDialog gallery', () => {
  it('renders the numbered gallery as one project download action', async () => {
    const gallery = makeGalleryItem()
    await mountDialog([gallery])
    useUiStore().openDetail(gallery.id)
    await settle()

    const section = document.querySelector('[data-vv-gallery]')
    expect(section).not.toBeNull()
    expect(section?.querySelector('h3')?.textContent).toBe('作品图集')
    expect(section?.textContent).toContain('共 3 张')
    expect(section?.textContent).not.toContain('左右滑动查看')
    expect(section?.querySelector('p[title="点击放大，左右滑动查看，下载项目原图"]')).not.toBeNull()
    expect(section?.querySelector('.grid')?.className).toContain('grid-cols-2')
    expect(section?.querySelector('.grid')?.className).toContain('sm:grid-cols-3')
    const images = section!.querySelectorAll('img')
    expect(images).toHaveLength(3)
    expect(images[0]?.getAttribute('src')).toBe(galleryImages[0])
    expect(images[0]?.getAttribute('loading')).toBe('lazy')
    expect(section?.textContent).toContain('1 / 3')

    expect(section!.querySelectorAll('[data-vv-gallery-download]')).toHaveLength(0)
    const projectButtons = document.querySelectorAll<HTMLButtonElement>('[data-vv-gallery-download-all]')
    expect(projectButtons).toHaveLength(1)
    expect(projectButtons[0]?.textContent).toContain('下载项目原图')
    const imageOnlyNote = document.querySelector('[data-vv-image-only-note]')
    expect(imageOnlyNote?.textContent).toContain('图片帖')
    expect(imageOnlyNote?.getAttribute('title')).toContain(
      '可下载整个项目的原图',
    )

    click(projectButtons[0]!)
    await settle()

    expect(backend.startDownload).toHaveBeenCalledTimes(3)
    const request = backend.startDownload.mock.calls[0]?.[0] as DownloadRequest
    expect(request).toEqual({
      itemId: 'gallery-item',
      url: galleryImages[0],
      suggestedName: 'gallery-demo-01.jpg',
      source: 'instagram',
      kind: 'gallery',
      folderName: 'Post by yasal_170',
    })
    expect(useToastStore().messages.at(-1)?.message).toBe(
      '已开始下载项目原图（3 张），可在下载队列查看进度',
    )
  })

  it('opens the full-screen viewer at the clicked gallery image', async () => {
    const gallery = makeGalleryItem()
    await mountDialog([gallery])
    useUiStore().openDetail(gallery.id)
    await settle()

    const openers = document.querySelectorAll<HTMLButtonElement>('[data-vv-gallery-open]')
    expect(openers).toHaveLength(3)
    expect(openers[1]?.getAttribute('aria-label')).toBe('放大查看第 2 张图片')
    click(openers[1]!)

    const viewer = useViewerStore()
    expect(viewer.open).toBe(true)
    expect(viewer.item?.id).toBe(gallery.id)
    expect(viewer.images).toEqual(galleryImages)
    expect(viewer.index).toBe(1)
  })

  it('downloads all gallery images as one project and reports the batch', async () => {
    const gallery = makeGalleryItem()
    await mountDialog([gallery])
    useUiStore().openDetail(gallery.id)
    await settle()

    const all = document.querySelector<HTMLButtonElement>('[data-vv-gallery-download-all]')
    expect(all).not.toBeNull()
    click(all!)
    await settle(30)

    expect(backend.startDownload).toHaveBeenCalledTimes(3)
    const requests = backend.startDownload.mock.calls.map((call) => call[0] as DownloadRequest)
    expect(requests.map((request) => request.url)).toEqual(galleryImages)
    expect(requests.map((request) => request.suggestedName)).toEqual([
      'gallery-demo-01.jpg',
      'gallery-demo-02.jpg',
      'gallery-demo-03.jpg',
    ])
    expect(
      requests.every(
        (request) =>
          request.itemId === 'gallery-item' &&
          request.kind === 'gallery' &&
          request.folderName === 'Post by yasal_170',
      ),
    ).toBe(true)
    expect(useToastStore().messages.at(-1)?.message).toBe(
      '已开始下载项目原图（3 张），可在下载队列查看进度',
    )
  })

  it('does not create a project folder for a single-image gallery download', async () => {
    const single = makeItem({
      id: 'single-gallery',
      title: 'Only one image',
      source: 'web',
      sourceUrl: 'https://example.com/gallery/single',
      tags: ['图片'],
      images: ['https://cdn.example/gallery/only.jpg'],
    })
    await mountDialog([single])
    useUiStore().openDetail(single.id)
    await settle()

    click(document.querySelector('[data-vv-gallery-download-all]')!)
    await settle()

    const request = backend.startDownload.mock.calls[0]?.[0] as DownloadRequest
    expect(request).toEqual({
      itemId: 'single-gallery',
      url: 'https://cdn.example/gallery/only.jpg',
      suggestedName: 'single-01.jpg',
      source: 'web',
      kind: 'gallery',
    })
    expect('folderName' in request).toBe(false)
  })

  it('shows the download error when a gallery image cannot be queued', async () => {
    backend.startDownload.mockRejectedValueOnce(new Error('磁盘已满'))
    const gallery = makeGalleryItem()
    await mountDialog([gallery])
    useUiStore().openDetail(gallery.id)
    await settle()

    click(document.querySelector('[data-vv-gallery-download-all]')!)
    await settle(30)

    expect(backend.startDownload).toHaveBeenCalledTimes(3)
    expect(useToastStore().messages.at(-1)?.message).toBe(
      '已开始 2 张原图，1 张未能加入下载队列：磁盘已满',
    )
    expect(useToastStore().messages.at(-1)?.tone).toBe('error')
    expect(document.querySelector('[data-vv-detail-download-error]')?.textContent).toContain(
      '下载失败：磁盘已满',
    )
  })
})

describe('MediaDetailDialog inline video', () => {
  it('waits for a click before mounting the video and resets to the placeholder on reopen', async () => {
    const video = makeItem({
      id: 'video-item',
      title: 'Inline clip',
      source: 'x',
      sourceUrl: 'https://x.com/demo/status/123',
      playbackUrl: 'https://cdn.example/clip.mp4',
      coverUrl: 'https://cdn.example/cover.jpg',
    })
    await mountDialog([video])
    useUiStore().openDetail(video.id)
    await settle()

    const section = document.querySelector('[data-vv-inline-video]')
    expect(section).not.toBeNull()
    expect(section?.querySelector('h3')?.textContent).toContain('内嵌播放')
    expect(section?.querySelector('[data-vv-inline-fullscreen]')?.textContent).toContain('全屏播放')
    expect(section?.querySelector('video')).toBeNull()
    const placeholder = section?.querySelector<HTMLButtonElement>('[data-vv-inline-play]')
    expect(placeholder).not.toBeNull()
    expect(placeholder?.textContent).toContain('点击加载视频')

    click(placeholder!)
    await settle()
    const element = section?.querySelector('video')
    expect(element).not.toBeNull()
    expect(element?.getAttribute('src')).toBe('https://cdn.example/clip.mp4')
    expect(element?.hasAttribute('controls')).toBe(true)
    expect(element?.hasAttribute('playsinline')).toBe(true)
    expect(element?.hasAttribute('autoplay')).toBe(false)
    expect(element?.getAttribute('preload')).toBe('metadata')
    expect(element?.getAttribute('poster')).toBe('https://cdn.example/cover.jpg')

    useUiStore().closeDetail()
    await settle()
    useUiStore().openDetail(video.id)
    await settle()
    expect(document.querySelector('[data-vv-inline-video] video')).toBeNull()
    expect(document.querySelector('[data-vv-inline-video] [data-vv-inline-play]')).not.toBeNull()
  })

  it('loads immediately in detail mode and routes HLS playback through the backend proxy', async () => {
    const proxyUrl = 'http://127.0.0.1:5000/hls/token/master.m3u8'
    backend.getHlsProxyUrl.mockResolvedValue(proxyUrl)
    backend.loadSettings.mockResolvedValue({ videoLoadMode: 'detail' })
    vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockImplementation((type: string) =>
      type === 'application/vnd.apple.mpegurl' ? 'maybe' : '',
    )
    const video = makeItem({
      id: 'hls-item',
      title: 'MissAV clip',
      source: 'missav',
      sourceUrl: 'https://missav.ws/en/abc-123',
      playbackUrl: 'https://cdn.example/master.m3u8',
    })
    await mountDialog([video])
    useUiStore().openDetail(video.id)
    await settle()

    expect(backend.getHlsProxyUrl).toHaveBeenCalledWith(
      'https://cdn.example/master.m3u8',
      'missav',
      'https://missav.ws/en/abc-123',
    )
    const element = document.querySelector('[data-vv-inline-video] video')
    expect(element?.getAttribute('src')).toBe(proxyUrl)
  })

  it('auto-loads an already open video after switching the setting to detail', async () => {
    const video = makeItem({
      id: 'switch-item',
      title: 'Switch clip',
      playbackUrl: 'https://cdn.example/switch.mp4',
    })
    await mountDialog([video])
    useUiStore().openDetail(video.id)
    await settle()
    expect(document.querySelector('[data-vv-inline-video] video')).toBeNull()

    await useSettingsStore().update({ videoLoadMode: 'detail' })
    await settle()
    expect(document.querySelector('[data-vv-inline-video] video')?.getAttribute('src')).toBe(
      'https://cdn.example/switch.mp4',
    )
  })

  it('shows a proxy error and retries HLS setup from the retry button', async () => {
    backend.getHlsProxyUrl.mockRejectedValueOnce(new Error('代理启动失败'))
    vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockImplementation((type: string) =>
      type === 'application/vnd.apple.mpegurl' ? 'maybe' : '',
    )
    const video = makeItem({
      id: 'hls-retry-item',
      title: 'MissAV clip',
      source: 'missav',
      sourceUrl: 'https://missav.ws/en/retry-123',
      playbackUrl: 'https://cdn.example/retry.m3u8',
    })
    await mountDialog([video])
    useUiStore().openDetail(video.id)
    await settle()

    const section = document.querySelector('[data-vv-inline-video]')
    expect(backend.getHlsProxyUrl).not.toHaveBeenCalled()
    expect(section?.querySelector('video')).toBeNull()
    click(section!.querySelector('[data-vv-inline-play]')!)
    await settle()
    expect(section?.textContent).toContain('无法获取 HLS 代理地址：代理启动失败')
    expect(section?.querySelector('video')).toBeNull()

    backend.getHlsProxyUrl.mockResolvedValueOnce('http://127.0.0.1:5000/hls/retry/master.m3u8')
    const retry = buttonByText(section!, '重试')
    expect(retry).toBeDefined()
    click(retry!)
    await settle()

    expect(backend.getHlsProxyUrl).toHaveBeenCalledTimes(2)
    expect(document.querySelector('[data-vv-inline-video] video')?.getAttribute('src')).toBe(
      'http://127.0.0.1:5000/hls/retry/master.m3u8',
    )
  })

  it('starts playback as soon as the placeholder is clicked', async () => {
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
    const video = makeItem({
      id: 'autoplay-item',
      title: 'Autoplay clip',
      playbackUrl: 'https://cdn.example/autoplay.mp4',
    })
    await mountDialog([video])
    useUiStore().openDetail(video.id)
    await settle()
    expect(play).not.toHaveBeenCalled()

    click(document.querySelector('[data-vv-inline-play]')!)
    await settle()

    expect(play).toHaveBeenCalledTimes(1)
    expect(document.querySelector('[data-vv-inline-video] video')?.getAttribute('src')).toBe(
      'https://cdn.example/autoplay.mp4',
    )
  })

  it('rotates the inline video clockwise in fitted quarter turns and resets on reopen', async () => {
    const video = makeItem({
      id: 'rotate-item',
      title: 'Rotate clip',
      playbackUrl: 'https://cdn.example/rotate.mp4',
    })
    await mountDialog([video])
    useUiStore().openDetail(video.id)
    await settle()
    click(document.querySelector('[data-vv-inline-play]')!)
    await settle()

    const stage = document.querySelector<HTMLElement>('[data-vv-inline-stage]')!
    Object.defineProperty(stage, 'clientWidth', { configurable: true, value: 800 })
    Object.defineProperty(stage, 'clientHeight', { configurable: true, value: 450 })
    const rotate = document.querySelector<HTMLButtonElement>('[data-vv-inline-rotate]')!
    click(rotate)
    await settle()

    const landscape = document.querySelector<HTMLVideoElement>('[data-vv-inline-video] video')!
    expect(landscape.style.transform).toContain('rotate(90deg)')
    expect(landscape.style.width).toBe('450px')
    expect(landscape.style.height).toBe('800px')
    expect(rotate.textContent).toContain('90°')
    expect(landscape.hasAttribute('controls')).toBe(false)
    const rotatedControls = document.querySelector<HTMLElement>('[data-vv-inline-stage] [data-vv-video-controls]')!
    expect(rotatedControls.parentElement).toBe(stage)
    expect(rotatedControls.style.transform).toBe('')
    expect(rotatedControls.querySelector('[data-vv-video-progress]')).not.toBeNull()

    click(rotate)
    await settle()
    const upright = document.querySelector<HTMLVideoElement>('[data-vv-inline-video] video')!
    expect(upright.style.transform).toContain('rotate(180deg)')
    expect(upright.style.width).toBe('100%')
    expect(upright.style.height).toBe('100%')
    expect(upright.hasAttribute('controls')).toBe(false)
    expect(document.querySelector('[data-vv-video-controls]')).not.toBeNull()

    useUiStore().closeDetail()
    await settle()
    useUiStore().openDetail(video.id)
    await settle()
    click(document.querySelector('[data-vv-inline-play]')!)
    await settle()
    expect(document.querySelector<HTMLButtonElement>('[data-vv-inline-rotate]')?.textContent).not.toContain('90°')
    expect(document.querySelector<HTMLVideoElement>('[data-vv-inline-video] video')?.style.transform).toBe('rotate(0deg)')
    expect(document.querySelector('[data-vv-video-controls]')).toBeNull()
    expect(document.querySelector<HTMLVideoElement>('[data-vv-inline-video] video')?.hasAttribute('controls')).toBe(true)
  })
})
describe('MediaDetailDialog download feedback', () => {
  it('shows the backend error when a direct video download starts as failed', async () => {
    const item = makeItem({
      id: 'failed-download-item',
      title: 'Direct clip',
      source: 'web',
      sourceUrl: 'https://cdn.example/direct.mp4',
    })
    const request: DownloadRequest = {
      itemId: item.id,
      url: 'https://cdn.example/direct.mp4',
      suggestedName: 'Direct clip.mp4',
      source: 'web',
      kind: 'http',
    }
    backend.startDownload.mockResolvedValueOnce({
      ...makeJob(request),
      id: 'detail-failed-job',
      status: 'failed',
      error: '网络错误：连接被重置',
    })
    await mountDialog([item])
    useUiStore().openDetail(item.id)
    await settle()

    const download = Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find(
      (button) => button.textContent?.trim() === '下载',
    )
    expect(download).toBeDefined()
    click(download!)
    await settle()

    expect(document.querySelector('[data-vv-detail-job-error]')?.textContent).toContain('网络错误：连接被重置')
    expect(document.querySelector('[data-vv-detail-download-error]')).toBeNull()
    expect(useToastStore().messages.at(-1)).toMatchObject({
      message: '网络错误：连接被重置',
      tone: 'error',
    })
  })

  it('shows a download error when the backend rejects the request', async () => {
    backend.startDownload.mockRejectedValueOnce(new Error('磁盘已满'))
    const item = makeItem({
      id: 'rejected-download-item',
      title: 'Direct clip',
      source: 'web',
      sourceUrl: 'https://cdn.example/direct.mp4',
    })
    await mountDialog([item])
    useUiStore().openDetail(item.id)
    await settle()

    const download = Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find(
      (button) => button.textContent?.trim() === '下载',
    )
    expect(download).toBeDefined()
    click(download!)
    await settle()

    expect(document.querySelector('[data-vv-detail-download-error]')?.textContent).toContain('下载失败：磁盘已满')
    expect(useToastStore().messages.at(-1)).toMatchObject({ message: '磁盘已满', tone: 'error' })
  })
})

describe('MediaDetailDialog deletion hands off to the shared confirm dialog', () => {
  it('closes the detail dialog and shows the shared confirmation dialog', async () => {
    const item = makeItem({ id: 'local-item', title: 'Local clip', localPath: '/Downloads/clip.mp4' })
    await mountDialog([item], true)
    const ui = useUiStore()
    ui.openDetail(item.id)
    await settle()

    click(buttonByText(document.body, '删除项目')!)
    await settle(4)
    expect(ui.detailId).toBeNull()
    expect(ui.detailOpen).toBe(false)
    expect(ui.deleteTarget?.id).toBe(item.id)
    expect(document.body.textContent).toContain('从资料库移除？')
    expect(document.body.textContent).not.toContain('确定从资料库删除')

    const checkbox = document.querySelector<HTMLInputElement>('[data-vv-delete-local-file]')
    expect(checkbox).not.toBeNull()
    expect(checkbox?.checked).toBe(false)
    expect(document.body.textContent).toContain('/Downloads/clip.mp4')
    expect(document.body.textContent).toContain('同时删除已下载的本地文件')
  })

  it('keeps the downloaded file by default when the shared confirm dialog is confirmed', async () => {
    const item = makeItem({ id: 'local-item', title: 'Local clip', localPath: '/Downloads/clip.mp4' })
    await mountDialog([item], true)
    const ui = useUiStore()
    ui.openDetail(item.id)
    await settle()

    click(buttonByText(document.body, '删除项目')!)
    await settle(4)
    expect(ui.detailId).toBeNull()

    click(buttonByText(document.body, '移除项目')!)
    await settle(8)
    expect(backend.deleteLocalFile).not.toHaveBeenCalled()
    expect(useLibraryStore().getItem(item.id)).toBeUndefined()
    expect(ui.deleteTarget).toBeUndefined()
    expect(useToastStore().messages.at(-1)?.message).toBe('项目已从资料库移除，本地已下载的文件保持不变')
  })

  it('deletes the downloaded file when the checkbox is selected', async () => {
    const item = makeItem({ id: 'local-item', title: 'Local clip', localPath: '/Downloads/clip.mp4' })
    await mountDialog([item], true)
    const ui = useUiStore()
    ui.openDetail(item.id)
    await settle()

    click(buttonByText(document.body, '删除项目')!)
    await settle(4)
    expect(ui.detailId).toBeNull()
    const checkbox = document.querySelector<HTMLInputElement>('[data-vv-delete-local-file]')!
    checkbox.checked = true
    checkbox.dispatchEvent(new Event('change', { bubbles: true }))
    await nextTick()
    click(buttonByText(document.body, '移除项目')!)
    await settle(8)

    expect(backend.deleteLocalFile).toHaveBeenCalledWith('/Downloads/clip.mp4')
    expect(useLibraryStore().getItem(item.id)).toBeUndefined()
    expect(useToastStore().messages.at(-1)?.message).toBe('项目已从资料库移除，本地文件已删除')
  })
})

describe('MediaDetailDialog fullscreen video handoff', () => {
  it('moves the already loaded inline video into the fullscreen player without reloading', async () => {
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
    const item = makeItem({
      id: 'handoff-http',
      title: 'Handoff clip',
      source: 'web',
      sourceUrl: 'https://example.com/watch',
      playbackUrl: 'https://cdn.example/handoff.mp4',
    })
    await mountDialog([item], false, true)
    const ui = useUiStore()
    ui.openDetail(item.id)
    await settle()

    click(document.querySelector('[data-vv-inline-play]')!)
    await settle(10)
    const inline = document.querySelector<HTMLVideoElement>('[data-vv-inline-video] video')!
    expect(inline).not.toBeNull()
    expect(inline.getAttribute('src')).toBe('https://cdn.example/handoff.mp4')
    inline.currentTime = 12.5
    expect(inline.currentTime).toBe(12.5)
    Object.defineProperty(inline, 'paused', { configurable: true, value: false })

    const stage = document.querySelector<HTMLElement>('[data-vv-inline-stage]')!
    Object.defineProperty(stage, 'clientWidth', { configurable: true, value: 800 })
    Object.defineProperty(stage, 'clientHeight', { configurable: true, value: 450 })
    click(document.querySelector('[data-vv-inline-rotate]')!)
    await nextTick()
    expect(inline.style.transform).toContain('rotate(90deg)')

    const load = vi.spyOn(HTMLMediaElement.prototype, 'load')
    const playCallsBefore = play.mock.calls.length
    click(document.querySelector('[data-vv-inline-fullscreen]')!)
    await settle(14)

    expect(ui.detailId).toBeNull()
    expect(ui.playerId).toBe('handoff-http')
    expect(document.querySelector('[data-vv-player-handoff-host]')).not.toBeNull()
    const stageVideo = document.querySelector<HTMLVideoElement>('[data-vv-player-stage] video')
    expect(stageVideo).toBe(inline)
    expect(stageVideo?.getAttribute('src')).toBe('https://cdn.example/handoff.mp4')
    expect(stageVideo?.currentTime).toBe(12.5)
    expect(stageVideo?.style.transform).toContain('rotate(90deg)')
    expect(document.querySelector('[data-vv-player-rotate]')?.textContent).toContain('90°')
    expect(stageVideo?.hasAttribute('controls')).toBe(false)
    expect(document.querySelector('[data-vv-player-stage] [data-vv-video-controls]')).not.toBeNull()
    expect(document.querySelector('[data-vv-player-stage] [data-vv-video-progress]')).not.toBeNull()
    expect(load).not.toHaveBeenCalled()
    expect(backend.getHlsProxyUrl).not.toHaveBeenCalled()
    expect(play.mock.calls.length).toBeGreaterThan(playCallsBefore)
  })

  it('keeps the HLS proxy session when moving a native HLS inline video to fullscreen', async () => {
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
    vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockImplementation((type: string) =>
      type === 'application/vnd.apple.mpegurl' ? 'maybe' : '',
    )
    backend.getHlsProxyUrl.mockResolvedValue('http://127.0.0.1:5000/hls/one.m3u8')
    backend.loadSettings.mockResolvedValue({ videoLoadMode: 'detail' })
    const item = makeItem({
      id: 'handoff-hls',
      title: 'HLS handoff clip',
      source: 'missav',
      sourceUrl: 'https://missav.media/cn/abc-123',
      playbackUrl: 'https://cdn.example/master.m3u8',
    })
    await mountDialog([item], false, true)
    const ui = useUiStore()
    ui.openDetail(item.id)
    await settle(12)

    const inline = document.querySelector<HTMLVideoElement>('[data-vv-inline-video] video')!
    expect(inline).not.toBeNull()
    expect(inline.getAttribute('src')).toBe('http://127.0.0.1:5000/hls/one.m3u8')
    expect(backend.getHlsProxyUrl).toHaveBeenCalledTimes(1)
    expect(backend.getHlsProxyUrl).toHaveBeenCalledWith(
      'https://cdn.example/master.m3u8',
      'missav',
      'https://missav.media/cn/abc-123',
    )

    const load = vi.spyOn(HTMLMediaElement.prototype, 'load')
    click(document.querySelector('[data-vv-inline-fullscreen]')!)
    await settle(14)

    const stageVideo = document.querySelector<HTMLVideoElement>('[data-vv-player-stage] video')
    expect(stageVideo).toBe(inline)
    expect(stageVideo?.getAttribute('src')).toBe('http://127.0.0.1:5000/hls/one.m3u8')
    expect(load).not.toHaveBeenCalled()
    expect(backend.getHlsProxyUrl).toHaveBeenCalledTimes(1)
  })
})
