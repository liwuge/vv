import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, mergeSettings, validateDownloadDir, validateProxyUrl, validateResolverUrl } from './settings'

describe('settings validation', () => {
  it('accepts a blank default directory and absolute paths for each native filesystem', () => {
    expect(validateDownloadDir('')).toBeNull()
    expect(validateDownloadDir('   ')).toBeNull()
    expect(validateDownloadDir('~/Downloads/vv')).toBeNull()
    expect(validateDownloadDir('~')).toBeNull()
    expect(validateDownloadDir('/Users/you/Downloads/vv')).toBeNull()
    expect(validateDownloadDir('D:\\Downloads\\vv')).toBeNull()
    expect(validateDownloadDir('D:/Downloads/vv')).toBeNull()
    expect(validateDownloadDir('\\\\fileserver\\share\\vv')).toBeNull()
  })

  it('rejects relative and malformed directory paths before saving settings', () => {
    expect(validateDownloadDir('Downloads/vv')).toContain('绝对路径')
    expect(validateDownloadDir('./vv')).toContain('绝对路径')
    expect(validateDownloadDir('C:relative')).toContain('绝对路径')
    expect(validateDownloadDir('~other/Downloads')).toContain('绝对路径')
    expect(validateDownloadDir('/tmp/bad\0path')).toContain('非法字符')
  })

  it('checks proxy protocols and optional resolver URLs', () => {
    for (const value of ['http://127.0.0.1:7890', 'socks5://127.0.0.1:1080', 'socks5h://localhost:1080']) {
      expect(validateProxyUrl(value)).toBeNull()
    }
    expect(validateProxyUrl('')).toContain('请填写')
    expect(validateProxyUrl('ftp://127.0.0.1:21')).toContain('仅支持')
    expect(validateProxyUrl('127.0.0.1:7890')).toContain('格式不正确')
    expect(validateResolverUrl('')).toBeNull()
    expect(validateResolverUrl('https://resolver.example/api')).toBeNull()
    expect(validateResolverUrl('file:///tmp/resolver')).toContain('仅支持')
    expect(validateResolverUrl('not a url')).toContain('格式不正确')
  })

  it('fills omitted values without mutating defaults and normalizes the lock interval', () => {
    const merged = mergeSettings({ autoLockMinutes: Number.NaN, proxyRules: { x: 'http://127.0.0.1:1' } })
    expect(merged.autoLockMinutes).toBe(30)
    expect(merged.proxyRules).toEqual({ x: 'http://127.0.0.1:1' })
    expect(merged.downloadDir).toBe('')
    expect(DEFAULT_SETTINGS.proxyRules).toEqual({})
  })

  it('defaults both X tool paths and keeps a custom ffmpeg path', () => {
    expect(DEFAULT_SETTINGS.xYtdlpPath).toBe('')
    expect(DEFAULT_SETTINGS.xFfmpegPath).toBe('')
    expect(mergeSettings({ xFfmpegPath: '/opt/homebrew/bin/ffmpeg' }).xFfmpegPath).toBe('/opt/homebrew/bin/ffmpeg')
  })

  it('keeps an explicit update opt-out while defaulting missing or malformed values to enabled', () => {
    expect(DEFAULT_SETTINGS.autoCheckUpdates).toBe(true)
    expect(mergeSettings({}).autoCheckUpdates).toBe(true)
    expect(mergeSettings({ autoCheckUpdates: 'no' as unknown as boolean }).autoCheckUpdates).toBe(true)
    expect(mergeSettings({ autoCheckUpdates: false }).autoCheckUpdates).toBe(false)
  })

  it('defaults inline video loading to click and only accepts the two explicit modes', () => {
    expect(DEFAULT_SETTINGS.videoLoadMode).toBe('click')
    expect(mergeSettings({}).videoLoadMode).toBe('click')
    expect(mergeSettings({ videoLoadMode: 'detail' }).videoLoadMode).toBe('detail')
    expect(mergeSettings({ videoLoadMode: 'malformed' as unknown as 'click' }).videoLoadMode).toBe('click')
  })
})
