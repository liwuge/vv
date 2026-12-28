import type {
  LibraryFilters,
  MediaItem,
  QuickView,
  SortKey,
  SortDirection,
  SourceId,
} from './types'
import { SOURCE_META, playableMediaUrl } from './sources'

export type FacetKey = 'sources' | 'authors' | 'performers' | 'tags'

export interface FacetCounts {
  sources: Record<string, number>
  authors: Record<string, number>
  performers: Record<string, number>
  tags: Record<string, number>
}

export function createDefaultFilters(): LibraryFilters {
  return {
    quick: 'all',
    search: '',
    sources: [],
    authors: [],
    performers: [],
    tags: [],
    sort: 'recent',
    sortDirection: 'desc',
  }
}

export function isFacetFilterActive(filters: LibraryFilters): boolean {
  return (
    filters.sources.length > 0 ||
    filters.authors.length > 0 ||
    filters.performers.length > 0 ||
    filters.tags.length > 0
  )
}

export function hasAnyFilter(filters: LibraryFilters): boolean {
  return filters.quick !== 'all' || filters.search.trim() !== '' || isFacetFilterActive(filters)
}

export function matchesQuick(item: MediaItem, quick: QuickView, downloadingIds: ReadonlySet<string>): boolean {
  switch (quick) {
    case 'playable':
      return Boolean(playableMediaUrl(item))
    case 'local':
      return Boolean(item.localPath)
    case 'recent':
      return Boolean(item.lastViewedAt)
    case 'favorites':
      return Boolean(item.favorite)
    case 'downloading':
      return downloadingIds.has(item.id)
    case 'untagged':
      return item.tags.length === 0
    case 'hidden':
      return Boolean(item.hidden)
    case 'all':
    default:
      return true
  }
}

function matchesSearch(item: MediaItem, search: string): boolean {
  const query = search.trim().toLocaleLowerCase()
  if (!query) return true
  const haystack = [
    item.title,
    item.author || '',
    ...item.performers,
    ...item.tags,
    item.description || '',
    item.year ? String(item.year) : '',
    SOURCE_META[item.source]?.label || item.source,
    item.sourceUrl,
    ...(item.hidden ? ['已隐藏', '隐藏'] : []),
  ]
    .join('\n')
    .toLocaleLowerCase()
  return query
    .split(/\s+/)
    .filter(Boolean)
    .every((part) => haystack.includes(part))
}

function matchesSelectedFacets(
  item: MediaItem,
  filters: LibraryFilters,
  omit: FacetKey | null,
): boolean {
  if (omit !== 'sources' && filters.sources.length > 0 && !filters.sources.includes(item.source)) return false
  if (omit !== 'authors' && filters.authors.length > 0 && !filters.authors.includes(item.author || '')) return false
  if (
    omit !== 'performers' &&
    filters.performers.length > 0 &&
    !filters.performers.some((value) => item.performers.includes(value))
  ) {
    return false
  }
  if (omit !== 'tags' && filters.tags.length > 0 && !filters.tags.some((value) => item.tags.includes(value))) {
    return false
  }
  return true
}

function matchesBase(
  item: MediaItem,
  filters: LibraryFilters,
  downloadingIds: ReadonlySet<string>,
  omit: FacetKey | null,
  includeQuick = true,
): boolean {
  if (includeQuick && !matchesQuick(item, filters.quick, downloadingIds)) return false
  if (!matchesSearch(item, filters.search)) return false
  return matchesSelectedFacets(item, filters, omit)
}

function sortItems(items: MediaItem[], sort: SortKey, direction: SortDirection): MediaItem[] {
  const result = [...items]
  const sign = direction === 'asc' ? 1 : -1
  result.sort((a, b) => {
    let order = 0
    if (sort === 'title') order = a.title.localeCompare(b.title, 'zh-CN')
    else if (sort === 'year') order = (a.year || 0) - (b.year || 0)
    else if (sort === 'duration') order = (a.durationSec || 0) - (b.durationSec || 0)
    else if (sort === 'viewed') order = (a.lastViewedAt || '').localeCompare(b.lastViewedAt || '')
    else order = a.addedAt.localeCompare(b.addedAt)
    return order * sign || b.addedAt.localeCompare(a.addedAt)
  })
  return result
}

export function filterItems(
  items: MediaItem[],
  filters: LibraryFilters,
  downloadingIds: ReadonlySet<string>,
): MediaItem[] {
  return sortItems(
    items.filter((item) => matchesBase(item, filters, downloadingIds, null)),
    filters.sort,
    filters.sortDirection || 'desc',
  )
}

export function computeQuickCounts(
  items: MediaItem[],
  filters: LibraryFilters,
  downloadingIds: ReadonlySet<string>,
): Record<QuickView, number> {
  const quickViews: QuickView[] = ['all', 'recent', 'favorites', 'playable', 'local', 'downloading', 'untagged', 'hidden']
  const counts: Record<QuickView, number> = {
    all: 0,
    recent: 0,
    favorites: 0,
    playable: 0,
    local: 0,
    downloading: 0,
    untagged: 0,
    hidden: 0,
  }
  for (const item of items) {
    if (!matchesBase(item, filters, downloadingIds, null, false)) continue
    for (const quick of quickViews) {
      if (matchesQuick(item, quick, downloadingIds)) counts[quick] += 1
    }
  }
  return counts
}

function countValues(values: string[]): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const value of values) {
    if (value) counts[value] = (counts[value] || 0) + 1
  }
  return counts
}

export function computeFacetCounts(
  items: MediaItem[],
  filters: LibraryFilters,
  downloadingIds: ReadonlySet<string>,
): FacetCounts {
  const sourceCounts: Record<string, number> = {}
  for (const key of Object.keys(SOURCE_META)) sourceCounts[key] = 0

  const authors: string[] = []
  const performers: string[] = []
  const tags: string[] = []

  for (const item of items) {
    if (matchesBase(item, filters, downloadingIds, 'sources')) {
      sourceCounts[item.source] = (sourceCounts[item.source] || 0) + 1
    }
    if (matchesBase(item, filters, downloadingIds, 'authors')) {
      if (item.author) authors.push(item.author)
    }
    if (matchesBase(item, filters, downloadingIds, 'performers')) {
      performers.push(...item.performers)
    }
    if (matchesBase(item, filters, downloadingIds, 'tags')) {
      tags.push(...item.tags)
    }
  }

  return {
    sources: sourceCounts,
    authors: countValues(authors),
    performers: countValues(performers),
    tags: countValues(tags),
  }
}

export function selectedSourceLabels(filters: LibraryFilters): SourceId[] {
  return [...filters.sources]
}

export const QUICK_META: Record<QuickView, { label: string; emptyTitle: string; emptyHint: string }> = {
  all: { label: '全部项目', emptyTitle: '资料库还是空的', emptyHint: '解析一个链接，或手动新建第一个项目。' },
  recent: { label: '最近浏览', emptyTitle: '还没有浏览记录', emptyHint: '打开任意项目详情或播放后，会按最近查看时间出现在这里。' },
  favorites: { label: '我的收藏', emptyTitle: '还没有收藏项目', emptyHint: '点击卡片或详情页里的爱心，把想留着的项目加入收藏。' },
  playable: { label: '可在线播放', emptyTitle: '暂时没有可播放项目', emptyHint: '导入直链或解析来源页后，会出现在这里。' },
  local: { label: '本地已下载', emptyTitle: '还没有本地文件', emptyHint: '在任意项目上点击下载，完成后即可离线播放。' },
  downloading: { label: '下载中', emptyTitle: '当前没有下载任务', emptyHint: '打开下载队列可查看最近任务，回到资料库可继续添加。' },
  untagged: { label: '未加标签', emptyTitle: '所有项目都已有标签', emptyHint: '继续整理，或切换其他视图浏览资料库。' },
  hidden: { label: '已隐藏', emptyTitle: '还没有隐藏项目', emptyHint: '解锁隐藏锁后，在卡片或详情页点击“隐藏”即可把项目收进这里。' },
}

export const SORT_OPTIONS: { label: string; value: SortKey }[] = [
  { label: '最近添加', value: 'recent' },
  { label: '最近浏览', value: 'viewed' },
  { label: '标题', value: 'title' },
  { label: '年份', value: 'year' },
  { label: '时长', value: 'duration' },
]
