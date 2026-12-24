<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import {
  Clock,
  Download,
  EyeOff,
  Film,
  Folder,
  HardDrive,
  Heart,
  LoaderCircle,
  Pencil,
  Play,
  Trash2,
} from '@lucide/vue'
import type { MediaItem } from '@/lib/types'
import { SOURCE_META, isImageOnlyMedia, playableMediaUrl } from '@/lib/sources'
import { formatDuration } from '@/lib/utils'
import { DEMO_MODE } from '@/lib/demo'
import { getBackend } from '@/lib/backend'
import UiButton from '@/components/ui/UiButton.vue'
import SourceIcon from '@/components/ui/SourceIcon.vue'

const props = withDefaults(
  defineProps<{
    item: MediaItem
    downloading?: boolean
    progress?: number
  }>(),
  { downloading: false, progress: undefined },
)

const emit = defineEmits<{
  play: []
  download: []
  detail: []
  edit: []
  reveal: []
  favorite: []
  delete: []
  hide: []
}>()

const readonly = getBackend().kind === 'remote'

const coverFailed = ref(false)
watch(
  () => props.item.coverUrl,
  () => {
    coverFailed.value = false
  },
)

const meta = computed(() => SOURCE_META[props.item.source])
const showCover = computed(() => Boolean(props.item.coverUrl) && !coverFailed.value)
const durationText = computed(() => formatDuration(props.item.durationSec))
const performersText = computed(() => props.item.performers.join(' / '))
const detailLine = computed(() => {
  const pieces: string[] = []
  if (props.item.author) pieces.push(props.item.author)
  if (props.item.year) pieces.push(String(props.item.year))
  if (performersText.value) pieces.push(`出演 ${performersText.value}`)
  return pieces.join(' · ')
})
const canStream = computed(() => Boolean(playableMediaUrl(props.item)))
const canDownload = computed(() => !isImageOnlyMedia(props.item))
</script>

<template>
  <article
    class="group relative min-w-0 overflow-hidden rounded-[6px] border border-border bg-card shadow-[0_1px_2px_rgba(0,0,0,0.025)] transition-[border-color,box-shadow,transform] duration-200 hover:-translate-y-px hover:border-foreground/20 hover:shadow-[0_10px_30px_rgba(0,0,0,0.09)] dark:hover:shadow-[0_12px_32px_rgba(0,0,0,0.35)]"
  >
    <button
      type="button"
      class="relative block aspect-video w-full shrink-0 cursor-pointer overflow-hidden bg-muted text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      :aria-label="`查看「${item.title}」详情`"
      @click="emit('detail')"
    >
      <img
        v-if="showCover"
        :src="item.coverUrl"
        alt=""
        loading="lazy"
        decoding="async"
        draggable="false"
        class="absolute inset-0 size-full object-cover transition-transform duration-[600ms] ease-out group-hover:scale-[1.035]"
        @error="coverFailed = true"
      />
      <template v-else>
        <div :class="['absolute inset-0 bg-linear-to-br', meta.placeholderGradient]" />
        <div class="absolute inset-0 bg-[radial-gradient(circle_at_20%_15%,rgba(255,255,255,0.22),transparent_46%)]" />
        <div class="absolute inset-0 flex items-center justify-center text-white/75">
          <Film class="size-7 stroke-[1.4]" />
        </div>
      </template>

      <div class="pointer-events-none absolute inset-x-0 top-0 h-16 bg-linear-to-b from-black/35 to-transparent" />

      <span class="pointer-events-none absolute top-2.5 left-2.5 inline-flex h-5.5 items-center gap-1 rounded-[4px] bg-black/58 px-1.5 text-[10px] font-medium text-white ring-1 ring-white/10 backdrop-blur-[6px]">
        <SourceIcon :source="item.source" class="size-3 text-white/90" />
        {{ meta.label }}
      </span>

      <span
        v-if="durationText"
        class="pointer-events-none absolute top-2.5 right-2.5 inline-flex h-5.5 items-center gap-1 rounded-[4px] bg-black/58 px-1.5 text-[10.5px] font-medium text-white tabular-nums ring-1 ring-white/10 backdrop-blur-[6px]"
      >
        <Clock class="size-2.5 stroke-[2]" />
        {{ durationText }}
      </span>

      <span
        v-if="downloading"
        class="pointer-events-none absolute bottom-2.5 left-2.5 inline-flex h-5.5 items-center gap-1.5 rounded-[4px] bg-black/65 px-2 text-[10.5px] font-medium text-white backdrop-blur-[6px] transition-opacity group-hover:opacity-0"
      >
        <LoaderCircle class="size-3 animate-spin" />
        下载中{{ typeof progress === 'number' ? ` ${progress}%` : '' }}
      </span>
      <span
        v-else-if="item.localPath"
        class="pointer-events-none absolute bottom-2.5 left-2.5 inline-flex h-5.5 items-center gap-1 rounded-[4px] bg-emerald-950/70 px-1.5 text-[10px] font-medium text-emerald-100 backdrop-blur-[6px] transition-opacity group-hover:opacity-0"
      >
        <HardDrive class="size-3" />
        本地
      </span>

      <span
        v-if="downloading"
        class="pointer-events-none absolute bottom-0 left-0 h-[3px] bg-primary transition-[width] duration-300 group-hover:opacity-0"
        :style="{ width: `${progress ?? 30}%` }"
      />
    </button>

    <div
      class="pointer-events-none invisible absolute inset-0 flex flex-col justify-end bg-linear-to-t from-black/90 via-black/45 to-transparent p-2.5 opacity-0 transition-opacity duration-200 group-hover:visible group-hover:opacity-100 group-focus-within:visible group-focus-within:opacity-100"
    >
      <button
        type="button"
        class="pointer-events-auto block w-full rounded-[2px] text-left outline-none focus-visible:ring-2 focus-visible:ring-white/70"
        @click="emit('detail')"
      >
        <h3 class="line-clamp-2 text-[13.5px] font-semibold leading-[19px] tracking-[-0.006em] text-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.35)]">
          {{ item.title }}
        </h3>
      </button>

      <p v-if="detailLine" class="mt-0.5 truncate px-0.5 text-[11px] leading-4 text-white/75">{{ detailLine }}</p>

      <div class="pointer-events-auto mt-2 flex w-fit max-w-full items-center gap-0.5 rounded-[7px] border border-white/10 bg-black/45 p-1 backdrop-blur-md">
        <UiButton
          variant="ghost"
          size="icon-sm"
          class="size-7 text-white/85 hover:bg-white/15 hover:text-white focus-visible:ring-white/70"
          :disabled="!canStream"
          :title="canStream ? '在线播放' : '该条目尚未解析出可播放地址'"
          :aria-label="`播放 ${item.title}`"
          @click="emit('play')"
        >
          <Play class="size-3.5 fill-current stroke-[1.5]" />
        </UiButton>

        <UiButton
          v-if="!readonly && !item.localPath && canDownload"
          variant="ghost"
          size="icon-sm"
          class="size-7 text-white/85 hover:bg-white/15 hover:text-white focus-visible:ring-white/70"
          :aria-label="downloading ? '正在下载，查看队列' : `下载 ${item.title}`"
          :title="downloading ? '下载中 · 查看队列' : '下载'"
          @click="emit('download')"
        >
          <LoaderCircle v-if="downloading" class="size-3.5 animate-spin" />
          <Download v-else class="size-3.5" />
        </UiButton>
        <UiButton
          v-else-if="!readonly && item.localPath"
          variant="ghost"
          size="icon-sm"
          class="size-7 text-white/85 hover:bg-white/15 hover:text-white focus-visible:ring-white/70"
          :aria-label="`显示「${item.title}」的文件位置`"
          title="显示文件位置"
          @click="emit('reveal')"
        >
          <Folder class="size-3.5" />
        </UiButton>

        <UiButton
          v-if="!readonly"
          variant="ghost"
          size="icon-sm"
          class="size-7 focus-visible:ring-white/70"
          :class="item.favorite ? 'text-rose-300 hover:bg-rose-400/20 hover:text-rose-100' : 'text-white/85 hover:bg-white/15 hover:text-white'"
          :aria-label="item.favorite ? `取消收藏 ${item.title}` : `收藏 ${item.title}`"
          :title="item.favorite ? '取消收藏' : '加入收藏'"
          :aria-pressed="Boolean(item.favorite)"
          data-vv-favorite-toggle
          @click="emit('favorite')"
        >
          <Heart class="size-3.5" :class="{ 'fill-current': item.favorite }" />
        </UiButton>

        <UiButton
          v-if="!DEMO_MODE && !readonly"
          variant="ghost"
          size="icon-sm"
          class="size-7 text-white/85 hover:bg-white/15 hover:text-white focus-visible:ring-white/70"
          :aria-label="`隐藏 ${item.title}`"
          title="隐藏（移入隐藏空间）"
          data-vv-hide-card
          @click="emit('hide')"
        >
          <EyeOff class="size-3.5" />
        </UiButton>

        <UiButton
          v-if="!readonly"
          variant="ghost"
          size="icon-sm"
          class="size-7 text-white/85 hover:bg-white/15 hover:text-white focus-visible:ring-white/70"
          :aria-label="`编辑 ${item.title}`"
          title="编辑项目"
          @click="emit('edit')"
        >
          <Pencil class="size-3.5" />
        </UiButton>
        <UiButton
          v-if="!readonly"
          variant="ghost"
          size="icon-sm"
          class="size-7 text-white/85 hover:bg-destructive/25 hover:text-red-200 focus-visible:ring-white/70"
          :aria-label="`删除 ${item.title}`"
          title="从资料库移除"
          data-vv-delete-item
          @click="emit('delete')"
        >
          <Trash2 class="size-3.5" />
        </UiButton>
      </div>
    </div>
  </article>
</template>
