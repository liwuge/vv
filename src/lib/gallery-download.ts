import type { DownloadRequest, MediaItem } from '@/lib/types'
import { isImageOnlyMedia } from '@/lib/sources'

const GALLERY_IMAGE_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif'])

/** The original images that belong to one library project, in gallery order. */
export function galleryImagesOf(item: MediaItem): string[] {
  if (item.images?.length) return item.images
  return isImageOnlyMedia(item) && item.coverUrl ? [item.coverUrl] : []
}

export function galleryStem(item: MediaItem): string {
  let segment = ''
  try {
    const parts = new URL(item.sourceUrl).pathname.split('/').filter(Boolean)
    segment = decodeURIComponent(parts[parts.length - 1] || '')
  } catch {
    segment = ''
  }
  const safe = (segment || item.title || 'gallery')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/\.+$/, '')
    .trim()
  return (safe || 'gallery').slice(0, 80)
}

export function galleryDownloadName(item: MediaItem, url: string, index: number): string {
  let extension = 'jpg'
  // Instagram 的 CDN 地址常以 .heic 结尾，但返回的其实是 JPEG。
  if (item.source !== 'instagram') {
    try {
      const candidate = new URL(url).pathname.match(/\.([a-z0-9]+)$/i)?.[1]?.toLowerCase()
      if (candidate && GALLERY_IMAGE_EXTENSIONS.has(candidate)) extension = candidate
    } catch {
      // 无法解析 URL 时沿用 jpg。
    }
  }
  const number = String(index + 1).padStart(2, '0')
  return `${galleryStem(item)}-${number}.${extension}`
}

/** Several originals belong to the same project: save them in that project's folder. */
export function galleryDownloadFolder(item: MediaItem): string | undefined {
  if (galleryImagesOf(item).length <= 1) return undefined
  return item.title.trim() || undefined
}

/** One download queue entry per project is built from one request per original image. */
export function buildGalleryDownloadRequests(item: MediaItem): DownloadRequest[] {
  const images = galleryImagesOf(item)
  const folderName = galleryDownloadFolder(item)
  return images.map((url, index) => ({
    itemId: item.id,
    url,
    suggestedName: galleryDownloadName(item, url, index),
    source: item.source,
    kind: 'gallery',
    ...(folderName ? { folderName } : {}),
  }))
}