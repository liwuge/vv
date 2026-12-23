import { ref } from 'vue'
import { defineStore } from 'pinia'
import type { MediaItem } from '@/lib/types'
import { isImageOnlyMedia } from '@/lib/sources'

function isHttpImageUrl(value: unknown): value is string {
  return typeof value === 'string' && /^https?:\/\//i.test(value.trim())
}

function toImageList(values: readonly unknown[] | undefined): string[] {
  if (!Array.isArray(values)) return []
  return values.filter(isHttpImageUrl).map((value) => value.trim())
}

export const useViewerStore = defineStore('viewer', () => {
  const open = ref(false)
  const item = ref<MediaItem | null>(null)
  const images = ref<string[]>([])
  const index = ref(0)

  function openImages(target: MediaItem, startIndex = 0): void {
    let list = toImageList(target.images)
    if (!list.length && isImageOnlyMedia(target) && isHttpImageUrl(target.coverUrl)) {
      list = [target.coverUrl.trim()]
    }
    if (!list.length) return

    const requested = Number.isFinite(startIndex) ? Math.trunc(startIndex) : 0
    item.value = target
    images.value = list
    index.value = Math.min(Math.max(requested, 0), list.length - 1)
    open.value = true
  }

  function close(): void {
    open.value = false
    item.value = null
    images.value = []
    index.value = 0
  }

  function next(): void {
    if (!images.value.length) return
    index.value = (index.value + 1) % images.value.length
  }

  function prev(): void {
    if (!images.value.length) return
    index.value = (index.value - 1 + images.value.length) % images.value.length
  }

  function goTo(target: number): void {
    if (!images.value.length || !Number.isFinite(target)) return
    index.value = Math.min(Math.max(Math.trunc(target), 0), images.value.length - 1)
  }

  return { open, item, images, index, openImages, close, next, prev, goTo }
})
