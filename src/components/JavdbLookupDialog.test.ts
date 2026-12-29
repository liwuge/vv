import { createApp, nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const backend = vi.hoisted(() => ({
  kind: 'tauri' as const,
  loadLibrary: vi.fn(),
  saveLibrary: vi.fn(),
  loadSettings: vi.fn(),
  saveSettings: vi.fn(),
  javdbLookup: vi.fn(),
  openExternal: vi.fn(),
}))

vi.mock('@/lib/backend', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/backend')>()
  return { ...actual, getBackend: () => backend }
})

import type { JavdbLookup, JavdbMovie } from '@/lib/types'
import JavdbLookupDialog from './JavdbLookupDialog.vue'
import { useLibraryStore } from '@/stores/library'
import { useSettingsStore } from '@/stores/settings'
import { useToastStore } from '@/stores/toast'
import { useUiStore } from '@/stores/ui'

const mounted: Array<{ unmount: () => void; host: HTMLElement }> = []

const MAGNET_HASH = 'c260f6b47472b09db17bb2bcebb3f9d0565f2393'
const MAGNET_URI = `magnet:?xt=urn:btih:${MAGNET_HASH}&dn=[javdb.com]SSIS-348`

const movie: JavdbMovie = {
  id: 'DqZW8',
  code: 'SSIS-348',
  title: '测试标题',
  pageUrl: 'https://javdb.com/v/DqZW8',
  coverUrl: 'https://wsrv.nl/?url=https%3A%2F%2Fc0.jdbstatic.com%2Fcovers%2Fdq%2FDqZW8.jpg&w=360&output=jpg',
  releaseDate: '2022-03-08',
  durationSec: 7200,
  rating: 4.43,
  ratingCount: 1708,
  maker: 'S1 NO.1 STYLE',
  performers: ['小倉七海'],
  tags: ['剧情'],
  previewImages: [
    'https://wsrv.nl/?url=https%3A%2F%2Fc0.jdbstatic.com%2Fsamples%2Fdq%2FDqZW8_l_0.jpg&w=960&output=jpg',
    'https://wsrv.nl/?url=https%3A%2F%2Fc0.jdbstatic.com%2Fsamples%2Fdq%2FDqZW8_l_1.jpg&w=960&output=jpg',
  ],
  magnets: [
    {
      uri: MAGNET_URI,
      hash: MAGNET_HASH,
      name: 'SSIS-348 HD',
      sizeLabel: '5.17 GB',
      sizeBytes: 5550016851,
      fileCount: 1,
      publishedAt: '2022-03-04',
      hd: true,
      subtitled: false,
    },
  ],
}

const candidate = {
  id: 'DqZW8',
  code: 'SSIS-348',
  title: '测试标题',
  pageUrl: 'https://javdb.com/v/DqZW8',
  coverUrl: movie.coverUrl,
  rating: 4.43,
  ratingCount: 1708,
  releaseDate: '2022-03-08',
}

const candidateLookup: JavdbLookup = {
  query: 'SSIS-348',
  matched: false,
  candidates: [candidate],
  warnings: ['未找到完全匹配的番号，已列出相关候选。'],
}

const detailLookup: JavdbLookup = {
  query: 'https://javdb.com/v/DqZW8',
  matched: true,
  movie,
  candidates: [],
}

async function settle(rounds = 12): Promise<void> {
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
  const app = createApp(JavdbLookupDialog)
  app.use(pinia)
  app.mount(host)
  mounted.push({ unmount: () => app.unmount(), host })
}

function setQuery(value: string): void {
  const input = document.querySelector('#vv-javdb-query') as HTMLInputElement
  expect(input).toBeTruthy()
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

function click(target: Element | null): void {
  expect(target).toBeTruthy()
  target!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
}

function byAttr(selector: string): Element[] {
  return Array.from(document.querySelectorAll(selector))
}

beforeEach(() => {
  backend.loadLibrary.mockReset().mockResolvedValue([])
  backend.saveLibrary.mockReset().mockResolvedValue(undefined)
  backend.loadSettings.mockReset().mockResolvedValue(null)
  backend.saveSettings.mockReset().mockResolvedValue(undefined)
  backend.javdbLookup.mockReset()
  backend.openExternal.mockReset().mockResolvedValue(undefined)
})

afterEach(() => {
  for (const { unmount, host } of mounted.splice(0)) {
    unmount()
    host.remove()
  }
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('JavdbLookupDialog code lookup', () => {
  it('searches by code, opens a candidate, and imports its magnet into the library', async () => {
    backend.javdbLookup.mockResolvedValueOnce(candidateLookup).mockResolvedValueOnce(detailLookup)
    await mountDialog()
    const ui = useUiStore()
    ui.openJavdbLookup('SSIS-348')
    await settle()

    expect(backend.javdbLookup).toHaveBeenCalledWith('SSIS-348')
    expect(document.querySelector('[data-vv-javdb-warnings]')?.textContent).toContain('未找到完全匹配')
    expect(byAttr('[data-vv-javdb-candidate]')).toHaveLength(1)
    expect(document.querySelector('[data-vv-javdb-candidate]')?.textContent).toContain('SSIS-348')

    click(document.querySelector('[data-vv-javdb-candidate]'))
    await settle()

    expect(backend.javdbLookup).toHaveBeenLastCalledWith('https://javdb.com/v/DqZW8')
    expect(document.querySelector('[data-vv-javdb-movie]')?.textContent).toContain('测试标题')
    expect(document.querySelector('[data-vv-javdb-movie]')?.textContent).toContain('小倉七海')
    expect(byAttr('[data-vv-javdb-preview]')).toHaveLength(2)
    expect(byAttr('[data-vv-javdb-magnet]')).toHaveLength(1)
    expect(document.querySelector('[data-vv-javdb-magnet]')?.textContent).toContain('5.17 GB')

    click(document.querySelector('[data-vv-javdb-open]'))
    await settle()
    expect(backend.openExternal).toHaveBeenCalledWith('https://javdb.com/v/DqZW8')

    click(document.querySelector('[data-vv-javdb-import]'))
    await settle(16)

    const items = useLibraryStore().items
    expect(items).toHaveLength(1)
    expect(items[0]?.source).toBe('magnet')
    expect(items[0]?.sourceUrl).toBe(MAGNET_URI)
    expect(items[0]?.downloadUrl).toBe(MAGNET_URI)
    expect(items[0]?.title).toBe('SSIS-348 测试标题')
    expect(items[0]?.coverUrl).toBe(movie.coverUrl)
    expect(items[0]?.images).toEqual(movie.previewImages)
    expect(items[0]?.performers).toEqual(['小倉七海'])
    expect(items[0]?.tags).toContain('JavDB')
    expect(items[0]?.durationSec).toBe(7200)
    expect(items[0]?.year).toBe(2022)
    expect(items[0]?.description).toContain('https://javdb.com/v/DqZW8')
    expect(useToastStore().messages.at(-1)?.message).toContain('已导入资料库')

    click(document.querySelector('[data-vv-javdb-import]'))
    await settle(16)
    expect(useLibraryStore().items).toHaveLength(1)
    expect(useToastStore().messages.at(-1)?.message).toContain('已经在资料库中')
  })

  it('imports a magnet and starts a download when the download action is used', async () => {
    backend.javdbLookup.mockResolvedValue(detailLookup)
    await mountDialog()
    const ui = useUiStore()
    const startDownload = vi.spyOn(ui, 'downloadItem').mockResolvedValue({ ok: true, jobId: 'job-1' })
    ui.openJavdbLookup('SSIS-348')
    await settle()

    click(document.querySelector('[data-vv-javdb-download]'))
    await settle(16)

    expect(startDownload).toHaveBeenCalledTimes(1)
    const entry = startDownload.mock.calls[0]?.[0]
    expect(entry?.source).toBe('magnet')
    expect(entry?.sourceUrl).toBe(MAGNET_URI)
    expect(useLibraryStore().items).toHaveLength(1)
    expect(useUiStore().javdbOpen).toBe(false)
    expect(useUiStore().queueOpen).toBe(true)
  })

  it('shows lookup failures in the dialog and lets the user retry', async () => {
    backend.javdbLookup
      .mockRejectedValueOnce(new Error('JavDB 阅读服务请求过于频繁，请稍后重试'))
      .mockResolvedValueOnce(detailLookup)
    await mountDialog()
    const ui = useUiStore()
    ui.openJavdbLookup('SSIS-348')
    await settle()

    expect(document.querySelector('[data-vv-javdb-error]')?.textContent).toContain('请求过于频繁')
    expect(byAttr('[data-vv-javdb-movie]')).toHaveLength(0)

    click(document.querySelector('[data-vv-javdb-submit]'))
    await settle()
    expect(document.querySelector('[data-vv-javdb-error]')).toBeNull()
    expect(document.querySelector('[data-vv-javdb-movie]')?.textContent).toContain('SSIS-348')
  })

  it('submits the entered code with Enter and ignores blank queries', async () => {
    backend.javdbLookup.mockResolvedValue(detailLookup)
    await mountDialog()
    const ui = useUiStore()
    ui.openJavdbLookup()
    await settle()
    expect(backend.javdbLookup).not.toHaveBeenCalled()

    setQuery('   ')
    await settle(2)
    const submit = document.querySelector('[data-vv-javdb-submit]') as HTMLButtonElement
    expect(submit.disabled).toBe(true)
    click(submit)
    expect(backend.javdbLookup).not.toHaveBeenCalled()

    setQuery('SSIS-348')
    await settle(2)
    expect(submit.disabled).toBe(false)
    const form = document.querySelector('#vv-javdb-query')?.closest('form')
    form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await settle()
    expect(backend.javdbLookup).toHaveBeenCalledWith('SSIS-348')
    expect(document.querySelector('[data-vv-javdb-movie]')).toBeTruthy()
  })
})
