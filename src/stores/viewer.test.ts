import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { MediaItem } from '@/lib/types'
import { createMediaItem } from '@/lib/sources'
import { useViewerStore } from './viewer'

const gallery = [
  'https://cdn.example/gallery/one.jpg',
  'https://cdn.example/gallery/two.png',
  'https://cdn.example/gallery/three.webp',
]

function makeItem(overrides: Partial<MediaItem> = {}): MediaItem {
  return createMediaItem({
    id: 'gallery-item',
    title: 'Gallery post',
    source: 'instagram',
    sourceUrl: 'https://www.instagram.com/p/gallery-demo/',
    ...overrides,
  })
}

beforeEach(() => {
  setActivePinia(createPinia())
})

describe('viewer store', () => {
  it('opens item.images and keeps only http(s) urls', () => {
    const store = useViewerStore()
    const item = makeItem()
    // createMediaItem already sanitizes images, so inject invalid entries directly.
    const mixed = { ...item, images: ['data:image/png;base64,xx', gallery[0], '/local/file.jpg', gallery[1], gallery[2]] }

    store.openImages(mixed, 1)

    expect(store.open).toBe(true)
    expect(store.item).toEqual(mixed)
    expect(store.images).toEqual([gallery[0], gallery[1], gallery[2]])
    expect(store.index).toBe(1)
  })

  it('falls back to the cover for image-only media', () => {
    const store = useViewerStore()
    const item = makeItem({
      id: 'image-only',
      title: 'Photo only',
      tags: ['图片'],
      coverUrl: 'https://cdn.example/gallery/cover.jpg',
    })

    store.openImages(item)

    expect(store.open).toBe(true)
    expect(store.images).toEqual(['https://cdn.example/gallery/cover.jpg'])
    expect(store.index).toBe(0)
  })

  it('does not open when there is no usable image', () => {
    const store = useViewerStore()
    const video = makeItem({
      id: 'video-item',
      playbackUrl: 'https://cdn.example/video.mp4',
      coverUrl: 'https://cdn.example/gallery/cover.jpg',
    })

    store.openImages(video)
    expect(store.open).toBe(false)
    expect(store.item).toBeNull()
    expect(store.images).toEqual([])

    store.openImages(makeItem({ id: 'empty', title: 'Empty', tags: [] }))
    expect(store.open).toBe(false)

    const invalidOnly = { ...makeItem({ id: 'invalid', title: 'Invalid', tags: ['图片'] }), images: ['javascript:alert(1)', 'data:image/png;base64,xx'] }
    store.openImages(invalidOnly)
    expect(store.open).toBe(false)
    expect(store.images).toEqual([])
  })

  it('cycles next and prev and clamps goTo', () => {
    const store = useViewerStore()
    store.openImages(makeItem({ images: gallery }))

    expect(store.index).toBe(0)
    store.prev()
    expect(store.index).toBe(2)
    store.next()
    expect(store.index).toBe(0)
    store.next()
    expect(store.index).toBe(1)

    store.goTo(2)
    expect(store.index).toBe(2)
    store.goTo(99)
    expect(store.index).toBe(2)
    store.goTo(-5)
    expect(store.index).toBe(0)
    store.goTo(Number.NaN)
    expect(store.index).toBe(0)
  })

  it('clamps the initial startIndex', () => {
    const store = useViewerStore()
    store.openImages(makeItem({ images: gallery }), 99)
    expect(store.index).toBe(2)
    store.openImages(makeItem({ images: gallery }), -3)
    expect(store.index).toBe(0)
    store.openImages(makeItem({ images: gallery }), Number.NaN)
    expect(store.index).toBe(0)
  })

  it('clears everything on close and ignores navigation afterwards', () => {
    const store = useViewerStore()
    store.openImages(makeItem({ images: gallery }), 1)
    store.close()

    expect(store.open).toBe(false)
    expect(store.item).toBeNull()
    expect(store.images).toEqual([])
    expect(store.index).toBe(0)

    store.next()
    store.prev()
    store.goTo(1)
    expect(store.index).toBe(0)
  })
})
