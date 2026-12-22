import { createApp, h, nextTick, ref } from 'vue'
import { afterEach, describe, expect, it } from 'vitest'
import UiInput from './UiInput.vue'

const mounted: Array<{ unmount: () => void; host: HTMLElement }> = []

afterEach(() => {
  for (const { unmount, host } of mounted.splice(0)) {
    unmount()
    host.remove()
  }
})

describe('UiInput', () => {
  it('exposes native focus, blur and selection while keeping attributes on the input', async () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const field = ref<InstanceType<typeof UiInput> | null>(null)
    const app = createApp({
      setup: () => () => h(UiInput, {
        ref: field,
        modelValue: 'local password',
        type: 'password',
        autocomplete: 'current-password',
        'data-vv-lock-password': '',
      }),
    })
    app.mount(host)
    mounted.push({ unmount: () => app.unmount(), host })
    await nextTick()

    const input = host.querySelector('input') as HTMLInputElement
    expect(input.type).toBe('password')
    expect(input.autocomplete).toBe('current-password')
    expect(input.hasAttribute('data-vv-lock-password')).toBe(true)

    field.value?.focus()
    expect(document.activeElement).toBe(input)
    field.value?.select()
    expect(input.selectionStart).toBe(0)
    expect(input.selectionEnd).toBe('local password'.length)
    field.value?.blur()
    expect(document.activeElement).not.toBe(input)
  })
})
