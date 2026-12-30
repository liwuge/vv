<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { MediaItem } from '@/lib/types'
import { clampPercent } from '@/lib/utils'
import { computeVirtualGridLayout, computeVirtualGridRange } from '@/lib/virtual-grid'
import { useDownloadsStore } from '@/stores/downloads'
import { useUiStore } from '@/stores/ui'
import { useHiddenStore } from '@/stores/hidden'
import MediaCard from '@/components/MediaCard.vue'

const SCROLL_REGION_SELECTOR = '[data-vv-scroll-region]'
const FALLBACK_WIDTH = 1024
const FALLBACK_HEIGHT = 800

const props = withDefaults(
  defineProps<{
    items: MediaItem[]
    minColumnWidth?: number
    gap?: number
    overscan?: number
  }>(),
  { minColumnWidth: 260, gap: 14, overscan: 0 },
)

const ui = useUiStore()
const downloads = useDownloadsStore()
const hidden = useHiddenStore()

const root = ref<HTMLElement | null>(null)
const width = ref(0)
const viewportHeight = ref(0)
const viewportTop = ref(0)

// Until the first measurement the fallback lets SSR/happy-dom render a useful
// slice; the mounted hook replaces both values with the real scroll geometry.
const layout = computed(() =>
  computeVirtualGridLayout(props.items.length, width.value || FALLBACK_WIDTH, {
    minColumnWidth: props.minColumnWidth,
    gap: props.gap,
  }),
)
const range = computed(() =>
  computeVirtualGridRange(
    layout.value,
    viewportTop.value,
    viewportHeight.value || FALLBACK_HEIGHT,
    props.overscan,
  ),
)
const visibleItems = computed(() =>
  props.items.slice(range.value.startIndex, range.value.endIndex + 1),
)
const visibleOffset = computed(() => range.value.startRow * layout.value.rowStride)

function progressFor(item: MediaItem): number | undefined {
  const job = downloads.activeJobForItem(item.id)
  if (!job) return undefined
  if (!job.totalBytes || job.totalBytes <= 0) return job.status === 'queued' ? 0 : undefined
  return Math.round(clampPercent((job.bytesDownloaded / job.totalBytes) * 100))
}

let scroller: HTMLElement | null = null
let observer: ResizeObserver | null = null
let frame: number | null = null

function onScroll(): void {
  scheduleMeasure()
}

function attachScroller(next: HTMLElement | null): void {
  if (next === scroller) return
  if (scroller) scroller.removeEventListener('scroll', onScroll)
  scroller = next
  if (scroller) {
    scroller.addEventListener('scroll', onScroll, { passive: true })
    observer?.observe(scroller)
  }
}

function measure(): void {
  const el = root.value
  if (!el) return
  const rect = el.getBoundingClientRect()
  const measuredWidth = rect.width || el.clientWidth
  if (measuredWidth > 0) width.value = measuredWidth
  const nextScroller = (el.closest(SCROLL_REGION_SELECTOR) as HTMLElement | null) ?? null
  attachScroller(nextScroller)
  if (scroller) {
    const scrollerRect = scroller.getBoundingClientRect()
    // Convert the grid's document position into an offset inside the scroller's
    // own scroll content, which is the coordinate space of scrollTop.
    const gridTopInScrollContent = rect.top - scrollerRect.top + scroller.scrollTop
    viewportTop.value = scroller.scrollTop - gridTopInScrollContent
    viewportHeight.value = scroller.clientHeight
  } else {
    const gridTopInDocument = rect.top + window.scrollY
    viewportTop.value = window.scrollY - gridTopInDocument
    viewportHeight.value = window.innerHeight
  }
}

function scheduleMeasure(): void {
  if (typeof requestAnimationFrame !== 'function') {
    measure()
    return
  }
  if (frame !== null) return
  frame = requestAnimationFrame(() => {
    frame = null
    measure()
  })
}

onMounted(() => {
  measure()
  void nextTick(measure)
  window.addEventListener('scroll', scheduleMeasure, { capture: true, passive: true })
  window.addEventListener('resize', scheduleMeasure, { passive: true })
  if (typeof ResizeObserver !== 'undefined') {
    observer = new ResizeObserver(scheduleMeasure)
    if (root.value) observer.observe(root.value)
    if (scroller) observer.observe(scroller)
  }
})

watch(
  () => props.items.length,
  () => {
    void nextTick(measure)
  },
)

watch(
  () => props.minColumnWidth,
  () => {
    void nextTick(measure)
  },
)

onBeforeUnmount(() => {
  window.removeEventListener('scroll', scheduleMeasure, true)
  window.removeEventListener('resize', scheduleMeasure)
  if (scroller) scroller.removeEventListener('scroll', onScroll)
  observer?.disconnect()
  observer = null
  if (frame !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame)
  frame = null
})
</script>

<template>
  <div
    ref="root"
    class="relative w-full"
    :style="{ height: `${layout.totalHeight}px` }"
    data-vv-virtual-grid
  >
    <div
      v-if="visibleItems.length"
      class="absolute inset-x-0 top-0 grid"
      :style="{
        transform: `translateY(${visibleOffset}px)`,
        gridTemplateColumns: `repeat(${layout.columns}, minmax(0, 1fr))`,
        columnGap: `${gap}px`,
        rowGap: `${gap}px`,
      }"
      data-vv-library-grid
    >
      <MediaCard
        v-for="item in visibleItems"
        :key="item.id"
        :item="item"
        :downloading="Boolean(downloads.activeJobForItem(item.id))"
        :progress="progressFor(item)"
        :selectable="ui.batchMode"
        :selected="ui.batchMode && ui.batchSelectedIds.has(item.id)"
        @detail="ui.openDetail(item.id)"
        @play="ui.openPlayer(item.id)"
        @download="ui.downloadItem(item)"
        @edit="ui.openEditor(item.id)"
        @reveal="ui.revealItem(item)"
        @favorite="ui.toggleFavorite(item.id)"
        @delete="ui.requestDelete(item)"
        @hide="hidden.requestHide(item)"
        @select="ui.toggleBatchSelection(item.id)"
      />
    </div>
  </div>
</template>
