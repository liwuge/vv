import { createApp, nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, describe, expect, it, vi } from 'vitest'

const backend = vi.hoisted(() => ({ kind: 'tauri' as const }))
vi.mock('@/lib/backend', () => ({ getBackend: () => backend }))

import ImportProgressBar from './ImportProgressBar.vue'
import { useImportStore } from '@/stores/import'
import { useUiStore } from '@/stores/ui'

let cleanup: (() => void) | null = null

async function settle(rounds = 6): Promise<void> {
  for (let index = 0; index < rounds; index += 1) {
    await Promise.resolve()
    await nextTick()
  }
}

function mountBar(): void {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const pinia = createPinia()
  setActivePinia(pinia)
  const app = createApp(ImportProgressBar)
  app.use(pinia)
  app.mount(host)
  cleanup = () => {
    app.unmount()
    host.remove()
  }
}

afterEach(() => {
  cleanup?.()
  cleanup = null
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('ImportProgressBar', () => {
  it('shows live progress, exposes a progressbar and opens the import dialog on click', async () => {
    mountBar()
    const importJob = useImportStore()
    const ui = useUiStore()
    expect(document.querySelector('[data-vv-import-progress-region]')).toBeNull()

    importJob.$patch({ phase: 'running', total: 27, done: 6 })
    await settle()
    expect(document.querySelector('[data-vv-import-progress-region]')).not.toBeNull()
    expect(document.querySelector('[data-vv-import-summary]')?.textContent).toContain('正在导入 6 / 27…')

    const progressbar = document.querySelector('[role="progressbar"]') as HTMLElement
    expect(progressbar.getAttribute('aria-label')).toBe('导入进度 6 / 27')
    expect(progressbar.getAttribute('aria-valuemin')).toBe('0')
    expect(progressbar.getAttribute('aria-valuemax')).toBe('27')
    expect(progressbar.getAttribute('aria-valuenow')).toBe('6')
    expect((document.querySelector('[data-vv-import-progress-bar]') as HTMLElement).style.width).toBe('22%')
    expect(document.querySelector('[data-vv-import-dismiss]')).toBeNull()

    ;(document.querySelector('[data-vv-import-progress]') as HTMLElement).click()
    await settle()
    expect(ui.importOpen).toBe(true)
  })

  it('shows the finished summary with failures and dismisses the progress notice', async () => {
    mountBar()
    const importJob = useImportStore()
    expect(useUiStore().importOpen).toBe(false)
    importJob.$patch({
      phase: 'completed',
      imported: 2,
      duplicateCount: 1,
      failures: [
        { link: 'https://example.com/a', message: '解析失败：超时' },
        { link: 'https://example.com/b', message: '解析失败：超时' },
      ],
    })
    await settle()
    expect(document.querySelector('[data-vv-import-summary]')?.textContent).toContain(
      '导入结束：已添加 2 个项目，跳过 1 条已有链接，2 条未导入',
    )
    expect(document.querySelector('[role="progressbar"]')).toBeNull()

    ;(document.querySelector('[data-vv-import-dismiss]') as HTMLElement).click()
    await settle()
    expect(document.querySelector('[data-vv-import-progress-region]')).toBeNull()
    expect(importJob.phase).toBe('idle')
    expect(importJob.failures).toEqual([])
  })

  it('shows a fatal error summary and hides completed runs without failures', async () => {
    mountBar()
    const importJob = useImportStore()
    const ui = useUiStore()
    importJob.$patch({ phase: 'failed', error: '解析队列中断', input: 'https://example.com/a' })
    await settle()
    expect(document.querySelector('[data-vv-import-summary]')?.textContent).toContain('导入失败：解析队列中断')

    ;(document.querySelector('[data-vv-import-progress]') as HTMLElement).click()
    await settle()
    expect(ui.importOpen).toBe(true)

    importJob.$patch({ phase: 'completed', imported: 3, duplicateCount: 0, failures: [] })
    await settle()
    expect(document.querySelector('[data-vv-import-progress-region]')).toBeNull()
  })
})
