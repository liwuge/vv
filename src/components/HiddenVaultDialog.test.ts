import { createApp, nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const backend = vi.hoisted(() => ({
  kind: 'tauri' as const,
  loadLibrary: vi.fn(),
  saveLibrary: vi.fn(),
  loadSettings: vi.fn(),
  saveSettings: vi.fn(),
  resolveUrl: vi.fn(),
  accessConfigured: vi.fn(),
  setupAccess: vi.fn(),
  unlockAccess: vi.fn(),
  changeAccessPassword: vi.fn(),
  pickDirectory: vi.fn(),
  listDownloads: vi.fn(),
  startDownload: vi.fn(),
  cancelDownload: vi.fn(),
  removeDownload: vi.fn(),
  subscribeDownloads: vi.fn(),
  openExternal: vi.fn(),
  revealPath: vi.fn(),
  hiddenVaultStatus: vi.fn(),
  hiddenVaultSetup: vi.fn(),
  hiddenVaultUnlock: vi.fn(),
  hiddenVaultList: vi.fn(),
  hiddenVaultLock: vi.fn(),
  hiddenVaultAdd: vi.fn(),
  hiddenVaultRemove: vi.fn(),
  hiddenVaultRecover: vi.fn(),
}))

vi.mock('@/lib/backend', () => ({ getBackend: () => backend }))

import HiddenVaultDialog from './HiddenVaultDialog.vue'
import { useHiddenStore } from '@/stores/hidden'
import { useToastStore } from '@/stores/toast'

const recoveryCode = 'aaaa1111-bbbb2222-cccc3333-dddd4444-eeee5555-ffff6666-77777777-88888888'
let app: ReturnType<typeof createApp> | null = null
let host: HTMLElement | null = null
let clipboardDescriptor: PropertyDescriptor | undefined
let pinia: ReturnType<typeof createPinia> | null = null

async function settle(rounds = 6): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve()
    await nextTick()
  }
}

async function mountDialog(): Promise<void> {
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(HiddenVaultDialog)
  app.use(pinia!)
  app.mount(host)
  await settle()
}

function click(target: Element): void {
  target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
}

beforeEach(() => {
  vi.resetAllMocks()
  pinia = createPinia()
  setActivePinia(pinia)
  clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
})

afterEach(() => {
  app?.unmount()
  app = null
  host?.remove()
  host = null
  document.body.innerHTML = ''
  if (clipboardDescriptor) {
    Object.defineProperty(navigator, 'clipboard', clipboardDescriptor)
  } else {
    delete (navigator as unknown as Record<string, unknown>).clipboard
  }
  vi.restoreAllMocks()
})

describe('HiddenVaultDialog one-time recovery code', () => {
  it('shows the grouped code, copies it and only continues after the saved checkbox', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    })
    const hidden = useHiddenStore()
    hidden.configured = true
    hidden.unlocked = true
    hidden.dialog = 'recovery'
    hidden.recoveryCode = recoveryCode
    await mountDialog()

    const code = document.querySelector('[data-vv-hidden-recovery-code]')
    expect(code?.textContent?.replace(/\s+/g, '')).toBe(recoveryCode.replace(/-/g, ''))
    expect(document.querySelector('[data-vv-hidden-recovery]')?.textContent).toContain('只显示这一次')

    click(document.querySelector('[data-vv-hidden-copy-recovery]')!)
    await settle()
    expect(writeText).toHaveBeenCalledWith(recoveryCode)
    expect(useToastStore().messages.some((message) => message.message === '恢复码已复制')).toBe(true)
    expect(document.querySelector('[data-vv-hidden-copy-recovery]')?.textContent).toContain('已复制')

    const continueButton = document.querySelector<HTMLButtonElement>('[data-vv-hidden-recovery-continue]')!
    expect(continueButton.disabled).toBe(true)
    hidden.recoverySaved = true
    await nextTick()
    expect(continueButton.disabled).toBe(false)

    click(continueButton)
    await settle()
    expect(hidden.dialog).toBeNull()
    expect(hidden.recoveryCode).toBe('')
    expect(hidden.browsing).toBe(true)
  })

  it('blocks closing the recovery step via the dialog close button', async () => {
    const hidden = useHiddenStore()
    hidden.configured = true
    hidden.unlocked = true
    hidden.dialog = 'recovery'
    hidden.recoveryCode = recoveryCode
    await mountDialog()

    const closeButton = document.querySelector('[aria-label="关闭窗口"]')
    expect(closeButton).not.toBeNull()
    click(closeButton!)
    await settle()

    expect(hidden.dialog).toBe('recovery')
    expect(hidden.recoveryCode).toBe(recoveryCode)
    expect(document.querySelector('[data-vv-hidden-recovery-blocked]')).not.toBeNull()
  })
})
