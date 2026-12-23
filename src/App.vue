<script setup lang="ts">
import { onBeforeUnmount, onMounted, watch } from 'vue'
import {
  CircleAlert,
  Clapperboard,
  FolderOpen,
  Plus,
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
import UiButton from '@/components/ui/UiButton.vue'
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
  await downloads.init()
  await updates.init()
  if (settings.settings.autoCheckUpdates) void runAutoUpdateCheck()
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
  void hidden.lockNow()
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
      void hidden.lockNow()
    }
  },
)

watch(
  () => settings.settings.autoCheckUpdates,
  (enabled) => {
    if (enabled && auth.isUnlocked && updates.phase === 'idle') void runAutoUpdateCheck()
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
        <HiddenVaultPanel v-if="hidden.browsing" />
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
              class="grid grid-cols-[repeat(auto-fill,minmax(min(100%,228px),1fr))] gap-3.5"
              aria-label="正在加载资料库"
              aria-busy="true"
            >
              <div
                v-for="index in skeletonCards"
                :key="index"
                class="overflow-hidden rounded-[6px] border border-border bg-card"
              >
                <div class="aspect-video w-full animate-pulse bg-muted" />
                <div class="space-y-2.5 px-3 pt-3 pb-3">
                  <div class="h-3 w-[88%] animate-pulse rounded-[3px] bg-muted" />
                  <div class="h-3 w-[58%] animate-pulse rounded-[3px] bg-muted" />
                  <div class="flex gap-1.5 pt-1.5">
                    <div class="h-5 w-12 animate-pulse rounded-[4px] bg-muted" />
                    <div class="h-5 w-10 animate-pulse rounded-[4px] bg-muted" />
                    <div class="h-5 w-14 animate-pulse rounded-[4px] bg-muted" />
                  </div>
                  <div class="mt-2 h-7 w-full animate-pulse rounded-[4px] bg-muted/80" />
                </div>
              </div>
            </div>

            <!-- Truly empty library: guide toward the primary action. -->
            <EmptyState
              v-else-if="library.items.length === 0"
              :icon="Clapperboard"
              title="资料库还是空的"
              description="从 X、Telegram、MissAV 或磁力链接导入第一个项目，也可以手动新建一条媒体记录。"
              action-label="导入第一个链接"
              hint="也可以点击工具栏的“新建条目”手动录入；所有改动保存在本地。"
              @action="openImportFromEmpty"
            >
            </EmptyState>

            <!-- Non-empty library but no matching records. -->
            <EmptyState
              v-else-if="ui.filteredItems.length === 0"
              :icon="SearchX"
              title="没有符合条件的项目"
              :description="
                ui.anyFilter
                  ? '当前筛选或搜索条件下没有匹配的条目。可以移除部分条件，或换一个关键词。'
                  : '当前视图下暂时没有可显示的内容，导入新链接或切换其他浏览视图。'
              "
              :action-label="ui.anyFilter ? '清除全部筛选' : '导入链接'"
              hint="提示：在搜索框中按 / 可以快速聚焦；导入后可在详情页补充作者、出演与标签。"
              @action="ui.anyFilter ? ui.clearAllFilters() : openImportFromEmpty()"
            >
            </EmptyState>

            <template v-else>
              <div class="mb-2.5 flex min-h-6 items-center justify-between gap-3">
                <div class="flex min-w-0 items-center gap-2 text-[11.5px] text-muted-foreground">
                  <span class="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap font-medium text-foreground">
                    <span class="size-1.5 rounded-full bg-primary" />
                    海报卡片
                  </span>
                  <span class="hidden text-muted-foreground/45 sm:inline">/</span>
                  <span class="hidden truncate sm:inline">点击封面查看详情，卡片底部可播放、下载或编辑</span>
                </div>
                <UiButton
                  variant="ghost"
                  size="sm"
                  class="hidden h-7 shrink-0 px-2 text-[11.5px] text-muted-foreground sm:inline-flex"
                  @click="ui.openImport('')"
                >
                  <Plus class="size-3.5" />
                  导入链接
                </UiButton>
              </div>

              <div
                class="grid grid-cols-[repeat(auto-fill,minmax(min(100%,228px),1fr))] gap-3.5"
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
                <span class="hidden items-center gap-1.5 sm:inline-flex">
                  <FolderOpen class="size-3.5 stroke-[1.7]" />
                  本地优先 · 改动即时保存
                </span>
              </div>
            </template>
          </div>
        </div>
        </template>
      </main>
    </div>

    <MediaDetailDialog />
    <MediaEditorDialog />
    <PlayerDialog />
    <ImportLinkDialog />
    <DownloadQueueDialog />
    <SettingsDialog />
    <HiddenVaultDialog />
    <MediaViewer />
    <DeleteConfirmDialog />
    <ToastHost />
    </template>
    <LockScreen v-else />
  </div>
</template>
