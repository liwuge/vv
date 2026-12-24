import { describe, expect, it } from 'vitest'
// release-assets.mjs 是构建脚本（不是 TS 模块）；这里只验证它的纯函数。
// @ts-expect-error release-assets.mjs 没有类型声明文件。
import { buildUpdaterManifest } from '../../scripts/release-assets.mjs'

const version = '0.1.11'
const names = {
  arm64Tar: `vv_${version}_aarch64.app.tar.gz`,
  arm64Sig: `vv_${version}_aarch64.app.tar.gz.sig`,
  x64Tar: `vv_${version}_x64.app.tar.gz`,
  x64Sig: `vv_${version}_x64.app.tar.gz.sig`,
  exe: `vv_${version}_x64-setup.exe`,
  exeSig: `vv_${version}_x64-setup.exe.sig`,
  msi: `vv_${version}_x64_en-US.msi`,
  msiSig: `vv_${version}_x64_en-US.msi.sig`,
}
const signature = 'A'.repeat(40)
const assets = Object.values(names).map((name) => ({ name, state: 'uploaded', url: `https://example.test/${name}` }))
const signatures = {
  [names.arm64Sig]: signature,
  [names.x64Sig]: signature,
  [names.exeSig]: signature,
  [names.msiSig]: signature,
}

describe('buildUpdaterManifest notes', () => {
  it('writes notes into latest.json and keeps the no-notes call compatible', () => {
    const original = buildUpdaterManifest({ version, assets, signatures })
    expect(original.notes).toBe('')
    expect(original.version).toBe(version)
    expect(Object.keys(original.platforms)).toHaveLength(7)

    const notes = '## 本次更新\n\n- 修复了某个问题\n'
    const withNotes = buildUpdaterManifest({
      version,
      assets,
      signatures,
      pubDate: '2026-01-01T00:00:00.000Z',
      notes,
    })
    expect(withNotes.notes).toBe(notes)
    expect(withNotes.pub_date).toBe('2026-01-01T00:00:00.000Z')
    expect(withNotes.platforms).toEqual(original.platforms)
  })
})
