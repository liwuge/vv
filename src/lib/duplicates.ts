import type { MediaItem } from '@/lib/types'
import { isXStatusUrl, parseMagnet } from '@/lib/sources'

export interface DuplicateGroup {
  key: string
  items: MediaItem[]
}

export interface DuplicateDecision {
  dedupe: boolean
  keepId: string
}

export interface DuplicateRemovalPlan {
  removeIds: string[]
  keptIds: string[]
  dedupedGroups: number
  skippedGroups: number
}

const TRACKING_PARAMS = new Set([
  'fbclid',
  'gclid',
  'igshid',
  'mc_cid',
  'mc_eid',
  'ref',
  'ref_src',
  'ref_url',
  's',
  't',
  'si',
  'feature',
  'spm',
  'share_source',
  'share_medium',
])

function isTrackingParam(name: string): boolean {
  const lower = name.toLowerCase()
  return lower.startsWith('utm_') || TRACKING_PARAMS.has(lower)
}

/**
 * Turn a source URL into a comparison key. Mirrors, trailing slashes, fragments,
 * http/https and common tracking parameters do not make two sources different.
 */
export function normalizeSourceKey(raw: string | undefined): string {
  const input = (raw || '').trim()
  if (!input) return ''
  const magnet = parseMagnet(input)
  if (magnet) return 'magnet:' + magnet.hash.toLowerCase()

  let url: URL
  try {
    url = new URL(input)
  } catch {
    return input.toLowerCase()
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return input.toLowerCase()

  const host = url.hostname.toLowerCase().replace(/^www\./, '')
  if (isXStatusUrl(input)) {
    const match = url.pathname.match(/\/status(?:es)?\/(\d{1,25})/i)
    if (match) return 'https://x.com/i/status/' + match[1]
  }

  url.protocol = 'https:'
  if (host === 'twitter.com' || host.endsWith('.twitter.com')) {
    url.hostname = 'x.com'
  } else if (host.startsWith('missav.')) {
    url.hostname = 'missav.ai'
  } else {
    url.hostname = host
  }

  const kept: [string, string][] = []
  for (const [name, value] of url.searchParams.entries()) {
    if (!isTrackingParam(name)) kept.push([name, value])
  }
  kept.sort((a, b) => (a[0] === b[0] ? a[1].localeCompare(b[1]) : a[0].localeCompare(b[0])))
  url.search = ''
  for (const [name, value] of kept) url.searchParams.append(name, value)
  url.hash = ''
  if (url.pathname.length > 1) url.pathname = url.pathname.replace(/\/+$/, '')
  return url.toString()
}

/** Group projects that share the same source URL. Empty source URLs are ignored. */
export function findDuplicateGroups(items: readonly MediaItem[]): DuplicateGroup[] {
  const groups = new Map<string, MediaItem[]>()
  for (const item of items) {
    const key = normalizeSourceKey(item.sourceUrl)
    if (!key) continue
    const existing = groups.get(key)
    if (existing) existing.push(item)
    else groups.set(key, [item])
  }
  return [...groups.entries()]
    .filter(([, group]) => group.length > 1)
    .map(([key, group]) => ({ key, items: group }))
}

/** Decide which IDs to delete for the enabled duplicate groups. */
export function planDuplicateRemoval(
  groups: readonly DuplicateGroup[],
  decisions: Record<string, DuplicateDecision>,
): DuplicateRemovalPlan {
  const removeIds: string[] = []
  const removedSet = new Set<string>()
  let dedupedGroups = 0
  let skippedGroups = 0

  for (const group of groups) {
    const decision = decisions[group.key]
    const keepId = decision?.keepId
    if (!decision?.dedupe || !keepId || !group.items.some((item) => item.id === keepId)) {
      skippedGroups += 1
      continue
    }
    dedupedGroups += 1
    for (const item of group.items) {
      if (item.id === keepId || removedSet.has(item.id)) continue
      removedSet.add(item.id)
      removeIds.push(item.id)
    }
  }

  const keptIds = [...new Set(groups.flatMap((group) => group.items.map((item) => item.id)))].filter(
    (id) => !removedSet.has(id),
  )
  return { removeIds, keptIds, dedupedGroups, skippedGroups }
}

/** Short, human-readable source label used in the duplicate comparison. */
export function duplicateSourceLabel(raw: string): string {
  return normalizeSourceKey(raw) || '未填写来源地址'
}