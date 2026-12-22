import { ref } from 'vue'
import type { ThemeMode } from '@/lib/types'

const STORAGE_KEY = 'vv.theme'
const media = typeof window !== 'undefined' ? window.matchMedia('(prefers-color-scheme: dark)') : null

function readInitialTheme(): ThemeMode {
  if (typeof window === 'undefined') return 'system'
  const stored = window.localStorage.getItem(STORAGE_KEY)
  if (stored === 'light' || stored === 'dark' || stored === 'system') return stored
  return 'system'
}

export const theme = ref<ThemeMode>(readInitialTheme())

export function resolvedTheme(): 'light' | 'dark' {
  if (theme.value === 'system') return media?.matches ? 'dark' : 'light'
  return theme.value
}

export function applyTheme(): void {
  if (typeof document === 'undefined') return
  const isDark = resolvedTheme() === 'dark'
  const root = document.documentElement
  root.classList.toggle('dark', isDark)
  root.style.colorScheme = isDark ? 'dark' : 'light'
  root.dataset.theme = isDark ? 'dark' : 'light'
}

export function setTheme(value: ThemeMode): void {
  theme.value = value
  try {
    window.localStorage.setItem(STORAGE_KEY, value)
  } catch {
    // 隐私模式下 localStorage 可能不可写，主题仍在本会话生效
  }
  applyTheme()
}

let started = false
export function initTheme(): void {
  if (started) return
  started = true
  applyTheme()
  media?.addEventListener('change', () => {
    if (theme.value === 'system') applyTheme()
  })
}

export function useTheme(): { theme: typeof theme; setTheme: typeof setTheme; applyTheme: typeof applyTheme } {
  return { theme, setTheme, applyTheme }
}
