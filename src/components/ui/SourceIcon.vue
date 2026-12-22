<script setup lang="ts">
import { Film, Globe, HardDrive, Magnet, Send, XIcon } from '@lucide/vue'
import type { SourceId } from '@/lib/types'

const props = withDefaults(defineProps<{ source: SourceId; class?: string }>(), { class: '' })

const icons = {
  x: XIcon,
  telegram: Send,
  missav: Film,
  magnet: Magnet,
  local: HardDrive,
  web: Globe,
}
</script>

<template>
  <component :is="icons[props.source] || Globe" :class="['size-4 shrink-0', props.class]" />
</template>
