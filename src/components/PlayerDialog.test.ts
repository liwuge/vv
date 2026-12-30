import { mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MediaItem } from '@/lib/types'
import { createMediaItem } from '@/lib/sources'

const backend = vi.hoisted(() => ({
  kind: 'browser',
  getHlsProxyUrl: vi.fn(async (url: string) => url),
  startDownload: vi.fn(),
  loadLibrary: vi.fn(async () => []),
  saveLibrary: vi.fn(async () => undefined),
  openExternal: vi.fn(async () => undefined),
  subscribeDownloads: vi.fn(async () => () => undefined),
  listDownloads: vi.fn(async () => []),
  loadSettings: vi.fn(async () => null),
  saveSettings: vi.fn(async () => undefined),
}))

vi.mock('@/lib/backend', () => ({ getBackend: () => backend }))

import PlayerDialog from './PlayerDialog.vue'
import { useLibraryStore } from '@/stores/library'
import { useToastStore } from '@/stores/toast'
import { useUiStore } from '@/stores/ui'

let wrapper: VueWrapper | null = null
let pinia: ReturnType<typeof createPinia>

function makeVideo(overrides: Partial<MediaItem> = {}): MediaItem {
  return {
    ...createMediaItem({
      id: 'video-1',
      title: '全屏测试视频',
      source: 'telegram',
      sourceUrl: 'https://t.me/example/123',
      playbackUrl: 'https://cdn.example/video.mp4',
    }),
    ...overrides,
  }
}

async function settle(rounds = 8): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve()
    await nextTick()
  }
}

function mountPlayer(): void {
  wrapper = mount(PlayerDialog, { attachTo: document.body, global: { plugins: [pinia] } })
}

function dialogContent(): HTMLElement | null {
  return document.querySelector<HTMLElement>('.vv-dialog-content')
}

beforeEach(() => {
  pinia = createPinia()
  setActivePinia(pinia)
  backend.getHlsProxyUrl.mockClear()
  backend.saveLibrary.mockClear()
  backend.startDownload.mockReset()
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('PlayerDialog fullscreen layout', () => {
  it('opens the player as a borderless, full-window dialog with a flexible video area', async () => {
    const library = useLibraryStore()
    const ui = useUiStore()
    mountPlayer()
    expect(dialogContent()).toBeNull()

    library.items = [makeVideo()]
    ui.openPlayer('video-1')
    await settle()

    const content = dialogContent()
    expect(content).not.toBeNull()
    for (const cls of [
      'vv-dialog-fullscreen',
      'h-screen',
      'w-screen',
      'max-w-none',
      'max-h-none',
      'rounded-none',
      'border-0',
      'bg-black',
      'shadow-none',
    ]) {
      expect(content!.classList.contains(cls), cls).toBe(true)
    }
    expect(content!.classList.contains('w-[calc(100vw-24px)]')).toBe(false)
    expect(content!.classList.contains('max-w-[1120px]')).toBe(false)
    expect(document.querySelector('.vv-dialog-overlay')).toBeNull()

    const video = content!.querySelector<HTMLVideoElement>('video')
    expect(video).not.toBeNull()
    expect(video!.className).toContain('object-contain')
    expect(video!.className).toContain('size-full')

    const stage = video!.parentElement as HTMLElement
    expect(stage.className).toContain('flex-1')
    expect(stage.className).toContain('min-h-0')
    expect(stage.className).not.toContain('h-[min(64vh,680px)]')

    const root = stage.parentElement as HTMLElement
    expect(root.className).toContain('h-full')
    expect(root.className).toContain('flex-col')
    expect(root.parentElement?.className).toContain('overflow-hidden')

    expect(content!.textContent).toContain('全屏测试视频')
    expect(content!.querySelector('[aria-label="关闭播放器"]')).not.toBeNull()
  })

  it('closes the fullscreen player with its close button and clears the open state', async () => {
    const library = useLibraryStore()
    const ui = useUiStore()
    mountPlayer()
    library.items = [makeVideo()]
    ui.openPlayer('video-1')
    await settle()
    expect(dialogContent()).not.toBeNull()

    const closeButton = dialogContent()!.querySelector<HTMLElement>('[aria-label="关闭播放器"]')
    expect(closeButton).not.toBeNull()
    closeButton!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    await settle()

    expect(ui.playerOpen).toBe(false)
    expect(dialogContent()).toBeNull()
  })

  it('still resolves HLS playback through the backend proxy', async () => {
    const library = useLibraryStore()
    const ui = useUiStore()
    mountPlayer()
    library.items = [
      makeVideo({
        playbackUrl: 'https://cdn.example/stream/master.m3u8',
      }),
    ]
    ui.openPlayer('video-1')
    await settle(12)

    expect(backend.getHlsProxyUrl).toHaveBeenCalledWith(
      'https://cdn.example/stream/master.m3u8',
      'telegram',
      'https://t.me/example/123',
    )
    expect(dialogContent()?.classList.contains('vv-dialog-fullscreen')).toBe(true)
  })

  it('starts playback automatically when the player opens', async () => {
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
    const library = useLibraryStore()
    const ui = useUiStore()
    mountPlayer()
    library.items = [makeVideo()]
    ui.openPlayer('video-1')
    await settle(12)

    expect(play).toHaveBeenCalledTimes(1)
    expect(dialogContent()?.querySelector('video')?.getAttribute('src')).toBe('https://cdn.example/video.mp4')
  })

  it('retries muted and reports when audible autoplay is blocked', async () => {
    const blocked = Object.assign(new Error('autoplay blocked'), { name: 'NotAllowedError' })
    vi.spyOn(HTMLMediaElement.prototype, 'play')
      .mockRejectedValueOnce(blocked)
      .mockResolvedValueOnce(undefined)
    const library = useLibraryStore()
    const ui = useUiStore()
    mountPlayer()
    library.items = [makeVideo()]
    ui.openPlayer('video-1')
    await settle(12)

    const video = dialogContent()?.querySelector<HTMLVideoElement>('video')
    expect(video?.muted).toBe(true)
    expect(useToastStore().messages.at(-1)?.message).toContain('已静音开始播放')
  })

  it('rotates the full-screen video in fitted quarter turns and resets after closing', async () => {
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
    const library = useLibraryStore()
    const ui = useUiStore()
    mountPlayer()
    library.items = [makeVideo()]
    ui.openPlayer('video-1')
    await settle(12)

    const stage = dialogContent()!.querySelector<HTMLElement>('[data-vv-player-stage]')!
    Object.defineProperty(stage, 'clientWidth', { configurable: true, value: 800 })
    Object.defineProperty(stage, 'clientHeight', { configurable: true, value: 450 })
    const rotate = dialogContent()!.querySelector<HTMLButtonElement>('[data-vv-player-rotate]')!
    rotate.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    await settle()

    const sideways = dialogContent()!.querySelector<HTMLVideoElement>('video')!
    expect(sideways.style.transform).toContain('rotate(90deg)')
    expect(sideways.style.width).toBe('450px')
    expect(sideways.style.height).toBe('800px')
    expect(rotate.textContent).toContain('90°')
    expect(sideways.hasAttribute('controls')).toBe(false)
    const rotatedControls = dialogContent()!.querySelector<HTMLElement>('[data-vv-video-controls]')!
    expect(rotatedControls.parentElement).toBe(stage)
    expect(rotatedControls.style.transform).toBe('')
    expect(rotatedControls.querySelector('[data-vv-video-progress]')).not.toBeNull()
    expect(rotatedControls.closest('video')).toBeNull()

    rotate.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    await settle()
    const upright = dialogContent()!.querySelector<HTMLVideoElement>('video')!
    expect(upright.style.transform).toContain('rotate(180deg)')
    expect(upright.style.width).toBe('100%')
    expect(upright.style.height).toBe('100%')
    expect(upright.hasAttribute('controls')).toBe(false)
    expect(dialogContent()!.querySelector<HTMLElement>('[data-vv-video-controls]')?.style.transform).toBe('')

    ui.closePlayer()
    await settle()
    ui.openPlayer('video-1')
    await settle(12)
    expect(dialogContent()!.querySelector('[data-vv-player-rotate]')?.textContent).not.toContain('90°')
    expect(dialogContent()!.querySelector<HTMLVideoElement>('video')?.style.transform).toBe('rotate(0deg)')
    expect(dialogContent()!.querySelector('[data-vv-video-controls]')).toBeNull()
    expect(dialogContent()!.querySelector<HTMLVideoElement>('video')?.hasAttribute('controls')).toBe(true)
  })

  it('offers a download in the player and shows the failure reason when it cannot start', async () => {
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
    backend.startDownload.mockRejectedValueOnce(new Error('磁盘已满'))
    const library = useLibraryStore()
    const ui = useUiStore()
    mountPlayer()
    library.items = [
      makeVideo({
        source: 'web',
        sourceUrl: 'https://cdn.example/direct.mp4',
        playbackUrl: 'https://cdn.example/direct.mp4',
      }),
    ]
    ui.openPlayer('video-1')
    await settle(12)

    const download = dialogContent()!.querySelector<HTMLButtonElement>('[data-vv-player-download]')
    expect(download).not.toBeNull()
    download!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    await settle(10)

    expect(dialogContent()?.querySelector('[data-vv-player-download-error]')?.textContent).toContain('下载失败：磁盘已满')
    expect(useToastStore().messages.at(-1)).toMatchObject({ message: '磁盘已满', tone: 'error' })
  })
})

describe('PlayerDialog address switching', () => {
  it('switches between the parsed media URL and the original source URL', async () => {
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
    const library = useLibraryStore()
    const ui = useUiStore()
    mountPlayer()
    library.items = [
      makeVideo({
        sourceUrl: 'https://x.com/artist/status/12345',
        playbackUrl: 'https://cdn.example/video.mp4',
      }),
    ]
    ui.openPlayer('video-1')
    await settle(12)

    const media = dialogContent()!.querySelector<HTMLButtonElement>('[data-vv-player-address-media]')!
    const source = dialogContent()!.querySelector<HTMLButtonElement>('[data-vv-player-address-source]')!
    expect(media).not.toBeNull()
    expect(source).not.toBeNull()
    expect(media.getAttribute('aria-pressed')).toBe('true')
    expect(source.getAttribute('aria-pressed')).toBe('false')
    expect(dialogContent()!.querySelector('video')?.getAttribute('src')).toBe(
      'https://cdn.example/video.mp4',
    )

    const stage = dialogContent()!.querySelector<HTMLElement>('[data-vv-player-stage]')!
    Object.defineProperty(stage, 'clientWidth', { configurable: true, value: 800 })
    Object.defineProperty(stage, 'clientHeight', { configurable: true, value: 450 })
    const rotate = dialogContent()!.querySelector<HTMLButtonElement>('[data-vv-player-rotate]')!
    rotate.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    await settle()
    expect(dialogContent()!.querySelector('video')?.style.transform).toContain('rotate(90deg)')

    source.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    await settle(12)
    expect(source.getAttribute('aria-pressed')).toBe('true')
    expect(media.getAttribute('aria-pressed')).toBe('false')
    expect(dialogContent()!.querySelector('video')?.getAttribute('src')).toBe(
      'https://x.com/artist/status/12345',
    )
    expect(dialogContent()!.querySelector('video')?.style.transform).toBe('rotate(0deg)')

    media.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    await settle(12)
    expect(media.getAttribute('aria-pressed')).toBe('true')
    expect(dialogContent()!.querySelector('video')?.getAttribute('src')).toBe(
      'https://cdn.example/video.mp4',
    )
  })

  it('explains when the source URL cannot be played directly as a video', async () => {
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
    const library = useLibraryStore()
    const ui = useUiStore()
    mountPlayer()
    library.items = [
      makeVideo({
        sourceUrl: 'ftp://example.com/source',
        playbackUrl: 'https://cdn.example/video.mp4',
      }),
    ]
    ui.openPlayer('video-1')
    await settle(12)

    const source = dialogContent()!.querySelector<HTMLButtonElement>('[data-vv-player-address-source]')!
    source.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    await settle(8)

    expect(dialogContent()!.querySelector('video')).toBeNull()
    expect(dialogContent()!.textContent).toContain('暂无可播放的视频')
    expect(dialogContent()!.textContent).toContain('来源地址不是可直接播放的视频地址。')

    const media = dialogContent()!.querySelector<HTMLButtonElement>('[data-vv-player-address-media]')!
    media.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    await settle(12)
    expect(dialogContent()!.querySelector('video')?.getAttribute('src')).toBe(
      'https://cdn.example/video.mp4',
    )
  })
})
