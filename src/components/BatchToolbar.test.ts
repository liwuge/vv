import { createApp, nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MediaItem } from '@/lib/types'
import { createMediaItem } from '@/lib/sources'

const backend = vi.hoisted(() => {
  const mediaCache = {
    fetch: vi.fn(),
    lookup: vi.fn(),
    stats: vi.fn(),
    clear: vi.fn(),
    fileUrl: vi.fn(),
  }
  return {
    kind: 'tauri' as const,
    mediaCache,
    loadLibrary: vi.fn(),
    saveLibrary: vi.fn(),
    loadSettings: vi.fn(),
    saveSettings: vi.fn(),
    hiddenVaultAdd: vi.fn(),
    hiddenVaultStatus: vi.fn(),
    hiddenVaultList: vi.fn(),
    hiddenVaultRemove: vi.fn(),
    hiddenVaultUnlock: vi.fn(),
    listDownloads: vi.fn(),
    subscribeDownloads: vi.fn(),
    cancelDownload: vi.fn(),
    removeDownload: vi.fn(),
    deleteLocalFile: vi.fn(),
  }
})

vi.mock('@/lib/backend', () => ({ getBackend: () => backend }))

import BatchToolbar from './BatchToolbar.vue'
import { useHiddenStore } from '@/stores/hidden'
import { useLibraryStore } from '@/stores/library'
import { useMediaCacheStore } from '@/stores/mediaCache'
import { useSettingsStore } from '@/stores/settings'
import { useToastStore } from '@/stores/toast'
import { useUiStore } from '@/stores/ui'

function makeItem(id: string, tags: string[], patch: Partial<MediaItem> = {}): MediaItem {
  return createMediaItem({
    id,
    title: `项目 ${id}`,
    source: 'web',
    sourceUrl: `https://example.com/${id}`,
    coverUrl: `https://img.example/${id}.jpg`,
    tags,
    addedAt: '2026-12-24T00:00:00.000Z',
    updatedAt: '2026-12-24T00:00:00.000Z',
    ...patch,
  })
}

const initialItems = () => [
  makeItem('a', ['ins'], { localPath: '/tmp/a.mp4', fileName: 'a.mp4' }),
  makeItem('b', []),
  makeItem('c', ['生活']),
  makeItem('d', []),
]

let app: ReturnType<typeof createApp> | null = null
let host: HTMLElement | null = null
let pinia: ReturnType<typeof createPinia> | null = null

async function settle(rounds = 6): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve()
    await nextTick()
  }
}

async function mountToolbar(): Promise<void> {
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(BatchToolbar)
  app.use(pinia!)
  app.mount(host)
  await settle()
}

function clicks(target: Element | null): void {
  if (!target) throw new Error('expected clickable element')
  target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
}

function button(selector: string): HTMLButtonElement {
  const el = document.querySelector<HTMLButtonElement>(selector)
  if (!el) throw new Error(`missing button ${selector}`)
  return el
}

beforeEach(async () => {
  vi.resetAllMocks()
  pinia = createPinia()
  setActivePinia(pinia)
  backend.loadLibrary.mockResolvedValue(initialItems())
  backend.saveLibrary.mockResolvedValue(undefined)
  backend.loadSettings.mockResolvedValue(null)
  backend.listDownloads.mockResolvedValue([])
  backend.subscribeDownloads.mockResolvedValue(() => undefined)
  backend.deleteLocalFile.mockResolvedValue(undefined)
  backend.mediaCache.lookup.mockResolvedValue(null)
  backend.mediaCache.stats.mockResolvedValue({ count: 0, bytes: 0, dir: '/tmp/cache' })
  backend.mediaCache.fetch.mockImplementation(async (url: string) => ({
    url,
    path: `/tmp/cache/${url.split('/').pop()}`,
    bytes: 128,
    contentType: 'image/jpeg',
  }))
  backend.mediaCache.fileUrl.mockImplementation(async (path: string) => `asset://localhost/${encodeURIComponent(path)}`)
  await useLibraryStore().init()
  await useSettingsStore().init()
  useToastStore()
})

afterEach(() => {
  app?.unmount()
  app = null
  host?.remove()
  host = null
  document.body.innerHTML = ''
})

describe('BatchToolbar', () => {
  it('selects all current results and favorites them from the toolbar', async () => {
    await mountToolbar()
    const ui = useUiStore()
    const library = useLibraryStore()
    const toast = useToastStore()
    ui.toggleBatchMode()
    await settle()

    expect(button('[data-vv-batch-favorite]').disabled).toBe(true)
    expect(document.body.textContent).toContain('已选 0')

    clicks(document.querySelector('[data-vv-batch-select-all]'))
    await settle()
    expect(ui.batchSelectedCount).toBe(4)
    expect(document.body.textContent).toContain('已选 4')
    expect(document.body.textContent).toContain('当前结果已全选')

    clicks(button('[data-vv-batch-favorite]'))
    await settle(12)

    expect(library.items.every((item) => item.favorite === true)).toBe(true)
    expect(toast.messages.at(-1)?.message).toBe('已收藏 4 个项目')
    await library.flush()
  })

  it('adds a tag to the selected projects from the batch tag dialog', async () => {
    await mountToolbar()
    const ui = useUiStore()
    const library = useLibraryStore()
    const toast = useToastStore()
    ui.toggleBatchMode()
    ui.toggleBatchSelection('a')
    ui.toggleBatchSelection('b')
    await settle()

    clicks(button('[data-vv-batch-add-tag]'))
    await settle()
    expect(document.body.textContent).toContain('批量添加标签')

    const input = document.querySelector<HTMLInputElement>('[data-vv-batch-tag-input]')
    if (!input) throw new Error('missing batch tag input')
    input.value = '  #新标签  '
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await settle()
    const form = document.querySelector<HTMLFormElement>('#vv-batch-tag-form')
    if (!form) throw new Error('missing batch tag form')
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await settle(12)

    expect(library.getItem('a')?.tags).toContain('新标签')
    expect(library.getItem('b')?.tags).toContain('新标签')
    expect(library.getItem('c')?.tags).toContain('生活')
    expect(library.getItem('c')?.tags).not.toContain('新标签')
    expect(library.getItem('d')?.tags).not.toContain('新标签')
    expect(document.querySelector('#vv-batch-tag-form')).toBeNull()
    expect(toast.messages.at(-1)?.message).toBe('已为 2 个项目添加标签 #新标签')
    await library.flush()
  })

  it('caches the covers of the selected projects and reports completion', async () => {
    await mountToolbar()
    const ui = useUiStore()
    const toast = useToastStore()
    ui.toggleBatchMode()
    ui.toggleBatchSelection('a')
    ui.toggleBatchSelection('b')
    await settle()

    expect(button('[data-vv-batch-cache]').disabled).toBe(false)
    clicks(button('[data-vv-batch-cache]'))
    await settle(20)

    expect(backend.mediaCache.fetch).toHaveBeenCalledTimes(2)
    expect(backend.mediaCache.fetch.mock.calls.map((call) => call[0])).toEqual([
      'https://img.example/a.jpg',
      'https://img.example/b.jpg',
    ])
    expect(useMediaCacheStore().srcFor('https://img.example/a.jpg')).toBeTruthy()
    expect(toast.messages.at(-1)?.message).toBe('已缓存 2 张图片到本机')
  })

  it('deletes the selected projects after confirmation and can remove local files', async () => {
    await mountToolbar()
    const ui = useUiStore()
    const library = useLibraryStore()
    const toast = useToastStore()
    ui.toggleBatchMode()
    ui.toggleBatchSelection('a')
    ui.toggleBatchSelection('b')
    await settle()

    clicks(button('[data-vv-batch-delete]'))
    await settle()
    expect(document.body.textContent).toContain('批量删除项目？')
    const checkbox = document.querySelector<HTMLInputElement>('[data-vv-batch-delete-local-file]')
    if (!checkbox) throw new Error('missing delete local file checkbox')
    checkbox.checked = true
    checkbox.dispatchEvent(new Event('change', { bubbles: true }))
    await settle()

    clicks(button('[data-vv-batch-confirm-delete]'))
    await settle(20)

    expect(backend.deleteLocalFile).toHaveBeenCalledWith('/tmp/a.mp4')
    expect(library.items.map((item) => item.id)).toEqual(['c', 'd'])
    expect(ui.batchSelectedCount).toBe(0)
    expect(toast.messages.at(-1)?.message).toBe('已删除 2 个项目')
    await library.flush()
  })

  it('hides selected projects and can unhide them from the toolbar', async () => {
    await mountToolbar()
    const ui = useUiStore()
    const library = useLibraryStore()
    const hidden = useHiddenStore()
    const toast = useToastStore()
    hidden.$patch({ configured: true, unlocked: true, items: [] })
    let vault: MediaItem[] = []
    backend.hiddenVaultAdd.mockImplementation(async (item: MediaItem) => {
      vault = [item, ...vault]
      return { items: vault, status: { configured: true, unlocked: true } }
    })
    backend.hiddenVaultRemove.mockImplementation(async (id: string) => {
      vault = vault.filter((item) => item.id !== id)
      return { items: vault, status: { configured: true, unlocked: true } }
    })
    ui.toggleBatchMode()
    ui.toggleBatchSelection('a')
    ui.toggleBatchSelection('b')
    await settle()

    clicks(button('[data-vv-batch-hide]'))
    await settle(120)
    expect(library.items.map((item) => item.id)).toEqual(['c', 'd'])
    expect(hidden.items.map((item) => item.id).sort()).toEqual(['a', 'b'])
    expect(ui.batchSelectedCount).toBe(0)
    expect(toast.messages.at(-1)?.message).toBe('已隐藏 2 个项目')

    ui.toggleBatchSelection('a')
    ui.toggleBatchSelection('b')
    await settle()
    clicks(button('[data-vv-batch-unhide]'))
    await settle(120)
    expect(hidden.items).toEqual([])
    expect(library.items.map((item) => item.id).sort()).toEqual(['a', 'b', 'c', 'd'])
    expect(toast.messages.at(-1)?.message).toBe('已取消隐藏 2 个项目')
    await library.flush()
  })
})
