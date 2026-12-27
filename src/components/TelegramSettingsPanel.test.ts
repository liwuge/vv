import { createApp, nextTick } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TelegramStatus } from '@/lib/types'

const backend = vi.hoisted(() => ({
  kind: 'tauri',
  getTelegramStatus: vi.fn(),
  requestTelegramCode: vi.fn(),
  submitTelegramCode: vi.fn(),
  submitTelegramPassword: vi.fn(),
  logoutTelegram: vi.fn(),
  openExternal: vi.fn(),
}))

vi.mock('@/lib/backend', () => ({ getBackend: () => backend }))

import TelegramSettingsPanel from './TelegramSettingsPanel.vue'

const mounted: Array<{ unmount: () => void; host: HTMLElement }> = []

function makeStatus(overrides: Partial<TelegramStatus> = {}): TelegramStatus {
  return { configured: false, hasSession: false, authorized: false, stage: 'idle', ...overrides }
}

function mountPanel(): HTMLElement {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const app = createApp(TelegramSettingsPanel)
  app.mount(host)
  mounted.push({ unmount: () => app.unmount(), host })
  return host
}

async function settle(rounds = 4): Promise<void> {
  for (let index = 0; index < rounds; index += 1) {
    await Promise.resolve()
    await nextTick()
  }
}

function setInput(selector: string, value: string): void {
  const input = document.querySelector<HTMLInputElement>(selector)
  expect(input).not.toBeNull()
  input!.value = value
  input!.dispatchEvent(new Event('input', { bubbles: true }))
}

function click(selector: string): void {
  const target = document.querySelector<HTMLElement>(selector)
  expect(target).not.toBeNull()
  target!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
}

beforeEach(() => {
  backend.getTelegramStatus.mockReset().mockResolvedValue(makeStatus())
  backend.requestTelegramCode.mockReset()
  backend.submitTelegramCode.mockReset()
  backend.submitTelegramPassword.mockReset()
  backend.logoutTelegram.mockReset()
  backend.openExternal.mockReset().mockResolvedValue(undefined)
})

afterEach(() => {
  for (const entry of mounted.splice(0)) {
    entry.unmount()
    entry.host.remove()
  }
})

describe('TelegramSettingsPanel', () => {
  it('explains how to obtain API credentials and handle the common my.telegram.org form errors', async () => {
    mountPanel()
    await settle()

    const guide = document.querySelector<HTMLDetailsElement>('[data-vv-telegram-api-guide]')
    expect(guide).not.toBeNull()
    expect(guide!.open).toBe(true)
    const openSite = guide!.querySelector<HTMLButtonElement>('[data-vv-telegram-open-site]')
    expect(openSite).not.toBeNull()
    expect(openSite!.textContent).toContain('my.telegram.org')
    openSite!.click()
    await settle(2)
    expect(backend.openExternal).toHaveBeenCalledWith('https://my.telegram.org')
    const text = guide!.textContent ?? ''
    expect(text).toContain('API development tools')
    expect(text).toContain('VV Desktop')
    expect(text).toContain('vvdesktop')
    expect(text).toContain('At least 5 characters')
    expect(text).toContain('Too many attempts. Please try again later.')
    expect(text).toContain('30 分钟到几小时')
    expect(text).toContain('不要重复创建')
    expect(text).toContain('BotFather')
  })

  it('sends the API credentials, shows the code step, and resends without retaining a hidden hash', async () => {
    const codeStatus = makeStatus({
      configured: true,
      hasSession: true,
      stage: 'code',
      phoneMasked: '+86 138 **** 0000',
    })
    backend.requestTelegramCode.mockResolvedValue(codeStatus)
    mountPanel()
    await settle()

    expect(backend.getTelegramStatus).toHaveBeenCalledOnce()
    const requestButton = document.querySelector<HTMLButtonElement>('[data-vv-telegram-request-code]')
    expect(requestButton).not.toBeNull()
    expect(requestButton!.disabled).toBe(true)

    const apiHash = 'a'.repeat(32)
    setInput('#vv-telegram-api-id', '123456')
    setInput('#vv-telegram-api-hash', apiHash)
    setInput('#vv-telegram-phone', '+8613800000000')
    await settle()
    expect(requestButton!.disabled).toBe(false)
    click('[data-vv-telegram-request-code]')
    await settle()

    expect(backend.requestTelegramCode).toHaveBeenCalledWith({
      apiId: 123456,
      apiHash,
      phone: '+8613800000000',
    })
    expect(document.querySelector('[data-vv-telegram-code-step]')).not.toBeNull()
    expect(document.body.textContent).toContain('+86 138 **** 0000')
    expect(document.querySelector('#vv-telegram-api-hash')).toBeNull()

    click('[data-vv-telegram-resend]')
    await settle()
    expect(backend.requestTelegramCode).toHaveBeenCalledTimes(2)
    expect(backend.requestTelegramCode).toHaveBeenLastCalledWith({
      apiId: 123456,
      apiHash,
      phone: '+8613800000000',
    })
    expect(document.querySelector('[data-vv-telegram-resend]')).not.toBeNull()
  })

  it('switches from code to two-step verification and clears the password before the request resolves', async () => {
    backend.getTelegramStatus.mockResolvedValue(
      makeStatus({ configured: true, hasSession: true, stage: 'code', phoneMasked: '+86 138 **** 0000' }),
    )
    backend.submitTelegramCode.mockResolvedValue(
      makeStatus({
        configured: true,
        hasSession: true,
        stage: 'password',
        phoneMasked: '+86 138 **** 0000',
        passwordHint: '我的宠物名字',
      }),
    )
    mountPanel()
    await settle()

    expect(document.querySelector('[data-vv-telegram-credentials]')).toBeNull()
    setInput('[data-vv-telegram-code-input]', ' 123456 ')
    await nextTick()
    click('[data-vv-telegram-submit-code]')
    await settle()
    expect(backend.submitTelegramCode).toHaveBeenCalledWith('123456')
    expect(document.body.textContent).toContain('提示：我的宠物名字')
    expect(document.body.textContent).toContain('需要两步验证密码')

    const passwordInput = document.querySelector<HTMLInputElement>('[data-vv-telegram-password-input]')
    expect(passwordInput).not.toBeNull()
    expect(passwordInput!.getAttribute('type')).toBe('password')
    expect(passwordInput!.getAttribute('autocomplete')).toBe('off')
    let resolvePassword: ((status: TelegramStatus) => void) | undefined
    backend.submitTelegramPassword.mockReturnValue(
      new Promise<TelegramStatus>((resolve) => {
        resolvePassword = resolve
      }),
    )
    setInput('[data-vv-telegram-password-input]', 'correct horse')
    await nextTick()
    click('[data-vv-telegram-submit-password]')
    await nextTick()
    await nextTick()
    expect(backend.submitTelegramPassword).toHaveBeenCalledWith('correct horse')
    expect(passwordInput!.value).toBe('')

    resolvePassword!(makeStatus({ configured: true, hasSession: true, authorized: true, username: 'alice' }))
    await settle()
    expect(document.querySelector('[data-vv-telegram-authorized]')).not.toBeNull()
    expect(document.body.textContent).toContain('@alice')
    expect(document.body.textContent).not.toContain('correct horse')
  })

  it('keeps the error visible and refreshes status after an invalid code', async () => {
    backend.getTelegramStatus.mockResolvedValue(
      makeStatus({ configured: true, hasSession: true, stage: 'code', phoneMasked: '+86 138 **** 0000' }),
    )
    backend.submitTelegramCode.mockRejectedValue('验证码不正确或已失效，请检查后重试；也可重新发送验证码。')
    mountPanel()
    await settle()
    setInput('[data-vv-telegram-code-input]', '000000')
    await nextTick()
    click('[data-vv-telegram-submit-code]')
    await settle()

    expect(backend.getTelegramStatus).toHaveBeenCalledTimes(2)
    expect(document.querySelector('[data-vv-telegram-code-step]')).not.toBeNull()
    expect(document.querySelector('[data-vv-telegram-error]')?.textContent).toContain(
      '验证码不正确或已失效',
    )
  })

  it('shows the authorized account and returns to the credentials form after logout', async () => {
    backend.getTelegramStatus.mockResolvedValue(
      makeStatus({
        configured: true,
        hasSession: true,
        authorized: true,
        username: 'vv_user',
        phoneMasked: '+86 138 **** 0000',
      }),
    )
    backend.logoutTelegram.mockResolvedValue(makeStatus())
    mountPanel()
    await settle()

    expect(document.querySelector('[data-vv-telegram-authorized]')).not.toBeNull()
    expect(document.body.textContent).toContain('@vv_user')
    expect(document.querySelector('[data-vv-telegram-credentials]')).toBeNull()
    expect(document.querySelector('[data-vv-telegram-api-guide]')).toBeNull()
    click('[data-vv-telegram-logout]')
    await settle()
    expect(backend.logoutTelegram).toHaveBeenCalledOnce()
    expect(document.querySelector('[data-vv-telegram-authorized]')).toBeNull()
    expect(document.querySelector('[data-vv-telegram-credentials]')).not.toBeNull()
    expect(document.body.textContent).not.toContain('@vv_user')
  })

  it('shows a connection error reported by the local Telegram status', async () => {
    backend.getTelegramStatus.mockResolvedValue(
      makeStatus({
        configured: true,
        hasSession: true,
        error: 'Telegram 代理仅支持 socks5:// 代理，请在 设置 → 网络与代理 配置。',
      }),
    )
    mountPanel()
    await settle()
    expect(document.querySelector('[data-vv-telegram-status-error]')?.textContent).toContain('socks5://')
    expect(document.querySelector('[data-vv-telegram-clear-block]')).not.toBeNull()
  })
})
