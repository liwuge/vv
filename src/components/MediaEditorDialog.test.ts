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
  resolveUrl: vi.fn(),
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

function makeItem(id: string, title: string, tags: string[], extra: Partial<MediaItem> = {}): MediaItem {
  return createMediaItem({
    id,
    title,
    source: 'web',
    sourceUrl: `https://example.com/${id}`,
    tags,
    addedAt: '2026-12-24T00:00:00.000Z',
    updatedAt: '2026-12-24T00:00:00.000Z',
    ...extra,
  })
}

const initialItems = () => [
  makeItem('a', 'Alpha Clip', ['ins'], { images: ['https://example.test/alpha-gallery-first.jpg'] }),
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

async function mountEditor(startId?: string, openQueue = true): Promise<void> {
  const ui = useUiStore()
  ui.toggleFacet('tags', 'ins')
  await nextTick()
  if (openQueue) ui.openResourceEditor(startId)
  else ui.openEditor(startId || 'a')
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

describe('MediaEditorDialog wide resource layout', () => {
  it('uses a 90vw split layout for the resource queue and keeps navigation beside save in the footer', async () => {
    await mountEditor()
    const dialog = document.querySelector<HTMLElement>('.vv-dialog-content')!
    expect(dialog.classList.contains('w-[90vw]')).toBe(true)
    expect(dialog.classList.contains('max-w-none')).toBe(true)
    expect(dialog.classList.contains('h-[min(88vh,900px)]')).toBe(true)

    const form = document.querySelector<HTMLFormElement>('#vv-editor-form')!
    const preview = document.querySelector<HTMLElement>('[data-vv-resource-preview]')!
    const fields = document.querySelector<HTMLElement>('[data-vv-editor-fields]')!
    expect(form.classList.contains('lg:grid')).toBe(true)
    expect(Array.from(form.children).indexOf(preview)).toBeLessThan(Array.from(form.children).indexOf(fields))
    expect(fields.contains(document.querySelector('#vv-edit-title'))).toBe(true)
    expect(preview.contains(document.querySelector('#vv-edit-title'))).toBe(false)

    const footer = dialog.querySelector('footer')!
    expect(footer.querySelector('[data-vv-editor-prev]')?.textContent).toContain('上一项')
    expect(footer.querySelector('[data-vv-editor-next]')?.textContent).toContain('下一项')
    expect(footer.textContent).toContain('保存修改')
    expect(preview.querySelector('[data-vv-editor-prev]')).toBeNull()
    expect(preview.querySelector('[data-vv-editor-position]')?.textContent?.trim()).toBe('资源 1 / 2')
  })

  it('previews the editable cover, falls back to the first gallery image, and resets a failed image', async () => {
    await mountEditor()
    const image = () => document.querySelector<HTMLImageElement>('[data-vv-editor-preview-image]')
    expect(image()?.getAttribute('src')).toBe('https://example.test/alpha-gallery-first.jpg')

    setInput('#vv-edit-cover', 'https://example.test/new-cover.png')
    await nextTick()
    expect(image()?.getAttribute('src')).toBe('https://example.test/new-cover.png')

    image()!.dispatchEvent(new Event('error'))
    await nextTick()
    expect(document.querySelector('[data-vv-resource-preview]')?.textContent).toContain('封面加载失败')

    setInput('#vv-edit-cover', 'https://example.test/recovered.png')
    await nextTick()
    expect(image()?.getAttribute('src')).toBe('https://example.test/recovered.png')
  })

  it('keeps the compact dialog for editing a single item outside the resource queue', async () => {
    await mountEditor('a', false)
    const dialog = document.querySelector<HTMLElement>('.vv-dialog-content')!
    expect(dialog.classList.contains('w-[90vw]')).toBe(false)
    expect(document.querySelector('[data-vv-resource-preview]')).toBeNull()
    expect(document.querySelector('[data-vv-editor-prev]')).toBeNull()
    expect(input('#vv-edit-title').value).toBe('Alpha Clip')
  })
})

describe('MediaEditorDialog tag input', () => {
  it('confirms tags with Enter, allows removal, and saves the edited tags', async () => {
    await mountEditor('a', false)
    const tagField = input('#vv-edit-tags')
    expect(document.querySelector('[data-vv-tag-remove="ins"]')).not.toBeNull()

    setInput('#vv-edit-tags', '  #新标签  ')
    await nextTick()
    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    tagField.dispatchEvent(enter)
    await nextTick()
    expect(enter.defaultPrevented).toBe(true)
    expect(tagField.value).toBe('')
    expect(document.querySelector('[data-vv-tag-remove="新标签"]')).not.toBeNull()
    expect(useLibraryStore().getItem('a')?.tags).toEqual(['ins', '图片'])

    setInput('#vv-edit-tags', '第二个')
    await nextTick()
    tagField.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await nextTick()
    expect(document.querySelector('[data-vv-tag-remove="第二个"]')).not.toBeNull()

    click('[data-vv-tag-remove="ins"]')
    await nextTick()
    expect(document.querySelector('[data-vv-tag-remove="ins"]')).toBeNull()

    const form = document.querySelector<HTMLFormElement>('#vv-editor-form')!
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await settle(12)
    expect(useLibraryStore().getItem('a')?.tags).toEqual(['图片', '新标签', '第二个'])
  })

  it('does not confirm a tag while an IME composition is still active', async () => {
    await mountEditor('a', false)
    const tagField = input('#vv-edit-tags')
    tagField.dispatchEvent(new Event('compositionstart', { bubbles: true }))
    setInput('#vv-edit-tags', '中文')
    await nextTick()

    const composingEnter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, isComposing: true })
    tagField.dispatchEvent(composingEnter)
    await nextTick()
    expect(composingEnter.defaultPrevented).toBe(false)
    expect(tagField.value).toBe('中文')
    expect(document.querySelector('[data-vv-tag-remove="中文"]')).toBeNull()

    tagField.dispatchEvent(new Event('compositionend', { bubbles: true }))
    tagField.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await nextTick()
    expect(tagField.value).toBe('')
    expect(document.querySelector('[data-vv-tag-remove="中文"]')).not.toBeNull()
  })

  it('validates duplicate or overlong tags and keeps the text for correction', async () => {
    await mountEditor('a', false)
    const tagField = input('#vv-edit-tags')
    setInput('#vv-edit-tags', 'ins')
    await nextTick()
    tagField.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await nextTick()
    expect(document.querySelector('[data-vv-tag-error]')?.textContent).toContain('标签 #ins 已存在')
    expect(tagField.value).toBe('ins')
    expect(document.querySelectorAll('[data-vv-tag-remove="ins"]').length).toBe(1)

    setInput('#vv-edit-tags', 'x'.repeat(41))
    await nextTick()
    tagField.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await nextTick()
    expect(document.querySelector('[data-vv-tag-error]')?.textContent).toContain('40')
    expect(document.querySelector('[data-vv-tag-remove="' + 'x'.repeat(41) + '"]')).toBeNull()
  })

  it('confirms a typed but not yet entered tag when saving', async () => {
    await mountEditor('a', false)
    setInput('#vv-edit-tags', '尚未确认')
    await nextTick()
    expect(document.querySelector('[data-vv-tag-remove="尚未确认"]')).toBeNull()

    const form = document.querySelector<HTMLFormElement>('#vv-editor-form')!
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await settle(12)
    expect(useLibraryStore().getItem('a')?.tags).toEqual(['ins', '图片', '尚未确认'])
  })

  it('keeps an edited tag after refreshing source metadata', async () => {
    await mountEditor('a', false)
    setInput('#vv-edit-tags', '新标签')
    await nextTick()
    input('#vv-edit-tags').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await nextTick()
    click('[data-vv-tag-remove="ins"]')
    await nextTick()

    const form = document.querySelector<HTMLFormElement>('#vv-editor-form')!
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await settle(12)
    expect(useLibraryStore().getItem('a')?.tags).toEqual(['图片', '新标签'])

    backend.resolveUrl.mockResolvedValue({
      source: 'web',
      sourceUrl: 'https://example.com/a',
      title: 'Alpha Refreshed',
      tags: ['来源标签'],
      warnings: [],
    })
    useUiStore().openDetail('a')
    await useLibraryStore().flush()
    await useUiStore().refreshItem('a')
    await useLibraryStore().flush()

    expect(useLibraryStore().getItem('a')?.tags).toEqual(['图片', '新标签', '来源标签'])
    expect(useUiStore().getCatalogItem('a')?.tags).toEqual(['图片', '新标签', '来源标签'])
  })
})
