import { createApp, nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const backend = vi.hoisted(() => ({
  kind: 'tauri' as const,
  loadLibrary: vi.fn(),
  saveLibrary: vi.fn(),
  loadSettings: vi.fn(),
  saveSettings: vi.fn(),
  resolveUrl: vi.fn(),
  inspectMagnet: vi.fn(),
}))

vi.mock('@/lib/backend', () => ({ getBackend: () => backend }))

import ImportLinkDialog from './ImportLinkDialog.vue'
import { useImportStore } from '@/stores/import'
import { useLibraryStore } from '@/stores/library'
import { useSettingsStore } from '@/stores/settings'
import { useToastStore } from '@/stores/toast'
import { useUiStore } from '@/stores/ui'

const mounted: Array<{ unmount: () => void; host: HTMLElement }> = []

async function settle(rounds = 8): Promise<void> {
  for (let index = 0; index < rounds; index += 1) {
    await Promise.resolve()
    await nextTick()
  }
}

async function mountDialog(): Promise<void> {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const pinia = createPinia()
  setActivePinia(pinia)
  await useLibraryStore().init()
  await useSettingsStore().init()
  const app = createApp(ImportLinkDialog)
  app.use(pinia)
  app.mount(host)
  mounted.push({ unmount: () => app.unmount(), host })
  useUiStore().openImport()
  await settle()
}

function setLink(raw: string): void {
  const textarea = document.querySelector('#vv-import-link') as HTMLTextAreaElement
  textarea.value = raw
  textarea.dispatchEvent(new Event('input', { bubbles: true }))
}

function buttonByText(root: ParentNode, text: string): HTMLButtonElement | undefined {
  return Array.from(root.querySelectorAll<HTMLButtonElement>('button')).find((button) =>
    button.textContent?.includes(text),
  )
}

function click(target: Element): void {
  target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
}

beforeEach(() => {
  backend.loadLibrary.mockReset().mockResolvedValue([])
  backend.saveLibrary.mockReset().mockResolvedValue(undefined)
  backend.loadSettings.mockReset().mockResolvedValue(null)
  backend.saveSettings.mockReset().mockResolvedValue(undefined)
  backend.inspectMagnet.mockReset()
  backend.resolveUrl.mockReset().mockImplementation(async (url: string) => ({
    source: 'web',
    sourceUrl: url,
    title: `解析 ${url}`,
    performers: [],
    tags: [],
    warnings: [],
  }))
})

afterEach(() => {
  for (const { unmount, host } of mounted.splice(0)) {
    unmount()
    host.remove()
  }
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('ImportLinkDialog multi-link import', () => {
  it('accepts one link per line, leaves Enter to newlines, and imports the batch in one save', async () => {
    await mountDialog()
    const textarea = document.querySelector('#vv-import-link') as HTMLTextAreaElement
    expect(textarea.tagName).toBe('TEXTAREA')
    expect(textarea.getAttribute('placeholder')).toContain('每行一个链接，可一次导入多条')

    setLink('https://example.com/one\nhttps://example.com/two')
    await settle()

    const preview = buttonByText(document, '解析预览')
    expect(preview?.disabled).toBe(true)
    const importButton = buttonByText(document, '导入 2 条')
    expect(importButton?.disabled).toBe(false)

    textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await settle()
    expect(backend.resolveUrl).not.toHaveBeenCalled()

    click(importButton!)
    expect(useUiStore().importOpen).toBe(false)
    await settle(20)

    expect(backend.resolveUrl).toHaveBeenCalledTimes(2)
    expect(useLibraryStore().items.map((item) => item.sourceUrl).sort()).toEqual([
      'https://example.com/one',
      'https://example.com/two',
    ])
    expect(backend.saveLibrary).toHaveBeenCalledTimes(1)
    expect(useUiStore().importOpen).toBe(false)
    expect(useToastStore().messages.at(-1)?.message).toBe('已添加 2 个项目到资料库')
    expect(useImportStore().phase).toBe('idle')
  })

  it('keeps only failed lines in the input and explains each failure after a partial import', async () => {
    await mountDialog()
    const invalidMagnet = 'magnet:?xt=urn:btih:not-a-valid-hash&=broken'
    setLink(`https://example.com/one\n${invalidMagnet}\nhttps://example.com/two`)
    await settle()

    const importButton = buttonByText(document, '导入 3 条')
    click(importButton!)
    await settle(20)

    expect(useLibraryStore().items).toHaveLength(2)
    expect(backend.resolveUrl).toHaveBeenCalledTimes(2)
    // The dialog stays out of the way; progress is rendered on the library page.
    expect(useUiStore().importOpen).toBe(false)
    const importJob = useImportStore()
    expect(importJob.phase).toBe('completed')
    expect(importJob.failures).toHaveLength(1)
    // Clicking the page-level progress banner opens the dialog again.
    useUiStore().openImport()
    await settle()
    const retryInput = document.querySelector('#vv-import-link') as HTMLTextAreaElement
    expect(retryInput.value).toBe(invalidMagnet)
    const alert = document.querySelector('[role="alert"]')!
    expect(alert.textContent).toContain('1 条链接未导入，已保留在输入框中，请修改后重试：')
    expect(alert.textContent).toContain(invalidMagnet)
    expect(alert.textContent).toContain('磁力链接格式不完整：缺少 btih 哈希或参数')
  })

  it('shows the live progress panel when reopened during a background import and closing does not cancel it', async () => {
    let release: (() => void) | undefined
    backend.resolveUrl.mockImplementation(
      (url: string) =>
        new Promise((resolve) => {
          release = () =>
            resolve({ source: 'web', sourceUrl: url, title: `解析 ${url}`, performers: [], tags: [], warnings: [] })
        }),
    )
    await mountDialog()
    setLink('https://example.com/slow-one')
    await settle()
    click(buttonByText(document, '导入资料库')!)
    await settle()

    const ui = useUiStore()
    const importJob = useImportStore()
    expect(ui.importOpen).toBe(false)
    expect(importJob.phase).toBe('running')
    expect(importJob.done).toBe(0)
    expect(importJob.total).toBe(1)

    ui.openImport()
    await settle()
    const panel = document.querySelector('[data-vv-import-running]')
    expect(panel?.textContent).toContain('正在导入 0 / 1…')
    expect(document.querySelector('#vv-import-link')).toBeNull()
    click(buttonByText(document, '关闭')!)
    await settle()
    expect(ui.importOpen).toBe(false)
    expect(importJob.phase).toBe('running')

    release?.()
    await settle(20)
    expect(importJob.phase).toBe('idle')
    expect(importJob.imported).toBe(1)
    expect(useLibraryStore().items.map((item) => item.sourceUrl)).toEqual(['https://example.com/slow-one'])
  })

  it('shows the actual magnet file list and reuses that preview when importing', async () => {
    const magnet =
      'magnet:?xt=urn:btih:26c5b3b45325ff53553a03c63b7b00ac1cc213cd&dn=ssis-465-C.rar.torrent'
    backend.resolveUrl.mockResolvedValue({
      source: 'magnet',
      sourceUrl: magnet,
      title: 'ssis-465-C.rar.torrent',
      warnings: [],
    })
    let finish: (() => void) | undefined
    backend.inspectMagnet.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = () =>
            resolve({
              name: 'Actual Pack',
              files: [
                { path: 'Actual Pack/episode-01.mp4', size: 1_500_000 },
                { path: 'Actual Pack/extras/cover.jpg', size: 512_000 },
              ],
              totalBytes: 2_012_000,
            })
        }),
    )
    await mountDialog()
    setLink(magnet)
    await settle()

    click(buttonByText(document, '解析预览')!)
    await settle(20)
    expect(backend.inspectMagnet).toHaveBeenCalledWith(magnet)
    expect(document.querySelector('[data-vv-magnet-files]')).toBeNull()
    expect(buttonByText(document, '读取磁力内容…')?.disabled).toBe(true)

    finish?.()
    await settle(20)
    const files = document.querySelector('[data-vv-magnet-files]')
    expect(files?.textContent).toContain('2 个文件 · 1.9 MB')
    expect(files?.textContent).toContain('Actual Pack/episode-01.mp4')
    expect(files?.textContent).toContain('Actual Pack/extras/cover.jpg')
    expect(files?.textContent).toContain('1.4 MB')
    expect(files?.textContent).toContain('500 KB')
    expect(document.body.textContent).toContain('Actual Pack')

    click(buttonByText(document, '导入资料库')!)
    await settle(20)
    expect(backend.resolveUrl).toHaveBeenCalledTimes(1)
    expect(backend.inspectMagnet).toHaveBeenCalledTimes(1)
    expect(useUiStore().importOpen).toBe(false)
    expect(useLibraryStore().items).toHaveLength(1)
    expect(useLibraryStore().items[0].title).toBe('Actual Pack')
    expect(useLibraryStore().items[0].sourceUrl).toBe(magnet)
  })

  it('keeps the magnet preview and reports a readable warning when metadata cannot be loaded', async () => {
    const magnet = 'magnet:?xt=urn:btih:26c5b3b45325ff53553a03c63b7b00ac1cc213cd'
    backend.resolveUrl.mockResolvedValue({
      source: 'magnet',
      sourceUrl: magnet,
      title: '磁力链接 26c5b3b4',
      warnings: [],
    })
    backend.inspectMagnet.mockRejectedValue(new Error('没有连接到可用的做种节点'))
    await mountDialog()
    setLink(magnet)
    await settle()

    click(buttonByText(document, '解析预览')!)
    await settle(20)
    expect(document.querySelector('[data-vv-magnet-files]')).toBeNull()
    expect(document.body.textContent).toContain('磁力链接 26c5b3b4')
    expect(document.body.textContent).toContain('读取磁力内容失败：没有连接到可用的做种节点')
  })
})
