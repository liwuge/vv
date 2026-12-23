import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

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
