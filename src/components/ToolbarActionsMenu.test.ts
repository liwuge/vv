import { createApp, nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import ToolbarActionsMenu from './ToolbarActionsMenu.vue'
import { useUiStore } from '@/stores/ui'

let app: ReturnType<typeof createApp> | null = null
let host: HTMLElement | null = null

async function settle(rounds = 6): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve()
    await nextTick()
  }
}

async function mountMenu(): Promise<void> {
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(ToolbarActionsMenu)
  app.use(createPinia())
  app.mount(host)
  await settle()
  const trigger = document.querySelector<HTMLButtonElement>('[data-vv-more-actions]')
  if (!trigger) throw new Error('missing more actions trigger')
  trigger.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  await settle()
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

describe('ToolbarActionsMenu', () => {
  it('moves the six header actions into one overflow menu', async () => {
    await mountMenu()
    expect(document.querySelector('[data-vv-more-actions]')).not.toBeNull()
    const actions = [...document.querySelectorAll<HTMLElement>('[data-vv-more-action]')]
    expect(actions.map((el) => el.dataset.vvMoreAction)).toEqual(['javdb', 'new', 'queue', 'batch', 'dedup', 'edit'])
    expect(actions.map((el) => el.textContent?.trim())).toEqual(['番号查询', '新建条目', '下载队列', '批量管理', '去重', '编辑资源'])
  })

  it('closes the menu and opens the chosen panel', async () => {
    await mountMenu()
    const ui = useUiStore()
    const queue = document.querySelector<HTMLElement>('[data-vv-more-action="queue"]')
    if (!queue) throw new Error('missing queue menu item')
    queue.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    await settle()
    expect(ui.queueOpen).toBe(true)

    const trigger = document.querySelector<HTMLButtonElement>('[data-vv-more-actions]')
    trigger?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    await settle()
    const batch = document.querySelector<HTMLElement>('[data-vv-more-action="batch"]')
    batch?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    await settle()
    expect(ui.batchMode).toBe(true)
  })
})