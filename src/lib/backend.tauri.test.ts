import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MediaItem } from './types'

const invoke = vi.hoisted(() => vi.fn())
const listen = vi.hoisted(() => vi.fn())

vi.mock('@tauri-apps/api/core', () => ({ invoke }))
vi.mock('@tauri-apps/api/event', () => ({ listen }))

describe('tauri backend Instagram cookie commands', () => {
  beforeEach(() => {
    vi.resetModules()
    invoke.mockReset()
    listen.mockReset()
    Object.defineProperty(window, '__TAURI_INTERNALS__', { configurable: true, value: {} })
  })

  afterEach(() => {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__
  })

  it('invokes the exact Instagram cookie commands and arguments', async () => {
    const { getBackend } = await import('./backend')
    const backend = getBackend()
    expect(backend.kind).toBe('tauri')
    const status = { cookieSaved: true, cookieCount: 2, hasSessionId: true, hasCsrftoken: false }
    invoke.mockResolvedValue(status)

    await expect(backend.getInstagramCookieStatus()).resolves.toEqual(status)
    expect(invoke).toHaveBeenLastCalledWith('instagram_cookie_status', undefined)

    await backend.saveInstagramCookies('sessionid=abc; csrftoken=xyz')
    expect(invoke).toHaveBeenLastCalledWith('instagram_save_cookies', { input: 'sessionid=abc; csrftoken=xyz' })

    await backend.clearInstagramCookies()
    expect(invoke).toHaveBeenLastCalledWith('instagram_clear_cookies', undefined)
    expect(invoke).toHaveBeenCalledTimes(3)
  })

  it('requests the local HLS proxy URL with the exact arguments', async () => {
    const { getBackend } = await import('./backend')
    const backend = getBackend()
    invoke.mockResolvedValueOnce('http://127.0.0.1:5000/hls/token/master.m3u8')

    await expect(
      backend.getHlsProxyUrl('https://cdn.example/master.m3u8', 'missav', 'https://missav.ws/en/demo'),
    ).resolves.toBe('http://127.0.0.1:5000/hls/token/master.m3u8')
    expect(invoke).toHaveBeenLastCalledWith('hls_proxy_url', {
      url: 'https://cdn.example/master.m3u8',
      source: 'missav',
      referer: 'https://missav.ws/en/demo',
    })

    invoke.mockResolvedValueOnce('http://127.0.0.1:5000/hls/token/second.m3u8')
    await backend.getHlsProxyUrl('https://cdn.example/second.m3u8', 'web')
    expect(invoke).toHaveBeenLastCalledWith('hls_proxy_url', {
      url: 'https://cdn.example/second.m3u8',
      source: 'web',
      referer: null,
    })
  })

  it('opens the in-app login window and forwards login-state events', async () => {
    const { getBackend } = await import('./backend')
    const backend = getBackend()

    invoke.mockResolvedValueOnce(undefined)
    await backend.openLoginWindow('x')
    expect(invoke).toHaveBeenLastCalledWith('x_open_login_window', { site: 'x' })

    invoke.mockResolvedValueOnce(undefined)
    await backend.openLoginWindow('instagram')
    expect(invoke).toHaveBeenLastCalledWith('x_open_login_window', { site: 'instagram' })

    const stop = vi.fn()
    listen.mockResolvedValueOnce(stop)
    const handler = vi.fn()
    const unsubscribe = await backend.subscribeLoginState(handler)

    expect(listen).toHaveBeenCalledWith('x://login-state', expect.any(Function))
    const listenCallback = listen.mock.calls[0][1] as (event: { payload: unknown }) => void
    const event = {
      site: 'x',
      state: 'done',
      message: '已从 X 登录窗口获取并保存 11 条 Cookie（含 auth_token 与 ct0）。',
    }
    listenCallback({ payload: event })
    expect(handler).toHaveBeenCalledWith(event)
    expect(unsubscribe).toBe(stop)
  })
})

describe('tauri backend hidden vault commands', () => {
  beforeEach(() => {
    vi.resetModules()
    invoke.mockReset()
    listen.mockReset()
    Object.defineProperty(window, '__TAURI_INTERNALS__', { configurable: true, value: {} })
  })

  afterEach(() => {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__
  })

  it('invokes every hidden vault command with the exact payloads', async () => {
    const { getBackend } = await import('./backend')
    const backend = getBackend()
    expect(backend.kind).toBe('tauri')
    const item: MediaItem = {
      id: 'hidden-1',
      title: '隐藏条目',
      source: 'web',
      sourceUrl: 'https://example.com/hidden-1',
      performers: [],
      tags: [],
      addedAt: '2026-12-23T00:00:00.000Z',
      updatedAt: '2026-12-23T00:00:00.000Z',
    }
    const view = { items: [item], status: { configured: true, unlocked: true } }

    invoke.mockResolvedValueOnce({ configured: true, unlocked: false })
    await expect(backend.hiddenVaultStatus()).resolves.toEqual({ configured: true, unlocked: false })
    expect(invoke).toHaveBeenLastCalledWith('hidden_vault_status', undefined)

    invoke.mockResolvedValueOnce({
      recoveryCode: 'aaaa-bbbb',
      status: { configured: true, unlocked: true },
    })
    await backend.hiddenVaultSetup('secret-1', 'secret-1')
    expect(invoke).toHaveBeenLastCalledWith('hidden_vault_setup', {
      password: 'secret-1',
      confirmation: 'secret-1',
    })

    invoke.mockResolvedValueOnce(view)
    await backend.hiddenVaultUnlock('secret-1')
    expect(invoke).toHaveBeenLastCalledWith('hidden_vault_unlock', { password: 'secret-1' })

    invoke.mockResolvedValueOnce(view)
    await backend.hiddenVaultList()
    expect(invoke).toHaveBeenLastCalledWith('hidden_vault_list', undefined)

    invoke.mockResolvedValueOnce({ configured: true, unlocked: false })
    await backend.hiddenVaultLock()
    expect(invoke).toHaveBeenLastCalledWith('hidden_vault_lock', undefined)

    invoke.mockResolvedValueOnce(view)
    await backend.hiddenVaultAdd(item)
    expect(invoke).toHaveBeenLastCalledWith('hidden_vault_add', { item })

    invoke.mockResolvedValueOnce({ items: [], status: { configured: true, unlocked: true } })
    await backend.hiddenVaultRemove('hidden-1')
    expect(invoke).toHaveBeenLastCalledWith('hidden_vault_remove', { id: 'hidden-1' })

    invoke.mockResolvedValueOnce(view)
    await backend.hiddenVaultRecover('aaaa-bbbb', 'new-secret', 'new-secret')
    expect(invoke).toHaveBeenLastCalledWith('hidden_vault_recover', {
      recoveryCode: 'aaaa-bbbb',
      newPassword: 'new-secret',
      confirmation: 'new-secret',
    })
    expect(invoke).toHaveBeenCalledTimes(8)
  })
})
