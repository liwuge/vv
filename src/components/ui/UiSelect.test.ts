import { createApp, h, nextTick, ref } from 'vue'
import { afterEach, describe, expect, it } from 'vitest'
import UiSelect from './UiSelect.vue'

const mounted: Array<{ unmount: () => void; host: HTMLElement }> = []

afterEach(() => {
  for (const { unmount, host } of mounted.splice(0)) {
    unmount()
    host.remove()
  }
})

const options = [
  { value: 'x', label: 'X' },
  { value: 'web', label: '网页' },
]

describe('UiSelect', () => {
  it('renders a themed native select with a custom chevron and forwards attributes', async () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const value = ref('x')
    const app = createApp({
      setup: () => () => h(UiSelect, {
        id: 'vv-edit-source',
        modelValue: value.value,
        options,
        class: 'pl-8',
        'data-vv-test': 'select',
        'onUpdate:modelValue': (next: string) => { value.value = next },
      }),
    })
    app.mount(host)
    mounted.push({ unmount: () => app.unmount(), host })
    await nextTick()

    const wrapper = host.querySelector('div') as HTMLDivElement
    const select = host.querySelector('select') as HTMLSelectElement
    expect(wrapper.className).toContain('relative')
    expect(wrapper.hasAttribute('id')).toBe(false)
    expect(select.id).toBe('vv-edit-source')
    expect(select.dataset.vvTest).toBe('select')
    expect(select.value).toBe('x')
    expect(select.className).toContain('appearance-none')
    expect(select.className).toContain('pl-8')
    expect(wrapper.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true')

    select.value = 'web'
    select.dispatchEvent(new Event('change', { bubbles: true }))
    await nextTick()
    expect(value.value).toBe('web')
  })

  it('marks invalid selects for assistive technology', async () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const app = createApp({
      setup: () => () => h(UiSelect, { modelValue: 'x', options, invalid: true }),
    })
    app.mount(host)
    mounted.push({ unmount: () => app.unmount(), host })
    await nextTick()

    const select = host.querySelector('select') as HTMLSelectElement
    expect(select.getAttribute('aria-invalid')).toBe('true')
    expect(select.className).toContain('border-destructive/60')
  })
})
