<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, watch } from 'vue'
import {
  CircleAlert,
  Clapperboard,
  SearchX,
} from '@lucide/vue'
import type { MediaItem } from '@/lib/types'
import { clampPercent } from '@/lib/utils'
import { useUiStore } from '@/stores/ui'
import { useLibraryStore } from '@/stores/library'
import { useDownloadsStore } from '@/stores/downloads'
import { useSettingsStore } from '@/stores/settings'
import { useAuthStore } from '@/stores/auth'
import { useUpdatesStore } from '@/stores/updates'
import { useToastStore } from '@/stores/toast'
import { useHiddenStore } from '@/stores/hidden'
import { useViewerStore } from '@/stores/viewer'
import LockScreen from '@/components/LockScreen.vue'
import AppToolbar from '@/components/AppToolbar.vue'
import AppSidebar from '@/components/AppSidebar.vue'
import LibraryHeader from '@/components/LibraryHeader.vue'
import MediaCard from '@/components/MediaCard.vue'
import MediaDetailDialog from '@/components/MediaDetailDialog.vue'
import MediaEditorDialog from '@/components/MediaEditorDialog.vue'
import PlayerDialog from '@/components/PlayerDialog.vue'
import ImportLinkDialog from '@/components/ImportLinkDialog.vue'
import DownloadQueueDialog from '@/components/DownloadQueueDialog.vue'
import SettingsDialog from '@/components/SettingsDialog.vue'
import HiddenVaultDialog from '@/components/HiddenVaultDialog.vue'
import HiddenVaultPanel from '@/components/HiddenVaultPanel.vue'
import MediaViewer from '@/components/MediaViewer.vue'
import DeleteConfirmDialog from '@/components/DeleteConfirmDialog.vue'
import EmptyState from '@/components/ui/EmptyState.vue'
import ToastHost from '@/components/ui/ToastHost.vue'
import DemoBanner from '@/components/DemoBanner.vue'
import { DEMO_MODE } from '@/lib/demo'

const ui = useUiStore()
const library = useLibraryStore()
const downloads = useDownloadsStore()
const settings = useSettingsStore()
const auth = useAuthStore()
const updates = useUpdatesStore()
const toast = useToastStore()
const hidden = useHiddenStore()
const viewer = useViewerStore()
const readonly = computed(() => ui.backendKind === 'remote')

const skeletonCards = Array.from({ length: 8 }, (_, index) => index)
const activityEvents = ['keydown', 'pointerdown', 'pointermove', 'wheel', 'touchstart', 'focusin'] as const
let idleTimer: ReturnType<typeof setInterval> | undefined
let lastActivity = Date.now()
let workspaceStarted = false

function progressFor(item: MediaItem): number | undefined {
  const job = downloads.activeJobForItem(item.id)
  if (!job) return undefined
  if (!job.totalBytes || job.totalBytes <= 0) return job.status === 'queued' ? 0 : undefined
  return Math.round(clampPercent((job.bytesDownloaded / job.totalBytes) * 100))
}

function openImportFromEmpty(): void {
  ui.openImport('')
}

async function startWorkspace(): Promise<void> {
  if (workspaceStarted) return
  workspaceStarted = true
  await Promise.allSettled([library.init(), settings.init()])
  if (!readonly.value) {
    await downloads.init()
    await updates.init()
    if (settings.settings.autoCheckUpdates) void runAutoUpdateCheck()
  }
}

async function runAutoUpdateCheck(): Promise<void> {
  if (!updates.supported || !settings.settings.autoCheckUpdates) return
  await updates.init()
  if (!auth.isUnlocked || !settings.settings.autoCheckUpdates || updates.phase !== 'idle') return
  const found = await updates.check({ silent: true })
  if (found && auth.isUnlocked) {
    toast.info(`发现新版本 v${found.version}，可在“设置 → 在线更新”中安装`)
  }
}

function recordActivity(): void {
  lastActivity = Date.now()
}

function stopIdleWatch(): void {
  if (idleTimer !== undefined) {
    clearInterval(idleTimer)
    idleTimer = undefined
  }
  for (const event of activityEvents) window.removeEventListener(event, recordActivity, true)
  document.removeEventListener('visibilitychange', onVisibilityChange)
}

function lockAfterIdle(): void {
  viewer.close()
  ui.closeAllOverlays()
  if (!readonly.value) void hidden.lockNow()
  auth.lockNow()
}

function checkIdle(): void {
  if (!auth.isUnlocked || document.hidden) return
  // The recovery code is shown exactly once. Never auto-lock the screen while it is on display,
  // otherwise the user would lose the only way to recover the hidden vault.
  if (hidden.dialog === 'recovery') {
    lastActivity = Date.now()
    return
  }
  const minutes = settings.settings.autoLockMinutes || 30
  if (Date.now() - lastActivity >= Math.min(1440, Math.max(1, minutes)) * 60_000) {
    lockAfterIdle()
  }
}

function onVisibilityChange(): void {
  if (document.hidden) return
  checkIdle()
  if (auth.isUnlocked) recordActivity()
}

function startIdleWatch(): void {
  stopIdleWatch()
  lastActivity = Date.now()
  for (const event of activityEvents) window.addEventListener(event, recordActivity, { capture: true, passive: true })
  document.addEventListener('visibilitychange', onVisibilityChange)
  idleTimer = setInterval(checkIdle, 1000)
}

watch(
  () => auth.isUnlocked,
  (unlocked, wasUnlocked) => {
    if (unlocked) {
      startIdleWatch()
      void startWorkspace()
      return
    }
    stopIdleWatch()
    if (wasUnlocked) {
      viewer.close()
      ui.closeAllOverlays()
      if (!readonly.value) void hidden.lockNow()
    }
  },
)

watch(
  () => settings.settings.autoCheckUpdates,
  (enabled) => {
    if (enabled && !readonly.value && auth.isUnlocked && updates.phase === 'idle') void runAutoUpdateCheck()
  },
)

onMounted(() => {
  void auth.init()
})

onBeforeUnmount(() => {
  stopIdleWatch()
  void downloads.dispose()
  void updates.dispose()
})
</script>

<template>
  <div class="flex h-full min-h-0 flex-col overflow-hidden bg-background text-foreground">
    <DemoBanner v-if="DEMO_MODE" />
    <template v-if="auth.isUnlocked">
    <AppToolbar />

    <div class="flex min-h-0 flex-1 overflow-hidden">
      <AppSidebar />

      <main class="relative flex min-w-0 flex-1 flex-col overflow-hidden bg-background">
        <HiddenVaultPanel v-if="hidden.browsing && !readonly" />
        <template v-else>
        <LibraryHeader />

        <div
          v-if="library.storageError"
          class="mx-3 mt-3 flex shrink-0 items-start gap-2 rounded-[5px] border border-destructive/25 bg-destructive/6 px-3 py-2.5 text-[12px] leading-[18px] text-destructive sm:mx-5"
          role="alert"
        >
          <CircleAlert class="mt-0.5 size-3.5 shrink-0" />
          <div class="min-w-0 flex-1">
            <p class="font-medium">本地存储暂时不可用</p>
            <p class="mt-0.5 break-words opacity-90">{{ library.storageError }}。当前更改可能只在本次会话中保留。</p>
          </div>
        </div>

        <div class="vv-workspace-scrollbar min-h-0 flex-1 overflow-y-auto">
          <div class="mx-auto w-full max-w-[1760px] px-3 pt-4 pb-10 sm:px-5">
            <!-- First-loading skeleton; the shell itself never blocks. -->
            <div
              v-if="!library.loaded"
              class="grid grid-cols-[repeat(auto-fill,minmax(min(100%,260px),1fr))] gap-3.5"
              aria-label="正在加载资料库"
              aria-busy="true"
            >
              <div
                v-for="index in skeletonCards"
                :key="index"
                class="aspect-video animate-pulse overflow-hidden rounded-[6px] border border-border bg-muted"
              >
              </div>
            </div>

            <!-- Truly empty library: guide toward the primary action. -->
            <EmptyState
              v-else-if="library.items.length === 0"
              :icon="Clapperboard"
              title="资料库还是空的"
              :action-label="readonly ? '' : '导入第一个链接'"
              @action="openImportFromEmpty"
            >
            </EmptyState>

            <!-- Non-empty library but no matching records. -->
            <EmptyState
              v-else-if="ui.filteredItems.length === 0"
              :icon="SearchX"
              title="没有符合条件的项目"
              :action-label="ui.anyFilter ? '清除全部筛选' : readonly ? '' : '导入链接'"
              @action="ui.anyFilter ? ui.clearAllFilters() : openImportFromEmpty()"
            >
            </EmptyState>

            <template v-else>
              <div
                class="grid grid-cols-[repeat(auto-fill,minmax(min(100%,260px),1fr))] gap-3.5"
                data-vv-library-grid
              >
                <MediaCard
                  v-for="item in ui.filteredItems"
                  :key="item.id"
                  :item="item"
                  :downloading="Boolean(downloads.activeJobForItem(item.id))"
                  :progress="progressFor(item)"
                  @detail="ui.openDetail(item.id)"
                  @play="ui.openPlayer(item.id)"
                  @download="ui.downloadItem(item)"
                   @edit="ui.openEditor(item.id)"
                   @reveal="ui.revealItem(item)"
                   @favorite="ui.toggleFavorite(item.id)"
                   @delete="ui.requestDelete(item)"
                   @hide="hidden.requestHide(item)"
                />
              </div>

              <div class="mt-7 flex items-center justify-between gap-3 border-t border-border/60 pt-3 text-[11px] text-muted-foreground/75">
                <span>已显示 {{ ui.filteredItems.length }} / {{ library.items.length }} 个项目</span>
              </div>
            </template>
          </div>
        </div>
        </template>
      </main>
    </div>

    <MediaDetailDialog />
    <MediaEditorDialog v-if="!readonly" />
    <PlayerDialog />
    <ImportLinkDialog v-if="!readonly" />
    <DownloadQueueDialog v-if="!readonly" />
    <SettingsDialog v-if="!readonly" />
    <HiddenVaultDialog v-if="!readonly" />
    <MediaViewer />
    <DeleteConfirmDialog v-if="!readonly" />
    <ToastHost />
    </template>
    <LockScreen v-else />
  </div>
</template>
