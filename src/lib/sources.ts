import { SOURCE_IDS, type MediaItem, type ResolveResult, type SourceId, type TelegramMedia } from './types'

export interface SourceMeta {
  id: SourceId
  label: string
  shortLabel: string
  description: string
  dotClass: string
  iconClass: string
  softClass: string
  placeholderGradient: string
}

export const SOURCE_META: Record<SourceId, SourceMeta> = {
  x: {
    id: 'x',
    label: 'X',
    shortLabel: 'X',
    description: 'x.com / twitter.com',
    dotClass: 'bg-zinc-800 dark:bg-zinc-200',
    iconClass: 'text-zinc-800 dark:text-zinc-100',
    softClass: 'bg-zinc-900/8 text-zinc-800 dark:bg-zinc-100/10 dark:text-zinc-200',
    placeholderGradient: 'from-zinc-800 via-zinc-700 to-zinc-500',
  },
  instagram: {
    id: 'instagram',
    label: 'Instagram',
    shortLabel: 'IG',
    description: 'instagram.com / instagr.am',
    dotClass: 'bg-pink-500',
    iconClass: 'text-pink-500',
    softClass: 'bg-pink-500/10 text-pink-700 dark:text-pink-300',
    placeholderGradient: 'from-pink-950 via-rose-700 to-orange-400',
  },
  ytdlp: {
    id: 'ytdlp',
    label: 'yt-dlp',
    shortLabel: 'yt-dlp',
    description: 'YouTube / TikTok / Bilibili 等',
    dotClass: 'bg-indigo-500',
    iconClass: 'text-indigo-500',
    softClass: 'bg-indigo-500/10 text-indigo-700 dark:text-indigo-300',
    placeholderGradient: 'from-indigo-950 via-violet-800 to-indigo-500',
  },
  telegram: {
    id: 'telegram',
    label: 'Telegram',
    shortLabel: 'TG',
    description: 't.me / telegram.me',
    dotClass: 'bg-sky-500',
    iconClass: 'text-sky-500',
    softClass: 'bg-sky-500/10 text-sky-700 dark:text-sky-300',
    placeholderGradient: 'from-sky-950 via-sky-700 to-cyan-500',
  },
  missav: {
    id: 'missav',
    label: 'missav.ai',
    shortLabel: 'missav',
    description: 'missav 与镜像域名',
    dotClass: 'bg-amber-500',
    iconClass: 'text-amber-500',
    softClass: 'bg-amber-500/10 text-amber-700 dark:text-amber-300',
    placeholderGradient: 'from-amber-950 via-orange-800 to-amber-500',
  },
  magnet: {
    id: 'magnet',
    label: '磁力',
    shortLabel: '磁力',
    description: 'magnet:?xt=urn:btih:…',
    dotClass: 'bg-violet-500',
    iconClass: 'text-violet-500',
    softClass: 'bg-violet-500/10 text-violet-700 dark:text-violet-300',
    placeholderGradient: 'from-violet-950 via-violet-800 to-fuchsia-600',
  },
  local: {
    id: 'local',
    label: '本地',
    shortLabel: '本地',
    description: '本地磁盘与下载文件',
    dotClass: 'bg-emerald-500',
    iconClass: 'text-emerald-600 dark:text-emerald-400',
    softClass: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
    placeholderGradient: 'from-emerald-950 via-emerald-800 to-teal-500',
  },
  web: {
    id: 'web',
    label: '网页',
    shortLabel: '网页',
    description: '其他网页与视频直链',
    dotClass: 'bg-blue-500',
    iconClass: 'text-blue-500',
    softClass: 'bg-blue-500/10 text-blue-700 dark:text-blue-300',
    placeholderGradient: 'from-slate-900 via-blue-900 to-sky-500',
  },
}

export const SOURCE_OPTIONS: { label: string; value: SourceId }[] = SOURCE_IDS.map((id) => ({
  label: SOURCE_META[id].label,
  value: id,
}))

export function normalizeLinkInput(raw: string): string {
  let value = raw.trim()
  if (value.startsWith('<') && value.endsWith('>')) value = value.slice(1, -1).trim()
  if (!value) return ''
  if (/^(magnet:|https?:\/\/|file:\/\/)/i.test(value)) return value
  if (value.startsWith('//')) return `https:${value}`
  // "t.me/channel/12" / "x.com/name/status/…" 不带协议时也能导入
  if (/^(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:[/?#]|$)/i.test(value)) return `https://${value}`
  return value
}

/**
 * Split pasted link input into one normalized link per non-empty line.
 * Duplicate lines are folded before resolving so a repeated pasted URL only
 * triggers one network lookup.
 */
export function splitLinkInputs(raw: string): string[] {
  const links: string[] = []
  const seen = new Set<string>()
  for (const line of raw.split(/\r?\n|\r/)) {
    const link = normalizeLinkInput(line)
    if (!link || seen.has(link)) continue
    seen.add(link)
    links.push(link)
  }
  return links
}

function parseHostname(value: string): URL | null {
  try {
    return new URL(normalizeLinkInput(value))
  } catch {
    return null
  }
}

export const INSTAGRAM_HOSTS = ['instagram.com', 'instagr.am', 'ddinstagram.com'] as const

/** 与 Rust 端 yt-dlp 站点白名单保持一致；匹配时忽略大小写并包含子域。 */
export const YTDLP_HOSTS = [
  'youtube.com',
  'youtu.be',
  'youtube-nocookie.com',
  'tiktok.com',
  'douyin.com',
  'bilibili.com',
  'b23.tv',
  'vimeo.com',
  'soundcloud.com',
  'twitch.tv',
  'reddit.com',
  'redd.it',
  'facebook.com',
  'fb.watch',
  'dailymotion.com',
  'dai.ly',
  'weibo.com',
  'weibo.cn',
  'xiaohongshu.com',
  'xhslink.com',
  'threads.net',
  'pinterest.com',
  'pin.it',
  'linkedin.com',
  'streamable.com',
  'imgur.com',
  'snapchat.com',
  'vk.com',
  'rumble.com',
  'odysee.com',
  'nicovideo.jp',
  'bandcamp.com',
  'mixcloud.com',
] as const

function hostMatches(host: string, domains: readonly string[]): boolean {
  return domains.some((domain) => host === domain || host.endsWith(`.${domain}`))
}

export function detectSource(raw: string): SourceId {
  const input = raw.trim().toLowerCase()
  if (input.startsWith('magnet:')) return 'magnet'
  if (input.startsWith('file://')) return 'local'

  const url = parseHostname(input)
  if (!url) return 'web'
  const host = url.hostname.replace(/^www\./, '').replace(/^mobile\./, '')
  if (
    host === 'x.com' ||
    host.endsWith('.x.com') ||
    host === 'twitter.com' ||
    host.endsWith('.twitter.com') ||
    host === 'fxtwitter.com' ||
    host === 'vxtwitter.com' ||
    host === 'fixupx.com'
  ) {
    return 'x'
  }
  if (hostMatches(host, INSTAGRAM_HOSTS)) return 'instagram'
  if (host === 't.me' || host === 'telegram.me' || host === 'telegram.dog' || host.endsWith('.t.me')) {
    return 'telegram'
  }
  if (host.includes('missav')) return 'missav'
  if (hostMatches(host, YTDLP_HOSTS)) return 'ytdlp'
  return 'web'
}

export function isHttpUrl(raw: string): boolean {
  try {
    const url = new URL(raw.trim())
    return (url.protocol === 'http:' || url.protocol === 'https:') && Boolean(url.hostname)
  } catch {
    return false
  }
}

/**
 * 判断链接是否为单条 X / Twitter 帖子（含 fxtwitter 等镜像域名）。
 * 与 Rust 端 x::is_x_status_url 保持一致：要求存在 1–25 位数字的 status id，
 * 仅有用户名主页或非数字路径都不算。
 */
export function isXStatusUrl(raw: string): boolean {
  let url: URL
  try {
    url = new URL(normalizeLinkInput(raw))
  } catch {
    return false
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false
  const host = url.hostname.toLowerCase().replace(/^www\./, '')
  const allowed = ['x.com', 'twitter.com', 'fxtwitter.com', 'vxtwitter.com', 'fixupx.com'].some(
    (base) => host === base || host.endsWith(`.${base}`),
  )
  if (!allowed) return false
  const segments = url.pathname.split('/').filter(Boolean)
  const index = segments.findIndex((segment) => /^status(?:es)?$/i.test(segment))
  const id = index >= 0 ? segments[index + 1] : undefined
  return Boolean(id && /^\d{1,25}$/.test(id))
}

/**
 * 判断链接是否为单条 Telegram 消息（t.me/<频道>/<消息ID> 或 t.me/s/...）。
 * 与 Rust 端 telegram::parse_message_link 保持一致；仅识别消息，不识别频道主页或邀请链接。
 */
export function isTelegramMessageUrl(raw: string): boolean {
  let url: URL
  try {
    url = new URL(normalizeLinkInput(raw))
  } catch {
    return false
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false
  const host = url.hostname.toLowerCase().replace(/^www\./, '')
  const allowed = ['t.me', 'telegram.me', 'telegram.dog'].some(
    (base) => host === base || host.endsWith('.' + base),
  )
  if (!allowed) return false
  const segments = url.pathname.split('/').filter(Boolean)
  let channel: string | undefined
  let id: string | undefined
  if (segments.length === 3 && segments[0]?.toLowerCase() === 's') {
    channel = segments[1]
    id = segments[2]
  } else if (segments.length === 2) {
    channel = segments[0]
    id = segments[1]
  }
  if (!channel || channel.toLowerCase() === 's' || /^\d+$/.test(channel)) return false
  if (!id || !/^\d{1,20}$/.test(id) || /^0+$/.test(id)) return false
  const numeric = Number(id)
  return Number.isFinite(numeric) && numeric > 0 && numeric <= 0x7fffffff
}

export function isDirectVideoUrl(raw: string): boolean {
  try {
    const url = new URL(raw.trim())
    const supported = url.protocol === 'http:' || url.protocol === 'https:' || url.protocol === 'file:'
    return supported && /\.(?:mp4|webm|mov|m4v|m3u8|ogv|mkv)$/i.test(url.pathname)
  } catch {
    return false
  }
}

export function isHlsUrl(raw: string): boolean {
  try {
    const url = new URL(raw.trim())
    return (url.protocol === 'http:' || url.protocol === 'https:') && /\.m3u8$/i.test(url.pathname)
  } catch {
    return false
  }
}

/** HTTP(S) 的 Instagram 链接（含 Instagram 域名子域）。 */
export function isInstagramSourceUrl(raw: string): boolean {
  return isHttpUrl(normalizeLinkInput(raw)) && detectSource(raw) === 'instagram'
}

/** HTTP(S) 的 MissAV 链接（含镜像域名）。 */
export function isMissavSourceUrl(raw: string): boolean {
  return isHttpUrl(normalizeLinkInput(raw)) && detectSource(raw) === 'missav'
}

/** Build the MissAV page address for a JavDB code (MissAV slugs are lowercase). */
export function missavUrlForCode(code: string): string | null {
  const slug = code.trim().toLowerCase().replace(/\s+/g, '-')
  if (!slug) return null
  return `https://missav.ai/en/${encodeURIComponent(slug)}`
}

/** HTTP(S) 的 yt-dlp 白名单站点链接。 */
export function isYtDlpSourceUrl(raw: string): boolean {
  return isHttpUrl(normalizeLinkInput(raw)) && detectSource(raw) === 'ytdlp'
}

export interface MediaTypeHintInput {
  playbackUrl?: string
  downloadUrl?: string
  localPath?: string
  fileName?: string
  sourceUrl?: string
  images?: string[]
}

const VIDEO_EXTENSIONS = new Set(['mp4', 'webm', 'mov', 'm4v', 'mkv', 'avi', 'flv', 'ogv', 'm3u8'])
const IMAGE_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'webp', 'avif', 'heic', 'bmp'])
const AUDIO_EXTENSIONS = new Set(['mp3', 'm4a', 'wav', 'flac', 'aac', 'ogg', 'opus'])

function mediaExtension(value: string): string {
  const trimmed = value.trim()
  if (!trimmed) return ''
  let path = trimmed
  try {
    path = new URL(trimmed).pathname
  } catch {
    path = trimmed.split(/[?#]/, 1)[0] || ''
  }
  const base = path.split(/[\\/]/).pop() || ''
  const match = base.match(/\.([a-z0-9]+)$/i)
  return match ? match[1].toLowerCase() : ''
}

function mediaTypeForExtension(extension: string): '视频' | '图片' | 'GIF' | '音频' | null {
  if (VIDEO_EXTENSIONS.has(extension)) return '视频'
  if (IMAGE_EXTENSIONS.has(extension)) return '图片'
  if (extension === 'gif') return 'GIF'
  if (AUDIO_EXTENSIONS.has(extension)) return '音频'
  return null
}

/**
 * 纯函数：从媒体地址/文件名的扩展名推断自动标签。
 * 存在 playbackUrl 但无法从扩展名判断时默认视为视频。
 */
export function inferMediaTypeTags(input: MediaTypeHintInput): string[] {
  const tags: string[] = []
  const add = (tag: string) => {
    if (!tags.includes(tag)) tags.push(tag)
  }
  const fields = [
    input.playbackUrl,
    input.downloadUrl,
    input.localPath,
    input.fileName,
    input.sourceUrl,
    ...(Array.isArray(input.images) ? input.images : []),
  ]
  for (const raw of fields) {
    if (typeof raw !== 'string' || !raw.trim()) continue
    const type = mediaTypeForExtension(mediaExtension(raw))
    if (type) add(type)
  }
  const playback = typeof input.playbackUrl === 'string' ? input.playbackUrl.trim() : ''
  if (playback && !mediaTypeForExtension(mediaExtension(playback))) add('视频')
  return tags
}

/**
 * The single eligibility rule for an automatic or manually chosen single-file
 * download. HLS playlists are playable but are not media segments; saving the
 * text playlist as a video would be misleading, and VV does not merge streams.
 */
export function downloadableVideoUrl(
  item: Pick<MediaItem, 'sourceUrl' | 'downloadUrl'>,
): string | undefined {
  const explicit = item.downloadUrl?.trim()
  if (isHttpUrl(explicit || '') && !isHlsUrl(explicit || '')) return explicit
  if (isDirectVideoUrl(item.sourceUrl) && !isHlsUrl(item.sourceUrl) && isHttpUrl(item.sourceUrl)) {
    return item.sourceUrl.trim()
  }
  return undefined
}

/** Mirrors the player's source selection so filters never advertise an unplayable entry. */
export function playableMediaUrl(
  item: Pick<MediaItem, 'playbackUrl' | 'localPath' | 'downloadUrl' | 'sourceUrl'>,
): string | undefined {
  const isPlayableLocation = (value: string | undefined) => {
    if (!value) return false
    try {
      return ['http:', 'https:', 'file:'].includes(new URL(value.trim()).protocol)
    } catch {
      return false
    }
  }
  if (isPlayableLocation(item.playbackUrl)) return item.playbackUrl!.trim()
  if (item.localPath) return item.localPath
  if (isHttpUrl(item.downloadUrl || '')) return item.downloadUrl!.trim()
  if (isDirectVideoUrl(item.sourceUrl)) return item.sourceUrl.trim()
  return undefined
}

/**
 * An image-only post has no playable/downloadable media URL. yt-dlp reports
 * "No video formats found" for these, so the UI must not offer a download
 * button. A post tagged 视频/GIF is not considered image-only.
 */
export function isImageOnlyMedia(
  item: Pick<MediaItem, 'tags' | 'playbackUrl' | 'downloadUrl' | 'localPath'> & { images?: string[] },
): boolean {
  if (item.localPath || item.playbackUrl || item.downloadUrl) return false
  if (item.images?.length) return true
  const tags = item.tags.map((tag) => tag.trim().toLowerCase())
  return tags.includes('图片') && !tags.includes('视频') && !tags.includes('gif')
}

export interface MagnetInfo {
  uri: string
  hash: string
  displayName?: string
  trackers: string[]
  title: string
}

export function parseMagnet(raw: string): MagnetInfo | null {
  const uri = normalizeLinkInput(raw)
  if (!/^magnet:/i.test(uri)) return null
  const queryStart = uri.indexOf('?')
  const params = new URLSearchParams(queryStart >= 0 ? uri.slice(queryStart + 1) : '')
  const xt = params.get('xt') || ''
  const hashMatch = xt.match(/urn:btih:([a-z0-9]+)/i) || uri.match(/urn:btih:([a-z0-9]+)/i)
  const hash = hashMatch?.[1]
  // Match the desktop parser: BitTorrent info hashes are 40-char hex or 32-char base32.
  if (!hash || !/^(?:[a-f0-9]{40}|[a-z2-7]{32})$/i.test(hash)) return null
  const dn = params.get('dn')?.trim() || undefined
  return {
    uri,
    hash,
    displayName: dn,
    trackers: params.getAll('tr').filter(Boolean),
    title: dn || `磁力 · ${hash.slice(0, 10).toUpperCase()}`,
  }
}

/**
 * Whether a project can start a download from its current resolved metadata.
 * X/Instagram/yt-dlp shares keep only their page URL (signed CDN URLs expire), so
 * those are downloaded through yt-dlp unless the post is image-only.
 */
export function canDownloadMediaItem(item: MediaItem): boolean {
  const ytDlpCapable =
    isXStatusUrl(item.sourceUrl) ||
    isInstagramSourceUrl(item.sourceUrl) ||
    isYtDlpSourceUrl(item.sourceUrl) ||
    isMissavSourceUrl(item.sourceUrl) ||
    ['instagram', 'ytdlp', 'missav'].includes(item.source)
  return Boolean(
    parseMagnet(item.sourceUrl) ||
      parseMagnet(item.downloadUrl || '') ||
      item.telegramMedia ||
      downloadableVideoUrl(item) ||
      (ytDlpCapable && !isImageOnlyMedia(item)),
  )
}

export function extractHashtags(text: string | undefined): string[] {
  if (!text) return []
  const found: string[] = []
  for (const match of text.matchAll(/#([\p{L}\p{N}_-]+)/gu)) {
    const tag = match[1].trim()
    if (tag && !found.includes(tag)) found.push(tag)
  }
  return found.slice(0, 8)
}

function fileTitleFromUrl(url: URL): string {
  const segment = url.pathname.split('/').filter(Boolean).pop()
  if (!segment) return url.hostname
  try {
    const decoded = decodeURIComponent(segment)
    return decoded.replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[-_+]+/g, ' ').trim() || url.hostname
  } catch {
    return segment.replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[-_+]+/g, ' ').trim() || url.hostname
  }
}

/** 浏览器模式或不请求网络时的本地链接解析；桌面端会优先调用 Rust resolver。 */
export function resolveLinkLocally(raw: string): ResolveResult {
  const sourceUrl = normalizeLinkInput(raw)
  const source = detectSource(sourceUrl)

  if (source === 'magnet') {
    const magnet = parseMagnet(sourceUrl)
    if (!magnet) {
      return {
        source: 'magnet',
        sourceUrl,
        title: '未识别的磁力链接',
        tags: [],
        performers: [],
        warnings: ['磁力链接缺少合法的 btih 哈希'],
      }
    }
    return {
      source,
      sourceUrl: magnet.uri,
      title: magnet.title,
      tags: [],
      performers: [],
      description: `磁力哈希：${magnet.hash}${magnet.trackers.length ? `\nTracker × ${magnet.trackers.length}` : ''}`,
    }
  }

  if (isDirectVideoUrl(sourceUrl)) {
    const url = parseHostname(sourceUrl)
    return {
      source,
      sourceUrl,
      title: url ? fileTitleFromUrl(url) : sourceUrl,
      playbackUrl: sourceUrl,
      // Like the native resolver, a direct HLS URL is playable only: its
      // playlist references segments that are not a single downloadable file.
      downloadUrl: isHlsUrl(sourceUrl) ? undefined : sourceUrl,
      performers: [],
      tags: inferMediaTypeTags({ playbackUrl: sourceUrl }),
      warnings: [],
    }
  }

  const url = parseHostname(sourceUrl)
  if (!url) {
    return {
      source,
      sourceUrl,
      title: sourceUrl.slice(0, 80) || '未命名链接',
      performers: [],
      tags: [],
      warnings: ['无法识别的链接格式，请检查地址'],
    }
  }

  let title = fileTitleFromUrl(url)
  if (source === 'x') {
    const status = url.pathname.match(/status(?:es)?\/(\d+)/i)?.[1]
    const user = url.pathname.split('/').filter(Boolean)[0]
    title = status ? `X 帖子 · ${status}` : user ? `X · @${user}` : 'X 链接'
  } else if (source === 'telegram') {
    const parts = url.pathname.split('/').filter(Boolean)
    if (parts[0] === 's' && parts[1]) title = `Telegram · ${parts[1]}`
    else if (parts[0]) title = `Telegram · ${parts[0]}`
    else title = 'Telegram 链接'
  } else if (url.pathname === '/' || !url.pathname) {
    title = url.hostname
  }

  return {
    source,
    sourceUrl,
    title,
    performers: [],
    tags: inferMediaTypeTags({ downloadUrl: sourceUrl }),
    warnings: [],
  }
}

export interface ItemDraft {
  id?: string
  title?: string
  source?: SourceId
  sourceUrl?: string
  playbackUrl?: string
  downloadUrl?: string
  coverUrl?: string
  images?: string[]
  author?: string
  performers?: string[]
  tags?: string[]
  description?: string
  durationSec?: number
  year?: number
  addedAt?: string
  updatedAt?: string
  favorite?: boolean
  lastViewedAt?: string
  localPath?: string
  fileName?: string
  telegramMedia?: TelegramMedia
}

/** Sanitize Telegram media metadata loaded from persisted/remote JSON. */
export function normalizeTelegramMedia(value: unknown): TelegramMedia | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const raw = value as Partial<TelegramMedia>
  if (raw.kind !== 'video' && raw.kind !== 'photo' && raw.kind !== 'audio' && raw.kind !== 'file') return undefined
  const result: TelegramMedia = { kind: raw.kind }
  const fileName = cleanString(raw.fileName)
  if (fileName) result.fileName = fileName
  const mimeType = cleanString(raw.mimeType)
  if (mimeType) result.mimeType = mimeType
  for (const key of ['size', 'durationSec', 'width', 'height'] as const) {
    const number = raw[key]
    if (typeof number === 'number' && Number.isFinite(number) && number >= 0) result[key] = number
  }
  return result
}

function cleanString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed || undefined
}

function cleanStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return [...new Set(value.map(cleanString).filter((entry): entry is string => Boolean(entry)))]
}

export function createMediaItem(draft: ItemDraft = {}): MediaItem {
  const now = new Date().toISOString()
  const duration = typeof draft.durationSec === 'number' && Number.isFinite(draft.durationSec) && draft.durationSec >= 0
    ? draft.durationSec
    : undefined
  const year = typeof draft.year === 'number' && Number.isInteger(draft.year) && draft.year > 0 && draft.year <= 9999
    ? draft.year
    : undefined
  const playbackUrl = cleanString(draft.playbackUrl)
  const downloadUrl = cleanString(draft.downloadUrl)
  const localPath = cleanString(draft.localPath)
  const fileName = cleanString(draft.fileName)
  const telegramMedia = normalizeTelegramMedia(draft.telegramMedia)
  const sourceUrl = cleanString(draft.sourceUrl) || ''
  const images = cleanStringList(draft.images).filter((value) => isHttpUrl(value))
  const normalizedTags = cleanStringList(draft.tags)
  const inferredTags = inferMediaTypeTags({ playbackUrl, downloadUrl, localPath, fileName, sourceUrl, images })
  return {
    // Persisted JSON is untrusted runtime input. Coerce fields here so an
    // older or hand-edited record cannot crash rendering or facet matching.
    id: cleanString(draft.id) || newId(),
    title: cleanString(draft.title) || '未命名项目',
    source: SOURCE_IDS.includes(draft.source as SourceId) ? (draft.source as SourceId) : 'web',
    sourceUrl,
    playbackUrl,
    downloadUrl,
    coverUrl: cleanString(draft.coverUrl),
    images: images.length ? images : undefined,
    author: cleanString(draft.author),
    performers: cleanStringList(draft.performers),
    tags: [...new Set([...normalizedTags, ...inferredTags])],
    description: typeof draft.description === 'string' && draft.description.trim() ? draft.description : undefined,
    durationSec: duration,
    year,
    addedAt: cleanString(draft.addedAt) || now,
    updatedAt: cleanString(draft.updatedAt) || now,
    favorite: draft.favorite === true ? true : undefined,
    lastViewedAt: cleanString(draft.lastViewedAt),
    localPath,
    fileName,
    telegramMedia,
  }
}

let fallbackCounter = 0
export function newId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID()
  fallbackCounter += 1
  return `vv-${Date.now().toString(36)}-${fallbackCounter}`
}
