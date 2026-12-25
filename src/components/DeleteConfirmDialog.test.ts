import { createApp, nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HiddenVaultView, MediaItem } from '@/lib/types'
import { createMediaItem } from '@/lib/sources'

const backend = vi.hoisted(() => ({
  kind: 'tauri' as const,
  loadLibrary: vi.fn(),
  saveLibrary: vi.fn(),
  loadSettings: vi.fn(),
  saveSettings: vi.fn(),
  hiddenVaultRemove: vi.fn(),
  listDownloads: vi.fn(),
  subscribeDownloads: vi.fn(),
  deleteLocalFile: vi.fn(),
}))

vi.mock('@/lib/backend', () => ({ getBackend: () => backend }))

import DeleteConfirmDialog from './DeleteConfirmDialog.vue'
import { useHiddenStore } from '@/stores/hidden'
import { useLibraryStore } from '@/stores/library'
import { useSettingsStore } from '@/stores/settings'
import { useToastStore } from '@/stores/toast'
import { useUiStore } from '@/stores/ui'

let app: ReturnType<typeof createApp> | null = null
let host: HTMLElement | null = null
let pinia: ReturnType<typeof createPinia> | null = null

function makeItem(id: string, patch: Partial<MediaItem> = {}): MediaItem {
  return createMediaItem({
    id,
    title: `项目 ${id}`,
    source: 'web',
    sourceUrl: `https://example.com/${id}`,
    addedAt: '2026-12-25T00:00:00.000Z',
    updatedAt: '2026-12-25T00:00:00.000Z',
    ...patch,
  })
}

function hiddenView(items: MediaItem[]): HiddenVaultView {
  return { items, status: { configured: true, unlocked: true } }
}

async function settle(rounds = 6): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve()
    await nextTick()
  }
}

async function mountDialog(): Promise<void> {
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(DeleteConfirmDialog)
  app.use(pinia!)
  app.mount(host)
  await settle()
}

function clickButton(text: string): void {
  const button = Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find((entry) =>
    entry.textContent?.includes(text),
  )
  expect(button, `button ${text}`).toBeDefined()
  button!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
}

beforeEach(async () => {
  vi.clearAllMocks()
  pinia = createPinia()
  setActivePinia(pinia)
  backend.loadLibrary.mockResolvedValue([])
  backend.saveLibrary.mockResolvedValue(undefined)
  backend.loadSettings.mockResolvedValue(null)
  backend.saveSettings.mockResolvedValue(undefined)
  backend.listDownloads.mockResolvedValue([])
  backend.subscribeDownloads.mockResolvedValue(() => {})
  backend.deleteLocalFile.mockResolvedValue(undefined)
  backend.hiddenVaultRemove.mockResolvedValue(hiddenView([]))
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

describe('DeleteConfirmDialog hidden project copy', () => {
  it('shows regular removal copy for a library item', async () => {
    const item = makeItem('a', { localPath: '/tmp/a.mp4' })
    useLibraryStore().items = [item]
    const ui = useUiStore()
    ui.requestDelete(item)
    await nextTick()
    await mountDialog()

    expect(document.body.textContent).toContain('从资料库移除？')
    expect(document.body.textContent).toContain('确定移除「项目 a」吗？')
    expect(document.body.textContent).toContain('同时删除已下载的本地文件')
    expect(document.body.textContent).not.toContain('永久删除隐藏项目')
    expect(document.querySelector('[data-vv-confirm-delete]')?.textContent).toContain('移除项目')
  })

  it('uses permanent-deletion copy and removes an unlocked hidden item', async () => {
    const item = makeItem('h', { title: '隐藏片段' })
    const hidden = useHiddenStore()
    hidden.$patch({ configured: true, unlocked: true, items: [item] })
    await nextTick()
    const ui = useUiStore()
    ui.requestDelete(item)
    await nextTick()
    await mountDialog()

    expect(document.body.textContent).toContain('永久删除隐藏项目？')
    expect(document.body.textContent).toContain('确定永久删除已隐藏项目「隐藏片段」吗？')
    expect(document.querySelector('[data-vv-confirm-delete]')?.textContent).toContain('永久删除')
    expect(document.querySelector('[data-vv-confirm-delete]')?.textContent).not.toContain('移除项目')

    clickButton('永久删除')
    await settle(8)

    expect(backend.hiddenVaultRemove).toHaveBeenCalledWith('h')
    expect(hidden.items).toHaveLength(0)
    expect(ui.deleteTarget).toBeUndefined()
    expect(useToastStore().messages.at(-1)?.message).toBe('已从隐藏项目永久删除「隐藏片段」')
  })

  it('keeps the dialog open and reports the vault error when hidden deletion fails', async () => {
    const item = makeItem('h', { title: '隐藏片段' })
    const hidden = useHiddenStore()
    hidden.$patch({ configured: true, unlocked: true, items: [item] })
    await nextTick()
    const ui = useUiStore()
    ui.requestDelete(item)
    await nextTick()
    backend.hiddenVaultRemove.mockRejectedValueOnce(new Error('保险库写入失败'))
    await mountDialog()

    clickButton('永久删除')
    await settle(8)

    expect(document.querySelector('[data-vv-delete-error]')?.textContent).toContain('保险库写入失败')
    expect(ui.deleteTarget?.id).toBe('h')
    expect(hidden.items).toHaveLength(1)
  })
})
