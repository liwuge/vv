import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  THUMBNAIL_SIZE_DEFAULT,
  THUMBNAIL_SIZE_MAX,
  THUMBNAIL_SIZE_MIN,
  THUMBNAIL_SIZE_STEP,
  THUMBNAIL_SIZE_STORAGE_KEY,
  normalizeThumbnailSize,
  nudgeThumbnailSize,
  readThumbnailSize,
  setThumbnailSize,
  thumbnailMinWidth,
} from './useThumbnailSize'

beforeEach(() => {
  window.localStorage.clear()
  setThumbnailSize(THUMBNAIL_SIZE_DEFAULT)
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('thumbnail size preference', () => {
  it('normalizes invalid, out-of-range and off-step values', () => {
    expect(normalizeThumbnailSize(undefined)).toBe(THUMBNAIL_SIZE_DEFAULT)
    expect(normalizeThumbnailSize(null)).toBe(THUMBNAIL_SIZE_DEFAULT)
    expect(normalizeThumbnailSize('')).toBe(THUMBNAIL_SIZE_DEFAULT)
    expect(normalizeThumbnailSize('not-a-number')).toBe(THUMBNAIL_SIZE_DEFAULT)
    expect(normalizeThumbnailSize(Number.NaN)).toBe(THUMBNAIL_SIZE_DEFAULT)
    expect(normalizeThumbnailSize(1)).toBe(THUMBNAIL_SIZE_MIN)
    expect(normalizeThumbnailSize(9999)).toBe(THUMBNAIL_SIZE_MAX)
    expect(normalizeThumbnailSize(267)).toBe(270)
    expect(normalizeThumbnailSize('304')).toBe(300)
  })

  it('reads the persisted value with a safe default', () => {
    window.localStorage.removeItem(THUMBNAIL_SIZE_STORAGE_KEY)
    expect(readThumbnailSize()).toBe(THUMBNAIL_SIZE_DEFAULT)
    window.localStorage.setItem(THUMBNAIL_SIZE_STORAGE_KEY, '330')
    expect(readThumbnailSize()).toBe(330)
    window.localStorage.setItem(THUMBNAIL_SIZE_STORAGE_KEY, 'broken')
    expect(readThumbnailSize()).toBe(THUMBNAIL_SIZE_DEFAULT)
  })

  it('updates the reactive size and persists the normalized value', () => {
    setThumbnailSize(337)
    expect(thumbnailMinWidth.value).toBe(340)
    expect(window.localStorage.getItem(THUMBNAIL_SIZE_STORAGE_KEY)).toBe('340')
    setThumbnailSize(9999)
    expect(thumbnailMinWidth.value).toBe(THUMBNAIL_SIZE_MAX)
    expect(window.localStorage.getItem(THUMBNAIL_SIZE_STORAGE_KEY)).toBe(String(THUMBNAIL_SIZE_MAX))
  })

  it('nudges by the slider step and clamps at both ends', () => {
    nudgeThumbnailSize(THUMBNAIL_SIZE_STEP)
    expect(thumbnailMinWidth.value).toBe(270)
    nudgeThumbnailSize(-1000)
    expect(thumbnailMinWidth.value).toBe(THUMBNAIL_SIZE_MIN)
    nudgeThumbnailSize(-THUMBNAIL_SIZE_STEP)
    expect(thumbnailMinWidth.value).toBe(THUMBNAIL_SIZE_MIN)
    nudgeThumbnailSize(1000)
    expect(thumbnailMinWidth.value).toBe(THUMBNAIL_SIZE_MAX)
  })

  it('still applies the size in this session when localStorage is unavailable', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied')
    })
    setThumbnailSize(320)
    expect(thumbnailMinWidth.value).toBe(320)
  })
})
