import { describe, expect, it } from 'vitest'
import { flattenReleaseNoteItems, parseReleaseNotes } from './releaseNotes'

describe('parseReleaseNotes', () => {
  it('parses ## sections, top-level and nested list items, inline code and bold text', () => {
    const parsed = parseReleaseNotes([
      '<!-- 每次发版前更新本文件 -->',
      '',
      '## 本次更新',
      '',
      '- 新增功能 **重点** 与 `code`',
      '  - 子项 A',
      '    - 更深一层',
      '  - 子项 B',
      '- 修复问题',
      '',
      '## 安装包',
      '',
      '- macOS：`vv_0.1.11_aarch64.dmg`',
      '- Windows：`vv_0.1.11_x64-setup.exe`',
      '',
      '已安装用户可在应用内检查更新。',
    ].join('\n'),
    )

    expect(parsed.sections.map((section) => section.title)).toEqual(['本次更新', '安装包'])

    const updateBlocks = parsed.sections[0].blocks
    expect(updateBlocks).toHaveLength(1)
    expect(updateBlocks[0].kind).toBe('list')
    if (updateBlocks[0].kind !== 'list') throw new Error('expected a list')
    expect(updateBlocks[0].items.map((item) => item.text)).toEqual([
      '新增功能 **重点** 与 `code`',
      '修复问题',
    ])
    expect(updateBlocks[0].items[0].inline).toEqual([
      { kind: 'text', text: '新增功能 ' },
      { kind: 'strong', text: '重点' },
      { kind: 'text', text: ' 与 ' },
      { kind: 'code', text: 'code' },
    ])
    expect(updateBlocks[0].items[0].children.map((item) => item.text)).toEqual(['子项 A', '子项 B'])
    expect(updateBlocks[0].items[0].children[0].children.map((item) => item.text)).toEqual(['更深一层'])
    expect(updateBlocks[0].items[0].children[0].children[0].children).toEqual([])

    const packageBlocks = parsed.sections[1].blocks
    expect(packageBlocks.map((block) => block.kind)).toEqual(['list', 'paragraph'])
    if (packageBlocks[0].kind !== 'list') throw new Error('expected a list')
    expect(packageBlocks[0].items[0].inline).toEqual([
      { kind: 'text', text: 'macOS：' },
      { kind: 'code', text: 'vv_0.1.11_aarch64.dmg' },
    ])
    expect(packageBlocks[1].kind).toBe('paragraph')
    if (packageBlocks[1].kind === 'paragraph') {
      expect(packageBlocks[1].text).toBe('已安装用户可在应用内检查更新。')
      expect(packageBlocks[1].inline).toEqual([{ kind: 'text', text: '已安装用户可在应用内检查更新。' }])
    }
  })

  it('keeps paragraphs (including those without a section heading) and strips HTML comments', () => {
    const parsed = parseReleaseNotes([
      '第一段 <!-- 行内注释 -->',
      '<!-- 多行',
      '注释 -->',
      '',
      '第二段',
      '',
      '## **本次** 更新',
      '',
      '- 项目 <!-- 注释 -->',
      '',
      '结尾段落',
    ].join('\n'))

    expect(parsed.sections.map((section) => section.title)).toEqual([null, '本次 更新'])
    expect(parsed.sections[0].blocks.map((block) => block.kind)).toEqual(['paragraph', 'paragraph'])
    expect(parsed.sections[0].blocks[0]).toMatchObject({ text: '第一段' })
    expect(parsed.sections[0].blocks[1]).toMatchObject({ text: '第二段' })
    expect(parsed.sections[1].blocks.map((block) => block.kind)).toEqual(['list', 'paragraph'])
    if (parsed.sections[1].blocks[0].kind === 'list') {
      expect(parsed.sections[1].blocks[0].items.map((item) => item.text)).toEqual(['项目'])
    }
    expect(parsed.sections[1].blocks[1]).toMatchObject({ text: '结尾段落' })
  })

  it('keeps notes without any heading as a single untitled section', () => {
    const parsed = parseReleaseNotes('开头说明\n\n- 第一项\n- 第二项\n\n结尾')

    expect(parsed.sections).toHaveLength(1)
    expect(parsed.sections[0].title).toBeNull()
    expect(parsed.sections[0].blocks.map((block) => block.kind)).toEqual(['paragraph', 'list', 'paragraph'])
  })

  it('supports 2-space, 4-space and tab indented nesting and returns empty for blank notes', () => {
    const parsed = parseReleaseNotes([
      '## 列表',
      '',
      '- 顶层',
      '    - 四空格缩进',
      '        - 更深一层',
      '\t- 制表符缩进',
      '- 另一个顶层',
      '  续行文字',
    ].join('\n'))

    const block = parsed.sections[0].blocks[0]
    if (block.kind !== 'list') throw new Error('expected a list')
    expect(block.items.map((item) => item.text)).toEqual(['顶层', '另一个顶层 续行文字'])
    expect(block.items[0].children.map((item) => item.text)).toEqual(['四空格缩进', '制表符缩进'])
    expect(block.items[0].children[0].children.map((item) => item.text)).toEqual(['更深一层'])

    expect(parseReleaseNotes('').sections).toEqual([])
    expect(parseReleaseNotes('  \n<!-- 只有注释 -->\n').sections).toEqual([])
    expect(parseReleaseNotes(undefined).sections).toEqual([])
  })

  it('handles CRLF line endings and merges wrapped paragraph lines', () => {
    const parsed = parseReleaseNotes('## 标题\r\n\r\n第一行\r\n第二行\r\n\r\n- 项目\r\n')

    expect(parsed.sections.map((section) => section.title)).toEqual(['标题'])
    expect(parsed.sections[0].blocks.map((block) => block.kind)).toEqual(['paragraph', 'list'])
    expect(parsed.sections[0].blocks[0]).toMatchObject({ text: '第一行 第二行' })
  })
})

describe('flattenReleaseNoteItems', () => {
  it('flattens nested list items in pre-order with their depth', () => {
    const parsed = parseReleaseNotes(['- 一', '  - 一甲', '    - 一甲一', '  - 一乙', '- 二'].join('\n'))
    const block = parsed.sections[0].blocks[0]
    if (block.kind !== 'list') throw new Error('expected a list')

    expect(flattenReleaseNoteItems(block.items).map(({ depth, text }) => ({ depth, text }))).toEqual([
      { depth: 0, text: '一' },
      { depth: 1, text: '一甲' },
      { depth: 2, text: '一甲一' },
      { depth: 1, text: '一乙' },
      { depth: 0, text: '二' },
    ])
  })
})
