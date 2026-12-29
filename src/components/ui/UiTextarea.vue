<script setup lang="ts">
import { ref } from 'vue'
import { cn } from '@/lib/utils'

defineOptions({ inheritAttrs: false })

withDefaults(
  defineProps<{
    modelValue?: string
    rows?: number
    invalid?: boolean
  }>(),
  { modelValue: '', rows: 4 },
)

const emit = defineEmits<{ 'update:modelValue': [value: string] }>()
const input = ref<HTMLTextAreaElement | null>(null)

defineExpose({
  focus: (options?: FocusOptions) => input.value?.focus(options),
  blur: () => input.value?.blur(),
  select: () => input.value?.select(),
})

function onInput(event: Event) {
  emit('update:modelValue', (event.target as HTMLTextAreaElement).value)
}
</script>

<template>
  <textarea
    ref="input"
    :rows="rows"
    :value="modelValue"
    :aria-invalid="invalid || undefined"
    :class="
      cn(
        'block w-full resize-y rounded-[5px] border border-input bg-background px-3 py-2 text-[13px] leading-6 text-foreground outline-none transition-[border-color,box-shadow] placeholder:text-muted-foreground/60 disabled:cursor-not-allowed disabled:opacity-55 focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25',
        invalid && 'border-destructive/60',
      )
    "
    v-bind="$attrs"
    @input="onInput"
  />
</template>
