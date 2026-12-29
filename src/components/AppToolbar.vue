<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import {
  ArrowDownToLine,
  LockKeyhole,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Search,
  Settings,
  Sparkles,
  SquarePen,
  X,
} from '@lucide/vue'
import { useUiStore } from '@/stores/ui'
import { useDownloadsStore } from '@/stores/downloads'
import { useAuthStore } from '@/stores/auth'
import { useUpdatesStore } from '@/stores/updates'
import UiInput from '@/components/ui/UiInput.vue'
import UiButton from '@/components/ui/UiButton.vue'
import { assetUrl } from '@/lib/utils'
import { DEMO_MODE } from '@/lib/demo'

const ui = useUiStore()
const downloads = useDownloadsStore()
const auth = useAuthStore()
const updates = useUpdatesStore()
const readonly = computed(() => ui.backendKind === 'remote')
const showUpdateEntry = computed(() => updates.hasUpdateAvailable || updates.isInstalling)
const updateEntryTitle = computed(() =>
  updates.isInstalling
    ? 'VV 正在更新，打开更新进度'
    : `发现新版本 v${updates.info?.version}，打开在线更新`,
)
const searchRef = ref<InstanceType<typeof UiInput> | null>(null)
const logoUrl = assetUrl('vv-mark.svg')

function clearSearch() {
  ui.clearSearch()
  searchRef.value?.focus()
}

function onSearchSubmit() {
  searchRef.value?.blur()
}

function lockWorkspace(): void {
  ui.closeAllOverlays()
  auth.lockNow()
}

function onGlobalKeydown(event: KeyboardEvent) {
  if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) return
  if (event.defaultPrevented || event.isComposing) return
  const target = event.target as HTMLElement | null
  if (
    target &&
    (target.tagName === 'INPUT' ||
      target.tagName === 'TEXTAREA' ||
      target.tagName === 'SELECT' ||
      target.isContentEditable)
  ) {
    return
  }
  if (target?.closest('[role="dialog"], [aria-modal="true"]')) return
  const active = document.activeElement
  if (active instanceof Element && active.closest('[role="dialog"], [aria-modal="true"]')) {
    return
  }
  event.preventDefault()
  searchRef.value?.focus()
}

onMounted(() => window.addEventListener('keydown', onGlobalKeydown))
onBeforeUnmount(() => window.removeEventListener('keydown', onGlobalKeydown))
</script>

<template>
  <header class="relative z-30 flex h-14 shrink-0 items-center border-b border-border bg-background">
    <div
      :class="[
        'flex h-full w-[52px] shrink-0 items-center justify-center border-r border-border lg:justify-start',
        ui.sidebarCollapsed ? 'lg:w-[52px]' : 'lg:w-[252px] lg:px-5',
      ]"
    >
      <button
        type="button"
        class="flex size-8 items-center justify-center rounded-[5px] text-muted-foreground hover:bg-accent hover:text-foreground lg:hidden"
        aria-label="打开导航与筛选"
        @click="ui.sidebarOpen = true"
      >
        <Menu class="size-[18px]" />
      </button>
      <div v-if="!ui.sidebarCollapsed" class="hidden items-center gap-2.5 lg:flex">
        <img :src="logoUrl" alt="" class="size-8" draggable="false" />
        <div class="flex min-w-0 items-baseline gap-2">
          <span class="text-[16px] font-bold leading-none tracking-[0.03em] text-foreground">VV</span>
          <span class="text-[11.5px] font-medium tracking-[0.02em] text-muted-foreground">媒体资料库</span>
        </div>
        <span class="ml-1 rounded-[4px] border border-border bg-secondary px-1.5 py-0.5 text-[9px] font-semibold tracking-[0.05em] text-muted-foreground">
          {{ readonly ? 'LAN' : 'LOCAL' }}
        </span>
      </div>
    </div>

    <div class="flex min-w-0 flex-1 items-center gap-1.5 px-2 sm:gap-2 sm:px-3">
      <form class="relative min-w-0 flex-1 sm:max-w-[420px]" role="search" @submit.prevent="onSearchSubmit">
        <Search class="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground/75" />
        <UiInput
          ref="searchRef"
          :model-value="ui.filters.search"
          data-vv-search
          class="h-8 pr-9 pl-8 text-[12.5px]"
          placeholder="搜索标题、作者、出演或标签…"
          aria-label="搜索资料库"
          autocomplete="off"
          spellcheck="false"
          @update:model-value="ui.setSearch"
        />
        <button
          v-if="ui.filters.search"
          type="button"
          class="absolute top-1/2 right-1.5 flex size-5 -translate-y-1/2 items-center justify-center rounded-[4px] text-muted-foreground hover:bg-accent hover:text-foreground"
          aria-label="清空搜索"
          @click="clearSearch"
        >
          <X class="size-3.5" />
        </button>
        <kbd v-else class="vv-kbd absolute top-1/2 right-2 hidden -translate-y-1/2 sm:inline-flex">/</kbd>
      </form>

      <div class="ml-auto flex shrink-0 items-center gap-1">
        <UiButton
          variant="ghost"
          size="icon"
          class="hidden size-8 lg:inline-flex"
          :aria-label="ui.sidebarCollapsed ? '展开侧栏' : '折叠侧栏'"
          :title="ui.sidebarCollapsed ? '展开侧栏' : '折叠侧栏'"
          :aria-pressed="ui.sidebarCollapsed"
          data-vv-sidebar-toggle
          @click="ui.toggleSidebarCollapsed()"
        >
          <PanelLeftOpen v-if="ui.sidebarCollapsed" class="size-[17px] stroke-[1.8]" />
          <PanelLeftClose v-else class="size-[17px] stroke-[1.8]" />
        </UiButton>
        <UiButton
          v-if="!readonly"
          variant="ghost"
          size="sm"
          class="inline-flex h-8 gap-1.5 px-2 text-muted-foreground hover:text-foreground"
          title="番号查询：输入番号查询 JavDB 磁力与预览图"
          data-vv-javdb-lookup
          @click="ui.openJavdbLookup()"
        >
          <Search class="size-3.5" />
          <span class="hidden xl:inline">番号查询</span>
        </UiButton>
        <UiButton v-if="!readonly" size="sm" class="hidden h-8 px-2.5 md:inline-flex" @click="ui.openImport('')">
          <Plus class="size-3.5" />
          导入链接
        </UiButton>
        <UiButton v-if="!readonly" size="icon" variant="ghost" class="size-8 md:hidden" aria-label="导入链接" title="导入链接" @click="ui.openImport('')">
          <Plus class="size-[17px]" />
        </UiButton>
        <UiButton
          v-if="!readonly"
          variant="ghost"
          size="sm"
          class="inline-flex h-8 gap-1.5 px-2 text-muted-foreground hover:text-foreground"
          title="手动新建媒体条目"
          @click="ui.openEditor(null)"
        >
          <SquarePen class="size-3.5" />
          <span class="hidden xl:inline">新建条目</span>
        </UiButton>

        <button
          v-if="!readonly"
          type="button"
          class="relative inline-flex h-8 items-center gap-1.5 rounded-[5px] px-2 text-[12px] font-medium text-muted-foreground transition-colors outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40"
          :title="`下载队列，${downloads.activeCount} 个进行中`"
          @click="ui.openQueue()"
        >
          <span class="relative">
            <ArrowDownToLine class="size-4 stroke-[1.8]" />
            <span
              v-if="downloads.activeCount"
              class="absolute -top-1 -right-1 size-1.5 rounded-full bg-primary ring-2 ring-background"
            />
          </span>
          <span class="hidden sm:inline">下载队列</span>
          <span
            v-if="downloads.activeCount"
            class="inline-flex h-4 min-w-4 items-center justify-center rounded-[4px] bg-primary px-1 text-[10px] font-semibold text-primary-foreground tabular-nums"
          >
            {{ downloads.activeCount }}
          </span>
        </button>

        <button
          v-if="showUpdateEntry && !readonly"
          type="button"
          class="inline-flex h-8 items-center gap-1.5 rounded-[5px] px-2 text-[12px] font-medium text-primary transition-colors outline-none hover:bg-primary/10 focus-visible:ring-2 focus-visible:ring-ring/40"
          :title="updateEntryTitle"
          :aria-label="updateEntryTitle"
          data-vv-update-available
          @click="ui.openSettings('updates')"
        >
          <Sparkles class="size-4 stroke-[1.8]" />
          <span class="hidden sm:inline">{{ updates.isInstalling ? '更新中' : '有更新' }}</span>
        </button>

        <UiButton v-if="!readonly" size="icon" variant="ghost" class="size-8" aria-label="打开设置" title="设置" @click="ui.openSettings()">
          <Settings class="size-[17px] stroke-[1.8]" />
        </UiButton>
        <UiButton
          size="icon"
          variant="ghost"
          class="size-8"
          aria-label="立即锁定资料库"
          title="立即锁定"
          data-vv-lock-now
          v-if="!DEMO_MODE"
          @click="lockWorkspace()"
        >
          <LockKeyhole class="size-[17px] stroke-[1.8]" />
        </UiButton>
      </div>
    </div>
  </header>
</template>
