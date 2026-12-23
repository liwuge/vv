<script setup lang="ts">
import { ref, watch } from 'vue'
import { EyeOff, Film, Lock, Trash2 } from '@lucide/vue'
import type { MediaItem } from '@/lib/types'
import { SOURCE_META } from '@/lib/sources'
import { formatDuration } from '@/lib/utils'
import { useHiddenStore } from '@/stores/hidden'
import { useUiStore } from '@/stores/ui'
import UiButton from '@/components/ui/UiButton.vue'
import SourceIcon from '@/components/ui/SourceIcon.vue'

const hidden = useHiddenStore()
const ui = useUiStore()

const confirmId = ref<string | null>(null)
const coverFailed = ref<Record<string, boolean>>({})

watch(
  () => hidden.items,
  () => {
    confirmId.value = null
  },
)

function openDetail(item: MediaItem): void {
  ui.openDetail(item.id)
}

async function lockVault(): Promise<void> {
  await hidden.lockNow()
}

async function unhide(item: MediaItem): Promise<void> {
  confirmId.value = null
  await hidden.unhide(item.id)
}

function askDelete(item: MediaItem): void {
  confirmId.value = confirmId.value === item.id ? null : item.id
}

async function confirmDelete(item: MediaItem): Promise<void> {
  await hidden.removeHidden(item.id)
  confirmId.value = null
}
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col overflow-hidden" data-vv-hidden-panel>
    <header class="shrink-0 border-b border-border/60 px-3 pt-4 pb-3 sm:px-5">
      <div class="flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
        <div class="min-w-0">
          <div class="flex items-center gap-2">
            <h1 class="text-[18px] font-semibold leading-6 tracking-[-0.02em] text-foreground">隐藏空间</h1>
            <span
              class="inline-flex h-5 min-w-5 items-center justify-center rounded-[4px] bg-secondary px-1.5 text-[11px] font-semibold text-muted-foreground tabular-nums"
              data-vv-hidden-count
            >
              {{ hidden.items.length }}
            </span>
          </div>
          <p class="mt-0.5 text-[12px] leading-[18px] text-muted-foreground">
            这里的内容独立加密保存，不会出现在资料库、搜索与快捷计数中。
          </p>
        </div>
        <UiButton variant="outline" size="sm" data-vv-hidden-lock @click="lockVault">
          <Lock class="size-3.5" />
          上锁并退出
        </UiButton>
      </div>
    </header>

    <div class="vv-workspace-scrollbar min-h-0 flex-1 overflow-y-auto">
      <div class="mx-auto w-full max-w-[1760px] px-3 pt-4 pb-10 sm:px-5">
        <div
          v-if="hidden.items.length === 0"
          class="flex min-h-[320px] flex-col items-center justify-center px-6 py-12 text-center"
          data-vv-hidden-empty
        >
          <div class="mb-4 flex size-12 items-center justify-center rounded-[7px] border border-border bg-card text-muted-foreground shadow-sm">
            <EyeOff class="size-5 stroke-[1.5]" />
          </div>
          <h3 class="text-[15px] font-semibold tracking-[-0.01em] text-foreground">隐藏空间还是空的</h3>
          <p class="mt-1.5 max-w-[380px] text-[13px] leading-5 text-muted-foreground">
            在资料库的条目详情中点击「隐藏」，即可把项目移到这里。
          </p>
        </div>

        <div
          v-else
          class="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4"
          data-vv-hidden-grid
        >
          <article
            v-for="item in hidden.items"
            :key="item.id"
            class="group flex min-w-0 flex-col overflow-hidden rounded-[6px] border border-border bg-card shadow-[0_1px_2px_rgba(0,0,0,0.025)] transition-[border-color,box-shadow] duration-200 hover:border-foreground/20 hover:shadow-[0_10px_30px_rgba(0,0,0,0.09)] dark:hover:shadow-[0_12px_32px_rgba(0,0,0,0.35)]"
            :data-vv-hidden-item="item.id"
          >
            <button
              type="button"
              class="relative block aspect-video w-full shrink-0 cursor-pointer overflow-hidden bg-muted text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
              :aria-label="`查看「${item.title}」详情`"
              @click="openDetail(item)"
            >
              <img
                v-if="item.coverUrl && !coverFailed[item.id]"
                :src="item.coverUrl"
                alt=""
                loading="lazy"
                decoding="async"
                draggable="false"
                class="absolute inset-0 size-full object-cover"
                @error="coverFailed[item.id] = true"
              />
              <template v-else>
                <div :class="['absolute inset-0 bg-linear-to-br', SOURCE_META[item.source].placeholderGradient]" />
                <div class="absolute inset-0 flex items-center justify-center text-white/75">
                  <Film class="size-7 stroke-[1.4]" />
                </div>
              </template>
              <span
                class="pointer-events-none absolute top-2.5 left-2.5 inline-flex h-5.5 items-center gap-1 rounded-[4px] bg-black/58 px-1.5 text-[10px] font-medium text-white ring-1 ring-white/10 backdrop-blur-[6px]"
              >
                <SourceIcon :source="item.source" class="size-3 text-white/90" />
                {{ SOURCE_META[item.source].label }}
              </span>
              <span
                v-if="formatDuration(item.durationSec)"
                class="pointer-events-none absolute top-2.5 right-2.5 inline-flex h-5.5 items-center rounded-[4px] bg-black/58 px-1.5 text-[10.5px] font-medium text-white tabular-nums ring-1 ring-white/10 backdrop-blur-[6px]"
              >
                {{ formatDuration(item.durationSec) }}
              </span>
            </button>

            <div class="flex flex-1 flex-col p-3">
              <h3 class="line-clamp-2 text-[13px] font-semibold leading-5 text-foreground">
                <button type="button" class="text-left hover:underline" @click="openDetail(item)">
                  {{ item.title }}
                </button>
              </h3>
              <p v-if="item.author || item.performers.length" class="mt-1 truncate text-[11.5px] text-muted-foreground">
                {{ item.author || item.performers.join(' / ') }}
              </p>
              <div class="mt-3 flex flex-wrap items-center gap-2">
                <UiButton variant="secondary" size="sm" class="flex-1" @click="openDetail(item)">查看</UiButton>
                <UiButton variant="outline" size="sm" data-vv-hidden-unhide @click="unhide(item)">取消隐藏</UiButton>
                <UiButton
                  variant="ghost"
                  size="icon-sm"
                  class="text-muted-foreground hover:text-destructive"
                  :aria-label="`删除「${item.title}」`"
                  :title="`删除「${item.title}」`"
                  data-vv-hidden-delete
                  @click="askDelete(item)"
                >
                  <Trash2 class="size-3.5" />
                </UiButton>
              </div>

              <div
                v-if="confirmId === item.id"
                class="mt-2 rounded-[5px] border border-destructive/30 bg-destructive/5 p-2.5 text-[12px]"
                role="alertdialog"
                data-vv-hidden-delete-confirm
              >
                <p class="leading-5 text-foreground">确定永久删除「{{ item.title }}」？删除后无法恢复，也不会回到资料库。</p>
                <div class="mt-2 flex justify-end gap-2">
                  <UiButton variant="outline" size="sm" @click="confirmId = null">保留</UiButton>
                  <UiButton
                    variant="destructive"
                    size="sm"
                    data-vv-hidden-delete-confirm-button
                    @click="confirmDelete(item)"
                  >
                    确认删除
                  </UiButton>
                </div>
              </div>
            </div>
          </article>
        </div>
      </div>
    </div>
  </div>
</template>
