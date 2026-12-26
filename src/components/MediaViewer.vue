<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ChevronLeft, ChevronRight, LoaderCircle, RotateCw, X } from '@lucide/vue'
import { useViewerStore } from '@/stores/viewer'
import { fittedImageViewerStyle, rotateClockwise, rotateCounterClockwise, type QuarterTurn } from '@/lib/media-rotation'

const SWIPE_THRESHOLD = 48

const viewer = useViewerStore()

const rootEl = ref<HTMLElement | null>(null)
const closeButton = ref<HTMLButtonElement | null>(null)

type AddressMode = 'media' | 'source'

const title = computed(() => viewer.item?.title || '图片查看器')
const addressMode = ref<AddressMode>('media')
const mediaImage = computed(() => viewer.images[viewer.index] ?? '')
const sourceImage = computed(() => viewer.item?.sourceUrl?.trim() || '')
const currentImage = computed(() => (addressMode.value === 'source' ? sourceImage.value : mediaImage.value))
const hasMultiple = computed(() => addressMode.value === 'media' && viewer.images.length > 1)
const counterText = computed(() =>
  addressMode.value === 'source' ? '来源地址' : `${viewer.index + 1} / ${viewer.images.length}`,
)
const imageAlt = computed(() =>
  addressMode.value === 'source'
    ? `${title.value} 来源地址`
    : `${title.value} 第 ${viewer.index + 1} 张，共 ${viewer.images.length} 张`,
)

function setAddressMode(mode: AddressMode): void {
  if (mode === 'source' && !sourceImage.value) return
  addressMode.value = mode
}

const loading = ref(false)
const failed = ref(false)
const rotation = ref<QuarterTurn>(0)
const viewportSize = ref({ width: 0, height: 0 })
const imageStyle = computed(() => fittedImageViewerStyle(rotation.value, viewportSize.value.width, viewportSize.value.height))

function measureViewport(): void {
  const el = rootEl.value
  const width = el?.clientWidth || window.innerWidth
  const height = el?.clientHeight || window.innerHeight
  if (width > 0 && height > 0) viewportSize.value = { width, height }
}

function rotateImage(counterClockwise = false): void {
  rotation.value = counterClockwise ? rotateCounterClockwise(rotation.value) : rotateClockwise(rotation.value)
}

watch(
  () => [viewer.open, viewer.index, currentImage.value, addressMode.value] as const,
  ([isOpen]) => {
    rotation.value = 0
    if (!isOpen) return
    loading.value = true
    failed.value = false
    void nextTick(measureViewport)
  },
  { immediate: true },
)

function close(): void {
  viewer.close()
}

function onImageLoad(): void {
  loading.value = false
  failed.value = false
}

function onImageError(): void {
  loading.value = false
  failed.value = true
}

// --- Focus and body scroll lock -------------------------------------------------

let previousFocus: HTMLElement | null = null
let previousBodyOverflow: string | null = null
let pointerStart: { id: number; x: number; y: number } | null = null

function lockBodyScroll(): void {
  if (previousBodyOverflow !== null) return
  previousBodyOverflow = document.body.style.overflow
  document.body.style.overflow = 'hidden'
}

function unlockBodyScroll(): void {
  if (previousBodyOverflow === null) return
  document.body.style.overflow = previousBodyOverflow
  previousBodyOverflow = null
}

function restoreFocus(): void {
  const target = previousFocus
  previousFocus = null
  if (!target || !target.isConnected) return
  try {
    target.focus()
  } catch {
    // The previously focused node may no longer be focusable.
  }
}

watch(
  () => viewer.open,
  async (isOpen) => {
    if (isOpen) {
      previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
      lockBodyScroll()
      await nextTick()
      closeButton.value?.focus()
    } else {
      addressMode.value = 'media'
      pointerStart = null
      unlockBodyScroll()
      restoreFocus()
    }
  },
  { immediate: true, flush: 'post' },
)

// --- Keyboard ------------------------------------------------------------------

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable) return true
  return Boolean(target.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]'))
}

function focusableElements(): HTMLElement[] {
  if (!rootEl.value) return []
  return Array.from(
    rootEl.value.querySelectorAll<HTMLElement>(
      'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  )
}

function onKeydown(event: KeyboardEvent): void {
  if (!viewer.open || event.defaultPrevented) return
  if (event.altKey || event.ctrlKey || event.metaKey) return
  if (isEditableTarget(event.target) || isEditableTarget(document.activeElement)) return

  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopImmediatePropagation()
    close()
    return
  }

  if (event.key.toLowerCase() === 'r') {
    event.preventDefault()
    event.stopImmediatePropagation()
    rotateImage(event.shiftKey)
    return
  }

  if (event.key === 'ArrowLeft') {
    if (hasMultiple.value) {
      event.preventDefault()
      event.stopImmediatePropagation()
      viewer.prev()
    }
    return
  }

  if (event.key === 'ArrowRight') {
    if (hasMultiple.value) {
      event.preventDefault()
      event.stopImmediatePropagation()
      viewer.next()
    }
    return
  }

  if (event.key === 'Tab') {
    event.stopImmediatePropagation()
    const items = focusableElements()
    if (!items.length) return
    const first = items[0]!
    const last = items[items.length - 1]!
    const active = document.activeElement
    const activeIndex = active instanceof HTMLElement ? items.indexOf(active) : -1
    if (event.shiftKey) {
      if (activeIndex <= 0) {
        event.preventDefault()
        last.focus()
      }
    } else if (activeIndex < 0 || active === last) {
      event.preventDefault()
      first.focus()
    }
  }
}

// --- Pointer swipe -------------------------------------------------------------

function isChromeTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  return Boolean(target.closest('button, a, input, textarea, select, [contenteditable="true"]'))
}

function onPointerDown(event: PointerEvent): void {
  if (!viewer.open) return
  if (event.button !== 0) return
  if (isChromeTarget(event.target)) return
  pointerStart = { id: event.pointerId, x: event.clientX, y: event.clientY }
  try {
    rootEl.value?.setPointerCapture?.(event.pointerId)
  } catch {
    // Pointer capture is best-effort; pointerup still bubbles to the root.
  }
}

function finishPointer(event: PointerEvent, cancelled: boolean): void {
  const start = pointerStart
  if (!start || start.id !== event.pointerId) return
  pointerStart = null
  if (cancelled) return
  const dx = start.x - event.clientX
  const dy = start.y - event.clientY
  if (Math.abs(dx) < SWIPE_THRESHOLD) return
  if (Math.abs(dx) < Math.abs(dy)) return
  if (!hasMultiple.value) return
  if (dx > 0) viewer.next()
  else viewer.prev()
}

function onPointerUp(event: PointerEvent): void {
  finishPointer(event, false)
}

function onPointerCancel(event: PointerEvent): void {
  finishPointer(event, true)
}

onMounted(() => {
  // Capture phase: the viewer sits on top of the detail dialog, so handled keys
  // must not reach Radix Dialog's document-level Escape handler.
  window.addEventListener('keydown', onKeydown, true)
  window.addEventListener('resize', measureViewport)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown, true)
  window.removeEventListener('resize', measureViewport)
  pointerStart = null
  unlockBodyScroll()
  restoreFocus()
})
</script>

<template>
  <Teleport to="body">
    <div
      v-if="viewer.open"
      ref="rootEl"
      class="pointer-events-auto fixed inset-0 z-[130] flex h-screen w-screen items-center justify-center overflow-hidden bg-black text-white outline-none"
      role="dialog"
      aria-modal="true"
      :aria-label="`查看图片：${title}`"
      tabindex="-1"
      data-vv-viewer
      @pointerdown="onPointerDown"
      @pointerup="onPointerUp"
      @pointercancel="onPointerCancel"
    >
      <div class="absolute inset-0 flex touch-none select-none items-center justify-center">
        <img
          v-if="currentImage"
          :key="`${viewer.index}:${currentImage}`"
          :src="currentImage"
          :alt="imageAlt"
          class="max-h-full max-w-full object-contain"
          :style="imageStyle"
          data-vv-viewer-image
          draggable="false"
          @load="onImageLoad"
          @error="onImageError"
          @dragstart.prevent
        />
      </div>

      <div
        v-if="loading && !failed"
        class="pointer-events-none absolute inset-0 flex items-center justify-center"
      >
        <span class="inline-flex items-center gap-2 rounded-full bg-black/60 px-3.5 py-1.5 text-[12px] text-white/80 backdrop-blur-sm">
          <LoaderCircle class="size-4 animate-spin" />
          正在加载图片…
        </span>
      </div>

      <div
        v-if="failed"
        class="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 px-6 text-center"
      >
        <p class="text-[14px] font-medium text-white">图片加载失败</p>
        <p class="max-w-[520px] break-all text-[12px] leading-5 text-white/60">{{ currentImage }}</p>
      </div>

      <header
        class="pointer-events-none absolute inset-x-0 top-0 z-20 flex items-start gap-3 bg-gradient-to-b from-black/75 via-black/35 to-transparent px-3 py-3 sm:px-4"
      >
        <button
          ref="closeButton"
          type="button"
          class="pointer-events-auto flex size-9 shrink-0 items-center justify-center rounded-full bg-black/45 text-white/90 transition-colors hover:bg-black/70 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60"
          aria-label="关闭查看器"
          data-vv-viewer-close
          @click="close()"
        >
          <X class="size-5" />
        </button>
        <div class="min-w-0 flex-1 pt-1 text-center">
          <h2 class="truncate text-[13px] font-medium leading-5 text-white/95">{{ title }}</h2>
          <p class="mt-0.5 font-mono text-[11px] leading-4 text-white/60" data-vv-viewer-counter>
            {{ counterText }}
          </p>
        </div>
        <button
          v-if="currentImage"
          type="button"
          class="pointer-events-auto inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full bg-black/45 px-3 text-[11.5px] font-medium text-white/90 transition-colors hover:bg-black/70 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60"
          :title="`顺时针旋转 90°（R）；按住 Shift 逆时针（当前 ${rotation} 度）`"
          :aria-label="`顺时针旋转图片，当前 ${rotation} 度`"
          data-vv-viewer-rotate
          @click="rotateImage()"
        >
          <RotateCw class="size-4" />
          旋转
          <span v-if="rotation" class="font-mono text-[10.5px] text-white/60">{{ rotation }}°</span>
        </button>
      </header>

      <div
        v-if="mediaImage || sourceImage"
        role="group"
        aria-label="选择图片查看地址"
        data-vv-viewer-address-mode
        class="absolute bottom-4 left-1/2 z-20 flex -translate-x-1/2 items-center gap-0.5 rounded-full border border-white/20 bg-black/60 p-0.5 text-[11px] backdrop-blur-sm"
      >
        <button
          type="button"
          data-vv-viewer-address-media
          :aria-pressed="addressMode === 'media'"
          class="pointer-events-auto inline-flex h-7 items-center rounded-full px-3 font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60"
          :class="addressMode === 'media' ? 'bg-white text-black' : 'text-white/75 hover:bg-white/10 hover:text-white'"
          title="使用图集中的图片地址"
          @click="setAddressMode('media')"
        >
          图片地址
        </button>
        <button
          type="button"
          data-vv-viewer-address-source
          :aria-pressed="addressMode === 'source'"
          :disabled="!sourceImage"
          class="pointer-events-auto inline-flex h-7 items-center rounded-full px-3 font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60 disabled:cursor-not-allowed disabled:opacity-40"
          :class="addressMode === 'source' ? 'bg-white text-black' : 'text-white/75 hover:bg-white/10 hover:text-white'"
          :title="sourceImage ? '直接查看条目的来源地址' : '这个项目没有保存来源地址'"
          @click="setAddressMode('source')"
        >
          来源地址
        </button>
      </div>

      <button
        v-if="hasMultiple"
        type="button"
        class="absolute left-2 top-1/2 z-20 flex size-10 -translate-y-1/2 items-center justify-center rounded-full bg-black/45 text-white/85 transition-colors hover:bg-black/70 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60 sm:left-4 sm:size-11"
        aria-label="上一张"
        data-vv-viewer-prev
        @click="viewer.prev()"
      >
        <ChevronLeft class="size-5" />
      </button>

      <button
        v-if="hasMultiple"
        type="button"
        class="absolute right-2 top-1/2 z-20 flex size-10 -translate-y-1/2 items-center justify-center rounded-full bg-black/45 text-white/85 transition-colors hover:bg-black/70 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60 sm:right-4 sm:size-11"
        aria-label="下一张"
        data-vv-viewer-next
        @click="viewer.next()"
      >
        <ChevronRight class="size-5" />
      </button>
    </div>
  </Teleport>
</template>
