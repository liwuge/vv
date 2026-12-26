import { describe, expect, it } from 'vitest'
import type { MediaItem } from '@/lib/types'
import { findDuplicateGroups, normalizeSourceKey, planDuplicateRemoval } from './duplicates'

function media(id: string, sourceUrl: string, title = id): MediaItem {
  return {
    id,
    title,
    source: 'web',
    sourceUrl,
    performers: [],
    tags: [],
    addedAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }
}

describe('normalizeSourceKey', () => {
  it('ignores scheme, www, trailing slash, fragments and common tracking parameters', () => {
    expect(normalizeSourceKey('http://www.Example.com/a/?utm_source=x&utm_medium=y#top')).toBe(
      normalizeSourceKey('https://example.com/a/'),
    )
    expect(normalizeSourceKey('https://example.com/a/?utm_source=x&utm_medium=y#top')).toBe('https://example.com/a')
  })

  it('keeps meaningful query parameters regardless of their order', () => {
    expect(normalizeSourceKey('https://example.com/view?id=2&lang=zh')).toBe(
      normalizeSourceKey('https://example.com/view?lang=zh&id=2&utm_campaign=feed'),
    )
    expect(normalizeSourceKey('https://example.com/view?id=2')).not.toBe(
      normalizeSourceKey('https://example.com/view?id=3'),
    )
  })

  it('recognises the same X status across mirrors and mobile domains', () => {
    expect(normalizeSourceKey('https://twitter.com/artist/status/1234567890?s=20')).toBe(
      'https://x.com/i/status/1234567890',
    )
    expect(normalizeSourceKey('https://vxtwitter.com/artist/status/1234567890/')).toBe(
      'https://x.com/i/status/1234567890',
    )
    expect(normalizeSourceKey('https://x.com/artist/status/1234567890')).not.toBe(
      normalizeSourceKey('https://x.com/artist/status/9876543210'),
    )
  })

  it('matches magnet links by info hash and treats https mirrors for MissAV alike', () => {
    expect(normalizeSourceKey('magnet:?xt=urn:btih:ABCDEF0123456789ABCDEF0123456789ABCDEF01&dn=x')).toBe(
      'magnet:abcdef0123456789abcdef0123456789abcdef01',
    )
    expect(normalizeSourceKey('magnet:?xt=urn:btih:ABCDEF0123456789ABCDEF0123456789ABCDEF01&dn=y')).toBe(
      'magnet:abcdef0123456789abcdef0123456789abcdef01',
    )
    expect(normalizeSourceKey('https://missav.media/cn/cmv-215')).toBe(
      normalizeSourceKey('https://missav.ai/cn/cmv-215/'),
    )
  })

  it('returns empty for empty input so missing source URLs are never grouped', () => {
    expect(normalizeSourceKey('   ')).toBe('')
    expect(normalizeSourceKey(undefined)).toBe('')
  })
})

describe('findDuplicateGroups', () => {
  it('groups only matching source URLs and preserves first-seen order', () => {
    const items = [
      media('a', 'https://x.com/artist/status/1234567890?s=20', 'A'),
      media('b', 'https://example.com/page?id=1', 'B'),
      media('c', 'https://twitter.com/artist/status/1234567890', 'C'),
      media('d', 'https://example.com/page?id=2', 'D'),
      media('e', 'https://example.com/page?id=1&utm_source=feed', 'E'),
      media('f', '', 'F'),
      media('g', '', 'G'),
    ]
    const groups = findDuplicateGroups(items)
    expect(groups.map((group) => group.items.map((item) => item.id))).toEqual([
      ['a', 'c'],
      ['b', 'e'],
    ])
  })
})

describe('planDuplicateRemoval', () => {
  const groups = findDuplicateGroups([
    media('a', 'https://example.com/a'),
    media('b', 'https://example.com/a/'),
    media('c', 'https://example.com/a?utm_source=feed'),
    media('d', 'https://example.com/b'),
    media('e', 'https://example.com/b'),
  ])

  it('removes all but the chosen keeper for enabled groups only', () => {
    const plan = planDuplicateRemoval(groups, {
      [groups[0].key]: { dedupe: true, keepId: 'b' },
      [groups[1].key]: { dedupe: false, keepId: 'd' },
    })
    expect(plan.removeIds).toEqual(['a', 'c'])
    expect(plan.keptIds).toEqual(['b', 'd', 'e'])
    expect(plan.dedupedGroups).toBe(1)
    expect(plan.skippedGroups).toBe(1)
  })

  it('does nothing for missing decisions or a keeper outside the group', () => {
    const plan = planDuplicateRemoval(groups, {
      [groups[0].key]: { dedupe: true, keepId: 'not-in-group' },
    })
    expect(plan.removeIds).toEqual([])
    expect(plan.keptIds).toHaveLength(5)
    expect(plan.dedupedGroups).toBe(0)
    expect(plan.skippedGroups).toBe(2)
  })
})