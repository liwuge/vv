<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { Pause, Play, Volume2, VolumeX } from '@lucide/vue'
import { formatDuration } from '@/lib/utils'

const props = defineProps<{ video: HTMLVideoElement | null }>()

const playing = ref(false)
const muted = ref(false)
const volume = ref(1)
const duration = ref(0)
const currentTime = ref(0)
const bufferedEnd = ref(0)

let attached: HTMLVideoElement | null = null

const hasDuration = computed(() => Number.isFinite(duration.value) && duration.value > 0)
const isMuted = computed(() => muted.value || volume.value === 0)
const progressPercent = computed(() => {
  if (!hasDuration.value) return 0
  return Math.max(0, Math.min(100, (currentTime.value / duration.value) * 100))
})
const bufferedPercent = computed(() => {
  if (!hasDuration.value) return 0
  return Math.max(progressPercent.value, Math.min(100, (bufferedEnd.value / duration.value) * 100))
})
const volumePercent = computed(() => (isMuted.value ? 0 : Math.round(volume.value * 100)))

function clock(value: number): string {
  return formatDuration(value) || '0:00'
}

const currentLabel = computed(() => clock(currentTime.value))
const durationLabel = computed(() => (hasDuration.value ? clock(duration.value) : '0:00'))
const timelineBackground = computed(() => {
  const progress = progressPercent.value
  const buffered = bufferedPercent.value
  return `linear-gradient(to right, rgb(255 255 255) 0 ${progress}%, rgb(255 255 255 / 45%) ${progress}% ${buffered}%, rgb(255 255 255 / 22%) ${buffered}% 100%)`
})
const volumeBackground = computed(() => {
  const progress = volumePercent.value
  return `linear-gradient(to right, rgb(255 255 255) 0 ${progress}%, rgb(255 255 255 / 25%) ${progress}% 100%)`
})

function readBuffered(target: HTMLVideoElement): number {
  try {
    let end = 0
    for (let index = 0; index < target.buffered.length; index += 1) {
      const value = target.buffered.end(index)
      if (Number.isFinite(value)) end = Math.max(end, value)
    }
    return end
  } catch {
    return 0
  }
}

function syncState(): void {
  const target = props.video
  if (!target) {
    playing.value = false
    muted.value = false
    volume.value = 1
    duration.value = 0
    currentTime.value = 0
    bufferedEnd.value = 0
    return
  }
  playing.value = !target.paused && !target.ended
  muted.value = target.muted
  volume.value = target.volume
  duration.value = Number.isFinite(target.duration) ? target.duration : 0
  currentTime.value = Number.isFinite(target.currentTime) ? target.currentTime : 0
  bufferedEnd.value = readBuffered(target)
}

const mediaEvents = [
  'play',
  'pause',
  'playing',
  'ended',
  'timeupdate',
  'durationchange',
  'loadedmetadata',
  'loadeddata',
  'canplay',
  'seeking',
  'seeked',
  'progress',
  'volumechange',
  'emptied',
 ]

function detach(): void {
  if (!attached) return
  for (const event of mediaEvents) attached.removeEventListener(event, syncState)
  attached = null
}

function attach(target: HTMLVideoElement): void {
  if (attached === target) return
  detach()
  attached = target
  for (const event of mediaEvents) target.addEventListener(event, syncState)
  syncState()
}

watch(
  () => props.video,
  (target) => {
    if (target) attach(target)
    else detach()
    syncState()
  },
  { immediate: true, flush: 'post' },
)

onBeforeUnmount(detach)

function togglePlayback(): void {
  const target = props.video
  if (!target) return
  if (target.paused || target.ended) {
    try {
      void Promise.resolve(target.play()).catch(() => {})
    } catch {
      // Keep the control below clickable if the WebView rejects playback.
    }
    return
  }
  target.pause()
}

function seekFromInput(event: Event): void {
  const target = props.video
  const input = event.target as HTMLInputElement
  if (!target || !hasDuration.value) return
  const value = Number(input.value)
  if (!Number.isFinite(value)) return
  target.currentTime = Math.max(0, Math.min(duration.value, value))
  currentTime.value = target.currentTime
}

function toggleMute(): void {
  const target = props.video
  if (!target) return
  if (!target.muted && target.volume > 0) {
    target.muted = true
  } else {
    target.muted = false
    if (target.volume === 0) target.volume = 1
  }
  syncState()
}

function volumeFromInput(event: Event): void {
  const target = props.video
  if (!target) return
  const value = Number((event.target as HTMLInputElement).value)
  if (!Number.isFinite(value)) return
  target.volume = Math.max(0, Math.min(1, value))
  if (target.volume > 0) target.muted = false
  syncState()
}
</script>

<template>
  <div
    class="pointer-events-auto absolute inset-x-0 bottom-0 z-10 flex items-center gap-2 bg-gradient-to-t from-black/85 via-black/50 to-transparent px-3 pt-9 pb-2.5 text-white"
    role="group"
    aria-label="视频播放控制"
    data-vv-video-controls
    @click.stop
  >
    <button
      type="button"
      data-vv-video-play-toggle
      class="flex size-7 shrink-0 items-center justify-center rounded-[5px] text-white/90 transition-colors hover:bg-white/15 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60"
      :aria-label="playing ? '暂停' : '播放'"
      :title="playing ? '暂停' : '播放'"
      @click="togglePlayback"
    >
      <Pause v-if="playing" class="size-3.5 fill-current" />
      <Play v-else class="size-3.5 fill-current" />
    </button>

    <label class="min-w-0 flex-1">
      <span class="sr-only">播放进度</span>
      <input
        data-vv-video-progress
        type="range"
        class="vv-video-range block w-full cursor-pointer disabled:cursor-default"
        aria-label="视频进度"
        :aria-valuetext="`${currentLabel} / ${durationLabel}`"
        min="0"
        :max="hasDuration ? duration : 1"
        :step="hasDuration ? 0.1 : 1"
        :value="hasDuration ? currentTime : 0"
        :disabled="!hasDuration"
        :style="{ background: timelineBackground }"
        @input="seekFromInput"
      />
    </label>

    <span class="shrink-0 font-mono text-[10.5px] tabular-nums text-white/85" data-vv-video-time>
      {{ currentLabel }} / {{ durationLabel }}
    </span>

    <button
      type="button"
      data-vv-video-mute
      class="flex size-7 shrink-0 items-center justify-center rounded-[5px] text-white/90 transition-colors hover:bg-white/15 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60"
      :aria-label="isMuted ? '取消静音' : '静音'"
      :title="isMuted ? '取消静音' : '静音'"
      @click="toggleMute"
    >
      <VolumeX v-if="isMuted" class="size-3.5" />
      <Volume2 v-else class="size-3.5" />
    </button>
    <input
      data-vv-video-volume
      type="range"
      class="vv-video-range hidden w-16 cursor-pointer sm:block"
      aria-label="音量"
      :aria-valuetext="`${volumePercent}%`"
      min="0"
      max="1"
      step="0.05"
      :value="isMuted ? 0 : volume"
      :style="{ background: volumeBackground }"
      @input="volumeFromInput"
    />
  </div>
</template>

<style scoped>
.vv-video-range {
  height: 4px;
  border-radius: 999px;
  -webkit-appearance: none;
  appearance: none;
  outline: none;
}
.vv-video-range::-webkit-slider-thumb {
  width: 12px;
  height: 12px;
  border: 0;
  border-radius: 999px;
  background: #fff;
  box-shadow: 0 0 0 2px rgb(0 0 0 / 35%);
  cursor: pointer;
  -webkit-appearance: none;
  appearance: none;
}
.vv-video-range::-moz-range-thumb {
  width: 12px;
  height: 12px;
  border: 0;
  border-radius: 999px;
  background: #fff;
  box-shadow: 0 0 0 2px rgb(0 0 0 / 35%);
  cursor: pointer;
}
.vv-video-range:focus-visible {
  outline: 2px solid rgb(255 255 255 / 70%);
  outline-offset: 3px;
}
.vv-video-range:disabled::-webkit-slider-thumb {
  opacity: 0.7;
}
</style>