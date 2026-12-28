import { createApp, nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MediaItem } from '@/lib/types'
import { createMediaItem } from '@/lib/sources'

const backend = vi.hoisted(() => ({
  kind: 'tauri' as 'tauri' | 'remote',
  loadLibrary: vi.fn(),
  saveLibrary: vi.fn(),
  loadSettings: vi.fn(),
  saveSettings: vi.fn(),
  resolveUrl: vi.fn(),
  listDownloads: vi.fn(),
  startDownload: vi.fn(),
  cancelDownload: vi.fn(),
  removeDownload: vi.fn(),
  subscribeDownloads: vi.fn(),
  deleteLocalFile: vi.fn(),
  hiddenVaultStatus: vi.fn(),
}))

vi.mock('@/lib/backend', () => ({ getBackend: () => backend }))

import SidebarContent from './SidebarContent.vue'
import { useLibraryStore } from '@/stores/library'
import { useSettingsStore } from '@/stores/settings'
import { useToastStore } from '@/stores/toast'
import { useUiStore } from '@/stores/ui'
import { useHiddenStore } from '@/stores/hidden'

function makeItem(id: string, tags: string[]): MediaItem {
  return createMediaItem({
    id,
    title: `项目 ${id}`,
    source: 'web',
    sourceUrl: `https://example.com/${id}`,
    tags,
    addedAt: '2026-12-24T00:00:00.000Z',
    updatedAt: '2026-12-24T00:00:00.000Z',
  })
}

let app: ReturnType<typeof createApp> | null = null
let host: HTMLElement | null = null
let pinia: ReturnType<typeof createPinia> | null = null

async function settle(rounds = 6): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve()
    await nextTick()
  }
}

async function mountSidebar(): Promise<void> {
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(SidebarContent)
  app.use(pinia!)
  app.mount(host)
  await settle()
}

function click(target: Element | null): void {
  if (!target) throw new Error('expected clickable element')
  target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
}

beforeEach(async () => {
  vi.resetAllMocks()
  backend.kind = 'tauri'
  pinia = createPinia()
  setActivePinia(pinia)
  backend.loadLibrary.mockResolvedValue([
    makeItem('a', ['ins', '日常']),
    makeItem('b', ['ins']),
    makeItem('c', ['日常']),
  ])
  backend.saveLibrary.mockResolvedValue(undefined)
  backend.loadSettings.mockResolvedValue(null)
  backend.hiddenVaultStatus.mockResolvedValue({ configured: true, unlocked: false })
  await useLibraryStore().init()
  await useSettingsStore().init()
  useToastStore()
})

afterEach(() => {
  backend.kind = 'tauri'
  app?.unmount()
  app = null
  host?.remove()
  host = null
  document.body.innerHTML = ''
})

describe('sidebar tag management entry points', () => {
  it('opens a tag editor for an existing tag from its pencil button without toggling the filter', async () => {
    await mountSidebar()
    const ui = useUiStore()

    expect(document.querySelector('[data-vv-add-tag]')).not.toBeNull()
    expect(document.querySelector('[data-vv-edit-tag="ins"]')).not.toBeNull()
    expect(document.querySelector('[data-vv-edit-tag="日常"]')).not.toBeNull()

    click(document.querySelector('[data-vv-edit-tag="ins"]'))
    await settle()
    expect(ui.tagEditorOpen).toBe(true)
    expect(ui.tagEditorTag).toBe('ins')
    expect(ui.filters.tags).toEqual([])
  })

  it('opens the create-tag editor from the plus button next to the tag section', async () => {
    await mountSidebar()
    const ui = useUiStore()
    ui.sidebarOpen = true
    await settle()

    click(document.querySelector('[data-vv-add-tag]'))
    await settle()
    expect(ui.tagEditorOpen).toBe(true)
    expect(ui.tagEditorTag).toBeNull()
    expect(ui.sidebarOpen).toBe(false)
  })

  it('hides add and edit tag controls for a read-only remote library', async () => {
    backend.kind = 'remote'
    pinia = createPinia()
    setActivePinia(pinia)
    await useLibraryStore().init()
    await useSettingsStore().init()
    useToastStore()
    await mountSidebar()

    expect(document.querySelector('[data-vv-add-tag]')).toBeNull()
    expect(document.querySelectorAll('[data-vv-edit-tag]')).toHaveLength(0)
    expect(document.querySelector('[data-vv-quick="hidden"]')).toBeNull()
    expect(document.body.textContent).toContain('ins')
    expect(document.body.textContent).toContain('日常')
  })

  it('selects the hidden quick filter and asks for the hidden password while it is locked', async () => {
    await mountSidebar()
    const ui = useUiStore()
    const hidden = useHiddenStore()
    const filterButton = document.querySelector<HTMLButtonElement>('[data-vv-quick="hidden"]')
    expect(filterButton).not.toBeNull()
    expect(filterButton?.textContent).toContain('已隐藏')

    click(filterButton)
    await settle()
    expect(ui.filters.quick).toBe('hidden')
    expect(hidden.dialog).toBe('unlock')
    expect(backend.hiddenVaultStatus).toHaveBeenCalledTimes(1)
  })
})
