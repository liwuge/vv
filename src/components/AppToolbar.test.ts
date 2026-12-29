import { createApp, nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import AppToolbar from './AppToolbar.vue'

let app: ReturnType<typeof createApp> | null = null
let host: HTMLElement | null = null

async function settle(rounds = 4): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve()
    await nextTick()
  }
}

beforeEach(() => {
  setActivePinia(createPinia())
})

afterEach(() => {
  app?.unmount()
  app = null
  host?.remove()
  host = null
  document.body.innerHTML = ''
})

describe('AppToolbar compact brand and actions', () => {
  it('shows a text-only brand and hides secondary actions behind the overflow menu', async () => {
    host = document.createElement('div')
    document.body.appendChild(host)
    app = createApp(AppToolbar)
    app.use(createPinia())
    app.mount(host)
    await settle()

    const header = document.querySelector('header')
    expect(header).not.toBeNull()
    expect(header?.querySelectorAll('img')).toHaveLength(0)
    expect(header?.textContent).toContain('VV')
    expect(header?.textContent).toContain('媒体资料库')
    expect(header?.textContent).not.toContain('番号查询')
    expect(header?.textContent).not.toContain('新建条目')
    expect(header?.textContent).not.toContain('下载队列')
    expect(header?.querySelector('[data-vv-more-actions]')).not.toBeNull()
    expect([...header!.querySelectorAll('button')].some((button) => button.textContent?.includes('导入链接'))).toBe(true)
  })
})