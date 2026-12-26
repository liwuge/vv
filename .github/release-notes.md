<!-- 每次发版前更新本文件。Release 工作流会将这里的内容写入草稿 Release 的说明，并写入 latest.json 的 notes。 -->

## 本次更新

- 标签编辑改为标签片：在输入框输入标签后按 Enter 确认，可连续添加多个标签；每个标签均可点 × 单独移除，不再需要按逗号分隔输入。
- 完善标签校验：重复标签（不区分大小写）和过长的名称会就地提示；输入法组合期间不会误确认，保存时自动确认尚未按 Enter 的标签，避免输入丢失。

## 安装包

- macOS Apple Silicon：`vv_0.1.18_aarch64.dmg`
- macOS Intel：`vv_0.1.18_x64.dmg`
- Windows x64：`vv_0.1.18_x64-setup.exe` 或 `vv_0.1.18_x64_en-US.msi`

已安装 v0.1.1 或更新版本的用户可在应用内检查更新。安装包未经过 Apple 公证，Windows 安装包未配置商业代码签名，首次打开请按 README 说明放行。完整校验值见 Release 中的 `SHA256SUMS.txt` 与官网下载卡片。
