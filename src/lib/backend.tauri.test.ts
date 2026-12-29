import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MediaItem } from './types'

const invoke = vi.hoisted(() => vi.fn())

vi.mock('@tauri-apps/api/core', () => ({ invoke }))

describe('tauri backend Instagram cookie commands', () => {
  beforeEach(() => {
    vi.resetModules()
    invoke.mockReset()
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

  it('invokes the browser cookie import commands with the exact browser argument', async () => {
    const { getBackend } = await import('./backend')
    const backend = getBackend()
    const xStatus = {
      cookieSaved: true,
      cookieCount: 11,
      hasAuthToken: true,
      hasCt0: true,
      ytdlpAvailable: true,
      ytdlpPath: '/tmp/vv/yt-dlp',
      ytdlpVersion: '2026.12.12',
      ffmpegAvailable: true,
      ffmpegPath: '/tmp/vv/ffmpeg',
      ffmpegVersion: '9.0.2',
    }
    invoke.mockResolvedValueOnce(xStatus)
    await expect(backend.importXCookiesFromBrowser('chrome')).resolves.toEqual(xStatus)
    expect(invoke).toHaveBeenLastCalledWith('x_import_browser_cookies', { browser: 'chrome' })

    const instagramStatus = {
      cookieSaved: true,
      cookieCount: 10,
      hasSessionId: true,
      hasCsrftoken: true,
    }
    invoke.mockResolvedValueOnce(instagramStatus)
    await expect(backend.importInstagramCookiesFromBrowser('edge')).resolves.toEqual(instagramStatus)
    expect(invoke).toHaveBeenLastCalledWith('instagram_import_browser_cookies', { browser: 'edge' })
  })
})

describe('tauri backend Telegram commands', () => {
  beforeEach(() => {
    vi.resetModules()
    invoke.mockReset()
    Object.defineProperty(window, '__TAURI_INTERNALS__', { configurable: true, value: {} })
  })

  afterEach(() => {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__
  })

  it('passes the camelCase login payloads to the exact Telegram commands', async () => {
    const { getBackend } = await import('./backend')
    const backend = getBackend()
    const status = {
      configured: true,
      hasSession: true,
      authorized: false,
      stage: 'code',
      phoneMasked: '+86 138 **** 0000',
    }
    invoke.mockResolvedValue(status)

    await expect(backend.getTelegramStatus()).resolves.toEqual(status)
    expect(invoke).toHaveBeenLastCalledWith('telegram_status', undefined)

    const input = { apiId: 123456, apiHash: 'a'.repeat(32), phone: '+8613800000000' }
    await expect(backend.requestTelegramCode(input)).resolves.toEqual(status)
    expect(invoke).toHaveBeenLastCalledWith('telegram_request_code', { input })

    await expect(backend.submitTelegramCode('123456')).resolves.toEqual(status)
    expect(invoke).toHaveBeenLastCalledWith('telegram_submit_code', { input: { code: '123456' } })

    await expect(backend.submitTelegramPassword('secret-pass')).resolves.toEqual(status)
    expect(invoke).toHaveBeenLastCalledWith('telegram_submit_password', {
      input: { password: 'secret-pass' },
    })

    await expect(backend.logoutTelegram()).resolves.toEqual(status)
    expect(invoke).toHaveBeenLastCalledWith('telegram_logout', undefined)
    expect(invoke).toHaveBeenCalledTimes(5)
  })
})

describe('tauri backend hidden vault commands', () => {
  beforeEach(() => {
    vi.resetModules()
    invoke.mockReset()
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

describe('tauri backend JavDB lookup command', () => {
  beforeEach(() => {
    vi.resetModules()
    invoke.mockReset()
    Object.defineProperty(window, '__TAURI_INTERNALS__', { configurable: true, value: {} })
  })

  afterEach(() => {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__
  })

  it('sends the raw lookup input to the javdb_lookup command', async () => {
    const { getBackend } = await import('./backend')
    const backend = getBackend()
    expect(backend.kind).toBe('tauri')
    const lookup = { query: 'SSIS-348', matched: true, candidates: [] }
    invoke.mockResolvedValueOnce(lookup)

    await expect(backend.javdbLookup?.('SSIS-348')).resolves.toEqual(lookup)
    expect(invoke).toHaveBeenLastCalledWith('javdb_lookup', { input: 'SSIS-348' })
    expect(invoke).toHaveBeenCalledTimes(1)
  })
})
