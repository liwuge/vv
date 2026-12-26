import { mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { MediaItem } from '@/lib/types'
import { createMediaItem } from '@/lib/sources'
import MediaViewer from './MediaViewer.vue'
import { useViewerStore } from '@/stores/viewer'

const images = [
  'https://cdn.example/gallery/one.jpg',
  'https://cdn.example/gallery/two.png',
  'https://cdn.example/gallery/three.webp',
]

let wrapper: VueWrapper | null = null
let pinia: ReturnType<typeof createPinia>
let store: ReturnType<typeof useViewerStore>
let externalButton: HTMLButtonElement | null = null

function makeItem(overrides: Partial<MediaItem> = {}): MediaItem {
  return createMediaItem({
    id: 'gallery-item',
    title: 'Gallery post',
    source: 'instagram',
    sourceUrl: 'https://www.instagram.com/p/gallery-demo/',
    ...overrides,
  })
}

function galleryItem(overrides: Partial<MediaItem> = {}): MediaItem {
  return makeItem({ images, ...overrides })
}

async function settle(rounds = 5): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve()
    await nextTick()
  }
}

function mountViewer(): void {
  wrapper = mount(MediaViewer, { attachTo: document.body, global: { plugins: [pinia] } })
}

function viewerEl(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[data-vv-viewer]')
}

function imageEl(): HTMLImageElement | null {
  return document.querySelector<HTMLImageElement>('[data-vv-viewer-image]')
}

function counterText(): string | undefined {
  return document.querySelector('[data-vv-viewer-counter]')?.textContent?.trim()
}

function click(el: Element | null): void {
  expect(el).not.toBeNull()
  el!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
}

function pressKey(key: string, init: KeyboardEventInit = {}, target: EventTarget = window): void {
  target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }))
}

function pointer(type: 'pointerdown' | 'pointerup' | 'pointercancel', x: number, y: number): void {
  imageEl()!.dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      clientX: x,
      clientY: y,
      pointerId: 1,
      button: 0,
    }),
  )
}

beforeEach(() => {
  pinia = createPinia()
  setActivePinia(pinia)
  store = useViewerStore()
  document.body.style.overflow = ''
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  externalButton?.remove()
  externalButton = null
  document.body.innerHTML = ''
  document.body.style.overflow = ''
})

describe('MediaViewer', () => {
  it('renders the current image, counter, title and accessible dialog', async () => {
    mountViewer()
    expect(viewerEl()).toBeNull()

    store.openImages(galleryItem(), 1)
    await settle()

    const viewer = viewerEl()
    expect(viewer).not.toBeNull()
    expect(viewer?.getAttribute('role')).toBe('dialog')
    expect(viewer?.getAttribute('aria-modal')).toBe('true')
    expect(viewer?.getAttribute('aria-label')).toContain('Gallery post')
    expect(viewer?.className).toContain('fixed')
    expect(viewer?.className).toContain('inset-0')
    expect(viewer?.className).toContain('z-[130]')
    expect(viewer?.className).toContain('pointer-events-auto')
    expect(viewer?.className).toContain('bg-black')
    expect(viewer?.className).toContain('h-screen')
    expect(viewer?.className).toContain('w-screen')
    expect(viewer?.textContent).toContain('Gallery post')

    const image = imageEl()
    expect(image?.getAttribute('src')).toBe(images[1])
    expect(image?.getAttribute('alt')).toContain('Gallery post')
    expect(image?.getAttribute('alt')).toContain('2')
    expect(image?.className).toContain('object-contain')
    expect(image?.className).toContain('max-h-full')
    expect(image?.className).toContain('max-w-full')

    expect(counterText()).toBe('2 / 3')
    expect(document.querySelector('[data-vv-viewer-close]')).not.toBeNull()
    expect(document.querySelector('[data-vv-viewer-prev]')?.getAttribute('aria-label')).toBe('上一张')
    expect(document.querySelector('[data-vv-viewer-next]')?.getAttribute('aria-label')).toBe('下一张')
    expect(viewer?.textContent).not.toContain('下载')
  })

  it('navigates with the on-screen buttons and hides arrows for a single image', async () => {
    mountViewer()
    store.openImages(galleryItem())
    await settle()

    click(document.querySelector('[data-vv-viewer-next]'))
    await settle()
    expect(store.index).toBe(1)
    expect(imageEl()?.getAttribute('src')).toBe(images[1])
    expect(counterText()).toBe('2 / 3')

    click(document.querySelector('[data-vv-viewer-prev]'))
    await settle()
    expect(store.index).toBe(0)
    expect(imageEl()?.getAttribute('src')).toBe(images[0])

    click(document.querySelector('[data-vv-viewer-prev]'))
    await settle()
    expect(store.index).toBe(2)

    store.openImages(makeItem({ id: 'single-image', images: [images[0]] }))
    await settle()
    expect(document.querySelector('[data-vv-viewer-prev]')).toBeNull()
    expect(document.querySelector('[data-vv-viewer-next]')).toBeNull()
    expect(counterText()).toBe('1 / 1')
    expect(imageEl()?.getAttribute('src')).toBe(images[0])
  })

  it('switches images with ArrowLeft/ArrowRight and closes with Escape', async () => {
    mountViewer()
    store.openImages(galleryItem())
    await settle()

    pressKey('ArrowRight')
    await settle()
    expect(store.index).toBe(1)
    expect(counterText()).toBe('2 / 3')

    pressKey('ArrowLeft')
    await settle()
    expect(store.index).toBe(0)
    expect(imageEl()?.getAttribute('src')).toBe(images[0])

    pressKey('Escape')
    await settle()
    expect(store.open).toBe(false)
    expect(viewerEl()).toBeNull()
  })

  it('ignores keyboard shortcuts coming from editable fields', async () => {
    mountViewer()
    store.openImages(galleryItem())
    await settle()

    const input = document.createElement('input')
    document.body.appendChild(input)
    input.focus()

    pressKey('ArrowRight', {}, input)
    await settle()
    expect(store.index).toBe(0)

    pressKey('Escape', {}, input)
    await settle()
    expect(store.open).toBe(true)
    expect(viewerEl()).not.toBeNull()

    input.blur()
    pressKey('ArrowRight')
    await settle()
    expect(store.index).toBe(1)
  })

  it('keeps Escape inside the viewer instead of closing the detail dialog underneath', async () => {
    mountViewer()
    store.openImages(galleryItem())
    await settle()

    let dialogEscapes = 0
    const dialogHandler = (): void => {
      dialogEscapes += 1
    }
    document.addEventListener('keydown', dialogHandler)
    window.addEventListener('keydown', dialogHandler)
    pressKey('Escape', {}, document.body)
    await settle()
    document.removeEventListener('keydown', dialogHandler)
    window.removeEventListener('keydown', dialogHandler)

    expect(dialogEscapes).toBe(0)
    expect(store.open).toBe(false)
  })

  it('swipes left for next and right for prev, ignoring small drags', async () => {
    mountViewer()
    store.openImages(galleryItem())
    await settle()

    expect(imageEl()?.parentElement?.className).toContain('touch-none')

    pointer('pointerdown', 300, 120)
    pointer('pointerup', 200, 120)
    await settle()
    expect(store.index).toBe(1)
    expect(imageEl()?.getAttribute('src')).toBe(images[1])

    pointer('pointerdown', 100, 120)
    pointer('pointerup', 220, 120)
    await settle()
    expect(store.index).toBe(0)

    pointer('pointerdown', 200, 120)
    pointer('pointerup', 180, 120)
    await settle()
    expect(store.index).toBe(0)

    pointer('pointerdown', 300, 100)
    pointer('pointerup', 100, 400)
    await settle()
    expect(store.index).toBe(0)
  })

  it('locks body scroll, focuses the close button, then restores focus on close', async () => {
    externalButton = document.createElement('button')
    externalButton.textContent = 'open gallery'
    document.body.appendChild(externalButton)
    externalButton.focus()
    document.body.style.overflow = 'auto'

    mountViewer()
    store.openImages(galleryItem(), 1)
    await settle()

    expect(document.body.style.overflow).toBe('hidden')
    const closeButton = document.querySelector<HTMLButtonElement>('[data-vv-viewer-close]')
    expect(document.activeElement).toBe(closeButton)

    click(closeButton)
    await settle()

    expect(store.open).toBe(false)
    expect(store.item).toBeNull()
    expect(store.images).toEqual([])
    expect(store.index).toBe(0)
    expect(viewerEl()).toBeNull()
    expect(document.body.style.overflow).toBe('auto')
    expect(document.activeElement).toBe(externalButton)

    store.openImages(galleryItem())
    await settle()
    pressKey('Escape')
    await settle()
    expect(viewerEl()).toBeNull()
    expect(document.activeElement).toBe(externalButton)
  })

  it('removes the window keydown listener and unlocks scroll on unmount', async () => {
    mountViewer()
    store.openImages(galleryItem())
    await settle()
    expect(document.body.style.overflow).toBe('hidden')

    wrapper?.unmount()
    wrapper = null

    expect(document.body.style.overflow).toBe('')
    pressKey('ArrowRight')
    await settle()
    expect(store.index).toBe(0)
  })

  it('rotates an image clockwise and counter-clockwise with the button and R shortcuts', async () => {
    mountViewer()
    store.openImages(galleryItem(), 1)
    await settle()

    const root = viewerEl()!
    Object.defineProperty(root, 'clientWidth', { configurable: true, value: 1440 })
    Object.defineProperty(root, 'clientHeight', { configurable: true, value: 900 })
    window.dispatchEvent(new Event('resize'))
    await settle()

    click(document.querySelector('[data-vv-viewer-rotate]'))
    await settle()
    expect(imageEl()?.style.transform).toBe('rotate(90deg)')
    expect(imageEl()?.style.maxWidth).toBe('900px')
    expect(imageEl()?.style.maxHeight).toBe('1440px')
    expect(document.querySelector('[data-vv-viewer-rotate]')?.textContent).toContain('90°')

    pressKey('r')
    await settle()
    expect(imageEl()?.style.transform).toBe('rotate(180deg)')

    pressKey('r', { shiftKey: true })
    await settle()
    expect(imageEl()?.style.transform).toBe('rotate(90deg)')
    pressKey('r', { shiftKey: true })
    await settle()
    expect(imageEl()?.style.transform).toBe('rotate(0deg)')
    pressKey('r', { shiftKey: true })
    await settle()
    expect(imageEl()?.style.transform).toBe('rotate(270deg)')

    click(document.querySelector('[data-vv-viewer-rotate]'))
    await settle()
    expect(imageEl()?.style.transform).toBe('rotate(0deg)')
    expect(document.querySelector('[data-vv-viewer-rotate]')?.textContent).not.toContain('°')
  })

  it('resets image rotation when navigating and reopening the viewer', async () => {
    mountViewer()
    store.openImages(galleryItem(), 0)
    await settle()
    click(document.querySelector('[data-vv-viewer-rotate]'))
    await settle()
    expect(imageEl()?.style.transform).toBe('rotate(90deg)')

    click(document.querySelector('[data-vv-viewer-next]'))
    await settle()
    expect(store.index).toBe(1)
    expect(imageEl()?.style.transform).toBe('rotate(0deg)')
    expect(imageEl()?.style.maxWidth).toBe('')

    click(document.querySelector('[data-vv-viewer-rotate]'))
    await settle()
    expect(imageEl()?.style.transform).toBe('rotate(90deg)')
    store.close()
    await settle()
    store.openImages(galleryItem(), 0)
    await settle()
    expect(imageEl()?.style.transform).toBe('rotate(0deg)')
  })

  it('switches between gallery image URLs and the item source URL', async () => {
    mountViewer()
    store.openImages(galleryItem(), 1)
    await settle()

    const mediaButton = document.querySelector<HTMLButtonElement>('[data-vv-viewer-address-media]')!
    const sourceButton = document.querySelector<HTMLButtonElement>('[data-vv-viewer-address-source]')!
    expect(mediaButton.getAttribute('aria-pressed')).toBe('true')
    expect(sourceButton.getAttribute('aria-pressed')).toBe('false')
    expect(sourceButton.disabled).toBe(false)

    click(document.querySelector('[data-vv-viewer-rotate]'))
    await settle()
    expect(imageEl()?.style.transform).toBe('rotate(90deg)')

    click(sourceButton)
    await settle()
    expect(sourceButton.getAttribute('aria-pressed')).toBe('true')
    expect(mediaButton.getAttribute('aria-pressed')).toBe('false')
    expect(imageEl()?.getAttribute('src')).toBe('https://www.instagram.com/p/gallery-demo/')
    expect(imageEl()?.getAttribute('alt')).toContain('来源地址')
    expect(counterText()).toBe('来源地址')
    expect(imageEl()?.style.transform).toBe('rotate(0deg)')
    expect(document.querySelector('[data-vv-viewer-prev]')).toBeNull()
    expect(document.querySelector('[data-vv-viewer-next]')).toBeNull()

    pressKey('ArrowRight')
    await settle()
    expect(store.index).toBe(1)

    click(mediaButton)
    await settle()
    expect(mediaButton.getAttribute('aria-pressed')).toBe('true')
    expect(imageEl()?.getAttribute('src')).toBe(images[1])
    expect(counterText()).toBe('2 / 3')
    expect(document.querySelector('[data-vv-viewer-next]')).not.toBeNull()

    click(sourceButton)
    await settle()
    store.close()
    await settle()
    store.openImages(galleryItem(), 0)
    await settle()
    expect(document.querySelector('[data-vv-viewer-address-media]')?.getAttribute('aria-pressed')).toBe('true')
    expect(imageEl()?.getAttribute('src')).toBe(images[0])
  })

  it('disables the source URL option when the item has no source address', async () => {
    mountViewer()
    store.openImages(galleryItem({ sourceUrl: '' }), 0)
    await settle()

    const mediaButton = document.querySelector<HTMLButtonElement>('[data-vv-viewer-address-media]')!
    const sourceButton = document.querySelector<HTMLButtonElement>('[data-vv-viewer-address-source]')!
    expect(sourceButton.disabled).toBe(true)
    expect(sourceButton.getAttribute('title')).toContain('没有保存来源地址')
    click(sourceButton)
    await settle()

    expect(mediaButton.getAttribute('aria-pressed')).toBe('true')
    expect(counterText()).toBe('1 / 3')
    expect(imageEl()?.getAttribute('src')).toBe(images[0])
  })
})
