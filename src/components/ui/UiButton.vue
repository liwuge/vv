<script setup lang="ts">
import { cva, type VariantProps } from 'class-variance-authority'
import { computed, useAttrs } from 'vue'
import { cn } from '@/lib/utils'

defineOptions({ inheritAttrs: false })

const buttonVariants = cva(
  'inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-[5px] text-[13px] font-medium transition-[color,background-color,border-color,box-shadow,opacity] outline-none disabled:pointer-events-none disabled:opacity-45 focus-visible:ring-2 focus-visible:ring-ring/50 [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:stroke-[1.8]',
  {
    variants: {
      variant: {
        default: 'bg-primary text-primary-foreground hover:bg-primary/90',
        outline: 'border border-border bg-background text-foreground hover:bg-accent hover:text-accent-foreground',
        ghost: 'text-muted-foreground hover:bg-accent hover:text-foreground',
        secondary: 'bg-secondary text-secondary-foreground hover:bg-secondary/75',
        destructive: 'bg-destructive text-white hover:bg-destructive/90',
        'destructive-outline':
          'border border-destructive/30 bg-destructive/5 text-destructive hover:bg-destructive/10',
      },
      size: {
        sm: 'h-8 px-3 text-[12px]',
        md: 'h-9 px-3.5',
        icon: 'size-8',
        'icon-sm': 'size-7 rounded-[4px]',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'md',
    },
  },
)

type ButtonProps = VariantProps<typeof buttonVariants>

const props = withDefaults(
  defineProps<{
    variant?: ButtonProps['variant']
    size?: ButtonProps['size']
    type?: 'button' | 'submit' | 'reset'
  }>(),
  { type: 'button' },
)

const attrs = useAttrs()
const buttonAttrs = computed(() => {
  const { class: _class, ...rest } = attrs
  return rest
})
const buttonClass = computed(() => cn(buttonVariants({ variant: props.variant, size: props.size }), attrs.class as string))
</script>

<template>
  <button :type="type" :class="buttonClass" v-bind="buttonAttrs">
    <slot />
  </button>
</template>
