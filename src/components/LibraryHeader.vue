<script setup lang="ts">
import { computed } from 'vue'
import { ArrowDown, ArrowUp, Grid2X2, ListChecks, Minus, Plus, Search, X } from '@lucide/vue'
import UiButton from '@/components/ui/UiButton.vue'
import UiSelect from '@/components/ui/UiSelect.vue'
import type { SortKey, SourceId } from '@/lib/types'
import { QUICK_META, SORT_OPTIONS } from '@/lib/library'
import { SOURCE_META } from '@/lib/sources'
import { truncate } from '@/lib/utils'
import { useUiStore } from '@/stores/ui'
import SourceIcon from '@/components/ui/SourceIcon.vue'
import {
  THUMBNAIL_SIZE_MAX,
  THUMBNAIL_SIZE_MIN,
  THUMBNAIL_SIZE_STEP,
  nudgeThumbnailSize,
  setThumbnailSize,
  thumbnailMinWidth,
} from '@/composables/useThumbnailSize'

const ui = useUiStore()

const heading = computed(() => QUICK_META[ui.filters.quick].label)

function changeSort(value: string): void {
  ui.setSort(value as SortKey)
}

const thumbnailSliderBackground = computed(() => {
  const percent =
    ((thumbnailMinWidth.value - THUMBNAIL_SIZE_MIN) / (THUMBNAIL_SIZE_MAX - THUMBNAIL_SIZE_MIN)) * 100
  return `linear-gradient(to right, var(--primary) 0 ${percent}%, var(--border) ${percent}% 100%)`
})

function onThumbnailInput(event: Event): void {
  setThumbnailSize(Number((event.target as HTMLInputElement).value))
}

const activeChips = computed(() => {
  const chips: { key: string; label: string; source?: SourceId; remove: () => void }[] = []
  if (ui.filters.quick !== 'all') {
    chips.push({
      key: `quick:${ui.filters.quick}`,
      label: QUICK_META[ui.filters.quick].label,
      remove: () => ui.setQuick('all'),
    })
  }
  const query = ui.filters.search.trim()
  if (query) {
    chips.push({ key: 'search', label: `“${truncate(query, 22)}”`, remove: () => ui.clearSearch() })
  }
  for (const source of ui.filters.sources) {
    chips.push({
      key: `source:${source}`,
      label: SOURCE_META[source].label,
      source,
      remove: () => ui.toggleFacet('sources', source),
    })
  }
  for (const author of ui.filters.authors) {
    chips.push({ key: `author:${author}`, label: `作者 · ${author}`, remove: () => ui.toggleFacet('authors', author) })
  }
  for (const performer of ui.filters.performers) {
    chips.push({ key: `performer:${performer}`, label: `出演 · ${performer}`, remove: () => ui.toggleFacet('performers', performer) })
  }
  for (const tag of ui.filters.tags) {
    chips.push({ key: `tag:${tag}`, label: `#${tag}`, remove: () => ui.toggleFacet('tags', tag) })
  }
  return chips
})
</script>

<template>
  <div class="shrink-0 border-b border-border/60 px-3 pt-4 pb-3 sm:px-5">
    <div class="flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
      <div class="min-w-0">
        <div class="flex items-center gap-2">
          <h1 class="text-[18px] font-semibold leading-6 tracking-[-0.02em] text-foreground">{{ heading }}</h1>
          <span class="inline-flex h-5 min-w-5 items-center justify-center rounded-[4px] bg-secondary px-1.5 text-[11px] font-semibold text-muted-foreground tabular-nums">
            {{ ui.filteredItems.length }}
          </span>
        </div>
      </div>

      <div class="flex shrink-0 flex-wrap items-center gap-2" data-vv-sort-controls>
        <UiButton
          v-if="ui.batchMode && ui.backendKind !== 'remote'"
          variant="secondary"
          size="sm"
          :aria-pressed="true"
          title="退出批量编辑，清空已选项目"
          data-vv-batch-toggle
          @click="ui.toggleBatchMode()"
        >
          <ListChecks class="size-3.5" />
          退出批量
        </UiButton>
        <div class="flex items-center gap-0.5" data-vv-thumbnail-size>
          <Grid2X2 class="mx-1 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <UiButton
            variant="ghost"
            size="icon-sm"
            class="size-7"
            :disabled="thumbnailMinWidth <= THUMBNAIL_SIZE_MIN"
            aria-label="缩小缩略图"
            title="缩小缩略图"
            data-vv-thumbnail-smaller
            @click="nudgeThumbnailSize(-THUMBNAIL_SIZE_STEP)"
          >
            <Minus class="size-3.5" />
          </UiButton>
          <input
            type="range"
            class="vv-thumbnail-range w-[84px]"
            :min="THUMBNAIL_SIZE_MIN"
            :max="THUMBNAIL_SIZE_MAX"
            :step="THUMBNAIL_SIZE_STEP"
            :value="thumbnailMinWidth"
            :style="{ background: thumbnailSliderBackground }"
            :aria-valuetext="`${thumbnailMinWidth} 像素`"
            :title="`缩略图大小：${thumbnailMinWidth}px`"
            aria-label="缩略图大小"
            data-vv-thumbnail-slider
            @input="onThumbnailInput"
          />
          <UiButton
            variant="ghost"
            size="icon-sm"
            class="size-7"
            :disabled="thumbnailMinWidth >= THUMBNAIL_SIZE_MAX"
            aria-label="放大缩略图"
            title="放大缩略图"
            data-vv-thumbnail-larger
            @click="nudgeThumbnailSize(THUMBNAIL_SIZE_STEP)"
          >
            <Plus class="size-3.5" />
          </UiButton>
        </div>
        <div class="flex items-center gap-1.5">
          <label for="vv-sort-select" class="text-[11.5px] text-muted-foreground">排序</label>
          <UiSelect
            id="vv-sort-select"
            :model-value="ui.filters.sort"
            :options="SORT_OPTIONS"
            compact
            data-vv-sort-select
            @update:model-value="changeSort"
          />
          <UiButton
            variant="ghost"
            size="icon-sm"
            class="size-7"
            :aria-label="ui.filters.sortDirection === 'asc' ? '当前升序，切换为降序' : '当前降序，切换为升序'"
            :title="ui.filters.sortDirection === 'asc' ? '升序 · 点击改为降序' : '降序 · 点击改为升序'"
            data-vv-sort-direction
            @click="ui.toggleSortDirection()"
          >
            <ArrowUp v-if="ui.filters.sortDirection === 'asc'" class="size-3.5" />
            <ArrowDown v-else class="size-3.5" />
          </UiButton>
        </div>
      </div>
    </div>

    <div v-if="activeChips.length" class="mt-2.5 flex flex-wrap items-center gap-1.5">
      <button
        v-for="chip in activeChips"
        :key="chip.key"
        type="button"
        class="inline-flex h-6 max-w-[240px] items-center gap-1.5 rounded-[4px] border border-border bg-secondary px-2 text-[11.5px] font-medium text-secondary-foreground transition-colors outline-none hover:border-foreground/20 hover:bg-secondary/75 focus-visible:ring-2 focus-visible:ring-ring/40"
        :title="`移除筛选：${chip.label}`"
        @click="chip.remove()"
      >
        <SourceIcon v-if="chip.source" :source="chip.source" class="size-3" />
        <Search v-else-if="chip.key === 'search'" class="size-3" />
        <span class="truncate">{{ chip.label }}</span>
        <X class="size-3 shrink-0 text-muted-foreground" />
      </button>
      <button
        v-if="ui.anyFilter"
        type="button"
        class="ml-0.5 h-6 rounded-[4px] px-1.5 text-[11.5px] text-muted-foreground transition-colors hover:text-foreground"
        @click="ui.clearAllFilters()"
      >
        清除全部
      </button>
    </div>
  </div>
</template>

<style scoped>
.vv-thumbnail-range {
  height: 4px;
  flex-shrink: 0;
  border-radius: 999px;
  -webkit-appearance: none;
  appearance: none;
  outline: none;
  cursor: pointer;
}
.vv-thumbnail-range::-webkit-slider-thumb {
  width: 12px;
  height: 12px;
  border: 0;
  border-radius: 999px;
  background: var(--foreground);
  box-shadow: 0 0 0 1.5px var(--background);
  cursor: pointer;
  -webkit-appearance: none;
  appearance: none;
}
.vv-thumbnail-range::-moz-range-thumb {
  width: 12px;
  height: 12px;
  border: 0;
  border-radius: 999px;
  background: var(--foreground);
  box-shadow: 0 0 0 1.5px var(--background);
  cursor: pointer;
}
.vv-thumbnail-range:focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: 4px;
}
</style>
