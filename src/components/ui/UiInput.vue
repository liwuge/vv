<script setup lang="ts">
import { ref } from 'vue'
import { cn } from '@/lib/utils'

defineOptions({ inheritAttrs: false })

withDefaults(
  defineProps<{
    modelValue?: string
    type?: string
    invalid?: boolean
  }>(),
  { modelValue: '', type: 'text' },
)

const emit = defineEmits<{ 'update:modelValue': [value: string] }>()
const input = ref<HTMLInputElement | null>(null)

// Callers using a component ref need the native control rather than the
// wrapper instance (for example, the lock screen and toolbar both focus it).
defineExpose({
  focus: (options?: FocusOptions) => input.value?.focus(options),
  blur: () => input.value?.blur(),
  select: () => input.value?.select(),
})

function onInput(event: Event) {
  emit('update:modelValue', (event.target as HTMLInputElement).value)
}
</script>

<template>
  <input
    ref="input"
    :type="type"
    :value="modelValue"
    :aria-invalid="invalid || undefined"
    :class="
      cn(
        'h-9 w-full rounded-[5px] border border-input bg-background px-3 text-[13px] text-foreground shadow-[0_1px_1px_rgba(0,0,0,0.02)] transition-[border-color,box-shadow] outline-none placeholder:text-muted-foreground/60 disabled:cursor-not-allowed disabled:opacity-55 focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25',
        invalid && 'border-destructive/60 focus-visible:border-destructive focus-visible:ring-destructive/20',
      )
    "
    v-bind="$attrs"
    @input="onInput"
  />
</template>
