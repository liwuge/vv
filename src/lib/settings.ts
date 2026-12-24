import type { AppSettings } from './types'
import { normalizeAutoLockMinutes } from './auth'

export const DEFAULT_SETTINGS: AppSettings = {
  proxyMode: 'system',
  proxyUrl: 'http://127.0.0.1:7890',
  proxyRules: {},
  downloadDir: '',
  resolverUrl: '',
  autoResolveOnImport: true,
  videoLoadMode: 'click',
  autoCheckUpdates: true,
  autoLockMinutes: 30,
  xYtdlpPath: '',
  xFfmpegPath: '',
  lanServerEnabled: false,
  lanServerPort: 17890,
}

export function mergeSettings(patch: Partial<AppSettings>): AppSettings {
  const proxyRules = { ...DEFAULT_SETTINGS.proxyRules, ...(patch.proxyRules || {}) }
  return {
    ...DEFAULT_SETTINGS,
    ...patch,
    proxyRules,
    videoLoadMode: patch.videoLoadMode === 'detail' ? 'detail' : 'click',
    autoCheckUpdates: patch.autoCheckUpdates !== false,
    autoLockMinutes: normalizeAutoLockMinutes(patch.autoLockMinutes),
  }
}

export function validateProxyUrl(value: string): string | null {
  const text = value.trim()
  if (!text) return '请填写代理地址，例如 http://127.0.0.1:7890'
  try {
    const url = new URL(text)
    if (!['http:', 'https:', 'socks5:', 'socks5h:', 'socks4:', 'socks4a:'].includes(url.protocol)) {
      return '代理协议仅支持 http、https、socks5、socks5h、socks4、socks4a'
    }
    return null
  } catch {
    return '代理地址格式不正确'
  }
}

export function validateResolverUrl(value: string): string | null {
  const text = value.trim()
  if (!text) return null
  try {
    const url = new URL(text)
    if (!['http:', 'https:'].includes(url.protocol)) return '解析服务仅支持 http/https 地址'
    return null
  } catch {
    return '解析服务地址格式不正确'
  }
}

export function validateDownloadDir(value: string): string | null {
  const text = value.trim()
  if (!text) return null
  if (text.includes('\u0000')) return '下载目录包含非法字符'
  const tildePath = text === '~' || text.startsWith('~/') || text.startsWith('~\\')
  const unixAbsolute = text.startsWith('/')
  const windowsAbsolute = /^[a-zA-Z]:[\\/]/.test(text)
  const windowsUnc = /^\\\\[^\\]/.test(text)
  if (!tildePath && !unixAbsolute && !windowsAbsolute && !windowsUnc) {
    return '下载目录需要填写绝对路径，例如 /Users/you/Downloads/vv、~/Downloads/vv 或 D:\\Downloads\\vv'
  }
  return null
}
