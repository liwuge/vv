import { createApp, nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import LibraryHeader from './LibraryHeader.vue'
import { useUiStore } from '@/stores/ui'

let app: ReturnType<typeof createApp> | null = null
let host: HTMLElement | null = null

async function settle(rounds = 4): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve()
    await nextTick()
  }
}

async function mountHeader(): Promise<void> {
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(LibraryHeader)
  app.use(createPinia())
  app.mount(host)
  await settle()
}

function click(target: Element | null): void {
  if (!target) throw new Error('expected clickable element')
  target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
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

describe('LibraryHeader compact controls', () => {
  it('uses a single sort select and keeps old action buttons out of the header', async () => {
    await mountHeader()
    const ui = useUiStore()

    const select = document.querySelector<HTMLSelectElement>('[data-vv-sort-select]')
    expect(select).not.toBeNull()
    expect(document.querySelector('[data-vv-sort-direction]')).not.toBeNull()
    expect(document.querySelector('[data-vv-sort-option]')).toBeNull()
    expect(document.querySelector('[data-vv-dedup-open]')).toBeNull()
    expect(document.querySelector('[data-vv-resource-edit]')).toBeNull()
    expect(document.querySelector('[data-vv-batch-toggle]')).toBeNull()
    expect(document.body.textContent).not.toContain('批量管理')
    expect(document.body.textContent).not.toContain('编辑资源')

    select!.value = 'title'
    select!.dispatchEvent(new Event('change', { bubbles: true }))
    await settle()
    expect(ui.filters.sort).toBe('title')

    const direction = ui.filters.sortDirection
    click(document.querySelector('[data-vv-sort-direction]'))
    await settle()
    expect(ui.filters.sortDirection).not.toBe(direction)
  })

  it('shows only an exit button during batch mode and no permanent batch trigger', async () => {
    await mountHeader()
    const ui = useUiStore()

    ui.toggleBatchMode()
    await settle()
    const exit = document.querySelector<HTMLButtonElement>('[data-vv-batch-toggle]')
    expect(exit).not.toBeNull()
    expect(exit?.textContent).toContain('退出批量')
    expect(document.querySelector('[data-vv-sort-select]')).not.toBeNull()

    click(exit)
    await settle()
    expect(ui.batchMode).toBe(false)
    expect(document.querySelector('[data-vv-batch-toggle]')).toBeNull()
  })
})