import type { MediaItem } from './types'

export const MAX_TAG_LENGTH = 40

export interface TagEditPlanEntry {
  id: string
  tags: string[]
}

export function normalizeTagName(raw: string): string {
  return raw.trim().replace(/^#+/, '').trim()
}

export function validateTagName(raw: string): string {
  const tag = normalizeTagName(raw)
  if (!tag) return '请输入标签名称'
  if (tag.length > MAX_TAG_LENGTH) return `标签名称不能超过 ${MAX_TAG_LENGTH} 个字符`
  if (/[,，\r\n]/.test(tag)) return '标签名称不能包含逗号或换行（编辑项目时用逗号分隔标签）'
  return ''
}

export function collectTagNames(items: readonly MediaItem[]): string[] {
  const names: string[] = []
  const seen = new Set<string>()
  for (const item of items) {
    for (const tag of item.tags) {
      if (!seen.has(tag)) {
        seen.add(tag)
        names.push(tag)
      }
    }
  }
  return names
}

export function findTagConflict(
  items: readonly MediaItem[],
  candidate: string,
  original: string | null = null,
): string | null {
  const wanted = normalizeTagName(candidate).toLowerCase()
  if (!wanted) return null
  for (const name of collectTagNames(items)) {
    if (original !== null && name === original) continue
    if (normalizeTagName(name).toLowerCase() === wanted) return name
  }
  return null
}

function appendUnique(tags: string[], tag: string): void {
  if (!tags.includes(tag)) tags.push(tag)
}

function sameTags(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((tag, index) => tag === right[index])
}

/**
 * Build the minimal list of item updates for a tag create/rename/membership edit.
 * `selectedIds` is the desired membership for the edited tag, not a delta.
 */
export function planTagEdit(
  items: readonly MediaItem[],
  original: string | null,
  name: string,
  selectedIds: ReadonlySet<string>,
): TagEditPlanEntry[] {
  const target = normalizeTagName(name)
  const changes: TagEditPlanEntry[] = []

  for (const item of items) {
    const selected = selectedIds.has(item.id)

    if (original === null) {
      if (!selected || item.tags.includes(target)) continue
      changes.push({ id: item.id, tags: [...item.tags, target] })
      continue
    }

    if (!selected && !item.tags.includes(original)) continue

    const next: string[] = []
    for (const tag of item.tags) {
      if (tag === original) {
        if (selected) appendUnique(next, target)
      } else {
        appendUnique(next, tag)
      }
    }
    if (selected) appendUnique(next, target)
    if (!sameTags(item.tags, next)) changes.push({ id: item.id, tags: next })
  }

  return changes
}

export function planTagDelete(items: readonly MediaItem[], tag: string): TagEditPlanEntry[] {
  const changes: TagEditPlanEntry[] = []
  for (const item of items) {
    if (!item.tags.includes(tag)) continue
    changes.push({ id: item.id, tags: item.tags.filter((entry) => entry !== tag) })
  }
  return changes
}
