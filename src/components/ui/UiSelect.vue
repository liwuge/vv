<script setup lang="ts">
import { computed, useAttrs } from 'vue'
import { ChevronDown } from '@lucide/vue'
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
const attrs = useAttrs()

const selectAttrs = computed(() => {
  const rest = { ...attrs }
  delete rest.class
  return rest
})

function onChange(event: Event) {
  emit('update:modelValue', (event.target as HTMLSelectElement).value)
}
</script>

<template>
  <div :class="cn('relative', compact ? 'inline-block' : 'block')">
    <select
      :value="modelValue"
      :aria-invalid="invalid || undefined"
      :class="
        cn(
          'h-9 w-full appearance-none rounded-[5px] border border-input bg-background px-3 pr-9 text-[13px] text-foreground shadow-[0_1px_1px_rgba(0,0,0,0.02)] outline-none transition-[border-color,box-shadow] focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25 disabled:cursor-not-allowed disabled:opacity-55',
          compact && 'h-8 w-auto min-w-[124px] text-[12px]',
          invalid && 'border-destructive/60 focus-visible:border-destructive focus-visible:ring-destructive/20',
          attrs.class as string | undefined,
        )
      "
      v-bind="selectAttrs"
      @change="onChange"
    >
      <option v-for="option in options" :key="option.value" :value="option.value">
        {{ option.label }}
      </option>
    </select>
    <ChevronDown
      class="pointer-events-none absolute top-1/2 right-3 size-3.5 -translate-y-1/2 text-muted-foreground"
      aria-hidden="true"
    />
  </div>
</template>
