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
  resolveUrl: vi.fn(),
  listDownloads: vi.fn(),
  startDownload: vi.fn(),
  cancelDownload: vi.fn(),
  removeDownload: vi.fn(),
  subscribeDownloads: vi.fn(),
  deleteLocalFile: vi.fn(),
  hiddenVaultAdd: vi.fn(),
  hiddenVaultStatus: vi.fn(),
  hiddenVaultList: vi.fn(),
}))

vi.mock('@/lib/backend', () => ({ getBackend: () => backend }))

import TagEditorDialog from './TagEditorDialog.vue'
import { useHiddenStore } from '@/stores/hidden'
import { useLibraryStore } from '@/stores/library'
import { useSettingsStore } from '@/stores/settings'
import { useToastStore } from '@/stores/toast'
import { useUiStore } from '@/stores/ui'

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
  makeItem('a', 'Alpha Clip', ['ins', '日常']),
  makeItem('b', 'Beta Clip', ['ins']),
  makeItem('c', 'Gamma Clip', ['日常']),
  makeItem('d', 'Delta Clip', []),
]

function hiddenView(items: MediaItem[]): HiddenVaultView {
  return { items, status: { configured: true, unlocked: true } }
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

async function mountDialog(): Promise<void> {
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(TagEditorDialog)
  app.use(pinia!)
  app.mount(host)
  await settle()
}

function clicks(target: Element | null): void {
  if (!target) throw new Error('expected clickable element')
  target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
}

function setInput(selector: string, value: string): void {
  const input = document.querySelector<HTMLInputElement>(selector)
  if (!input) throw new Error(`missing input ${selector}`)
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

function setChecked(id: string, checked: boolean): void {
  const box = document.querySelector<HTMLInputElement>(`[data-vv-tag-item="${id}"]`)
  if (!box) throw new Error(`missing checkbox ${id}`)
  box.checked = checked
  box.dispatchEvent(new Event('change', { bubbles: true }))
}

function submitForm(): void {
  const form = document.querySelector<HTMLFormElement>('#vv-tag-editor-form')
  if (!form) throw new Error('missing tag editor form')
  form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
}

function pickerIds(): string[] {
  return Array.from(document.querySelectorAll<HTMLInputElement>('[data-vv-tag-item]')).map((input) => input.dataset.vvTagItem ?? '')
}

beforeEach(async () => {
  vi.resetAllMocks()
  pinia = createPinia()
  setActivePinia(pinia)
  backend.loadLibrary.mockResolvedValue(initialItems())
  backend.saveLibrary.mockResolvedValue(undefined)
  backend.loadSettings.mockResolvedValue(null)
  backend.hiddenVaultAdd.mockImplementation(async (item: MediaItem) => hiddenView([item]))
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

describe('TagEditorDialog project picker', () => {
  it('creates a tag for the projects picked from a searchable list', async () => {
    await mountDialog()
    const ui = useUiStore()
    const library = useLibraryStore()
    const toast = useToastStore()
    ui.openTagEditor()
    await settle()

    expect(document.querySelector('[data-vv-save-tag]')?.textContent).toContain('创建标签')
    expect(pickerIds()).toEqual(['a', 'b', 'c', 'd'])
    expect(document.querySelector('[data-vv-delete-tag]')).toBeNull()

    setInput('[data-vv-tag-search]', 'beta')
    await settle()
    expect(pickerIds()).toEqual(['b'])
    clicks(document.querySelector('[data-vv-tag-select-visible]'))
    await settle()
    expect(document.body.textContent).toContain('已选 1 / 4 个项目')

    setInput('[data-vv-tag-search]', '')
    await settle()
    setChecked('a', true)
    await settle()
    expect(document.body.textContent).toContain('已选 2 / 4 个项目')
    setInput('[data-vv-tag-name]', '  #新标签  ')
    await settle()
    submitForm()
    await settle(10)

    expect(library.items.map((item) => item.tags)).toEqual([
      ['ins', '日常', '新标签'],
      ['ins', '新标签'],
      ['日常'],
      [],
    ])
    expect(ui.tagEditorOpen).toBe(false)
    expect(toast.messages.at(-1)?.message).toBe('已新建标签 #新标签，已添加到 2 个项目')
    await library.flush()
  })

  it('edits membership and renames a tag, updating the active tag filter', async () => {
    const ui = useUiStore()
    const library = useLibraryStore()
    const toast = useToastStore()
    ui.toggleFacet('tags', 'ins')
    await mountDialog()
    ui.openTagEditor('ins')
    await settle()

    expect(document.body.textContent).toContain('编辑标签')
    expect(document.querySelector('[data-vv-save-tag]')?.textContent).toContain('保存修改')
    expect(document.querySelector('[data-vv-delete-tag]')?.textContent).toContain('删除标签')
    expect(document.querySelector<HTMLInputElement>('[data-vv-tag-name]')?.value).toBe('ins')
    expect(document.querySelector<HTMLInputElement>('[data-vv-tag-item="a"]')?.checked).toBe(true)
    expect(document.querySelector<HTMLInputElement>('[data-vv-tag-item="b"]')?.checked).toBe(true)
    expect(document.querySelector<HTMLInputElement>('[data-vv-tag-item="c"]')?.checked).toBe(false)

    setChecked('b', false)
    setInput('[data-vv-tag-search]', 'gamma')
    await settle()
    expect(pickerIds()).toEqual(['c'])
    setChecked('c', true)
    await settle()
    expect(document.body.textContent).toContain('已选 2 / 4 个项目')
    setInput('[data-vv-tag-search]', '')
    setInput('[data-vv-tag-name]', 'inspo')
    await settle()
    submitForm()
    await settle(10)

    expect(library.items.map((item) => item.tags)).toEqual([
      ['inspo', '日常'],
      [],
      ['日常', 'inspo'],
      [],
    ])
    expect(ui.filters.tags).toEqual(['inspo'])
    expect(ui.filteredItems.map((item) => item.id).sort()).toEqual(['a', 'c'])
    expect(ui.tagEditorOpen).toBe(false)
    expect(toast.messages.at(-1)?.message).toBe('已更新标签 #inspo，涉及 3 个项目')
    await library.flush()
  })

  it('keeps the dialog open and shows a validation error for a conflicting name', async () => {
    await mountDialog()
    const ui = useUiStore()
    const library = useLibraryStore()
    ui.openTagEditor('ins')
    await settle()
    const before = library.items.map((item) => [...item.tags])

    setInput('[data-vv-tag-name]', '日常')
    submitForm()
    await settle(8)

    const error = document.querySelector('[data-vv-tag-editor-error]')
    expect(error?.textContent).toContain('已有同名标签 #日常，请换一个名称')
    expect(ui.tagEditorOpen).toBe(true)
    expect(library.items.map((item) => item.tags)).toEqual(before)
  })

  it('confirms deletion before removing the tag from every project', async () => {
    await mountDialog()
    const ui = useUiStore()
    const library = useLibraryStore()
    const toast = useToastStore()
    ui.openTagEditor('ins')
    await settle()

    clicks(document.querySelector('[data-vv-delete-tag]'))
    await settle()
    expect(document.body.textContent).toContain('确定删除标签 #ins 吗？')
    expect(document.body.textContent).toContain('将从 2 个项目上移除该标签')
    expect(document.querySelector('[data-vv-confirm-tag-delete]')).not.toBeNull()
    expect(document.querySelector('#vv-tag-editor-form')).toBeNull()
    expect(library.items[0].tags).toEqual(['ins', '日常'])

    clicks(document.querySelector('[data-vv-confirm-tag-delete]'))
    await settle(10)
    expect(library.items.map((item) => item.tags)).toEqual([['日常'], [], ['日常'], []])
    expect(ui.tagEditorOpen).toBe(false)
    expect(toast.messages.at(-1)?.message).toBe('已删除标签 #ins，从 2 个项目移除')
    await library.flush()
  })

  it('shows the reason inline when deleting a tag from a hidden item fails', async () => {
    const library = useLibraryStore()
    const hidden = useHiddenStore()
    const ui = useUiStore()
    library.$patch({ items: [makeItem('n', 'Normal Clip', ['其他'])] })
    hidden.$patch({ configured: true, unlocked: true, items: [makeItem('h', 'Hidden Clip', ['ins'])] })
    backend.hiddenVaultAdd.mockRejectedValue(new Error('存储写入失败'))
    await mountDialog()
    ui.openTagEditor('ins')
    await settle()
    clicks(document.querySelector('[data-vv-delete-tag]'))
    await settle()
    expect(document.body.textContent).toContain('将从 1 个项目上移除该标签')

    clicks(document.querySelector('[data-vv-confirm-tag-delete]'))
    await settle(10)
    const error = document.querySelector('[data-vv-tag-editor-error]')
    expect(error?.textContent).toContain('有 1 个项目保存失败，请重试')
    expect(ui.tagEditorOpen).toBe(true)
    expect(hidden.items[0].tags).toEqual(['ins'])
  })
})
