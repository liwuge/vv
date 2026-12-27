import { createApp, nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MediaItem } from '@/lib/types'
import { createMediaItem } from '@/lib/sources'

const backend = vi.hoisted(() => ({ kind: 'tauri' as const, mediaCache: undefined }))
vi.mock('@/lib/backend', () => ({ getBackend: () => backend }))

import MediaCard from './MediaCard.vue'

const mounted: Array<{ host: HTMLElement; unmount: () => void }> = []

async function mountCard(item: MediaItem) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  setActivePinia(createPinia())
  const app = createApp(MediaCard, { item })
  app.mount(host)
  await nextTick()
  mounted.push({ host, unmount: () => app.unmount() })
  return host
}

afterEach(() => {
  for (const { host, unmount } of mounted.splice(0)) {
    unmount()
    host.remove()
  }
  document.body.innerHTML = ''
})

describe('MediaCard Telegram media actions', () => {
  it('offers a download button for a Telegram photo resolved through MTProto', async () => {
    const item = createMediaItem({
      source: 'telegram',
      sourceUrl: 'https://t.me/private_channel/42',
      title: 'Telegram 图片',
      tags: ['图片'],
      telegramMedia: { kind: 'photo', mimeType: 'image/jpeg' },
    })
    const host = await mountCard(item)
    expect(host.querySelector(`[aria-label="下载 ${item.title}"]`)).not.toBeNull()
  })

  it('still hides the download button for an image-only post without Telegram media', async () => {
    const item = createMediaItem({
      source: 'instagram',
      sourceUrl: 'https://www.instagram.com/p/gallery-demo/',
      title: '纯图片帖',
      tags: ['图片'],
      coverUrl: 'https://cdn.example/cover.jpg',
    })
    const host = await mountCard(item)
    expect(host.querySelector(`[aria-label="下载 ${item.title}"]`)).toBeNull()
  })
})
