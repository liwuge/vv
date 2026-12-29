import { createApp, h, nextTick } from 'vue'
import { afterEach, describe, expect, it } from 'vitest'

import UiButton from './UiButton.vue'

let app: ReturnType<typeof createApp> | null = null
let host: HTMLElement | null = null

afterEach(() => {
  app?.unmount()
  app = null
  host?.remove()
  host = null
  document.body.innerHTML = ''
})

async function mountButton(props: Record<string, unknown> = {}, text = '确认'): Promise<HTMLButtonElement> {
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp({ render: () => h(UiButton, props, () => text) })
  app.mount(host)
  await nextTick()
  return host.querySelector('button')!
}

describe('UiButton class merging', () => {
  it('keeps its base display class by default', async () => {
    const button = await mountButton()
    expect(button.className.split(/\s+/)).toContain('inline-flex')
    expect(button.textContent).toBe('确认')
  })

  it('keeps the base display when a responsive class only hides at a breakpoint', async () => {
    const button = await mountButton({ class: 'md:hidden' })
    const classes = button.className.split(/\s+/)
    expect(classes).toContain('inline-flex')
    expect(classes).toContain('md:hidden')
  })

  it('replaces the base display class for responsive hidden and forwards other attrs', async () => {
    const button = await mountButton({
      class: 'hidden md:inline-flex',
      'data-vv-more-actions': '',
      'aria-label': '更多操作',
      disabled: true,
    })
    const classes = button.className.split(/\s+/)
    expect(classes).toContain('hidden')
    expect(classes).toContain('md:inline-flex')
    expect(classes).not.toContain('inline-flex')
    expect(button.getAttribute('data-vv-more-actions')).toBe('')
    expect(button.getAttribute('aria-label')).toBe('更多操作')
    expect(button.disabled).toBe(true)
  })
})
