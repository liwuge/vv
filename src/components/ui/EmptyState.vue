<script setup lang="ts">
import type { Component } from 'vue'
import UiButton from './UiButton.vue'

withDefaults(
  defineProps<{
    icon?: Component
    title: string
    description?: string
    actionLabel?: string
    hint?: string
  }>(),
  { description: '', actionLabel: '', hint: '' },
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
    <p v-if="description" class="mt-1.5 max-w-[360px] text-[13px] leading-5 text-muted-foreground">
      {{ description }}
    </p>
    <UiButton v-if="actionLabel" class="mt-5" @click="emit('action')">
      {{ actionLabel }}
    </UiButton>
    <p v-if="hint" class="mt-4 text-[11px] text-muted-foreground/70">{{ hint }}</p>
  </div>
</template>
