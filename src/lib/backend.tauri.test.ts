import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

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
