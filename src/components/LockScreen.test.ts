import { createApp, nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const backend = vi.hoisted(() => ({
  accessConfigured: vi.fn<() => Promise<boolean>>(),
}))

vi.mock('@/lib/backend', () => ({ getBackend: () => backend }))

import LockScreen from './LockScreen.vue'
import { useAuthStore } from '@/stores/auth'

const mounted: Array<{ unmount: () => void; host: HTMLElement }> = []

async function settle(): Promise<void> {
  await Promise.resolve()
  await nextTick()
  await nextTick()
}

beforeEach(() => {
  setActivePinia(createPinia())
  backend.accessConfigured.mockReset().mockResolvedValue(false)
})

afterEach(() => {
  for (const { unmount, host } of mounted.splice(0)) {
    unmount()
    host.remove()
  }
})

describe('LockScreen', () => {
  it('focuses the first password field and restores it after a local validation error', async () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const app = createApp(LockScreen)
    app.mount(host)
    mounted.push({ unmount: () => app.unmount(), host })
    await useAuthStore().init()
    await settle()
    expect(backend.accessConfigured).toHaveBeenCalledTimes(1)
    expect(useAuthStore().mode).toBe('setup')

    const inputs = [...host.querySelectorAll<HTMLInputElement>('input')]
    expect(inputs).toHaveLength(2)
    expect(document.activeElement).toBe(inputs[0])

    for (const input of inputs) {
      input.value = '123'
      input.dispatchEvent(new Event('input', { bubbles: true }))
    }
    host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await settle()

    expect(host.querySelector('[role="alert"]')?.textContent).toContain('至少需要 6 个字符')
    expect(inputs[0].value).toBe('')
    expect(inputs[1].value).toBe('')
    expect(document.activeElement).toBe(inputs[0])
  })
})
