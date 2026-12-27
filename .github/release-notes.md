<!-- 每次发版前更新本文件。Release 工作流会将这里的内容写入草稿 Release 的说明，并写入 latest.json 的 notes。 -->

## 本次更新

- Telegram 账号登录：在「设置 → Telegram」填写在 my.telegram.org 创建的个人 API ID、API Hash 和带国家码的手机号，输入 Telegram 官方客户端收到的验证码；开启两步验证的账号可继续验证密码。登录会话仅保存在本机，可随时退出并清除。
- 受限频道消息解析：登录后，单条 `t.me/…` 消息优先通过 MTProto 读取，取得正文、频道信息、日期、媒体类型 / 大小 / 时长与压缩缩略图；公开频道仍可通过公开预览解析。
- Telegram 媒体下载：登录账号可通过 MTProto 下载消息中的图片、视频、音频或文件，队列显示进度与速度，支持取消和重试；公开预览解析出的视频直链继续直接走 HTTP 下载。
- Telegram 连接按「telegram」来源的代理规则，仅支持 SOCKS5 代理；代理失败时会明确提示，不会回退直连。

## 安装包

- macOS Apple Silicon：`vv_0.1.19_aarch64.dmg`
- macOS Intel：`vv_0.1.19_x64.dmg`
- Windows x64：`vv_0.1.19_x64-setup.exe` 或 `vv_0.1.19_x64_en-US.msi`

已安装 v0.1.1 或更新版本的用户可在应用内检查更新。安装包未经过 Apple 公证，Windows 安装包未配置商业代码签名，首次打开请按 README 说明放行。完整校验值见 Release 中的 `SHA256SUMS.txt` 与官网下载卡片。
