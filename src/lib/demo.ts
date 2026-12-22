import type { MediaItem } from './types'
import { assetUrl } from './utils'

/**
 * 在线示例构建标记：仅由 `scripts/build-pages.mjs` 在构建 `/demo/` 时注入。
 * 正常桌面端与常规开发构建里该值为 false，不会加载示例数据、也不会跳过访问保护。
 */
export const DEMO_MODE = import.meta.env.VITE_VV_DEMO === '1'

// 示例短片随站点一起分发，不依赖外部视频源，离线也能试播放器。
// 播放/下载地址的校验要求 http(s) 绝对地址，所以这里基于当前页面补全 origin。
function demoMedia(path: string): string {
  const url = assetUrl(path)
  return typeof window === 'undefined' ? url : new URL(url, window.location.href).href
}

const VIDEO = {
  nightFlight: demoMedia('demo/media/night-flight.mp4'),
  glasshouse: demoMedia('demo/media/glasshouse/glasshouse.m3u8'),
  glasshouseFile: demoMedia('demo/media/glasshouse/glasshouse.mp4'),
  quietFrequency: demoMedia('demo/media/quiet-frequency.mp4'),
  sunsetIndex: demoMedia('demo/media/sunset-index.mp4'),
  longTake: demoMedia('demo/media/long-take.mp4'),
  tideNotes: demoMedia('demo/media/tide-notes.mp4'),
  observation07: demoMedia('demo/media/observation-07.mp4'),
}

function demoItem(item: Omit<MediaItem, 'id' | 'addedAt' | 'updatedAt' | 'performers' | 'tags'> & Partial<Pick<MediaItem, 'id' | 'addedAt' | 'updatedAt' | 'performers' | 'tags'>>): MediaItem {
  const now = new Date().toISOString()
  return {
    ...item,
    id: item.id ?? 'demo-' + item.title,
    performers: item.performers ?? [],
    tags: item.tags ?? [],
    addedAt: item.addedAt ?? now,
    updatedAt: item.updatedAt ?? item.addedAt ?? now,
  }
}

/**
 * 在线示例的初始资料库：8 条纯虚构的示例记录。
 * 封面是随站点分发的小型 SVG，播放地址是同站托管的循环片花（MP4 / HLS），
 * 仅用于让播放器在浏览器中也有内容可试。下载队列仍然是纯前端模拟。
 */
export function createDemoItems(): MediaItem[] {
  return [
    demoItem({
      id: 'demo-night-flight',
      title: '夜航',
      source: 'x',
      sourceUrl: 'https://x.com/linyu_archive/status/1881000000000000001',
      playbackUrl: VIDEO.nightFlight,
      downloadUrl: VIDEO.nightFlight,
      coverUrl: demoMedia('demo/covers/night-flight.svg'),
      author: '林屿',
      performers: ['周知夏', '陈默'],
      tags: ['影像', '夜色'],
      description: '一班只出现在深夜航线上的航班。舷窗外的城市灯光与云层被剪成一段十二分钟的影像札记。',
      durationSec: 754,
      year: 2026,
      favorite: true,
      addedAt: '2026-12-18T22:40:00+08:00',
      updatedAt: '2026-12-18T22:40:00+08:00',
      lastViewedAt: '2026-12-21T23:10:00+08:00',
    }),
    demoItem({
      id: 'demo-glasshouse',
      title: '玻璃温室',
      source: 'web',
      sourceUrl: 'https://greenhouse.example.com/glasshouse',
      playbackUrl: VIDEO.glasshouse,
      downloadUrl: VIDEO.glasshouseFile,
      coverUrl: demoMedia('demo/covers/glasshouse.svg'),
      author: '苏禾',
      performers: ['沈青'],
      tags: ['建筑', '自然'],
      description: '从一株蕨类长到整座温室：建筑、湿度与光线如何共同塑造一座玻璃森林。',
      durationSec: 1328,
      year: 2025,
      addedAt: '2026-12-16T10:15:00+08:00',
      updatedAt: '2026-12-16T10:15:00+08:00',
    }),
    demoItem({
      id: 'demo-quiet-frequency',
      title: '静频',
      source: 'telegram',
      sourceUrl: 'https://t.me/northstar_studio_demo/42',
      playbackUrl: VIDEO.quietFrequency,
      downloadUrl: VIDEO.quietFrequency,
      coverUrl: demoMedia('demo/covers/quiet-frequency.svg'),
      author: 'Northstar Studio',
      performers: ['许岸'],
      tags: ['声音设计', '实验'],
      description: '把电台底噪、磁带转动与城市环境声压进同一段七分钟的声音拼贴。',
      durationSec: 421,
      year: 2025,
      addedAt: '2026-12-12T21:05:00+08:00',
      updatedAt: '2026-12-12T21:05:00+08:00',
      lastViewedAt: '2026-12-20T20:15:00+08:00',
    }),
    demoItem({
      id: 'demo-sunset-index',
      title: '余晖索引',
      source: 'missav',
      sourceUrl: 'https://missav.ai/en/sunset-index-film',
      playbackUrl: VIDEO.sunsetIndex,
      downloadUrl: VIDEO.sunsetIndex,
      coverUrl: demoMedia('demo/covers/sunset-index.svg'),
      author: '北岸影像',
      performers: ['顾遥', '宋词'],
      tags: ['海岸', '胶片'],
      description: '沿着海岸公路收集日落。胶片颗粒、潮声与倒带声构成一部慢节奏的索引式短片。',
      durationSec: 2106,
      year: 2024,
      addedAt: '2026-12-08T18:30:00+08:00',
      updatedAt: '2026-12-08T18:30:00+08:00',
    }),
    demoItem({
      id: 'demo-long-take',
      title: '长镜头',
      source: 'web',
      sourceUrl: 'https://fieldnotes.example.com/long-take',
      playbackUrl: VIDEO.longTake,
      coverUrl: demoMedia('demo/covers/long-take.svg'),
      author: '何川',
      performers: ['陆之'],
      tags: ['纪录', '城市'],
      description: '一次穿过旧城区的步行，没有剪辑。究竟要看多久，一个镜头才重新变成风景？',
      durationSec: 3694,
      year: 2023,
      favorite: true,
      localPath: '~/Movies/VV/长镜头.mp4',
      fileName: '长镜头.mp4',
      addedAt: '2026-12-03T09:20:00+08:00',
      updatedAt: '2026-12-19T08:05:00+08:00',
      lastViewedAt: '2026-12-19T22:05:00+08:00',
    }),
    demoItem({
      id: 'demo-after-midnight',
      title: '午夜之后',
      source: 'magnet',
      sourceUrl: 'magnet:?xt=urn:btih:0000000000000000000000000000000000000006&dn=After+Midnight+Demo',
      coverUrl: demoMedia('demo/covers/after-midnight.svg'),
      author: 'After Hours',
      performers: ['江依'],
      tags: ['夜色', '人物'],
      description: '闭店之后的街区与仍亮着的窗口。磁力条目：在桌面端保存后会得到一个 .magnet 种子文件。',
      durationSec: 985,
      year: 2024,
      addedAt: '2026-11-27T23:55:00+08:00',
      updatedAt: '2026-11-27T23:55:00+08:00',
    }),
    demoItem({
      id: 'demo-tide-notes',
      title: '潮汐手记',
      source: 'x',
      sourceUrl: 'https://x.com/tide_journal/status/1881000000000000002',
      playbackUrl: VIDEO.tideNotes,
      downloadUrl: VIDEO.tideNotes,
      coverUrl: demoMedia('demo/covers/tide-notes.svg'),
      author: '潮间带工作室',
      performers: ['何岸', '林霏'],
      tags: ['纪录', '海岸'],
      description: '以潮汐线为刻度，记录同一条海岸线在六个不同时刻的样子。',
      durationSec: 1682,
      year: 2025,
      favorite: true,
      addedAt: '2026-11-21T16:00:00+08:00',
      updatedAt: '2026-11-21T16:00:00+08:00',
    }),
    demoItem({
      id: 'demo-untitled-observation',
      title: '未命名观察 07',
      source: 'telegram',
      sourceUrl: 'https://t.me/shanque_notes_demo/8',
      playbackUrl: VIDEO.observation07,
      downloadUrl: VIDEO.observation07,
      coverUrl: demoMedia('demo/covers/observation-07.svg'),
      author: '山雀',
      performers: ['顾言'],
      tags: [],
      description: '一段还没有被打标签的观察素材。试着在编辑面板里为它补上主题与标签。',
      durationSec: 1420,
      year: 2022,
      addedAt: '2026-11-15T14:30:00+08:00',
      updatedAt: '2026-11-15T14:30:00+08:00',
      lastViewedAt: '2026-12-17T11:30:00+08:00',
    }),
  ]
}
