import { createApp, nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MediaItem } from '@/lib/types'
import { createMediaItem } from '@/lib/sources'

const backend = vi.hoisted(() => ({
  kind: 'tauri' as const,
  loadLibrary: vi.fn(),
  saveLibrary: vi.fn(),
  loadSettings: vi.fn(),
  saveSettings: vi.fn(),
  hiddenVaultStatus: vi.fn(),
  hiddenVaultList: vi.fn(),
  hiddenVaultAdd: vi.fn(),
  hiddenVaultRemove: vi.fn(),
  hiddenVaultUnlock: vi.fn(),
  listDownloads: vi.fn(),
  subscribeDownloads: vi.fn(),
  cancelDownload: vi.fn(),
  removeDownload: vi.fn(),
  deleteLocalFile: vi.fn(),
}))

vi.mock('@/lib/backend', () => ({ getBackend: () => backend }))

import DuplicateDialog from './DuplicateDialog.vue'
import { useLibraryStore } from '@/stores/library'
import { useSettingsStore } from '@/stores/settings'
import { useToastStore } from '@/stores/toast'
import { useUiStore } from '@/stores/ui'

let app: ReturnType<typeof createApp> | null = null
let host: HTMLElement | null = null
let pinia: ReturnType<typeof createPinia> | null = null

async function settle(rounds = 8): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve()
    await nextTick()
  }
}

function makeDup(id: string, sourceUrl: string, patch: Partial<MediaItem> = {}): MediaItem {
  return createMediaItem({
    id,
    title: `项目 ${id}`,
    source: 'web',
    sourceUrl,
    updatedAt: '2026-12-20T00:00:00.000Z',
    ...patch,
  })
}

function richDup(): MediaItem {
  return makeDup('dup-rich', 'https://www.example.com/watch?v=9&utm_source=feed#comments', {
    title: '完整重复项',
    author: '资料作者',
    performers: ['出演者一', '出演者二'],
    durationSec: 125,
    year: 2025,
    coverUrl: 'https://img.example/dup-rich.jpg',
    images: ['https://img.example/one.jpg', 'https://img.example/two.jpg'],
    playbackUrl: 'https://cdn.example/dup.mp4',
    downloadUrl: 'https://cdn.example/dup-download.mp4',
    localPath: '/Users/demo/Downloads/dup.mp4',
    description: '丰富简介',
    tags: ['筛选一', '筛选二'],
    favorite: true,
  })
}

function thinDup(): MediaItem {
  return makeDup('dup-thin', 'https://example.com/watch?v=9', {
    title: '简略重复项',
    updatedAt: '2026-12-25T00:00:00.000Z',
  })
}

async function mountDialog(items: MediaItem[]): Promise<void> {
  backend.loadLibrary.mockResolvedValue(items)
  await useLibraryStore().init()
  await useSettingsStore().init()
  useUiStore().openDuplicates()
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(DuplicateDialog)
  app.use(pinia!)
  app.mount(host)
  await settle(10)
}

beforeEach(() => {
  vi.resetAllMocks()
  pinia = createPinia()
  setActivePinia(pinia)
  backend.saveLibrary.mockResolvedValue(undefined)
  backend.loadSettings.mockResolvedValue(null)
  backend.listDownloads.mockResolvedValue([])
  backend.subscribeDownloads.mockResolvedValue(() => undefined)
  useToastStore()
})

afterEach(() => {
  app?.unmount()
  app = null
  host?.remove()
  host = null
  document.body.innerHTML = ''
})

describe('DuplicateDialog', () => {
  it('shows full details for duplicates and defaults to keeping the most complete project', async () => {
    await mountDialog([richDup(), thinDup(), makeDup('unique', 'https://example.com/watch?v=10')])

    const section = document.querySelector<HTMLElement>('[data-vv-duplicate-group="https://example.com/watch?v=9"]')
    expect(section).not.toBeNull()
    expect(section!.textContent).toContain('重复 2 项')
    expect(section!.textContent).toContain('完整重复项')
    expect(section!.textContent).toContain('简略重复项')
    expect(section!.textContent).toContain('作者：资料作者')
    expect(section!.textContent).toContain('出演：出演者一、出演者二')
    expect(section!.textContent).toContain('时长：')
    expect(section!.textContent).toContain('年份：2025')
    expect(section!.textContent).toContain('图集：2 张图片')
    expect(section!.textContent).toContain('播放地址：https://cdn.example/dup.mp4')
    expect(section!.textContent).toContain('下载地址：https://cdn.example/dup-download.mp4')
    expect(section!.textContent).toContain('本地文件：/Users/demo/Downloads/dup.mp4')
    expect(section!.textContent).toContain('https://www.example.com/watch?v=9&utm_source=feed#comments')

    const keepRich = document.querySelector<HTMLInputElement>('[data-vv-duplicate-keep="dup-rich"]')!
    const keepThin = document.querySelector<HTMLInputElement>('[data-vv-duplicate-keep="dup-thin"]')!
    expect(keepRich.checked).toBe(true)
    expect(keepThin.checked).toBe(false)
    expect(document.querySelector('[data-vv-duplicate-item="dup-rich"]')?.textContent).toContain('保留此项目')
    expect(document.querySelector('[data-vv-duplicate-item="dup-thin"]')?.textContent).toContain('将删除此项目')
    expect(document.querySelector('[data-vv-duplicate-summary]')?.textContent).toContain(
      '已勾选 1 / 1 组 · 将删除 1 个项目，保留 1 个',
    )
  })

  it('lets the user change which project to keep and skip a duplicate group', async () => {
    await mountDialog([
      richDup(),
      thinDup(),
      makeDup('g2-rich', 'https://example.com/b?utm_source=x', { favorite: true, playbackUrl: 'https://cdn.example/b.mp4' }),
      makeDup('g2-thin', 'https://example.com/b'),
    ])

    const keepThin = document.querySelector<HTMLInputElement>('[data-vv-duplicate-keep="dup-thin"]')!
    keepThin.checked = true
    keepThin.dispatchEvent(new Event('change', { bubbles: true }))
    await settle(2)
    expect(keepThin.checked).toBe(true)
    expect(document.querySelector<HTMLInputElement>('[data-vv-duplicate-keep="dup-rich"]')?.checked).toBe(false)
    expect(document.querySelector('[data-vv-duplicate-item="dup-thin"]')?.textContent).toContain('保留此项目')
    expect(document.querySelector('[data-vv-duplicate-item="dup-rich"]')?.textContent).toContain('将删除此项目')

    const enableB = document.querySelector<HTMLInputElement>('[data-vv-duplicate-enable="https://example.com/b"]')!
    enableB.checked = false
    enableB.dispatchEvent(new Event('change', { bubbles: true }))
    await settle(2)
    expect(document.querySelector('[data-vv-duplicate-group="https://example.com/b"]')?.textContent).toContain('保留全部（不去重）')
    expect(document.querySelector('[data-vv-duplicate-item="g2-thin"]')?.textContent).not.toContain('将删除此项目')
    expect(document.querySelector('[data-vv-duplicate-summary]')?.textContent).toContain(
      '已勾选 1 / 2 组 · 将删除 1 个项目，保留 3 个',
    )
    expect(document.querySelector('[data-vv-duplicate-confirm]')?.textContent).toContain('去重并删除 1 个项目')

    const enableA = document.querySelector<HTMLInputElement>('[data-vv-duplicate-enable="https://example.com/watch?v=9"]')!
    enableA.checked = false
    enableA.dispatchEvent(new Event('change', { bubbles: true }))
    await settle(2)
    expect(document.querySelector('[data-vv-duplicate-summary]')?.textContent).toContain('已勾选 0 / 2 组')
    expect(document.querySelector<HTMLButtonElement>('[data-vv-duplicate-confirm]')?.disabled).toBe(true)
  })

  it('removes only the non-kept duplicates and closes after success', async () => {
    await mountDialog([richDup(), thinDup()])
    const ui = useUiStore()
    const library = useLibraryStore()
    const toast = useToastStore()

    document.querySelector<HTMLButtonElement>('[data-vv-duplicate-confirm]')!.click()
    await settle(12)

    expect(library.getItem('dup-rich')?.title).toBe('完整重复项')
    expect(library.getItem('dup-thin')).toBeUndefined()
    expect(backend.deleteLocalFile).not.toHaveBeenCalled()
    expect(toast.messages.at(-1)).toMatchObject({ tone: 'success', message: '已去除 1 个重复项目，保留 1 个' })
    expect(ui.duplicateOpen).toBe(false)
  })

  it('shows an empty state when there are no duplicates', async () => {
    await mountDialog([makeDup('one', 'https://example.com/one'), makeDup('two', 'https://example.com/two')])

    expect(document.querySelector('[data-vv-duplicates-empty]')?.textContent).toContain('没有发现重复项目')
    expect(document.querySelector('[data-vv-duplicates-list]')).toBeNull()
    expect(document.querySelector('[data-vv-duplicate-confirm]')).toBeNull()
    expect(document.body.textContent).toContain('关闭')
  })
})
