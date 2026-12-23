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
  User,
  Users,
} from '@lucide/vue'
import type { MediaItem } from '@/lib/types'
import { SOURCE_META, isImageOnlyMedia, playableMediaUrl } from '@/lib/sources'
import { formatDuration } from '@/lib/utils'
import { DEMO_MODE } from '@/lib/demo'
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
const visibleTags = computed(() => props.item.tags.slice(0, 3))
const moreTagCount = computed(() => Math.max(0, props.item.tags.length - visibleTags.value.length))
const performersText = computed(() => props.item.performers.join(' / '))
const canStream = computed(() => Boolean(playableMediaUrl(props.item)))
const canDownload = computed(() => !isImageOnlyMedia(props.item))
</script>

<template>
  <article
    class="group relative flex min-w-0 flex-col overflow-hidden rounded-[6px] border border-border bg-card shadow-[0_1px_2px_rgba(0,0,0,0.025)] transition-[border-color,box-shadow,transform] duration-200 hover:-translate-y-px hover:border-foreground/20 hover:shadow-[0_10px_30px_rgba(0,0,0,0.09)] dark:hover:shadow-[0_12px_32px_rgba(0,0,0,0.35)]"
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
        class="pointer-events-none absolute bottom-2.5 left-2.5 inline-flex h-5.5 items-center gap-1.5 rounded-[4px] bg-black/65 px-2 text-[10.5px] font-medium text-white backdrop-blur-[6px]"
      >
        <LoaderCircle class="size-3 animate-spin" />
        下载中{{ typeof progress === 'number' ? ` ${progress}%` : '' }}
      </span>
      <span
        v-else-if="item.localPath"
        class="pointer-events-none absolute bottom-2.5 left-2.5 inline-flex h-5.5 items-center gap-1 rounded-[4px] bg-emerald-950/70 px-1.5 text-[10px] font-medium text-emerald-100 backdrop-blur-[6px]"
      >
        <HardDrive class="size-3" />
        本地
      </span>

      <span
        v-if="canStream"
        class="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/10 opacity-0 transition-opacity duration-200 group-hover:opacity-100"
      >
        <span class="flex size-10 items-center justify-center rounded-full bg-white/92 text-zinc-900 shadow-[0_6px_20px_rgba(0,0,0,0.25)] backdrop-blur-sm">
          <Play class="ml-0.5 size-4 fill-current stroke-[1.5]" />
        </span>
      </span>

      <span
        v-if="downloading"
        class="pointer-events-none absolute bottom-0 left-0 h-[3px] bg-primary transition-[width] duration-300"
        :style="{ width: `${progress ?? 30}%` }"
      />
    </button>

    <div class="flex flex-1 flex-col px-3 pt-2.5 pb-2">
      <button
        type="button"
        class="block w-full text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
        @click="emit('detail')"
      >
        <h3 class="line-clamp-2 min-h-[38px] text-[13.5px] font-semibold leading-[19px] tracking-[-0.006em] text-card-foreground transition-colors group-hover:text-primary">
          {{ item.title }}
        </h3>
      </button>

      <div class="mt-1.5 flex min-w-0 items-center gap-1.5 text-[11.5px] leading-4 text-muted-foreground">
        <User class="size-3.5 shrink-0 stroke-[1.6] text-muted-foreground/70" />
        <span class="min-w-0 flex-1 truncate">{{ item.author || '未知作者' }}</span>
        <span v-if="item.year" class="shrink-0 tabular-nums">{{ item.year }}</span>
      </div>

      <div class="mt-1 flex min-w-0 items-center gap-1.5 text-[11.5px] leading-4 text-muted-foreground">
        <Users class="size-3.5 shrink-0 stroke-[1.6] text-muted-foreground/70" />
        <span v-if="performersText" class="min-w-0 truncate">{{ performersText }}</span>
        <span v-else class="min-w-0 truncate text-muted-foreground/55">未标注出演</span>
      </div>

      <div class="mt-2.5 flex min-h-[22px] flex-wrap items-center gap-1">
        <span
          v-for="tag in visibleTags"
          :key="tag"
          class="inline-flex h-5 items-center rounded-[4px] bg-secondary px-1.5 text-[10.5px] font-medium leading-none text-secondary-foreground"
        >
          #{{ tag }}
        </span>
        <span v-if="moreTagCount" class="inline-flex h-5 items-center rounded-[4px] px-1 text-[10.5px] font-medium text-muted-foreground">
          +{{ moreTagCount }}
        </span>
        <span v-if="!item.tags.length" class="inline-flex h-5 items-center text-[10.5px] text-muted-foreground/55">未加标签</span>
      </div>

      <div class="mt-auto flex items-center gap-1 border-t border-border/65 pt-2">
        <UiButton
          variant="secondary"
          size="sm"
          class="h-7 flex-1 justify-start bg-primary/10 px-2 text-[12px] text-primary hover:bg-primary/15"
          :disabled="!canStream"
          :title="canStream ? '在线播放' : '该条目尚未解析出可播放地址'"
          @click="emit('play')"
        >
          <Play class="size-3.5 fill-current stroke-[1.5]" />
          {{ item.localPath ? '播放本地' : '播放' }}
        </UiButton>

        <UiButton
          v-if="!item.localPath && canDownload"
          variant="ghost"
          size="icon-sm"
          class="size-7 text-muted-foreground"
          :aria-label="downloading ? '正在下载，查看队列' : `下载 ${item.title}`"
          :title="downloading ? '下载中 · 查看队列' : '下载'"
          @click="emit('download')"
        >
          <LoaderCircle v-if="downloading" class="size-3.5 animate-spin" />
          <Download v-else class="size-3.5" />
        </UiButton>
        <UiButton
          v-else-if="item.localPath"
          variant="ghost"
          size="icon-sm"
          class="size-7 text-muted-foreground"
          :aria-label="`显示「${item.title}」的文件位置`"
          title="显示文件位置"
          @click="emit('reveal')"
        >
          <Folder class="size-3.5" />
        </UiButton>

        <UiButton
          variant="ghost"
          size="icon-sm"
          class="size-7"
          :class="item.favorite ? 'text-rose-500 hover:text-rose-600' : 'text-muted-foreground'"
          :aria-label="item.favorite ? `取消收藏 ${item.title}` : `收藏 ${item.title}`"
          :title="item.favorite ? '取消收藏' : '加入收藏'"
          :aria-pressed="Boolean(item.favorite)"
          data-vv-favorite-toggle
          @click="emit('favorite')"
        >
          <Heart class="size-3.5" :class="{ 'fill-current': item.favorite }" />
        </UiButton>

        <UiButton
          v-if="!DEMO_MODE"
          variant="ghost"
          size="icon-sm"
          class="size-7 text-muted-foreground"
          :aria-label="`隐藏 ${item.title}`"
          title="隐藏（移入隐藏空间）"
          data-vv-hide-card
          @click="emit('hide')"
        >
          <EyeOff class="size-3.5" />
        </UiButton>

        <UiButton
          variant="ghost"
          size="icon-sm"
          class="size-7 text-muted-foreground"
          :aria-label="`编辑 ${item.title}`"
          title="编辑项目"
          @click="emit('edit')"
        >
          <Pencil class="size-3.5" />
        </UiButton>
        <UiButton
          variant="ghost"
          size="icon-sm"
          class="size-7 text-muted-foreground hover:text-destructive"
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
