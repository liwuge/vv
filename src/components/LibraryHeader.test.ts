import { createApp, nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import LibraryHeader from './LibraryHeader.vue'
import { useUiStore } from '@/stores/ui'
import {
  THUMBNAIL_SIZE_DEFAULT,
  THUMBNAIL_SIZE_MAX,
  THUMBNAIL_SIZE_MIN,
  THUMBNAIL_SIZE_STEP,
  THUMBNAIL_SIZE_STORAGE_KEY,
  setThumbnailSize,
  thumbnailMinWidth,
} from '@/composables/useThumbnailSize'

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
  window.localStorage.clear()
  setThumbnailSize(THUMBNAIL_SIZE_DEFAULT)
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

  it('resizes thumbnails with the slider and -/+ buttons and remembers the choice', async () => {
    await mountHeader()
    const slider = document.querySelector<HTMLInputElement>('[data-vv-thumbnail-slider]')
    const smaller = document.querySelector<HTMLButtonElement>('[data-vv-thumbnail-smaller]')
    const larger = document.querySelector<HTMLButtonElement>('[data-vv-thumbnail-larger]')
    expect(slider).not.toBeNull()
    expect(smaller).not.toBeNull()
    expect(larger).not.toBeNull()
    expect(slider!.min).toBe(String(THUMBNAIL_SIZE_MIN))
    expect(slider!.max).toBe(String(THUMBNAIL_SIZE_MAX))
    expect(slider!.step).toBe(String(THUMBNAIL_SIZE_STEP))
    expect(slider!.value).toBe(String(THUMBNAIL_SIZE_DEFAULT))
    expect(slider!.getAttribute('aria-label')).toBe('缩略图大小')
    expect(slider!.getAttribute('aria-valuetext')).toBe(`${THUMBNAIL_SIZE_DEFAULT} 像素`)
    expect(smaller!.getAttribute('aria-label')).toBe('缩小缩略图')
    expect(larger!.getAttribute('aria-label')).toBe('放大缩略图')
    expect(thumbnailMinWidth.value).toBe(THUMBNAIL_SIZE_DEFAULT)

    click(larger)
    await settle()
    expect(thumbnailMinWidth.value).toBe(THUMBNAIL_SIZE_DEFAULT + THUMBNAIL_SIZE_STEP)
    expect(slider!.value).toBe(String(THUMBNAIL_SIZE_DEFAULT + THUMBNAIL_SIZE_STEP))
    expect(window.localStorage.getItem(THUMBNAIL_SIZE_STORAGE_KEY)).toBe(
      String(THUMBNAIL_SIZE_DEFAULT + THUMBNAIL_SIZE_STEP),
    )

    slider!.value = String(THUMBNAIL_SIZE_DEFAULT + THUMBNAIL_SIZE_STEP * 4 - 5)
    slider!.dispatchEvent(new Event('input', { bubbles: true }))
    await settle()
    expect(thumbnailMinWidth.value).toBe(THUMBNAIL_SIZE_DEFAULT + THUMBNAIL_SIZE_STEP * 4)
    expect(slider!.getAttribute('aria-valuetext')).toBe(
      `${THUMBNAIL_SIZE_DEFAULT + THUMBNAIL_SIZE_STEP * 4} 像素`,
    )
    expect(window.localStorage.getItem(THUMBNAIL_SIZE_STORAGE_KEY)).toBe(
      String(THUMBNAIL_SIZE_DEFAULT + THUMBNAIL_SIZE_STEP * 4),
    )

    click(smaller)
    await settle()
    expect(thumbnailMinWidth.value).toBe(THUMBNAIL_SIZE_DEFAULT + THUMBNAIL_SIZE_STEP * 3)

    setThumbnailSize(THUMBNAIL_SIZE_MIN)
    await settle()
    expect(smaller!.disabled).toBe(true)
    expect(larger!.disabled).toBe(false)
    expect(slider!.value).toBe(String(THUMBNAIL_SIZE_MIN))

    setThumbnailSize(THUMBNAIL_SIZE_MAX)
    await settle()
    expect(smaller!.disabled).toBe(false)
    expect(larger!.disabled).toBe(true)
    expect(slider!.value).toBe(String(THUMBNAIL_SIZE_MAX))
  })
})
