import { mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MediaItem } from '@/lib/types'
import { createMediaItem } from '@/lib/sources'

const backend = vi.hoisted(() => ({
  kind: 'browser',
  getHlsProxyUrl: vi.fn(async (url: string) => url),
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
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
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
})
