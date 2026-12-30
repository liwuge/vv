import { defineComponent, h, nextTick } from 'vue'
import { mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MediaItem } from '@/lib/types'
import { createMediaItem } from '@/lib/sources'
import VirtualMediaGrid from './VirtualMediaGrid.vue'

const GRID_OFFSET = 120
const VIEWPORT_HEIGHT = 600
const CONTAINER_WIDTH = 1024

const CardStub = defineComponent({
  name: 'MediaCard',
  props: { item: { type: Object, required: true }, downloading: Boolean, progress: Number },
  setup(props) {
    return () => h('div', { 'data-media-card': (props.item as MediaItem).id })
  },
})

function makeItems(count: number): MediaItem[] {
  return Array.from({ length: count }, (_, index) =>
    createMediaItem({
      id: `item-${index}`,
      title: `Item ${index}`,
      source: 'web',
      sourceUrl: `https://example.com/${index}`,
    }),
  )
}

function domRect(partial: Partial<DOMRect> = {}): DOMRect {
  const rect = { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, ...partial }
  return { ...rect, toJSON: () => rect } as DOMRect
}

let frameQueue: FrameRequestCallback[] = []
let wrapper: VueWrapper | null = null
let scroller: HTMLElement | null = null

function flushFrames(): void {
  const pending = frameQueue
  frameQueue = []
  for (const callback of pending) callback(0)
}

function cardIds(): string[] {
  const root = wrapper?.element as HTMLElement | null
  const cards = root ? root.querySelectorAll<HTMLElement>('[data-media-card]') : []
  return Array.from(cards).map((node) => node.getAttribute('data-media-card') ?? '')
}

function scrollTo(top: number): void {
  scroller!.scrollTop = top
  scroller!.dispatchEvent(new Event('scroll'))
  flushFrames()
}

beforeEach(() => {
  setActivePinia(createPinia())
  frameQueue = []
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
    frameQueue.push(callback)
    return frameQueue.length
  })
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {})
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  scroller?.remove()
  scroller = null
  vi.restoreAllMocks()
})

describe('VirtualMediaGrid', () => {
  it('renders only on-screen rows, keeps full scroll height, and updates as the scroller moves', async () => {
    const items = makeItems(30)
    scroller = document.createElement('div')
    scroller.setAttribute('data-vv-scroll-region', '')
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: VIEWPORT_HEIGHT })
    vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue(
      domRect({ right: CONTAINER_WIDTH, bottom: VIEWPORT_HEIGHT, width: CONTAINER_WIDTH, height: VIEWPORT_HEIGHT }),
    )
    document.body.appendChild(scroller)

    wrapper = mount(VirtualMediaGrid, {
      props: { items },
      attachTo: scroller,
      global: { stubs: { MediaCard: CardStub } },
    })
    await nextTick()
    const root = wrapper.element as HTMLElement
    vi.spyOn(root, 'getBoundingClientRect').mockImplementation(() => {
      const top = GRID_OFFSET - (scroller?.scrollTop ?? 0)
      return domRect({ top, width: CONTAINER_WIDTH, height: 2002.25, bottom: top + 2002.25 })
    })

    // The grid starts 120px below the top of the scroll content. At scrollTop
    // 0 the viewport covers rows 0-2; rows below it are never rendered.
    window.dispatchEvent(new Event('resize'))
    flushFrames()
    await nextTick()
    expect(cardIds()).toEqual(items.slice(0, 9).map((item) => item.id))
    expect(parseFloat(root.style.height)).toBeCloseTo(2002.25)
    expect(root.querySelector('[data-vv-library-grid]')?.getAttribute('style')).toContain('translateY(0px)')

    // Scrolling down shows only rows 1-4, dropping row 0 from the DOM.
    scrollTo(500)
    await nextTick()
    expect(cardIds()).toEqual(items.slice(3, 15).map((item) => item.id))
    expect(root.querySelector('[data-vv-library-grid]')?.getAttribute('style')).toContain('translateY(201.625px)')

    // A far window includes the partial final row without exceeding the catalog.
    scrollTo(1339.75)
    await nextTick()
    expect(cardIds()).toEqual(items.slice(18, 30).map((item) => item.id))

    // Scrolled past the last row renders no cards but keeps the virtual height.
    scrollTo(2400)
    await nextTick()
    expect(cardIds()).toEqual([])
    expect(root.querySelector('[data-vv-library-grid]')).toBeNull()
    expect(parseFloat(root.style.height)).toBeCloseTo(2002.25)
  })

  it('reflows the visible rows and total height when the column width changes', async () => {
    const items = makeItems(30)
    scroller = document.createElement('div')
    scroller.setAttribute('data-vv-scroll-region', '')
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: VIEWPORT_HEIGHT })
    vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue(
      domRect({ right: CONTAINER_WIDTH, bottom: VIEWPORT_HEIGHT, width: CONTAINER_WIDTH, height: VIEWPORT_HEIGHT }),
    )
    document.body.appendChild(scroller)

    wrapper = mount(VirtualMediaGrid, {
      props: { items },
      attachTo: scroller,
      global: { stubs: { MediaCard: CardStub } },
    })
    await nextTick()
    const root = wrapper.element as HTMLElement
    vi.spyOn(root, 'getBoundingClientRect').mockImplementation(() => {
      const top = GRID_OFFSET - (scroller?.scrollTop ?? 0)
      const height = Number.parseFloat(root.style.height) || 2002.25
      return domRect({ top, width: CONTAINER_WIDTH, height, bottom: top + height })
    })
    window.dispatchEvent(new Event('resize'))
    flushFrames()
    await nextTick()
    expect(cardIds()).toEqual(items.slice(0, 9).map((item) => item.id))

    // Larger minimum width changes 3 columns into 2 and taller 16:9 cards.
    await wrapper.setProps({ minColumnWidth: 340 })
    await nextTick()
    await nextTick()
    const wideGrid = root.querySelector<HTMLElement>('[data-vv-library-grid]')
    expect(wideGrid?.style.gridTemplateColumns).toBe('repeat(2, minmax(0, 1fr))')
    expect(cardIds()).toEqual(items.slice(0, 4).map((item) => item.id))
    expect(parseFloat(root.style.height)).toBeCloseTo(4470.0625)

    // Smaller minimum width changes to 4 columns, showing more cards and less scroll height.
    await wrapper.setProps({ minColumnWidth: 200 })
    await nextTick()
    await nextTick()
    const denseGrid = root.querySelector<HTMLElement>('[data-vv-library-grid]')
    expect(denseGrid?.style.gridTemplateColumns).toBe('repeat(4, minmax(0, 1fr))')
    expect(cardIds()).toEqual(items.slice(0, 16).map((item) => item.id))
    expect(parseFloat(root.style.height)).toBeCloseTo(1209.75)
  })
})
