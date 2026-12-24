import { describe, expect, it } from 'vitest'
import type { MediaItem } from '@/lib/types'
import {
  collectTagNames,
  findTagConflict,
  MAX_TAG_LENGTH,
  normalizeTagName,
  planTagDelete,
  planTagEdit,
  validateTagName,
} from './tags'

function media(id: string, tags: string[], overrides: Partial<MediaItem> = {}): MediaItem {
  return {
    id,
    title: `项目 ${id}`,
    source: 'web',
    sourceUrl: `https://example.com/${id}`,
    performers: [],
    tags,
    addedAt: '2026-12-24T00:00:00.000Z',
    updatedAt: '2026-12-24T00:00:00.000Z',
    ...overrides,
  }
}

describe('tag name validation', () => {
  it('trims whitespace and strips leading hash marks', () => {
    expect(normalizeTagName('  ## ins  ')).toBe('ins')
    expect(validateTagName(' #日常 ')).toBe('')
  })

  it('rejects empty, too long and delimiter-containing names', () => {
    expect(validateTagName('   ')).toBe('请输入标签名称')
    expect(validateTagName('x'.repeat(MAX_TAG_LENGTH + 1))).toContain('40')
    expect(validateTagName('one,two')).toContain('逗号')
    expect(validateTagName('one，two')).toContain('逗号')
  })
})

describe('tag name conflict checks', () => {
  const items = [media('a', ['ins', '日常']), media('b', ['INS'])]

  it('collects unique names in item order', () => {
    expect(collectTagNames(items)).toEqual(['ins', '日常', 'INS'])
  })

  it('detects case-insensitive conflicts with other tags but ignores the edited original', () => {
    expect(findTagConflict([media('a', ['ins'])], 'INS', 'ins')).toBeNull()
    expect(findTagConflict(items, '#ins')).toBe('ins')
    expect(findTagConflict(items, 'Ins', 'ins')).toBe('INS')
    expect(findTagConflict(items, 'fresh')).toBeNull()
  })
})

describe('planning tag edits', () => {
  it('creates a tag only on selected projects and skips those that already carry it', () => {
    const items = [media('a', ['已有']), media('b', []), media('c', [])]
    const changes = planTagEdit(items, null, '#inspo', new Set(['a', 'b']))
    expect(changes).toEqual([
      { id: 'a', tags: ['已有', 'inspo'] },
      { id: 'b', tags: ['inspo'] },
    ])
    expect(items[0].tags).toEqual(['已有'])
  })

  it('renames the tag and sets membership from the checked projects', () => {
    const items = [
      media('a', ['ins', '日常']),
      media('b', ['ins']),
      media('c', ['日常', 'ins']),
      media('d', ['日常', 'inspo']),
      media('e', []),
      media('f', ['ins', 'ins']),
    ]
    const changes = planTagEdit(items, 'ins', 'inspo', new Set(['a', 'c', 'd', 'e', 'f']))
    expect(changes).toEqual([
      { id: 'a', tags: ['inspo', '日常'] },
      { id: 'b', tags: [] },
      { id: 'c', tags: ['日常', 'inspo'] },
      { id: 'e', tags: ['inspo'] },
      { id: 'f', tags: ['inspo'] },
    ])
  })

  it('adds and removes same-name tag membership without unnecessary updates', () => {
    const items = [media('a', ['ins']), media('b', []), media('c', ['ins', '日常'])]
    expect(planTagEdit(items, 'ins', '#ins', new Set(['b', 'c']))).toEqual([
      { id: 'a', tags: [] },
      { id: 'b', tags: ['ins'] },
    ])
  })
})

describe('planning tag deletion', () => {
  it('removes the tag from every item that carries it and keeps other tags', () => {
    const items = [media('a', ['ins', '日常']), media('b', ['日常']), media('c', ['ins'])]
    expect(planTagDelete(items, 'ins')).toEqual([
      { id: 'a', tags: ['日常'] },
      { id: 'c', tags: [] },
    ])
  })
})
