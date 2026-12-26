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
  listDownloads: vi.fn(),
  subscribeDownloads: vi.fn(),
  cancelDownload: vi.fn(),
  deleteLocalFile: vi.fn(),
}))

vi.mock('@/lib/backend', () => ({ getBackend: () => backend }))

import MediaEditorDialog from './MediaEditorDialog.vue'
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

function makeItem(id: string, title: string, tags: string[]): MediaItem {
  return createMediaItem({
    id,
    title,
    source: 'web',
    sourceUrl: `https://example.com/${id}`,
    tags,
    addedAt: '2026-12-24T00:00:00.000Z',
    updatedAt: '2026-12-24T00:00:00.000Z',
  })
}

const initialItems = () => [
  makeItem('a', 'Alpha Clip', ['ins']),
  makeItem('b', 'Beta Clip', ['ins']),
  makeItem('c', 'Gamma Clip', ['daily']),
]

function input(selector: string): HTMLInputElement {
  const element = document.querySelector<HTMLInputElement>(selector)
  if (!element) throw new Error(`missing input ${selector}`)
  return element
}

function setInput(selector: string, value: string): void {
  const element = input(selector)
  element.value = value
  element.dispatchEvent(new Event('input', { bubbles: true }))
}

function click(selector: string): void {
  const element = document.querySelector<HTMLButtonElement>(selector)
  if (!element) throw new Error(`missing button ${selector}`)
  element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
}

function position(): string {
  return document.querySelector('[data-vv-editor-position]')?.textContent?.trim() || ''
}

async function mountEditor(startId?: string): Promise<void> {
  const ui = useUiStore()
  ui.toggleFacet('tags', 'ins')
  await nextTick()
  ui.openResourceEditor(startId)
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(MediaEditorDialog)
  app.use(pinia!)
  app.mount(host)
  await settle()
}

beforeEach(async () => {
  vi.clearAllMocks()
  pinia = createPinia()
  setActivePinia(pinia)
  backend.loadLibrary.mockResolvedValue(initialItems())
  backend.saveLibrary.mockResolvedValue(undefined)
  backend.loadSettings.mockResolvedValue(null)
  backend.listDownloads.mockResolvedValue([])
  backend.subscribeDownloads.mockResolvedValue(() => undefined)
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

describe('MediaEditorDialog resource carousel', () => {
  it('opens over the filtered results and moves with buttons and arrow keys', async () => {
    await mountEditor()
    expect(position()).toBe('资源 1 / 2')
    expect(input('#vv-edit-title').value).toBe('Alpha Clip')
    expect(document.querySelector('[data-vv-editor-prev]')?.hasAttribute('disabled')).toBe(true)

    click('[data-vv-editor-next]')
    await settle()
    expect(position()).toBe('资源 2 / 2')
    expect(input('#vv-edit-title').value).toBe('Beta Clip')
    expect(document.querySelector('[data-vv-editor-next]')?.hasAttribute('disabled')).toBe(true)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
    await settle()
    expect(position()).toBe('资源 1 / 2')
    expect(input('#vv-edit-title').value).toBe('Alpha Clip')
    expect(backend.saveLibrary).not.toHaveBeenCalled()
  })

  it('supports horizontal swipe navigation outside text inputs', async () => {
    await mountEditor()
    const form = document.querySelector('#vv-editor-form')!
    form.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 320, clientY: 20 }))
    form.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 140, clientY: 24 }))
    await settle()
    expect(position()).toBe('资源 2 / 2')
    expect(input('#vv-edit-title').value).toBe('Beta Clip')
  })

  it('validates and saves pending edits before moving to the next resource', async () => {
    await mountEditor()
    setInput('#vv-edit-title', 'Alpha Edited')
    await nextTick()
    expect(document.querySelector('[data-vv-editor-dirty]')).not.toBeNull()

    click('[data-vv-editor-next]')
    await settle(12)
    expect(position()).toBe('资源 2 / 2')
    expect(input('#vv-edit-title').value).toBe('Beta Clip')
    expect(useLibraryStore().getItem('a')?.title).toBe('Alpha Edited')
    expect(useUiStore().editorId).toBe('b')
    expect(useToastStore().messages.some((entry) => entry.message === '项目信息已更新')).toBe(true)
  })

  it('blocks navigation while pending edits are invalid', async () => {
    await mountEditor()
    setInput('#vv-edit-title', '')
    click('[data-vv-editor-next]')
    await settle(10)
    expect(position()).toBe('资源 1 / 2')
    expect(useUiStore().editorId).toBe('a')
    expect(useLibraryStore().getItem('a')?.title).toBe('Alpha Clip')
    expect(document.body.textContent).toContain('请填写项目标题')
  })

  it('keeps the dialog open on the same resource after saving', async () => {
    await mountEditor()
    setInput('#vv-edit-title', 'Alpha Saved')
    const form = document.querySelector<HTMLFormElement>('#vv-editor-form')!
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await settle(12)
    expect(useUiStore().editorOpen).toBe(true)
    expect(useUiStore().editorId).toBe('a')
    expect(position()).toBe('资源 1 / 2')
    expect(input('#vv-edit-title').value).toBe('Alpha Saved')
    expect(useLibraryStore().getItem('a')?.title).toBe('Alpha Saved')
  })
})