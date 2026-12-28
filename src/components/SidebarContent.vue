<script setup lang="ts">
import { computed, reactive, type Component } from 'vue'
import {
  ArrowDownToLine,
  ChevronRight,
  EyeOff,
  Heart,
  History,
  HardDrive,
  LayoutGrid,
  Lock,
  Pencil,
  Play,
  Plus,
  Tag,
  User,
  Users,
  Check,
} from '@lucide/vue'
import type { QuickView, SourceId } from '@/lib/types'
import { SOURCE_IDS } from '@/lib/types'
import { SOURCE_META } from '@/lib/sources'
import { useUiStore } from '@/stores/ui'
import { useLibraryStore } from '@/stores/library'
import { useDownloadsStore } from '@/stores/downloads'
import { useSettingsStore } from '@/stores/settings'
import { useHiddenStore } from '@/stores/hidden'
import { useToastStore } from '@/stores/toast'
import { DEMO_MODE } from '@/lib/demo'
import SourceIcon from '@/components/ui/SourceIcon.vue'

const ui = useUiStore()
const library = useLibraryStore()
const downloads = useDownloadsStore()
const settings = useSettingsStore()
const hidden = useHiddenStore()
const toast = useToastStore()
const readonly = ui.backendKind === 'remote'

interface QuickEntry {
  id: QuickView
  label: string
  icon: Component
}

const quickEntries: QuickEntry[] = [
  { id: 'all', label: '全部项目', icon: LayoutGrid },
  { id: 'recent', label: '最近浏览', icon: History },
  { id: 'favorites', label: '我的收藏', icon: Heart },
  { id: 'playable', label: '可在线播放', icon: Play },
  { id: 'local', label: '本地已下载', icon: HardDrive },
  { id: 'downloading', label: '下载中', icon: ArrowDownToLine },
  { id: 'untagged', label: '未加标签', icon: Tag },
  { id: 'hidden', label: '已隐藏', icon: EyeOff },
]
const visibleQuickEntries = computed(() =>
  quickEntries.filter((entry) => {
    if (entry.id === 'hidden' && (DEMO_MODE || readonly)) return false
    return !(readonly && (entry.id === 'local' || entry.id === 'downloading'))
  }),
)

function quickCount(id: QuickView): number {
  if (id === 'downloading') return ui.quickCounts.downloading
  return ui.quickCounts[id]
}

function isQuickActive(id: QuickView): boolean {
  return ui.filters.quick === id
}

function selectQuick(id: QuickView): void {
  ui.setQuick(id)
  if (id === 'hidden' && !hidden.unlocked) void hidden.open()
}

/** Unlock the hidden property, or lock it again to remove hidden items from the catalog. */
function toggleHiddenLock(): void {
  if (hidden.busy) return
  ui.closeMobileSidebar()
  if (hidden.unlocked) {
    void hidden.lockNow()
    toast.info('隐藏项目已锁定，已从全部项目中移除')
  } else {
    void hidden.open()
  }
}

function editTag(tag: string | null = null): void {
  if (readonly) return
  ui.closeMobileSidebar()
  ui.openTagEditor(tag)
}

interface Row {
  value: string
  label: string
  count: number
}

function sortedRows(counts: Record<string, number>, selected: string[]): Row[] {
  const keys = new Set<string>(Object.keys(counts).filter((key) => (counts[key] || 0) > 0))
  for (const value of selected) keys.add(value)
  return [...keys]
    .map((value) => ({ value, label: value, count: counts[value] || 0 }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, 'zh-CN'))
}

const sourceRows = computed<Row[]>(() =>
  SOURCE_IDS.filter((id) => (ui.facets.sources[id] || 0) > 0 || ui.filters.sources.includes(id)).map((id) => ({
    value: id,
    label: SOURCE_META[id].label,
    count: ui.facets.sources[id] || 0,
  })),
)
const authorRows = computed(() => sortedRows(ui.facets.authors, ui.filters.authors))
const performerRows = computed(() => sortedRows(ui.facets.performers, ui.filters.performers))
const tagRows = computed(() => sortedRows(ui.facets.tags, ui.filters.tags))

function selectedSource(id: string): boolean {
  return ui.filters.sources.includes(id as SourceId)
}

const proxyLabel = computed(() => {
  const mode = settings.settings.proxyMode
  if (mode === 'off') return '直连'
  if (mode === 'custom') return '自定义代理'
  return '跟随系统'
})

type FoldKey = 'sources' | 'authors' | 'performers' | 'tags'
const foldStorageKey = 'vv:sidebar:folded:v1'
const folded = reactive<Record<FoldKey, boolean>>({ sources: false, authors: false, performers: false, tags: false })

try {
  const stored = JSON.parse(window.localStorage.getItem(foldStorageKey) || '{}') as Partial<Record<FoldKey, unknown>>
  for (const key of ['sources', 'authors', 'performers', 'tags'] as const) {
    if (typeof stored[key] === 'boolean') folded[key] = stored[key]
  }
} catch {
  // Corrupt preferences only mean the sections start expanded.
}

function toggleFold(key: FoldKey): void {
  folded[key] = !folded[key]
  try {
    window.localStorage.setItem(foldStorageKey, JSON.stringify(folded))
  } catch {
    // Folding still works for this session when browser storage is unavailable.
  }
}
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col">
    <nav class="min-h-0 flex-1 space-y-5 overflow-y-auto px-3 py-3.5" aria-label="资料库导航与筛选">
      <section>
        <div class="mb-1.5 flex items-center justify-between px-2">
          <span class="text-[10.5px] font-semibold tracking-[0.08em] text-muted-foreground/75 uppercase">浏览</span>
        </div>
        <div class="space-y-0.5">
          <button
            v-for="entry in visibleQuickEntries"
            :key="entry.id"
            type="button"
            class="group flex h-8 w-full items-center gap-2.5 rounded-[5px] px-2 text-[13px] font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
            :class="
              isQuickActive(entry.id)
                ? 'bg-sidebar-accent text-sidebar-accent-foreground'
                : 'text-sidebar-foreground/80 hover:bg-sidebar-accent/55 hover:text-sidebar-accent-foreground'
            "
            :aria-current="isQuickActive(entry.id) ? 'page' : undefined"
            :data-vv-quick="entry.id"
            @click="selectQuick(entry.id)"
          >
            <component
              :is="entry.icon"
              class="size-4 shrink-0 stroke-[1.7]"
              :class="isQuickActive(entry.id) ? 'text-primary' : 'text-muted-foreground'"
            />
            <span class="flex-1 truncate text-left">{{ entry.label }}</span>
            <span
              class="rounded-[4px] px-1 text-[10.5px] font-medium tabular-nums"
              :class="
                isQuickActive(entry.id)
                  ? 'bg-background/80 text-foreground'
                  : 'text-muted-foreground'
              "
            >
              {{ quickCount(entry.id) }}
            </span>
          </button>
        </div>
        <div v-if="!DEMO_MODE && !readonly" class="mt-1.5 border-t border-sidebar-border/70 pt-1.5">
          <button
            type="button"
            class="group flex h-8 w-full items-center gap-2.5 rounded-[5px] px-2 text-[13px] font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
            :class="
              hidden.unlocked
                ? 'bg-sidebar-accent text-sidebar-accent-foreground'
                : 'text-sidebar-foreground/80 hover:bg-sidebar-accent/55 hover:text-sidebar-accent-foreground'
            "
            :aria-pressed="hidden.unlocked"
            :aria-label="hidden.unlocked ? '锁定隐藏项目' : '解锁隐藏项目'"
            :title="hidden.unlocked ? '隐藏已解锁，点击锁定；隐藏项目当前作为“已隐藏”属性显示在全部项目中' : '解锁后，隐藏项目会以“已隐藏”属性显示在全部项目中，可搜索已隐藏'"
            data-vv-hidden-entry
            @click="toggleHiddenLock()"
          >
            <EyeOff
              class="size-4 shrink-0 stroke-[1.7]"
              :class="hidden.unlocked ? 'text-primary' : 'text-muted-foreground'"
            />
            <span class="flex-1 truncate text-left">隐藏</span>
            <span
              v-if="hidden.unlocked"
              class="rounded-[4px] bg-background/80 px-1.5 text-[10.5px] font-medium tabular-nums text-foreground"
            >
              已解锁 · {{ hidden.itemCount }}
            </span>
            <Lock v-else class="size-3.5 shrink-0 text-muted-foreground/70" />
          </button>
        </div>
      </section>

      <section v-if="sourceRows.length">
        <div class="mb-1.5 flex h-6 items-center justify-between px-2">
          <button
            type="button"
            class="inline-flex h-6 items-center gap-1.5 rounded-[4px] text-[10.5px] font-semibold tracking-[0.08em] text-muted-foreground/75 uppercase outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40"
            :aria-expanded="!folded.sources"
            aria-controls="vv-sidebar-sources"
            @click="toggleFold('sources')"
          >
            <ChevronRight class="size-3 transition-transform duration-150" :class="!folded.sources && 'rotate-90'" />
            来源
          </button>
          <button
            v-if="ui.filters.sources.length"
            type="button"
            class="text-[10.5px] text-muted-foreground hover:text-foreground"
            @click="ui.clearFacet('sources')"
          >
            清除
          </button>
        </div>
        <div v-show="!folded.sources" id="vv-sidebar-sources" class="space-y-0.5">
          <button
            v-for="row in sourceRows"
            :key="row.value"
            type="button"
            class="flex h-7.5 w-full items-center gap-2 rounded-[4px] px-2 text-[12.5px] transition-colors outline-none hover:bg-sidebar-accent/50 focus-visible:ring-2 focus-visible:ring-ring/40"
            :class="selectedSource(row.value) ? 'text-sidebar-foreground' : 'text-muted-foreground'"
            :aria-pressed="selectedSource(row.value)"
            @click="ui.toggleFacet('sources', row.value)"
          >
            <span
              class="flex size-3.5 shrink-0 items-center justify-center rounded-[3px] border transition-colors"
              :class="
                selectedSource(row.value)
                  ? 'border-primary bg-primary text-primary-foreground'
                  : 'border-border bg-background'
              "
            >
              <Check v-if="selectedSource(row.value)" class="size-2.5 stroke-[2.6]" />
            </span>
            <SourceIcon :source="row.value as SourceId" class="size-3.5" />
            <span class="min-w-0 flex-1 truncate text-left">{{ row.label }}</span>
            <span class="text-[10.5px] tabular-nums text-muted-foreground/75">{{ row.count }}</span>
          </button>
        </div>
      </section>

      <section>
        <div class="mb-1.5 flex h-6 items-center justify-between px-2">
          <button
            type="button"
            class="inline-flex h-6 items-center gap-1.5 rounded-[4px] text-[10.5px] font-semibold tracking-[0.08em] text-muted-foreground/75 uppercase outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40"
            :aria-expanded="!folded.authors"
            aria-controls="vv-sidebar-authors"
            @click="toggleFold('authors')"
          >
            <ChevronRight class="size-3 transition-transform duration-150" :class="!folded.authors && 'rotate-90'" />
            作者
          </button>
          <button
            v-if="ui.filters.authors.length"
            type="button"
            class="text-[10.5px] text-muted-foreground hover:text-foreground"
            @click="ui.clearFacet('authors')"
          >
            清除
          </button>
        </div>
        <div v-show="!folded.authors" id="vv-sidebar-authors">
        <div v-if="authorRows.length" class="space-y-0.5">
          <button
            v-for="row in authorRows"
            :key="row.value"
            type="button"
            class="flex h-7.5 w-full items-center gap-2 rounded-[4px] px-2 text-[12.5px] transition-colors outline-none hover:bg-sidebar-accent/50 focus-visible:ring-2 focus-visible:ring-ring/40"
            :class="ui.filters.authors.includes(row.value) ? 'bg-primary/7 font-medium text-sidebar-foreground' : 'text-muted-foreground'"
            :aria-pressed="ui.filters.authors.includes(row.value)"
            @click="ui.toggleFacet('authors', row.value)"
          >
            <User class="size-3.5 shrink-0 text-muted-foreground/80" />
            <span class="min-w-0 flex-1 truncate text-left">{{ row.value }}</span>
            <span class="text-[10.5px] tabular-nums text-muted-foreground/75">{{ row.count }}</span>
          </button>
        </div>
        <p v-else class="px-2 text-[11.5px] text-muted-foreground/60">暂无作者</p>
        </div>
      </section>

      <section>
        <div class="mb-1.5 flex h-6 items-center justify-between px-2">
          <button
            type="button"
            class="inline-flex h-6 items-center gap-1.5 rounded-[4px] text-[10.5px] font-semibold tracking-[0.08em] text-muted-foreground/75 uppercase outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40"
            :aria-expanded="!folded.performers"
            aria-controls="vv-sidebar-performers"
            @click="toggleFold('performers')"
          >
            <ChevronRight class="size-3 transition-transform duration-150" :class="!folded.performers && 'rotate-90'" />
            出演
          </button>
          <button
            v-if="ui.filters.performers.length"
            type="button"
            class="text-[10.5px] text-muted-foreground hover:text-foreground"
            @click="ui.clearFacet('performers')"
          >
            清除
          </button>
        </div>
        <div v-show="!folded.performers" id="vv-sidebar-performers">
        <div v-if="performerRows.length" class="space-y-0.5">
          <button
            v-for="row in performerRows"
            :key="row.value"
            type="button"
            class="flex h-7.5 w-full items-center gap-2 rounded-[4px] px-2 text-[12.5px] transition-colors outline-none hover:bg-sidebar-accent/50 focus-visible:ring-2 focus-visible:ring-ring/40"
            :class="ui.filters.performers.includes(row.value) ? 'bg-primary/7 font-medium text-sidebar-foreground' : 'text-muted-foreground'"
            :aria-pressed="ui.filters.performers.includes(row.value)"
            @click="ui.toggleFacet('performers', row.value)"
          >
            <Users class="size-3.5 shrink-0 text-muted-foreground/80" />
            <span class="min-w-0 flex-1 truncate text-left">{{ row.value }}</span>
            <span class="text-[10.5px] tabular-nums text-muted-foreground/75">{{ row.count }}</span>
          </button>
        </div>
        <p v-else class="px-2 text-[11.5px] text-muted-foreground/60">暂无出演信息</p>
        </div>
      </section>

      <section>
        <div class="mb-1.5 flex h-6 items-center justify-between px-2">
          <button
            type="button"
            class="inline-flex h-6 items-center gap-1.5 rounded-[4px] text-[10.5px] font-semibold tracking-[0.08em] text-muted-foreground/75 uppercase outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40"
            :aria-expanded="!folded.tags"
            aria-controls="vv-sidebar-tags"
            @click="toggleFold('tags')"
          >
            <ChevronRight class="size-3 transition-transform duration-150" :class="!folded.tags && 'rotate-90'" />
            标签
          </button>
          <div v-if="ui.filters.tags.length || !readonly" class="flex items-center gap-1">
            <button
              v-if="ui.filters.tags.length"
              type="button"
              class="h-6 rounded-[4px] px-1 text-[10.5px] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40"
              @click="ui.clearFacet('tags')"
            >
              清除
            </button>
            <button
              v-if="!readonly"
              type="button"
              class="flex size-6 items-center justify-center rounded-[4px] text-muted-foreground/70 outline-none transition-colors hover:bg-sidebar-accent/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40"
              title="新建标签"
              aria-label="新建标签"
              data-vv-add-tag
              @click="editTag(null)"
            >
              <Plus class="size-3.5" />
            </button>
          </div>
        </div>
        <div v-show="!folded.tags" id="vv-sidebar-tags">
        <div v-if="tagRows.length" class="space-y-0.5">
          <div
            v-for="row in tagRows"
            :key="row.value"
            class="group flex h-7.5 w-full items-center rounded-[4px] text-[12.5px] transition-colors"
            :class="ui.filters.tags.includes(row.value) ? 'bg-primary/7 font-medium text-sidebar-foreground' : 'text-muted-foreground'"
          >
            <button
              type="button"
              class="flex h-full min-w-0 flex-1 items-center gap-2 rounded-[4px] px-2 text-left transition-colors outline-none hover:bg-sidebar-accent/50 focus-visible:ring-2 focus-visible:ring-ring/40"
              :aria-pressed="ui.filters.tags.includes(row.value)"
              @click="ui.toggleFacet('tags', row.value)"
            >
              <span class="w-3.5 shrink-0 text-center text-[12px] font-medium text-muted-foreground/70">#</span>
              <span class="min-w-0 flex-1 truncate text-left">{{ row.value }}</span>
              <span class="text-[10.5px] tabular-nums text-muted-foreground/75">{{ row.count }}</span>
            </button>
            <button
              v-if="!readonly"
              type="button"
              class="mr-1.5 flex size-6 shrink-0 items-center justify-center rounded-[3.5px] text-muted-foreground/60 outline-none transition-colors hover:bg-sidebar-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40"
              :title="`编辑标签 #${row.value}`"
              :aria-label="`编辑标签 #${row.value}`"
              :data-vv-edit-tag="row.value"
              @click.stop="editTag(row.value)"
            >
              <Pencil class="size-3" />
            </button>
          </div>
        </div>
        <p v-else class="px-2 text-[11.5px] text-muted-foreground/60">暂无标签</p>
        </div>
      </section>
    </nav>

    <footer class="shrink-0 border-t border-sidebar-border/80 px-4 py-3">
      <div class="flex items-center gap-2 text-[11px] text-muted-foreground">
        <span
          class="size-1.5 shrink-0 rounded-full"
          :class="ui.backendKind === 'tauri' ? 'bg-emerald-500' : readonly ? 'bg-sky-500' : 'bg-amber-500'"
        />
        <span class="min-w-0 flex-1 truncate">
          {{ ui.backendKind === 'tauri' ? '桌面模式 · 本地存储' : readonly ? '局域网 · 只读访问' : '浏览器演示 · 本地存储' }}
        </span>
        <span class="text-muted-foreground/60">{{ ui.catalogItems.length }} 项</span>
      </div>
      <div v-if="!readonly" class="mt-1.5 text-[10.5px] text-muted-foreground/65">代理：{{ proxyLabel }}</div>
    </footer>
  </div>
</template>
