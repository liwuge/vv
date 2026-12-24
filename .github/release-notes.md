<!-- 每次发版前更新本文件。Release 工作流会将这里的内容直接写入草稿 Release 的说明。 -->

## 本次更新

- 新增「从 Chrome 读取 / 从 Edge 读取」：在「设置 → 依赖和 Cookie」中读取本机已登录浏览器的 X / Instagram Cookie，无需逐条手动复制请求头。macOS 与 Windows 版均可用；只读取对应站点并过滤过期条目，Cookie 只保存在本机，不会上传。
- macOS 使用系统钥匙串授权读取 Chrome / Edge 的 v10 Cookie；Windows 支持旧版 DPAPI / AES-256-GCM（v10 / v11）。Windows 新版 App-Bound Encryption（v20）不会被绕过，遇到时会提示改用手动粘贴。
- 设置中的「X / Instagram」更名为「依赖和 Cookie」，并更新相关说明与状态显示。
- 其它界面细节与稳定性改进。

## 安装包

- macOS Apple Silicon：`vv_0.1.9_aarch64.dmg`
- macOS Intel：`vv_0.1.9_x64.dmg`
- Windows x64：`vv_0.1.9_x64-setup.exe` 或 `vv_0.1.9_x64_en-US.msi`

已安装 v0.1.1 或更新版本的用户可在应用内检查更新。安装包未经过 Apple 公证，Windows 安装包未配置商业代码签名，首次打开请按 README 说明放行。完整校验值见 Release 中的 `SHA256SUMS.txt` 与官网下载卡片。
