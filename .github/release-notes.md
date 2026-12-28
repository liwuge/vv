<!-- 每次发版前更新本文件。Release 工作流会将这里的内容写入草稿 Release 的说明，并写入 latest.json 的 notes。 -->

## 本次更新

- README 新增「总体架构」图：梳理 Vue 工作台、双端适配层、Tauri IPC、Rust 原生后端，以及来源解析、队列与本地服务、本机存储与保护之间的调用、数据流和边界。
- 总体架构图采用 VV 深色界面的炭灰面层与中性文字，蓝色标记解析路径、琥珀色标记任务与来源；同时区分调用/数据流与事件/控制，并标出 `vv.db`、应用数据目录、下载目录、图片缓存与本机服务的职责。
- 本版为 README 文档更新，不包含应用功能改动。

## 安装包

- macOS Apple Silicon：`vv_0.1.23_aarch64.dmg`
- macOS Intel：`vv_0.1.23_x64.dmg`
- Windows x64：`vv_0.1.23_x64-setup.exe` 或 `vv_0.1.23_x64_en-US.msi`

已安装 v0.1.1 或更新版本的用户可在应用内检查更新。安装包未经过 Apple 公证，Windows 安装包未配置商业代码签名，首次打开请按 README 说明放行。完整校验值见 Release 中的 `SHA256SUMS.txt` 与官网下载卡片。
