<script setup lang="ts">
import type { Component } from 'vue'
import UiButton from './UiButton.vue'

withDefaults(
  defineProps<{
    icon?: Component
    title: string
    actionLabel?: string
  }>(),
  { actionLabel: '' },
)

const emit = defineEmits<{ action: [] }>()
</script>

<template>
  <div class="flex min-h-[320px] flex-col items-center justify-center px-6 py-12 text-center">
    <div
      class="mb-4 flex size-12 items-center justify-center rounded-[7px] border border-border bg-card text-muted-foreground shadow-sm [&_svg]:size-5 [&_svg]:stroke-[1.5]"
    >
      <component :is="icon" v-if="icon" />
    </div>
    <h3 class="text-[15px] font-semibold tracking-[-0.01em] text-foreground">{{ title }}</h3>
    <UiButton v-if="actionLabel" class="mt-5" @click="emit('action')">
      {{ actionLabel }}
    </UiButton>
  </div>
</template>
