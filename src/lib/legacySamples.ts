import type { MediaItem } from './types'

/** Old built-in demo records; kept only so they can be removed from existing local libraries. */
const LEGACY_DEMO_URLS = new Set([
  'https://x.com/chandanbhalla5/status/2113250266124317015?a=ThsRWcmSpQKlk5i7uR8&s=20',
  'https://missav.ai/en/night-flight-demo',
  'https://x.com/artarchive_demo/status/0000000000000000001',
  'https://t.me/vv_artarchive_demo/17',
  'magnet:?xt=urn:btih:11223344556677889900aabbccddeeff00112233&dn=After%20Hours%20Archive%2002&tr=udp%3A%2F%2Ftracker.opentrackr.org%3A1337%2Fannounce',
  'https://missav.ai/en/sunset-index-demo',
  'https://archive.example.com/media/quiet-frequencies',
  'https://t.me/vv_artarchive_demo/31',
  'https://x.com/northstar_demo/status/0000000000000000008',
  'magnet:?xt=urn:btih:99887766554433221100ffeeddccbbaa00998877&dn=Magnet%20Collection%2004',
  'https://archive.example.com/media/soft-static',
])

const LEGACY_DEMO_VIDEO = 'https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4'

export function isLegacyDemoItem(item: MediaItem): boolean {
  return (
    LEGACY_DEMO_URLS.has(item.sourceUrl) ||
    item.sourceUrl === LEGACY_DEMO_VIDEO ||
    Boolean(item.coverUrl?.startsWith('/covers/'))
  )
}
