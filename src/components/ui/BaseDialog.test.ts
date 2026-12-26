import { mount, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import { afterEach, describe, expect, it } from 'vitest'
import BaseDialog from './BaseDialog.vue'

let wrapper: VueWrapper | null = null

async function settle(rounds = 5): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve()
    await nextTick()
  }
}

async function mountDialog(props: Record<string, unknown> = {}): Promise<HTMLElement> {
  wrapper = mount(BaseDialog, {
    attachTo: document.body,
    props: { open: true, title: '测试对话框', ...props },
    slots: { default: '<p class="test-body">正文内容</p>' },
  })
  await settle()
  const content = document.querySelector<HTMLElement>('.vv-dialog-content')
  expect(content).not.toBeNull()
  return content!
}

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
})

describe('BaseDialog', () => {
  it('renders a true fullscreen dialog without overlay or default size constraints', async () => {
    const content = await mountDialog({ size: 'fullscreen', hideHeader: true })

    expect(content.getAttribute('role')).toBe('dialog')
    for (const cls of [
      'vv-dialog-fullscreen',
      'h-screen',
      'w-screen',
      'max-w-none',
      'max-h-none',
      'rounded-none',
      'border-0',
      'bg-black',
      'shadow-none',
      'p-0',
    ]) {
      expect(content.classList.contains(cls), cls).toBe(true)
    }
    expect(content.classList.contains('w-[calc(100vw-24px)]')).toBe(false)
    expect(content.classList.contains('max-w-[1120px]')).toBe(false)
    expect(content.classList.contains('max-h-[92vh]')).toBe(false)
    expect(document.querySelector('.vv-dialog-overlay')).toBeNull()
    expect(content.querySelector('.test-body')?.textContent).toBe('正文内容')
  })

  it('keeps the default dialog width, max height and overlay', async () => {
    const content = await mountDialog()

    expect(content.classList.contains('w-[calc(100vw-24px)]')).toBe(true)
    expect(content.classList.contains('max-w-[560px]')).toBe(true)
    expect(content.classList.contains('max-h-[min(88vh,900px)]')).toBe(true)
    expect(content.classList.contains('vv-dialog-fullscreen')).toBe(false)
    expect(document.querySelector('.vv-dialog-overlay')).not.toBeNull()
  })

  it('applies a caller-provided sizing class to the dialog surface', async () => {
    const content = await mountDialog({ contentClass: 'h-[min(88vh,760px)]' })

    expect(content.classList.contains('h-[min(88vh,760px)]')).toBe(true)
    expect(content.querySelector('.test-body')?.closest('div')?.classList.contains('h-[min(88vh,760px)]')).toBe(false)
  })

  it('keeps the description accessible without rendering helper copy in the header', async () => {
    const content = await mountDialog({ description: '这是一段仅供读屏器读取的描述。' })

    const description = content.querySelector('[data-slot="dialog-description"]')
    expect(description).not.toBeNull()
    expect(description!.classList.contains('sr-only')).toBe(true)
    expect(description!.textContent).toContain('这是一段仅供读屏器读取的描述。')
    expect(content.querySelector('header')!.textContent).not.toContain('这是一段仅供读屏器读取的描述。')
    expect(content.querySelector('header')!.textContent).toContain('测试对话框')
  })

  it('keeps the video size mapping for existing video dialogs', async () => {
    const content = await mountDialog({ size: 'video', hideHeader: true })

    expect(content.classList.contains('max-w-[1120px]')).toBe(true)
    expect(content.classList.contains('w-[calc(100vw-24px)]')).toBe(true)
    expect(content.classList.contains('max-h-[92vh]')).toBe(true)
    expect(content.classList.contains('vv-dialog-fullscreen')).toBe(false)
    expect(document.querySelector('.vv-dialog-overlay')).not.toBeNull()
  })

  it('can keep the dialog open on outside pointer-down while an upper viewer is open', async () => {
    await mountDialog({ preventOutsideDismiss: true })
    // DismissableLayer registers its document listener from a zero-delay timer.
    await new Promise((resolve) => setTimeout(resolve, 0))

    const outside = document.createElement('p')
    document.body.appendChild(outside)
    outside.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    await settle(10)
    expect(wrapper!.emitted('update:open')).toBeUndefined()

    await wrapper!.setProps({ preventOutsideDismiss: false })
    outside.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    await settle(10)
    expect(wrapper!.emitted('update:open')).toEqual([[false]])
  })

  it('can keep a non-modal dialog open when viewer focus moves outside it', async () => {
    await mountDialog({ modal: false, preventOutsideDismiss: true })
    await new Promise((resolve) => setTimeout(resolve, 0))

    const outside = document.createElement('button')
    outside.type = 'button'
    document.body.appendChild(outside)
    outside.focus()
    await settle(20)
    expect(wrapper!.emitted('update:open')).toBeUndefined()
  })

  it('dismisses a non-modal dialog on focus outside by default', async () => {
    await mountDialog({ modal: false })
    await new Promise((resolve) => setTimeout(resolve, 0))

    const outside = document.createElement('button')
    outside.type = 'button'
    document.body.appendChild(outside)
    outside.focus()
    await settle(20)
    expect(wrapper!.emitted('update:open')).toEqual([[false]])
  })
})
