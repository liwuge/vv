<script setup lang="ts">
import type { Component } from 'vue'
import { computed } from 'vue'
import {
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogOverlay,
  DialogPortal,
  DialogRoot,
  DialogTitle,
} from 'reka-ui'
import { X } from '@lucide/vue'
import { cn } from '@/lib/utils'

const props = withDefaults(
  defineProps<{
    open: boolean
    title: string
    description?: string
    size?: 'sm' | 'md' | 'lg' | 'xl' | 'video' | 'fullscreen'
    icon?: Component
    padded?: boolean
    bodyClass?: string
    hideHeader?: boolean
    preventOutsideDismiss?: boolean
    /** When false the dialog stays visually on top of the page but no longer traps focus (used while a full-screen viewer sits above it). */
    modal?: boolean
  }>(),
  {
    size: 'md',
    padded: true,
    bodyClass: '',
    hideHeader: false,
    preventOutsideDismiss: false,
    modal: true,
  },
)

const emit = defineEmits<{ 'update:open': [value: boolean] }>()

const widthClass = computed(() => {
  switch (props.size) {
    case 'sm':
      return 'max-w-[440px]'
    case 'md':
      return 'max-w-[560px]'
    case 'lg':
      return 'max-w-[720px]'
    case 'xl':
      return 'max-w-[980px]'
    case 'video':
      return 'max-w-[1120px]'
    case 'fullscreen':
      return 'max-w-none'
    default:
      return 'max-w-[560px]'
  }
})

const isFullscreen = computed(() => props.size === 'fullscreen')

function onPointerDownOutside(event: Event): void {
  if (props.preventOutsideDismiss) event.preventDefault()
}

function onFocusOutside(event: Event): void {
  if (props.preventOutsideDismiss) event.preventDefault()
}
</script>

<template>
  <DialogRoot :open="props.open" :modal="props.modal" @update:open="emit('update:open', $event)">
    <DialogPortal>
      <DialogOverlay v-if="!isFullscreen" class="vv-dialog-overlay" />
      <DialogContent
        @pointer-down-outside="onPointerDownOutside"
        @focus-outside="onFocusOutside"
        :class="
          cn(
            'vv-dialog-content overflow-hidden',
            isFullscreen
              ? 'vv-dialog-fullscreen h-screen w-screen max-w-none max-h-none rounded-none border-0 bg-black p-0 shadow-none'
              : [
                  'w-[calc(100vw-24px)]',
                  widthClass,
                  props.hideHeader ? 'max-h-[92vh]' : 'max-h-[min(88vh,900px)]',
                ],
          )
        "
      >
        <DialogDescription :class="props.description ? 'sr-only' : 'sr-only'">
          {{ props.description || props.title }}
        </DialogDescription>

        <DialogTitle v-if="props.hideHeader" class="sr-only">{{ props.title }}</DialogTitle>

        <template v-if="!props.hideHeader">
          <header class="flex shrink-0 items-start gap-3 border-b border-border px-5 py-4">
            <div
              v-if="props.icon || $slots.icon"
              class="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-[5px] bg-primary/10 text-primary [&_svg]:size-4"
            >
              <slot name="icon">
                <component :is="props.icon" />
              </slot>
            </div>
            <div class="min-w-0 flex-1">
              <DialogTitle class="text-[15px] font-semibold leading-6 tracking-[-0.01em] text-foreground">
                {{ props.title }}
              </DialogTitle>
              <DialogDescription
                :class="
                  cn(
                    'mt-0.5 text-[12px] leading-[1.55]',
                    props.description ? 'text-muted-foreground' : 'sr-only',
                  )
                "
              >
                {{ props.description || props.title }}
              </DialogDescription>
            </div>
            <DialogClose
              class="flex size-7 shrink-0 items-center justify-center rounded-[5px] text-muted-foreground transition-colors outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
              aria-label="关闭窗口"
            >
              <X class="size-4" />
            </DialogClose>
          </header>
        </template>

        <div :class="cn('min-h-0 flex-1 overflow-y-auto', props.padded ? 'px-5 py-4' : 'p-0', props.bodyClass)">
          <slot />
        </div>

        <footer
          v-if="$slots.footer"
          class="flex shrink-0 items-center justify-end gap-2 border-t border-border bg-muted/25 px-5 py-3"
        >
          <slot name="footer" />
        </footer>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>
