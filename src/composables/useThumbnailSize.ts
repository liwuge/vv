import { ref } from 'vue'

export const THUMBNAIL_SIZE_STORAGE_KEY = 'vv.thumbnailSize'
export const THUMBNAIL_SIZE_MIN = 200
export const THUMBNAIL_SIZE_MAX = 460
export const THUMBNAIL_SIZE_STEP = 10
export const THUMBNAIL_SIZE_DEFAULT = 260

/** Keep stored values in the slider's supported range and step. */
export function normalizeThumbnailSize(value: unknown): number {
  const parsed =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim()
        ? Number(value)
        : Number.NaN
  if (!Number.isFinite(parsed)) return THUMBNAIL_SIZE_DEFAULT
  const clamped = Math.min(THUMBNAIL_SIZE_MAX, Math.max(THUMBNAIL_SIZE_MIN, parsed))
  const stepped =
    THUMBNAIL_SIZE_MIN +
    Math.round((clamped - THUMBNAIL_SIZE_MIN) / THUMBNAIL_SIZE_STEP) * THUMBNAIL_SIZE_STEP
  return Math.min(THUMBNAIL_SIZE_MAX, stepped)
}

/** localStorage is per client, so LAN sessions can keep their own grid density. */
export function readThumbnailSize(): number {
  if (typeof window === 'undefined') return THUMBNAIL_SIZE_DEFAULT
  try {
    return normalizeThumbnailSize(window.localStorage.getItem(THUMBNAIL_SIZE_STORAGE_KEY))
  } catch {
    return THUMBNAIL_SIZE_DEFAULT
  }
}

export const thumbnailMinWidth = ref(readThumbnailSize())

export function setThumbnailSize(value: number): void {
  const next = normalizeThumbnailSize(value)
  thumbnailMinWidth.value = next
  try {
    window.localStorage.setItem(THUMBNAIL_SIZE_STORAGE_KEY, String(next))
  } catch {
    // 隐私模式下 localStorage 可能不可写，缩略图大小仍在本会话生效
  }
}

export function nudgeThumbnailSize(delta: number): void {
  setThumbnailSize(thumbnailMinWidth.value + delta)
}
