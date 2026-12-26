import { beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import type { ResolveResult } from '@/lib/types'

const backend = vi.hoisted(() => ({
  kind: 'tauri' as const,
  loadLibrary: vi.fn(),
  saveLibrary: vi.fn(),
  loadSettings: vi.fn(),
  saveSettings: vi.fn(),
  resolveUrl: vi.fn(),
}))

vi.mock('@/lib/backend', () => ({ getBackend: () => backend }))

import { useImportStore } from './import'
import { useLibraryStore } from './library'
import { useSettingsStore } from './settings'
import { useToastStore } from './toast'
import { useUiStore } from './ui'

function resolved(url: string): ResolveResult {
  return { source: 'web', sourceUrl: url, title: `解析 ${url}`, performers: [], tags: [], warnings: [] }
}

async function settle(rounds = 8): Promise<void> {
  for (let index = 0; index < rounds; index += 1) {
    await Promise.resolve()
    await nextTick()
  }
}

beforeEach(async () => {
  vi.resetAllMocks()
  setActivePinia(createPinia())
  backend.loadLibrary.mockResolvedValue([])
  backend.saveLibrary.mockResolvedValue(undefined)
  backend.loadSettings.mockResolvedValue(null)
  backend.saveSettings.mockResolvedValue(undefined)
  backend.resolveUrl.mockImplementation(async (url: string) => resolved(url))
  await useLibraryStore().init()
  await useSettingsStore().init()
  useToastStore()
  useUiStore()
})

describe('background import store', () => {
  it('closes the dialog at once, keeps resolving in the background and reports progress', async () => {
    const ui = useUiStore()
    const library = useLibraryStore()
    const importJob = useImportStore()
    const toast = useToastStore()
    const release: Array<() => void> = []
    backend.resolveUrl.mockImplementation(
      (url: string) => new Promise((resolve) => release.push(() => resolve(resolved(url)))),
    )
    ui.openImport('')

    const pending = importJob.start('https://example.com/a\nhttps://example.com/b')
    expect(ui.importOpen).toBe(false)
    expect(importJob.phase).toBe('running')
    expect(importJob.running).toBe(true)
    expect(importJob.visible).toBe(true)
    expect(importJob.total).toBe(2)
    expect(importJob.done).toBe(0)
    expect(release).toHaveLength(1)

    // A second start while the first run is active is ignored.
    await importJob.start('https://example.com/ignored')
    expect(importJob.total).toBe(2)

    release.shift()!()
    await settle()
    expect(importJob.done).toBe(1)
    expect(release).toHaveLength(1)
    release.shift()!()
    await pending
    await settle()
    await library.flush()

    expect(importJob.phase).toBe('idle')
    expect(importJob.running).toBe(false)
    expect(importJob.visible).toBe(false)
    expect(importJob.imported).toBe(2)
    expect(importJob.done).toBe(2)
    expect(backend.resolveUrl).toHaveBeenCalledTimes(2)
    expect(library.items.map((item) => item.sourceUrl).sort()).toEqual([
      'https://example.com/a',
      'https://example.com/b',
    ])
    expect(toast.messages.at(-1)?.message).toBe('已添加 2 个项目到资料库')
  })

  it('keeps unresolved lines and shows a completed summary after a partial import', async () => {
    const ui = useUiStore()
    const library = useLibraryStore()
    const importJob = useImportStore()
    const toast = useToastStore()
    const invalidMagnet = 'magnet:?xt=urn:btih:not-a-valid-hash&=broken'
    ui.openImport('')

    const pending = importJob.start(`https://example.com/one\n${invalidMagnet}\nhttps://example.com/two`)
    expect(ui.importOpen).toBe(false)
    await pending
    await library.flush()

    expect(importJob.phase).toBe('completed')
    expect(importJob.visible).toBe(true)
    expect(importJob.imported).toBe(2)
    expect(importJob.failures).toEqual([
      { link: invalidMagnet, message: '磁力链接格式不完整：缺少 btih 哈希或参数' },
    ])
    expect(importJob.input).toBe(invalidMagnet)
    expect(toast.messages.at(-1)?.message).toBe('已添加 2 个项目到资料库，1 条未导入')

    importJob.dismiss()
    expect(importJob.phase).toBe('idle')
    expect(importJob.visible).toBe(false)
    expect(importJob.failures).toEqual([])
    expect(importJob.input).toBe('')
  })

  it('imports one pre-resolved link without resolving it again', async () => {
    const ui = useUiStore()
    const library = useLibraryStore()
    const importJob = useImportStore()
    const preResolved: ResolveResult = {
      source: 'x',
      sourceUrl: 'https://x.com/artist/status/123456789',
      title: '预览标题',
      performers: ['Artist'],
      tags: ['预览'],
      warnings: [],
    }
    const pending = importJob.start(preResolved.sourceUrl, preResolved)
    expect(ui.importOpen).toBe(false)
    await pending
    await library.flush()

    expect(backend.resolveUrl).not.toHaveBeenCalled()
    expect(importJob.phase).toBe('idle')
    expect(importJob.imported).toBe(1)
    expect(library.items[0]?.title).toBe('预览标题')
    expect(library.items[0]?.tags).toContain('预览')
  })

  it('reports a duplicate single link without adding it again', async () => {
    const ui = useUiStore()
    const library = useLibraryStore()
    const importJob = useImportStore()
    const existing = library.importResolved(resolved('https://example.com/already'))
    await library.flush()
    const pending = importJob.start('https://example.com/already')
    await pending

    expect(importJob.phase).toBe('idle')
    expect(importJob.imported).toBe(0)
    expect(importJob.duplicateCount).toBe(1)
    expect(importJob.visible).toBe(false)
    expect(library.items).toHaveLength(1)
    expect(ui.detailId).toBe(existing.id)
  })

  it('does nothing for blank input and surfaces a fatal batch error', async () => {
    const ui = useUiStore()
    const importJob = useImportStore()
    await importJob.start('  \n  ')
    expect(importJob.phase).toBe('idle')
    expect(backend.resolveUrl).not.toHaveBeenCalled()

    vi.spyOn(ui, 'importLinks').mockRejectedValue(new Error('解析队列中断'))
    const pending = importJob.start('https://example.com/a\nhttps://example.com/b')
    expect(importJob.phase).toBe('running')
    await pending
    expect(importJob.phase).toBe('failed')
    expect(importJob.error).toBe('解析队列中断')
    expect(importJob.visible).toBe(true)
    expect(importJob.input).toBe('https://example.com/a\nhttps://example.com/b')
    importJob.dismiss()
    expect(importJob.phase).toBe('idle')
    expect(importJob.error).toBe('')
  })
})
