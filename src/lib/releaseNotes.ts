// 在线更新的更新说明来自 GitHub Release 正文（.github/release-notes.md），
// 这里把它解析成纯数据，由 Vue 模板按文本节点渲染（不使用 v-html）。

export type ReleaseNoteInlineKind = 'text' | 'code' | 'strong'

export interface ReleaseNoteInline {
  kind: ReleaseNoteInlineKind
  text: string
}

export interface ReleaseNoteListItem {
  text: string
  inline: ReleaseNoteInline[]
  children: ReleaseNoteListItem[]
}

export interface ReleaseNoteParagraph {
  kind: 'paragraph'
  text: string
  inline: ReleaseNoteInline[]
}

export interface ReleaseNoteList {
  kind: 'list'
  items: ReleaseNoteListItem[]
}

export type ReleaseNoteBlock = ReleaseNoteParagraph | ReleaseNoteList

export interface ReleaseNoteSection {
  /** null 表示第一个 ## 之前的导语，或整份说明没有小节标题时的正文。 */
  title: string | null
  blocks: ReleaseNoteBlock[]
}

export interface ParsedReleaseNotes {
  sections: ReleaseNoteSection[]
}

export interface ReleaseNoteListRow {
  depth: number
  text: string
  inline: ReleaseNoteInline[]
}

const HTML_COMMENT = /<!--[\s\S]*?(?:-->|$)/g
const HEADING = /^#{1,6}\s+(.+?)\s*#*\s*$/
const LIST_ITEM = /^(\s*)[-*+]\s+(.*)$/
const WHITESPACE = /^\s*/

function indentWidth(whitespace: string): number {
  let width = 0
  for (const char of whitespace) {
    if (char === '\t') width += 4 - (width % 4)
    else width += 1
  }
  return width
}

/** 只识别行内代码 `code` 与加粗 **text**，其余 Markdown 保持原样文本。 */
function parseInline(text: string): ReleaseNoteInline[] {
  const spans: ReleaseNoteInline[] = []
  let plain = ''
  const flush = () => {
    if (!plain) return
    spans.push({ kind: 'text', text: plain })
    plain = ''
  }

  let index = 0
  while (index < text.length) {
    if (text[index] === '`') {
      const end = text.indexOf('`', index + 1)
      if (end > index + 1) {
        flush()
        spans.push({ kind: 'code', text: text.slice(index + 1, end).trim() })
        index = end + 1
        continue
      }
    }
    if (text.startsWith('**', index)) {
      const end = text.indexOf('**', index + 2)
      if (end > index + 2) {
        flush()
        spans.push({ kind: 'strong', text: text.slice(index + 2, end).trim() })
        index = end + 2
        continue
      }
    }
    plain += text[index]
    index += 1
  }
  flush()
  return spans
}

function inlineText(spans: ReleaseNoteInline[]): string {
  return spans.map((span) => span.text).join('')
}

/**
 * 解析 Release notes：去除 HTML 注释，按 `##` 开头的小节分组，
 * 支持 `-` 顶层/嵌套列表项、普通段落（含第一个小节之前或没有小节的段落）。
 */
export function parseReleaseNotes(markdown: string | null | undefined): ParsedReleaseNotes {
  const source = (markdown ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(HTML_COMMENT, '')

  const sections: ReleaseNoteSection[] = []
  let section: ReleaseNoteSection | null = null
  let paragraph: string[] = []
  let listBlock: ReleaseNoteList | null = null
  let stack: { indent: number; item: ReleaseNoteListItem }[] = []
  let blankSinceList = false

  const ensureSection = (): ReleaseNoteSection => {
    if (!section) {
      section = { title: null, blocks: [] }
      sections.push(section)
    }
    return section
  }

  const flushParagraph = () => {
    if (paragraph.length === 0) return
    const text = paragraph.join(' ').replace(/\s+/g, ' ').trim()
    paragraph = []
    if (!text) return
    ensureSection().blocks.push({ kind: 'paragraph', text, inline: parseInline(text) })
  }

  const resetList = () => {
    listBlock = null
    stack = []
    blankSinceList = false
  }

  for (const rawLine of source.split('\n')) {
    const trimmed = rawLine.trim()
    if (!trimmed) {
      flushParagraph()
      if (listBlock) blankSinceList = true
      continue
    }

    const heading = trimmed.match(HEADING)
    if (heading) {
      flushParagraph()
      resetList()
      const title = inlineText(parseInline(heading[1].trim())).trim()
      section = { title, blocks: [] }
      sections.push(section)
      continue
    }

    const bullet = rawLine.match(LIST_ITEM)
    if (bullet) {
      flushParagraph()
      const indent = indentWidth(bullet[1])
      const text = bullet[2].trim()
      if (!listBlock) {
        listBlock = { kind: 'list', items: [] }
        ensureSection().blocks.push(listBlock)
      }
      while (stack.length > 0 && indent <= stack[stack.length - 1].indent) stack.pop()
      const item: ReleaseNoteListItem = { text, inline: [], children: [] }
      if (stack.length > 0) stack[stack.length - 1].item.children.push(item)
      else listBlock.items.push(item)
      stack.push({ indent, item })
      blankSinceList = false
      continue
    }

    // 列表项的折行：缩进续行始终属于列表项；未隔空行的顶格续行也算（lazy continuation）。
    if (listBlock && stack.length > 0 && (!blankSinceList || indentWidth(rawLine.match(WHITESPACE)?.[0] ?? '') > 0)) {
      const target = stack[stack.length - 1].item
      target.text = target.text ? `${target.text} ${trimmed}` : trimmed
      continue
    }

    if (listBlock) resetList()
    paragraph.push(trimmed)
  }
  flushParagraph()

  for (const current of sections) {
    for (const block of current.blocks) {
      if (block.kind === 'paragraph') {
        block.inline = parseInline(block.text)
      } else {
        const fill = (items: ReleaseNoteListItem[]) => {
          for (const item of items) {
            item.inline = parseInline(item.text)
            fill(item.children)
          }
        }
        fill(block.items)
      }
    }
  }

  return { sections }
}

/** 把嵌套列表按先序展开成可渲染的行，depth 从 0 开始。 */
export function flattenReleaseNoteItems(items: ReleaseNoteListItem[], depth = 0): ReleaseNoteListRow[] {
  const rows: ReleaseNoteListRow[] = []
  for (const item of items) {
    rows.push({ depth, text: item.text, inline: item.inline })
    if (item.children.length > 0) rows.push(...flattenReleaseNoteItems(item.children, depth + 1))
  }
  return rows
}
