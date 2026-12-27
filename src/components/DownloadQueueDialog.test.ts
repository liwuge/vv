import { createApp, nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DownloadJob, NetworkInfo } from '@/lib/types'

const backend = vi.hoisted(() => ({
  kind: 'tauri',
  getNetworkInfo: vi.fn(),
  revealPath: vi.fn(),
}))

vi.mock('@/lib/backend', () => ({ getBackend: () => backend }))

import DownloadQueueDialog from './DownloadQueueDialog.vue'
import { useDownloadsStore } from '@/stores/downloads'
import { useUiStore } from '@/stores/ui'

const mounted: Array<{ unmount: () => void; host: HTMLElement }> = []

function makeNetworkInfo(overrides: Partial<NetworkInfo> = {}): NetworkInfo {
  return {
    reachable: true,
    ip: '203.0.113.42',
    region: '中国 广东 深圳 电信',
    latencyMs: 28,
    route: 'system',
    source: 'telegram',
    error: null,
    ...overrides,
  }
}

function makeJob(overrides: Partial<DownloadJob> = {}): DownloadJob {
  return {
    id: 'job-1',
    url: 'https://example.com/video.mp4',
    suggestedName: 'video.mp4',
    source: 'telegram',
    kind: 'http',
    status: 'downloading',
    bytesDownloaded: 0,
    totalBytes: 100 * 1024 * 1024,
    speedBps: 1.5 * 1024 * 1024,
    createdAt: '2026-12-23T00:00:00.000Z',
    updatedAt: '2026-12-23T00:00:00.000Z',
    ...overrides,
  }
}

async function settle(rounds = 5): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve()
    await nextTick()
  }
}

function mountDialog() {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const pinia = createPinia()
  setActivePinia(pinia)
  const app = createApp(DownloadQueueDialog)
  app.use(pinia)
  app.mount(host)
  const record = { unmount: () => app.unmount(), host }
  mounted.push(record)
  return {
    ui: useUiStore(),
    downloads: useDownloadsStore(),
    unmount: () => {
      const index = mounted.indexOf(record)
      if (index >= 0) mounted.splice(index, 1)
      record.unmount()
      record.host.remove()
    },
  }
}

function query(selector: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(selector)
}

function click(selector: string): void {
  const target = query(selector)
  expect(target).not.toBeNull()
  target!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
}

beforeEach(() => {
  backend.getNetworkInfo.mockReset()
  backend.getNetworkInfo.mockResolvedValue(makeNetworkInfo())
  backend.revealPath.mockReset().mockResolvedValue(undefined)
})

afterEach(() => {
  for (const { unmount, host } of mounted.splice(0)) {
    unmount()
    host.remove()
  }
  document.body.innerHTML = ''
  vi.useRealTimers()
})

describe('DownloadQueueDialog network panel', () => {
  it('shows aggregate speed, state, latency, route and region for the downloading job source', async () => {
    const { ui, downloads } = mountDialog()
    downloads.jobs = [
      makeJob({
        id: 'downloading-job',
        source: 'telegram',
        status: 'downloading',
        speedBps: 2 * 1024 * 1024,
        suggestedName: 'first-video.mp4',
      }),
      makeJob({
        id: 'queued-job',
        source: 'missav',
        status: 'queued',
        speedBps: 0.5 * 1024 * 1024,
        suggestedName: 'second-video.mp4',
        createdAt: '2026-12-23T00:00:00.000Z',
      }),
    ]
    backend.getNetworkInfo.mockResolvedValue(makeNetworkInfo({ source: 'telegram' }))

    expect(query('[data-vv-network-panel]')).toBeNull()
    ui.openQueue()
    await settle()

    expect(backend.getNetworkInfo).toHaveBeenCalledTimes(1)
    expect(backend.getNetworkInfo).toHaveBeenCalledWith('telegram')
    expect(query('[data-vv-network-panel]')).not.toBeNull()
    expect(query('[data-vv-network-speed]')?.textContent).toContain('2.5 MB/s')
    expect(query('[data-vv-network-state]')?.textContent).toContain('网络正常')
    expect(query('[data-vv-network-panel]')?.textContent).toContain('延迟 28 ms')
    expect(query('[data-vv-network-route]')?.textContent).toContain('系统')
    expect(query('[data-vv-network-region]')?.textContent).toContain('中国 广东 深圳 电信')
    expect(query('[data-vv-network-panel]')?.textContent).toContain('203.0.113.42')
    expect(query('[data-vv-network-panel]')?.textContent).toContain('myip.ipip.net')
    expect(document.body.textContent).toContain('下载速度 2.0 MB/s')
    expect(document.body.textContent).toContain('下载速度 512 KB/s')

    const liveText = [...document.querySelectorAll('[aria-live]')].map((el) => el.textContent || '')
    expect(liveText.some((text) => text.includes('网络正常'))).toBe(true)
    expect(liveText.every((text) => !text.includes('MB/s'))).toBe(true)
  })

  it('shows 0 B/s and probes active[0] when the active jobs are only queued', async () => {
    const { ui, downloads } = mountDialog()
    downloads.jobs = [makeJob({ id: 'queued-job', source: 'missav', status: 'queued', speedBps: 0 })]
    backend.getNetworkInfo.mockResolvedValue(
      makeNetworkInfo({ source: 'missav', route: 'proxy', latencyMs: 35, region: '日本 东京' }),
    )
    ui.openQueue()
    await settle()

    expect(backend.getNetworkInfo).toHaveBeenCalledWith('missav')
    expect(query('[data-vv-network-speed]')?.textContent).toContain('0 B/s')
    expect(query('[data-vv-network-state]')?.textContent).toContain('网络正常')
    expect(query('[data-vv-network-route]')?.textContent).toContain('代理')
    expect(query('[data-vv-network-region]')?.textContent).toContain('日本 东京')
    expect(document.body.textContent).toContain('下载速度 —')
  })

  it('does not render the panel or probe without active jobs', async () => {
    const { ui, downloads } = mountDialog()
    downloads.jobs = [makeJob({ status: 'completed', speedBps: 0 })]
    ui.openQueue()
    await settle()

    expect(query('[data-vv-network-panel]')).toBeNull()
    expect(backend.getNetworkInfo).not.toHaveBeenCalled()
  })

  it('shows network abnormal and the probe error without hiding the download queue', async () => {
    const { ui, downloads } = mountDialog()
    downloads.jobs = [makeJob({ source: 'web', status: 'downloading' })]
    backend.getNetworkInfo.mockRejectedValueOnce(new Error('网络探测请求超时'))
    ui.openQueue()
    await settle()

    expect(query('[data-vv-network-panel]')).not.toBeNull()
    expect(query('[data-vv-network-state]')?.textContent).toContain('网络异常')
    expect(query('[data-vv-network-error]')?.textContent).toContain('网络探测请求超时')
    expect(query('[data-vv-network-region]')?.textContent).toContain('未知地区')
    expect(document.body.textContent).toContain('video.mp4')
  })

  it('shows network abnormal when the probe reports an unreachable network', async () => {
    const { ui, downloads } = mountDialog()
    downloads.jobs = [makeJob({ source: 'web', status: 'downloading' })]
    backend.getNetworkInfo.mockResolvedValueOnce(
      makeNetworkInfo({
        source: 'web',
        reachable: false,
        ip: null,
        region: null,
        latencyMs: null,
        error: '出口地址不可达',
      }),
    )
    ui.openQueue()
    await settle()

    expect(query('[data-vv-network-state]')?.textContent).toContain('网络异常')
    expect(query('[data-vv-network-error]')?.textContent).toContain('出口地址不可达')
    expect(query('[data-vv-network-panel]')?.textContent).not.toContain('延迟 28 ms')
  })

  it('re-probes on refresh and shows the latest route, latency and region', async () => {
    const { ui, downloads } = mountDialog()
    downloads.jobs = [makeJob({ source: 'telegram', status: 'downloading' })]
    ui.openQueue()
    await settle()
    expect(query('[data-vv-network-region]')?.textContent).toContain('中国 广东 深圳 电信')

    backend.getNetworkInfo.mockResolvedValueOnce(
      makeNetworkInfo({
        source: 'telegram',
        route: 'direct',
        latencyMs: 42,
        region: '中国 北京 联通',
        ip: '198.51.100.7',
      }),
    )
    click('[data-vv-network-refresh]')
    await settle()

    expect(backend.getNetworkInfo).toHaveBeenCalledTimes(2)
    expect(backend.getNetworkInfo).toHaveBeenLastCalledWith('telegram')
    expect(query('[data-vv-network-state]')?.textContent).toContain('网络正常')
    expect(query('[data-vv-network-route]')?.textContent).toContain('直连')
    expect(query('[data-vv-network-region]')?.textContent).toContain('中国 北京 联通')
    expect(query('[data-vv-network-panel]')?.textContent).toContain('延迟 42 ms')
    expect(query('[data-vv-network-panel]')?.textContent).toContain('198.51.100.7')
  })

  it('probes again when the source changes and ignores an outdated response', async () => {
    const { ui, downloads } = mountDialog()
    downloads.jobs = [makeJob({ id: 'telegram-job', source: 'telegram', status: 'downloading' })]
    let resolveFirst!: (info: NetworkInfo) => void
    backend.getNetworkInfo.mockImplementationOnce(
      () => new Promise<NetworkInfo>((resolve) => { resolveFirst = resolve }),
    )
    ui.openQueue()
    await settle()
    expect(backend.getNetworkInfo).toHaveBeenCalledWith('telegram')
    expect(query('[data-vv-network-state]')?.textContent).toContain('检测中')

    backend.getNetworkInfo.mockResolvedValueOnce(
      makeNetworkInfo({ source: 'x', region: '中国 北京 联通', route: 'direct', latencyMs: 42 }),
    )
    downloads.jobs = [makeJob({ id: 'x-job', source: 'x', status: 'downloading' })]
    await settle()

    expect(backend.getNetworkInfo).toHaveBeenCalledTimes(2)
    expect(backend.getNetworkInfo).toHaveBeenLastCalledWith('x')
    expect(query('[data-vv-network-region]')?.textContent).toContain('中国 北京 联通')
    expect(query('[data-vv-network-state]')?.textContent).toContain('网络正常')

    resolveFirst(makeNetworkInfo({ source: 'telegram', region: '中国 广东 深圳 电信' }))
    await settle()
    expect(query('[data-vv-network-region]')?.textContent).toContain('中国 北京 联通')
    expect(query('[data-vv-network-region]')?.textContent).not.toContain('中国 广东 深圳 电信')
  })

  it('polls about every 25 seconds while open and stops on close and unmount', async () => {
    vi.useFakeTimers()
    const dialog = mountDialog()
    dialog.downloads.jobs = [makeJob({ source: 'telegram', status: 'downloading' })]
    dialog.ui.openQueue()
    await settle()
    expect(backend.getNetworkInfo).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(25_000)
    await settle()
    expect(backend.getNetworkInfo).toHaveBeenCalledTimes(2)

    dialog.ui.closeQueue()
    await settle()
    await vi.advanceTimersByTimeAsync(100_000)
    await settle()
    expect(backend.getNetworkInfo).toHaveBeenCalledTimes(2)

    dialog.ui.openQueue()
    await settle()
    expect(backend.getNetworkInfo).toHaveBeenCalledTimes(3)

    dialog.unmount()
    await settle()
    await vi.advanceTimersByTimeAsync(100_000)
    await settle()
    expect(backend.getNetworkInfo).toHaveBeenCalledTimes(3)
  })
})

describe('DownloadQueueDialog job labels', () => {
  it('labels yt-dlp jobs generically instead of calling them X videos', async () => {
    const { ui, downloads } = mountDialog()
    downloads.jobs = [makeJob({ id: 'instagram-job', source: 'instagram', kind: 'ytdlp', status: 'downloading' })]
    ui.openQueue()
    await settle()

    expect(document.body.textContent).toContain('Instagram')
    expect(document.body.textContent).toContain('yt-dlp 下载')
    expect(document.body.textContent).not.toContain('X 视频')
  })

  it('labels Telegram MTProto jobs as Telegram downloads', async () => {
    const { ui, downloads } = mountDialog()
    downloads.jobs = [makeJob({
      id: 'telegram-mtproto-job',
      source: 'telegram',
      kind: 'telegram',
      status: 'downloading',
      suggestedName: 'private-clip.mp4',
    })]
    ui.openQueue()
    await settle()

    expect(document.body.textContent).toContain('private-clip.mp4')
    expect(document.body.textContent).toContain('Telegram 下载')
    expect(document.body.textContent).not.toContain('HTTP 下载')
  })
})
