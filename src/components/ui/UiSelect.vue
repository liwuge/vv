<script setup lang="ts">
import { cn } from '@/lib/utils'

defineOptions({ inheritAttrs: false })

interface SelectOption {
  label: string
  value: string
}

withDefaults(
  defineProps<{
    modelValue?: string
    options: SelectOption[]
    invalid?: boolean
    compact?: boolean
  }>(),
  { modelValue: '', invalid: false, compact: false },
)

const emit = defineEmits<{ 'update:modelValue': [value: string] }>()

function onChange(event: Event) {
  emit('update:modelValue', (event.target as HTMLSelectElement).value)
}
</script>

<template>
  <select
    :value="modelValue"
    :aria-invalid="invalid || undefined"
    :class="
      cn(
        'h-9 w-full rounded-[5px] border border-input bg-background px-3 pr-8 text-[13px] text-foreground outline-none transition-[border-color,box-shadow] focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25 disabled:cursor-not-allowed disabled:opacity-55',
        compact && 'h-8 w-auto min-w-[124px] text-[12px]',
        invalid && 'border-destructive/60',
      )
    "
    v-bind="$attrs"
    @change="onChange"
  >
    <option v-for="option in options" :key="option.value" :value="option.value">
      {{ option.label }}
    </option>
  </select>
</template>
