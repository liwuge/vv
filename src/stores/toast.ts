import { ref } from 'vue'
import { defineStore } from 'pinia'
import type { ToastMessage } from '@/lib/types'
import { errorMessage } from '@/lib/utils'

const timers = new Map<string, ReturnType<typeof setTimeout>>()
let counter = 0

export const useToastStore = defineStore('toast', () => {
  const messages = ref<ToastMessage[]>([])

  function dismiss(id: string): void {
    const timer = timers.get(id)
    if (timer) clearTimeout(timer)
    timers.delete(id)
    messages.value = messages.value.filter((entry) => entry.id !== id)
  }

  function push(message: string, tone: ToastMessage['tone'] = 'info', duration = 3600): string {
    const existing = messages.value.find((entry) => entry.message === message)
    if (existing) return existing.id
    counter += 1
    const id = `toast-${Date.now()}-${counter}`
    messages.value = [...messages.value.slice(-3), { id, message, tone }]
    timers.set(
      id,
      setTimeout(() => dismiss(id), duration),
    )
    return id
  }

  function info(message: string): void {
    push(message, 'info')
  }

  function success(message: string): void {
    push(message, 'success')
  }

  function error(error: unknown, fallback = '操作失败'): void {
    push(errorMessage(error) || fallback, 'error', 5200)
  }

  return { messages, push, info, success, error, dismiss }
})
