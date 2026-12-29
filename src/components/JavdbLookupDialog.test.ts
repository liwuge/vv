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
  resolveUrl: vi.fn(),
  openExternal: vi.fn(),
}))

vi.mock('@/lib/backend', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/backend')>()
  return { ...actual, getBackend: () => backend }
})

import type { JavdbCandidate, JavdbLookup, JavdbMagnet, JavdbMovie, ResolveResult } from '@/lib/types'
import JavdbLookupDialog from './JavdbLookupDialog.vue'
import { useLibraryStore } from '@/stores/library'
import { useSettingsStore } from '@/stores/settings'
import { useToastStore } from '@/stores/toast'
import { useUiStore } from '@/stores/ui'

const mounted: Array<{ unmount: () => void; host: HTMLElement }> = []

const MAGNET_HASH = 'c260f6b47472b09db17bb2bcebb3f9d0565f2393'
const MAGNET_URI = `magnet:?xt=urn:btih:${MAGNET_HASH}&dn=[javdb.com]SSIS-348`
const MISSISAV_PAGE_URL = 'https://missav.ai/en/ssis-348'
const MISSISAV_PLAYBACK_URL = 'https://c-surrit.mrstcdn.store/demo/playlist.m3u8'

const missavResolved: ResolveResult = {
  source: 'missav',
  sourceUrl: MISSISAV_PAGE_URL,
  title: 'SSIS-348 MissAV title',
  author: 'Nanami Ogura',
  performers: ['Nanami Ogura'],
  tags: ['SSIS-348', '视频'],
  coverUrl: 'https://cdn.missav.example/ssis-348.jpg',
  playbackUrl: MISSISAV_PLAYBACK_URL,
  durationSec: 7250,
  year: 2022,
}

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

function testMagnet(
  seed: number,
  slot: number,
  name: string,
  flags: { hd?: boolean; subtitled?: boolean } = {},
): JavdbMagnet {
  const hash = `${seed.toString(16)}${slot.toString(16)}`.padStart(40, "0")
  return {
    uri: `magnet:?xt=urn:btih:${hash}&dn=${encodeURIComponent(name)}`,
    hash,
    name,
    sizeLabel: `${slot}.0 GB`,
    hd: Boolean(flags.hd),
    subtitled: Boolean(flags.subtitled),
  }
}

function testMovie(code: string, seed: number, magnets: JavdbMagnet[]): JavdbMovie {
  return {
    ...movie,
    id: `V${seed}`,
    code,
    title: "测试标题",
    pageUrl: `https://javdb.com/v/V${seed}`,
    coverUrl: `https://cdn.test/${code}.jpg`,
    tags: ["剧情"],
    performers: ["演员"],
    previewImages: [`https://cdn.test/${code}-1.jpg`],
    magnets,
  }
}

function matchedLookup(current: JavdbMovie): JavdbLookup {
  return { query: current.code, matched: true, movie: current, candidates: [] }
}

function testCandidate(code: string, seed: number): JavdbCandidate {
  return {
    ...candidate,
    id: `C${seed}`,
    code,
    title: "测试标题",
    pageUrl: `https://javdb.com/v/C${seed}`,
    coverUrl: `https://cdn.test/${code}.jpg`,
  }
}

function batchRow(code: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-vv-javdb-batch-item="${code}"]`)
}

function setChecked(target: HTMLInputElement, checked: boolean): void {
  target.checked = checked
  target.dispatchEvent(new Event("change", { bubbles: true }))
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
  backend.resolveUrl.mockReset().mockResolvedValue(missavResolved)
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
  it('searches by code and imports a MissAV playback link with JavDB magnet and metadata', async () => {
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

    expect(backend.resolveUrl).toHaveBeenCalledWith(MISSISAV_PAGE_URL)
    const items = useLibraryStore().items
    expect(items).toHaveLength(1)
    expect(items[0]?.source).toBe('missav')
    expect(items[0]?.sourceUrl).toBe(MISSISAV_PAGE_URL)
    expect(items[0]?.playbackUrl).toBe(MISSISAV_PLAYBACK_URL)
    expect(items[0]?.downloadUrl).toBe(MAGNET_URI)
    expect(items[0]?.title).toBe('SSIS-348 测试标题')
    expect(items[0]?.coverUrl).toBe(movie.coverUrl)
    expect(items[0]?.images).toEqual(movie.previewImages)
    expect(items[0]?.performers).toEqual(['小倉七海'])
    expect(items[0]?.tags).toContain('JavDB')
    expect(items[0]?.tags).toContain('剧情')
    expect(items[0]?.tags).toContain('视频')
    expect(items[0]?.durationSec).toBe(7200)
    expect(items[0]?.year).toBe(2022)
    expect(items[0]?.description).toContain('https://javdb.com/v/DqZW8')
    expect(items[0]?.description).toContain(MISSISAV_PAGE_URL)
    expect(useToastStore().messages.at(-1)?.message).toContain('已导入资料库')

    click(document.querySelector('[data-vv-javdb-import]'))
    await settle(16)
    expect(useLibraryStore().items).toHaveLength(1)
    expect(backend.resolveUrl).toHaveBeenCalledTimes(1)
    expect(useToastStore().messages.at(-1)?.message).toContain('已经在资料库中')
  })

  it('imports MissAV playback with JavDB magnet and starts a magnet download from the download action', async () => {
    backend.javdbLookup.mockResolvedValue(detailLookup)
    await mountDialog()
    const ui = useUiStore()
    const startDownload = vi.spyOn(ui, 'downloadItem').mockResolvedValue({ ok: true, jobId: 'job-1' })
    ui.openJavdbLookup('SSIS-348')
    await settle()

    click(document.querySelector('[data-vv-javdb-download]'))
    await settle(16)

    expect(backend.resolveUrl).toHaveBeenCalledWith(MISSISAV_PAGE_URL)
    expect(startDownload).toHaveBeenCalledTimes(1)
    const entry = startDownload.mock.calls[0]?.[0]
    expect(entry?.source).toBe('missav')
    expect(entry?.sourceUrl).toBe(MISSISAV_PAGE_URL)
    expect(entry?.playbackUrl).toBe(MISSISAV_PLAYBACK_URL)
    expect(entry?.downloadUrl).toBe(MAGNET_URI)
    expect(useLibraryStore().items).toHaveLength(1)
    expect(useUiStore().javdbOpen).toBe(false)
    expect(useUiStore().queueOpen).toBe(true)
  })

  it('falls back to a JavDB magnet entry when MissAV playback resolution fails', async () => {
    backend.javdbLookup.mockResolvedValue(detailLookup)
    backend.resolveUrl.mockRejectedValueOnce(new Error('MissAV 返回 HTTP 403'))
    await mountDialog()
    const ui = useUiStore()
    ui.openJavdbLookup('SSIS-348')
    await settle()

    click(document.querySelector('[data-vv-javdb-import]'))
    await settle(16)

    const items = useLibraryStore().items
    expect(items).toHaveLength(1)
    expect(items[0]?.source).toBe('magnet')
    expect(items[0]?.sourceUrl).toBe(MAGNET_URI)
    expect(items[0]?.downloadUrl).toBe(MAGNET_URI)
    expect(items[0]?.playbackUrl).toBeUndefined()
    expect(items[0]?.performers).toEqual(['小倉七海'])
    expect(items[0]?.images).toEqual(movie.previewImages)
    expect(useToastStore().messages.at(-1)?.message).toContain('未能获取 MissAV 播放链接')
    expect(useToastStore().messages.at(-1)?.message).toContain('MissAV 返回 HTTP 403')
  })

  it('upgrades a previously imported magnet-only entry with MissAV playback without losing edits', async () => {
    backend.javdbLookup.mockResolvedValue(detailLookup)
    await mountDialog()
    const library = useLibraryStore()
    const oldEntry = library.createItemFromDraft({
      title: '我修改过的标题',
      source: 'magnet',
      sourceUrl: MAGNET_URI,
      downloadUrl: MAGNET_URI,
      images: movie.previewImages,
      performers: movie.performers,
      tags: ['我的标签'],
      description: '我的备注 · JavDB 影片页：https://javdb.com/v/DqZW8',
    })
    library.updateItem(oldEntry.id, { favorite: true })
    const ui = useUiStore()
    ui.openJavdbLookup('SSIS-348')
    await settle()

    click(document.querySelector('[data-vv-javdb-import]'))
    await settle(16)

    expect(backend.resolveUrl).toHaveBeenCalledWith(MISSISAV_PAGE_URL)
    expect(useLibraryStore().items).toHaveLength(1)
    const upgraded = useLibraryStore().items[0]
    expect(upgraded?.id).toBe(oldEntry.id)
    expect(upgraded?.title).toBe('我修改过的标题')
    expect(upgraded?.favorite).toBe(true)
    expect(upgraded?.source).toBe('missav')
    expect(upgraded?.sourceUrl).toBe(MISSISAV_PAGE_URL)
    expect(upgraded?.playbackUrl).toBe(MISSISAV_PLAYBACK_URL)
    expect(upgraded?.downloadUrl).toBe(MAGNET_URI)
    expect(upgraded?.images).toEqual(movie.previewImages)
    expect(upgraded?.performers).toEqual(['小倉七海'])
    expect(upgraded?.tags).toContain('我的标签')
    expect(upgraded?.tags).toContain('JavDB')
    expect(upgraded?.description).toContain('我的备注')
    expect(upgraded?.description).toContain('MissAV 播放页')
    expect(useToastStore().messages.at(-1)?.message).toContain('补充 MissAV 播放链接')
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
  it("splits multiple codes, selects preferred magnets, and batch imports only checked rows", async () => {
    const ssis = testMovie("SSIS-348", 1, [
      testMagnet(1, 1, "SSIS-348 普通"),
      testMagnet(1, 2, "SSIS-348 字幕", { subtitled: true }),
      testMagnet(1, 3, "SSIS-348 高清", { hd: true }),
      testMagnet(1, 4, "SSIS-348 高清字幕", { hd: true, subtitled: true }),
    ])
    const abp = testMovie("ABP-123", 2, [testMagnet(2, 1, "ABP-123 高清", { hd: true })])
    const mide = testMovie("MIDE-456", 3, [
      testMagnet(3, 1, "MIDE-456 普通"),
      testMagnet(3, 2, "MIDE-456 高清", { hd: true }),
    ])
    const byCode = new Map<string, JavdbLookup>([
      ["SSIS-348", matchedLookup(ssis)],
      ["ABP-123", matchedLookup(abp)],
      ["MIDE-456", matchedLookup(mide)],
    ])
    backend.javdbLookup.mockImplementation(async (input: string) => byCode.get(input)!)
    await mountDialog()
    useUiStore().openJavdbLookup()
    await settle()

    const input = document.querySelector("#vv-javdb-query") as HTMLTextAreaElement
    expect(input.tagName).toBe("TEXTAREA")
    setQuery("SSIS-348 ABP-123, MIDE-456\nssis-348")
    await settle(2)
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, bubbles: true, cancelable: true }))
    await settle()
    expect(backend.javdbLookup).not.toHaveBeenCalled()
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }))
    await settle(40)

    expect(backend.javdbLookup.mock.calls.map((call) => call[0])).toEqual(["SSIS-348", "ABP-123", "MIDE-456"])
    expect(byAttr("[data-vv-javdb-batch-item]")).toHaveLength(3)
    expect(batchRow("SSIS-348")?.dataset.status).toBe("ready")
    expect(batchRow("ABP-123")?.dataset.status).toBe("ready")
    expect(batchRow("MIDE-456")?.dataset.status).toBe("ready")
    expect(byAttr("[data-vv-javdb-batch-select]").map((el) => (el as HTMLInputElement).checked)).toEqual([true, true, true])
    expect(document.querySelector("[data-vv-javdb-batch]")?.textContent).toContain("已选 3 / 3")
    const ssisMagnet = batchRow("SSIS-348")?.querySelector("[data-vv-javdb-batch-magnet]") as HTMLSelectElement
    expect(ssisMagnet.selectedIndex).toBe(3)

    const selectAll = document.querySelector("[data-vv-javdb-batch-select-all]") as HTMLInputElement
    setChecked(selectAll, false)
    await nextTick()
    expect(document.querySelector("[data-vv-javdb-batch]")?.textContent).toContain("已选 0 / 3")
    expect((document.querySelector("[data-vv-javdb-batch-import]") as HTMLButtonElement).disabled).toBe(true)
    setChecked(selectAll, true)
    await nextTick()
    expect(document.querySelector("[data-vv-javdb-batch]")?.textContent).toContain("已选 3 / 3")
    const abpCheckbox = batchRow("ABP-123")?.querySelector("[data-vv-javdb-batch-select]") as HTMLInputElement
    setChecked(abpCheckbox, false)
    ssisMagnet.value = "2"
    ssisMagnet.dispatchEvent(new Event("change", { bubbles: true }))
    await nextTick()
    expect(document.querySelector("[data-vv-javdb-batch]")?.textContent).toContain("已选 2 / 3")
    expect(ssisMagnet.selectedIndex).toBe(2)

    click(document.querySelector("[data-vv-javdb-batch-import]"))
    await settle(40)

    expect(backend.resolveUrl.mock.calls.map((call) => call[0])).toEqual([
      "https://missav.ai/en/ssis-348",
      "https://missav.ai/en/mide-456",
    ])
    const items = useLibraryStore().items
    expect(items).toHaveLength(2)
    expect(items.map((item) => item.title).sort()).toEqual(["MIDE-456 测试标题", "SSIS-348 测试标题"].sort())
    expect(items.map((item) => item.downloadUrl).sort()).toEqual([ssis.magnets[2]!.uri, mide.magnets[1]!.uri].sort())
    expect(items.every((item) => item.playbackUrl === MISSISAV_PLAYBACK_URL)).toBe(true)
    expect(batchRow("SSIS-348")?.textContent).toContain("已导入资料库")
    expect(batchRow("MIDE-456")?.textContent).toContain("已导入资料库")
    expect(document.querySelector("[data-vv-javdb-batch-summary]")?.textContent).toContain("成功导入 2 个")
    expect(useToastStore().messages.at(-1)?.message).toContain("批量导入完成")
    expect(byAttr("[data-vv-javdb-batch-select]")).toHaveLength(1)
    expect(document.querySelector("[data-vv-javdb-batch-item='ABP-123']")).toBeTruthy()
    expect((document.querySelector("[data-vv-javdb-batch-import]") as HTMLButtonElement).disabled).toBe(true)
  })

  it("keeps lookup failures, reviews an unresolved candidate, and returns to the same batch", async () => {
    const abpCandidate = testCandidate("ABP-123", 5)
    const abpLookup: JavdbLookup = {
      query: "ABP-123",
      matched: false,
      candidates: [abpCandidate],
      warnings: ["未找到完全匹配的番号"],
    }
    backend.javdbLookup.mockImplementation(async (input: string) => {
      if (input === "SSIS-348") return { query: "SSIS-348", matched: true, movie, candidates: [] }
      if (input === "ABP-123") return abpLookup
      if (input === "MIDE-456") throw new Error("查询服务暂时不可用")
      throw new Error(`unexpected lookup: ${input}`)
    })
    await mountDialog()
    useUiStore().openJavdbLookup()
    await settle()
    setQuery("SSIS-348\nABP-123\nMIDE-456")
    await settle(2)
    click(document.querySelector("[data-vv-javdb-submit]"))
    await settle(40)

    expect(byAttr("[data-vv-javdb-batch-item]")).toHaveLength(3)
    expect(batchRow("SSIS-348")?.dataset.status).toBe("ready")
    expect(batchRow("ABP-123")?.dataset.status).toBe("unresolved")
    expect(batchRow("MIDE-456")?.dataset.status).toBe("error")
    expect(batchRow("ABP-123")?.textContent).toContain("未找到完全匹配的番号，有 1 条候选")
    expect(batchRow("MIDE-456")?.textContent).toContain("查询服务暂时不可用")
    expect(document.querySelector("[data-vv-javdb-batch]")?.textContent).toContain("共 3 个番号，1 个可导入，2 个需要处理")
    expect(byAttr("[data-vv-javdb-batch-select]")).toHaveLength(1)
    expect(byAttr("[data-vv-javdb-batch-review]")).toHaveLength(2)

    click(batchRow("ABP-123")?.querySelector("[data-vv-javdb-batch-review]") ?? null)
    await settle()
    expect(document.querySelector("[data-vv-javdb-batch]")).toBeNull()
    expect(document.querySelector("[data-vv-javdb-candidates]")?.textContent).toContain("ABP-123")
    expect(document.querySelector("[data-vv-javdb-warnings]")?.textContent).toContain("未找到完全匹配")
    expect(document.querySelector("[data-vv-javdb-batch-back]")).toBeTruthy()

    click(document.querySelector("[data-vv-javdb-batch-back]"))
    await settle(2)
    expect(document.querySelector("[data-vv-javdb-batch]")).toBeTruthy()
    expect((document.querySelector("#vv-javdb-query") as HTMLTextAreaElement).value).toBe("SSIS-348\nABP-123\nMIDE-456")
    expect(backend.javdbLookup).toHaveBeenCalledTimes(3)

    click(batchRow("SSIS-348")?.querySelector("[data-vv-javdb-batch-review]") ?? null)
    await settle()
    expect(document.querySelector("[data-vv-javdb-movie]")?.textContent).toContain("测试标题")
    click(document.querySelector("[data-vv-javdb-batch-back]"))
    await settle(2)
    expect(batchRow("ABP-123")?.dataset.status).toBe("unresolved")
    expect(backend.javdbLookup).toHaveBeenCalledTimes(3)
  })

  it("marks a failed batch import for retry and retries only the failed selected row", async () => {
    const ssis = testMovie("SSIS-348", 1, [
      testMagnet(1, 1, "SSIS-348 高清", { hd: true }),
    ])
    const mide = testMovie("MIDE-456", 2, [
      testMagnet(2, 1, "MIDE-456 高清", { hd: true }),
    ])
    const byCode = new Map<string, JavdbLookup>([
      ["SSIS-348", matchedLookup(ssis)],
      ["MIDE-456", matchedLookup(mide)],
    ])
    backend.javdbLookup.mockImplementation(async (input: string) => byCode.get(input)!)
    await mountDialog()
    useUiStore().openJavdbLookup()
    await settle()
    setQuery("SSIS-348, MIDE-456")
    await settle(2)
    click(document.querySelector("[data-vv-javdb-submit]"))
    await settle(40)

    const library = useLibraryStore()
    const originalCreate = library.createItemFromDraft.bind(library)
    let createCalls = 0
    vi.spyOn(library, "createItemFromDraft").mockImplementation((draft) => {
      createCalls += 1
      if (createCalls === 2) throw new Error("模拟写入失败")
      return originalCreate(draft)
    })
    click(document.querySelector("[data-vv-javdb-batch-import]"))
    await settle(40)

    expect(createCalls).toBe(2)
    expect(library.items).toHaveLength(1)
    expect(library.items[0]?.title).toBe("SSIS-348 测试标题")
    expect(batchRow("SSIS-348")?.textContent).toContain("已导入资料库")
    expect(batchRow("MIDE-456")?.textContent).toContain("导入失败：模拟写入失败")
    expect(document.querySelector("[data-vv-javdb-batch-summary]")?.textContent).toContain("1 个导入失败，可重新勾选后重试")
    const retryCheckbox = batchRow("MIDE-456")?.querySelector("[data-vv-javdb-batch-select]") as HTMLInputElement | null
    expect(retryCheckbox).toBeTruthy()
    expect(retryCheckbox?.checked).toBe(true)
    const retryButton = document.querySelector("[data-vv-javdb-batch-import]") as HTMLButtonElement
    expect(retryButton.textContent).toContain("导入选中 1 个")
    expect(retryButton.disabled).toBe(false)

    click(retryButton)
    await settle(40)
    expect(createCalls).toBe(3)
    expect(library.items).toHaveLength(2)
    expect(library.items.map((item) => item.title).sort()).toEqual(["MIDE-456 测试标题", "SSIS-348 测试标题"].sort())
    expect(batchRow("MIDE-456")?.textContent).toContain("已导入资料库")
    expect(document.querySelector("[data-vv-javdb-batch-summary]")?.textContent).toBe("成功导入 1 个")
    expect(useToastStore().messages.at(-1)?.message).toContain("批量导入完成")
    expect(backend.resolveUrl).toHaveBeenCalledTimes(3)
    expect(byAttr("[data-vv-javdb-batch-select]")).toHaveLength(0)
  })
})
