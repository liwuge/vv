<!-- 每次发版前更新本文件。Release 工作流会将这里的内容写入草稿 Release 的说明，并写入 latest.json 的 notes。 -->

## 本次更新

- 调整「跟随系统」代理模式：不再探测 macOS 系统代理设置，也不覆盖系统的代理行为；请求按普通网络发送，VPN / TUN 等系统层路由由操作系统处理。
- 按来源配置的自定义代理规则仍然优先于全局模式；「自定义代理」和「不使用代理」的行为不变。
- 「设置 → 网络与代理」说明与侧栏代理标签已同步更新，并移除了 macOS 系统代理探测及其解析逻辑。

## 安装包

- macOS Apple Silicon：`vv_0.1.20_aarch64.dmg`
- macOS Intel：`vv_0.1.20_x64.dmg`
- Windows x64：`vv_0.1.20_x64-setup.exe` 或 `vv_0.1.20_x64_en-US.msi`

已安装 v0.1.1 或更新版本的用户可在应用内检查更新。安装包未经过 Apple 公证，Windows 安装包未配置商业代码签名，首次打开请按 README 说明放行。完整校验值见 Release 中的 `SHA256SUMS.txt` 与官网下载卡片。
