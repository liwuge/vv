# VV · 本地优先的媒体资料库

VV 是一个桌面媒体资料库：把散落在 X、Instagram、YouTube / TikTok / Bilibili 等 yt-dlp 站点、Telegram、missav.ai、磁力链接和普通网页里的媒体入口收进同一处，集中整理、收藏、在线播放、下载视频与 BitTorrent 磁力资源。除可选的 Telegram 账号登录外，不需要账号或云同步；资料库、设置和下载队列都保存在本机。

项目有两套运行形态：**Tauri 2 原生桌面应用**使用 Rust 后端完成真实联网解析、代理、下载与本地文件管理；**浏览器预览**用于快速查看界面与交互，数据放在 localStorage，解析和下载是本地演示，不会写入真实文件。

**在线入口**：[官网](https://liwuge.github.io/vv/) · [在线示例](https://liwuge.github.io/vv/demo/) · [GitHub Releases](https://github.com/liwuge/vv/releases)

![VV 资料库界面（浏览器预览）](docs/preview.png)

## 总体架构

![VV 总体架构图：Vue 工作台、双端适配层、Tauri IPC、Rust 原生后端与本机状态之间的调用和数据流](docs/architecture.svg)

这张图概括了 VV 从 Vue 工作台、`src/lib/backend.ts` 双端适配层、Tauri IPC、Rust 原生后端到本机文件与服务的完整路径，以及本机数据的信任边界。实线表示调用或数据流，虚线表示事件或控制。

## 功能

- **首次启动与访问保护**：第一次打开先设置访问密码（6–128 个字符，输入两次）；之后每次启动都需要解锁。默认连续 30 分钟无操作自动锁定，可在「设置 → 访问与安全」调整为 1–1440 分钟。右上角锁图标可随时手动锁定；也可在当前密码验证后修改密码。
- **隐藏与隐藏锁**：隐藏不是单独分组，而是全部项目里的一个属性。卡片 / 详情点「隐藏」会把条目加密保存；首次使用需设置 6–128 个字符的隐藏密码（不能修改），客户端会一次性展示 256 位随机恢复码（64 位十六进制，分 8 组），忘记密码时只能用恢复码重设。侧栏底部「隐藏」是锁：上锁时隐藏条目不在列表、搜索、计数、筛选或导出中出现；解锁后它们并入「全部项目」并带「已隐藏」徽标，可用搜索“已隐藏”找到，也可逐项取消隐藏或永久删除。重启、手动上锁或应用锁屏 / 自动锁定时会重新上锁。仅桌面端提供。
- **空白起步**：全新资料库没有示例记录，旧版本遗留的内置演示条目会在首次加载时清理，同时保留你自己创建的条目。空库提供「导入第一个链接」；「新建条目」在顶栏「更多」中。
- **资料库工作台**：自适应海报卡片网格按视口懒加载（只渲染与可视区相交的卡片，滚动时替换渲染窗口，屏外卡片不保留 DOM）。列表顶部的缩略图滑杆与 − / + 按钮可在 200–460 像素间调整列宽（默认 260、每档 10），列数、可见卡片与滚动总高度会立即重排，并记住当前浏览器 / 客户端的选择。可折叠侧栏、浅色 / 深色 / 跟随系统主题。卡片上可直接播放、收藏、下载、编辑或删除。
- **浏览、收藏与筛选**：全部、最近浏览、我的收藏、可在线播放、本地已下载、下载中、未加标签、已隐藏（仅桌面端）。来源、作者、出演、标签分组可单独展开或折叠并记住状态；「浏览」分组和整个侧栏保持可折叠。标题、作者、出演、标签即时搜索，多个条件可叠加。
- **标签管理**：标签分组标题旁的「+」可新建标签，分组的铅笔按钮可编辑或删除已有标签。编辑页可改名并勾选包含该标签的项目（支持搜索、全选当前与清空选择），取消勾选会从对应项目移除该标签，勾选尚未包含它的项目则会加上；删除标签只移除标签，不会删除项目。保存时批量写回，失败的项目数会提示，已选中的当前筛选标签会随改名同步。
- **批量编辑**：顶栏「更多」→「批量管理」进入选择模式，点击卡片选择或「全选当前」；可为选中的项目批量添加 / 移除标签、收藏 / 取消收藏、隐藏 / 取消隐藏、缓存图片或删除。删除前会确认，可额外勾选同时删除本地文件；进行中的下载会先取消，隐藏项目在解锁后同样可以批量操作。
- **来源去重**：顶栏「更多」→「去重」按规范化后的来源地址归组重复项目（统一协议与常见站点别名、忽略 `utm_*` 等追踪参数、末尾斜杠与锚点，磁力按 btih 哈希比对，空地址不参与）。每组并排展示完整条目信息（封面、标题、来源、作者、出演、标签、时长、年份、图集数量、播放 / 下载 / 本地文件与来源地址等），默认勾选保留信息最完整的一项，也可取消该组去重或改选保留另一项；确认后移除其余项目并关闭弹窗，不会删除本地已下载文件，进行中的下载会取消。
- **资源编辑轮播**：点顶栏「更多」→「编辑资源」以当前筛选结果（搜索、来源 / 标签等筛选后的列表）为队列打开编辑弹窗；可用上一项 / 下一项按钮、在非输入区域左右滑动或按键盘 ← / → 切换。每项修改后的保存仍停留在轮播中，有未保存的修改时切换会先校验并保存；关闭弹窗才退出编辑。
- **排序**：最近添加、最近浏览、标题、年份、时长五个维度，旁边可切换升序 / 降序；标题默认升序，其余默认降序。
- **导入链接**：每行一个链接，可一次导入多条，自动识别 X / Twitter、Instagram、YouTube / TikTok / Bilibili 等 yt-dlp 站点、Telegram、missav.ai、普通网页、视频直链和磁力链接。点击导入后弹窗立即关闭，解析和导入在后台继续，不会因关闭弹窗而中断；页面上方显示实时进度（已完成 / 总数），点击进度可重新打开导入窗口查看或关闭。有失败行或整批出错时，进度条会保留并显示摘要，点击可打开导入窗口，失败的行留在输入框中。单条链接支持解析预览与导入时自动解析开关，失败时保留占位记录和原始链接。单条磁力链接点击「解析预览」会通过 BitTorrent 读取种子元数据，展示实际种子名称、文件数、总大小和文件清单（只读取元数据，不下载文件内容，最多等待 60 秒）；不会凭文件名推测番号或查询影片数据库。读取失败时保留磁力占位预览并提示原因，预览得到的文件清单随本次导入复用，不重复读取。
- **番号查询**：桌面端顶栏「更多」→「番号查询」可输入一个或多个番号（每行一个，也可用逗号分隔，如 `SSIS-348`）、关键词、MissAV 链接或 JavDB 影片链接，通过 JavDB 查看候选、影片资料（演员、标签、制作 / 系列 / 导演、时长、评分与发布日期）、全部预览图及磁力列表（大小、文件数、日期、HD / 字幕标记）。预览图可全屏查看；磁力可复制，也可导入资料库并交给下载队列。导入时会同时保存 MissAV 播放链接、JavDB 磁力、预览图、出演与标签等资料，下载队列会用 BitTorrent 真正下载磁力资源；MissAV 解析失败时回退为仅磁力条目，再次导入旧磁力条目会补齐播放链接并保留原有编辑。输入多个番号后会逐个查询；结果中可逐项查看详情或候选、切换每张影片的磁力、勾选后一次导入选中项。已导入或失败的项会标明状态，失败项可重新勾选后重试。浏览器预览与局域网只读模式不提供。
- **详情与编辑**：查看/修改标题、来源、作者、出演、标签、简介、时长、年份、封面、播放地址、下载地址和本地路径；标签支持 `#标签` 自动提取，并按媒体内容自动补上「图片」「视频」「GIF」「音频」等类型标签。编辑资源时，在标签输入框中输入标签后按 Enter 确认即可加入，可连续添加多枚，点击标签上的 × 移除；输入法候选阶段的 Enter 不会误确认标签。图片帖在详情中展示作品图集，可按项目下载原图（同一项目的原图在下载队列中合并为一行，显示「已保存 x / y 张」，取消、重试或删除均作用于整个项目）；图集包含多张原图时，下载会自动归组到下载目录内以项目标题命名的子文件夹（单个图集不建文件夹）；点击图片会打开覆盖整个客户端的全屏查看器，可用左右按钮、方向键或左右滑动切换，Esc 关闭。视频帖详情内嵌播放（HLS 地址经本地代理加载），内嵌视频旁可进入全屏播放。图片查看器支持旋转：按钮或 R / Shift+R 可顺时针 / 逆时针旋转 90°，切换图片或重新打开会恢复 0°。查看器底部可在「图片地址」与「来源地址」之间切换：来源地址会直接作为当前图片加载并重置旋转角度；没有保存来源地址时该选项不可用。
- **删除条目**：卡片和详情均可删除。详情内点击「删除项目」会先关闭详情弹窗，再打开统一的删除确认框（与卡片删除一致）；确认后条目移除、弹窗关闭。默认只移除资料库记录，**保留硬盘上已下载的文件**；如果条目记录了本地路径，可在确认框勾选「同时删除已下载的本地文件」。该条目仍在进行的下载会先被取消。
- **内置播放器**：播放可访问的 MP4 / WebM / MOV / M4V 等直链；用 hls.js 或浏览器原生能力播放 `.m3u8`（MissAV 的 HLS 需带 Referer 且被 CORS 限制，桌面端经本机 Rust 代理加载），浏览器预览中可播放的媒体才实际加载；原生端也可播放已下载到本机的文件。播放器以全屏窗口打开，详情页也会内嵌播放视频，无需先打开播放器弹窗。内嵌播放默认先显示封面，点击视频区域后立即挂载、加载并自动播放（可在「设置 → 下载与解析」中改为打开详情页即加载）；全屏播放器打开后也会自动播放。全屏播放器底部可在「视频地址」（解析出的播放地址或本地文件）与「来源地址」之间切换，切换地址会按新地址重新加载。若在详情内嵌视频已加载时点「全屏播放」，会把同一个视频元素及加载状态、播放进度和旋转角度交给全屏播放器继续播放，不会重新请求或加载视频；单独打开全屏播放器时才正常加载。若浏览器 / WebView 阻止有声自动播放，会静音重试并提示，可在控制条中恢复声音。视频加载、解码或播放失败，以及下载无法开始或进行中的下载失败时，会在详情页或播放器内显示具体错误信息和重试 / 下载入口。内嵌视频和全屏视频可每次顺时针旋转 90°并显示当前角度，重新打开会恢复到 0°。旋转后视频控制条不会随画面旋转，而是保持水平显示在播放区域底部，提供播放 / 暂停、进度、时间、静音和音量控制；转回 0° 后恢复浏览器原生控制条。
- **下载队列**：原生端支持 HTTP(S) 单文件下载（包括 Telegram 公开预览解析出的视频直链），也会通过 MTProto 下载已登录 Telegram 账号可读的受限频道目标消息（图片、视频、音频或文件，队列中标记为「Telegram 下载」）；此外支持 X、Instagram、MissAV 与其它 yt-dlp 站点的视频下载（MissAV 会先解析出 HLS 地址并附带 Referer；X / Instagram 可使用按来源保存的 Cookie），显示进度与速度，可取消、重试、移除记录或移除并删除本地文件。图片帖的原图按项目整体下载：详情页只有「下载项目原图」入口，队列中同一项目的全部原图合并为一行，按「已保存 x / y 张」显示进度，取消、重试和删除文件都作用于该项目。yt-dlp 下载需要 yt-dlp（ffmpeg 可选，用于合并音视频并获取更高画质），可在「设置 → 依赖和 Cookie」一键下载到应用数据目录并自动保存路径；打开设置会扫描本机，已有工具会自动写入路径并锁定输入框，也可手动指定可执行文件路径（留空自动查找）。有活跃任务时，队列顶部还会显示合计下载速度、当前网络状态（连通性、延迟与线路类型）以及出口 IP 的归属地区；状态来自对 `myip.ipip.net` 的探测，不参与实际传输。队列状态持久化在本地 SQLite 数据库 `vv.db` 中。
- **下载 yt-dlp / ffmpeg**：打开「设置 → 依赖和 Cookie」时自动扫描本机的 yt-dlp 与 ffmpeg，已安装则写入路径并锁定输入框；未找到时可一键下载到应用数据目录，显示进度，校验 SHA-256 并探测可执行文件版本后自动填入路径。
- **从已登录浏览器读取 Cookie**：在「设置 → 依赖和 Cookie」点击「从 Chrome 读取」或「从 Edge 读取」，可从本机已登录的 Chrome / Edge 读取 X 或 Instagram Cookie 并保存；支持 macOS 与 Windows（macOS 首次可能需要在系统钥匙串弹窗中点「允许」；Windows 可读取旧版 DPAPI / AES-GCM 的 v10 / v11 Cookie，遇到新版 App-Bound Encryption 的 v20 Cookie 会提示改为手动粘贴）。只读取对应站点 Cookie，不会上传。
- **Telegram 账号登录**：在「设置 → Telegram」填写在 [my.telegram.org](https://my.telegram.org) 的 API development tools 创建的个人应用 API ID、API Hash 与带国家码的手机号，输入 Telegram 官方客户端收到的验证码；开启两步验证的账号再输入两步验证密码。登录后，受限频道的单条 `t.me/…` 消息可由 MTProto 读取正文、频道名、日期、媒体类型 / 大小 / 时长与压缩缩略图，并在下载队列中通过 Telegram 账号下载图片、视频、音频或文件（不依赖 yt-dlp）；公开频道仍可通过公开预览解析。API 凭据与登录会话只保存在本机应用数据目录的 `telegram/` 中，不写入设置、资料库、导出数据或备份；不保存两步验证密码。退出登录会注销并清理本地会话；VV 不会代为注册账号或自动加入频道，只能读取当前账号本来就有权限查看的目标消息。
- **后台运行与系统托盘**：点击窗口关闭按钮只隐藏主窗口，应用和下载继续在后台运行；可从系统托盘重新显示（macOS 关闭或隐藏窗口后程序坞图标也会隐藏，重新显示窗口时恢复）。托盘菜单提供「显示 VV」「隐藏窗口」「退出 VV」，只有托盘「退出 VV」或系统退出命令才会结束进程。仅桌面端提供。
- **局域网浏览器访问**：在「设置 → 访问与安全」开启「局域网访问」并设置端口（默认 17890），同一局域网内的手机或电脑可用浏览器打开界面显示的 `http://<局域网 IP>:<端口>`，输入电脑的访问密码即可只读浏览资料库、播放本地视频和查看图集；不提供导入、编辑、下载、隐藏项目或设置。电脑需运行 VV，隐藏窗口后仍可访问；停止局域网访问或退出 VV 后关闭。仅桌面端提供。地址使用 HTTP 明文传输，请只在可信局域网中开启。
- **磁力下载**：校验 40 位十六进制或 32 位 Base32 btih；桌面端下载队列通过 librqbit 内置 BT 引擎下载磁力资源，启用 DHT 与 TCP/uTP，并向没有 tracker 的磁力追加 UDP / HTTP(S) 公共 tracker，同时使用更多 DHT bootstrap 节点；每任务并发 peer 上限提高到 256、请求窗口提高到 512，还会定期刷新 tracker，未走 VPN 时启用 IPv6 与 UPnP。在 macOS 上如果默认路由被 VPN 隧道占用，会改为绑定物理网卡并通过真实 IP 引导 DHT，避免系统的虚拟 DNS 导致找不到做种节点。获取元数据最多等待 60 秒，界面会显示等待状态，超时明确报错；单条链接的导入预览也会读取同一份元数据来展示真实文件清单。实时显示进度与速度，可取消、重试或删除。单文件完成后保存为实际媒体扩展名（无媒体后缀时默认为 `.mp4`），多文件种子保存为与目标名称相同的文件夹；内置播放器与详情视频会自动从文件夹中挑选最大的视频播放。浏览器预览仍只模拟并下载一个 `.magnet` 指针文本文件。
- **图片缓存**：桌面端会把网格中可见项目的封面自动缓存到本机；也可以在「批量管理」中缓存选中项目的封面与图集图片。缓存只保存图片副本，不改变项目，也不影响已下载的媒体文件。在「设置 → 下载与解析」可查看已缓存的数量与占用，刷新统计或清空缓存；浏览器预览不提供本地缓存。
- **在线更新**：已安装的原生桌面端可在「设置 → 在线更新」检查、下载并校验新版本，面板会按发布说明的小节展示更新内容（标题、段落与列表），随后自动打开系统安装器；安装完成会自动重启到新版本。下载的安装包与安装器临时副本会自动清理。浏览器预览和 WebStorm 开发模式不会替换正在运行的程序。

## 技术栈

| 层 | 技术 |
| --- | --- |
| 界面 | Vue 3.5、TypeScript 6、Vite 8、Tailwind CSS 4、Reka UI、Lucide、Pinia |
| 播放 | 原生 `<video>` + hls.js；MissAV HLS 经本机 Rust 代理（Referer / CORS） |
| 桌面壳 | Tauri 2 |
| 后端 | Rust 2021、Tokio、Reqwest（rustls，无 OpenSSL 系统依赖）、Serde、Regex、URL、UUID、Argon2 |
| 本地存储 | SQLite（rusqlite，bundled）；数据库快照备份与标准 SQL 导入导出 |
| 访问验证 | 桌面端 Argon2id；浏览器预览使用 Web Crypto PBKDF2-SHA256（210,000 次）与随机盐 |
| 隐藏与隐藏锁 | ring ChaCha20-Poly1305 + Argon2id；32 字节随机数据密钥、密码与恢复码两个独立密钥槽 |
| 测试 | Vitest + happy-dom（477 个前端用例）、Rust `cargo test --lib`（181 个后端用例，另有 5 个默认忽略用例：4 个需联网，1 个为本地磁力元数据回环测试） |

## 用 WebStorm 启动

项目提供 [`scripts/dev-macos.sh`](scripts/dev-macos.sh)，它从任意工作目录定位项目根目录、补齐从图形界面启动时常缺失的 Node / Corepack / Cargo PATH、首次运行时安装依赖，然后同时启动 Vite 开发服务器与 Tauri 原生窗口。它**只启动开发模式，不生成安装包**。

1. 用 WebStorm 打开整个项目目录。
2. 打开 **Run → Edit Configurations…**，点击 `+`，选择 **Shell Script**（若没有，可在 Plugins 中启用 Shell Script 插件）。
3. 名称填 `VV Desktop (Dev)`；Script path 填项目中的 `scripts/dev-macos.sh`（或 `$ProjectFileDir$/scripts/dev-macos.sh`）；Working directory 填 `$ProjectFileDir$`；Interpreter 填 `/bin/bash`。
4. 选中该配置并点击 Run（▶）。首次需要编译 Rust 依赖，等待时间会较长；看到原生窗口即已启动。停止请使用 WebStorm 的 Stop（■），不要只关闭窗口，以免留下开发服务器进程。

也可以在 WebStorm 的 Terminal（Alt+F12）中直接运行：

```bash
./scripts/dev-macos.sh
```

要求：macOS、Node.js ≥ 22.13、Corepack、Rust 工具链和 Xcode Command Line Tools。若终端单独运行正常而 IDE 找不到工具，脚本会自动检查 `~/.nvm/versions/node/*/bin`、`~/.cargo/bin`、Homebrew 等常见位置。未安装依赖时脚本执行 `corepack pnpm install --frozen-lockfile`；安装或 Rust 首次拉取依赖时需要网络。如果 crates.io 在当前网络下连接受阻，请先配置你可用的 Cargo 镜像或代理。开发窗口地址为 `http://127.0.0.1:1420`，与 Vite 和 `tauri.conf.json` 的 `devUrl` 一致。

## 手动启动与校验

```bash
# 安装依赖（仓库固定了 pnpm 版本，由 Corepack 提供）
corepack pnpm install

# 仅浏览器预览：http://127.0.0.1:1420
corepack pnpm dev

# 开发模式原生桌面窗口（不生成安装包）
corepack pnpm dev:tauri

# 浏览器预览的生产构建
corepack pnpm build

# macOS（当前架构）：本地生成可直接安装的 .app 和 .dmg
# 本地包不生成更新签名产物；在线更新的签名构建由下方 GitHub Actions 完成
corepack pnpm build:dmg

# 其他平台：按 tauri.conf.json 的 bundle.targets 打包桌面安装包
# 开启 createUpdaterArtifacts 时需要提供与公钥匹配的更新签名私钥
corepack pnpm tauri build
```

`corepack pnpm build:dmg` 在 Apple Silicon 上输出 `vv_<版本>_aarch64.dmg`，在 Intel 上输出 `vv_<版本>_x64.dmg`，位于 `src-tauri/target/release/bundle/dmg/`；对应的 `.app` 位于 `src-tauri/target/release/bundle/macos/`。DMG 内含拖入「应用程序」的快捷方式，本地使用 ad-hoc 签名（未配置 Apple Developer ID，未做 Apple 公证）。

```bash
corepack pnpm typecheck
corepack pnpm test
corepack pnpm build
cargo fmt --manifest-path src-tauri/Cargo.toml --check
cargo test --manifest-path src-tauri/Cargo.toml --lib
```

`corepack pnpm check` 等于前端类型检查、前端测试、前端构建三连。冒烟测试与截图针对浏览器演示模式；原生后端的解析、访问文件、加密校验和下载纯函数由 Rust 测试与 `cargo check` 验证。

## 官网与在线示例

[官网](https://liwuge.github.io/vv/)的源码位于 [`site/`](site/index.html)，是无框架依赖的静态页面；[在线示例](https://liwuge.github.io/vv/demo/)由同一份 Vue 源码在 `VITE_VV_DEMO=1` 下构建，部署到 GitHub Pages 的 `/vv/demo/`。示例模式预置 8 条虚构媒体、跳过访问密码，并在顶部显示「在线示例」横幅；「重置示例」仅清除示例资料库，不改动主题和偏好设置。

在线示例中的下载仍为模拟进度，资料保存在 localStorage，设置中不显示「访问与安全」。官网和在线示例是公开页面，请不要在示例中填入真实隐私数据。

```bash
corepack pnpm build:pages    # 读取已发布 Release 元数据，生成 dist-pages/（官网 + /demo/）
corepack pnpm preview:pages  # http://127.0.0.1:4180/vv/ 与 /vv/demo/
```

`build:pages` 通过 `VITE_VV_DEMO=1` 与 `VV_BASE=/vv/demo/` 设置演示模式和资源前缀。它会向 GitHub Releases API 查询版本对应的**已正式发布** Release（拒绝草稿与 prerelease），校验四个安装包的 SHA-256 后，把版本号、体积与摘要写入官网下载卡片；所以本地想提前预览时可设置 `VV_SITE_VERSION` 为任一已发布版本（例如 `VV_SITE_VERSION=0.1.7 corepack pnpm build:pages`）。`corepack pnpm check` 不会调用这个脚本。

官网和在线示例由 [`.github/workflows/release.yml`](.github/workflows/release.yml) 的「构建下载页」和「部署下载页」两个任务构建并发布：前者上传 `github-pages` 产物，后者通过 `actions/deploy-pages` 部署，不再推 `gh-pages` 分支。仓库 Settings → Pages → Source 选择 **GitHub Actions**；也可以在 Actions → Release → Run workflow 勾选 `deploy_only` 只重新部署页面。

### 下载桌面版

最新正式版与全部安装包见 [Releases](https://github.com/liwuge/vv/releases/latest)。官网下载区由 `build:pages` 在每次发布后从已发布 Release 的版本、四个安装包大小与 SHA-256 自动填入 `site/index.html`；同一 Release 还包含 `SHA256SUMS.txt`、`.sig` 更新签名、macOS 更新用 `.app.tar.gz` 和 `latest.json`。目前提供 macOS Apple Silicon、macOS Intel 与 Windows x64（NSIS `.exe`，另可选 MSI）安装包。

下载后可用 `shasum -a 256 <文件名>`（Windows 可用 `certutil -hashfile <文件名> SHA256`）核对。macOS 安装包使用本地（ad-hoc）签名，未经过 Apple 公证；首次打开若被 Gatekeeper 拦截，请在 Finder 中右键应用 →「打开」，或确认来源后在「系统设置 → 隐私与安全性」允许。Windows 安装包未配置商业代码签名证书，SmartScreen 可能提示，请只从官网或 GitHub Releases 下载并核对校验值。

更早的 [v0.1.0 预构建包](https://github.com/liwuge/vv/releases/tag/v0.1.0) 仅含 macOS Apple Silicon 的 zip，不包含在线更新功能；已安装它的用户需要先手动安装一次 v0.1.1，之后的版本即可在应用内更新。

### GitHub Actions：唯一的 Release 工作流

[`.github/workflows/release.yml`](.github/workflows/release.yml) 是仓库唯一的发布工作流，名字为 **Release**。它把准备草稿、三平台构建、正式发布和部署下载页收在同一次运行里（`prepare → build-macos / build-windows → publish → pages → deploy-pages`），不再用 `workflow_run` 连接两个工作流；`push main` 也不会自动打包。

| 触发 / 输入 | 行为 |
| --- | --- |
| push `v*` 标签 | 读取版本号、校验标签并创建/复用草稿 Release；三平台构建并直传资产；全部成功后发布、设为 latest 并部署官网 |
| Actions → Release → Run workflow，`publish=false`（默认） | 只验证 unsigned 打包（CI 不运行前端与 Rust 测试），不上传资产、不创建 Release |
| 同上，`publish=true` | 用 `package.json` 的版本走完整发布；该标签若已存在必须指向当前提交 |
| 同上，`deploy_only=true` | 不打包、不发 Release，只用 `site_version`（留空时取 `package.json` 版本）对应的已发布 Release 元数据重新构建并部署 GitHub Pages |

- **准备 Release**：`node scripts/release-version.mjs` 校验 `package.json`、`src-tauri/Cargo.toml`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.lock` 的版本一致；标签发布时要求标签为 `v<版本>`。随后用 [`.github/release-notes.md`](.github/release-notes.md) 创建草稿 `VV v<版本>`，已有草稿则复用并刷新说明；已正式发布的版本不会被覆盖。打标签前请把所有版本一起改好，安装包与 `latest.json` 的版本取自 `tauri.conf.json`。
- **三平台构建**：macOS Apple Silicon 在 `macos-26-intel` 上交叉编译 `aarch64-apple-darwin`（避开 arm64 托管 runner 的排队），macOS Intel 用 `macos-26-intel` / `x86_64-apple-darwin`，Windows x64 用 `windows-latest` / `x86_64-pc-windows-msvc`。CI 只负责打包，不运行前端检查和 Rust 测试；发版前请按 [`docs/release.md`](docs/release.md) 在本地完成验证。`tauri-action` 负责构建（`uploadWorkflowArtifacts: false`），每个平台的构建成功后由 `scripts/release-assets.mjs upload` 把该平台的安装包、更新用 `.app.tar.gz` 与 `.sig` 直接上传到草稿 Release；上传遇到 GitHub API 超时会退避重试，并在重试前重新核对资产清单。Windows 的 `.exe` 来自 NSIS，在线更新优先使用它。
- **发布 Release**：只有 `prepare`、`build-macos`（arm64 / x64）与 `build-windows` 全部成功才运行。它要求草稿 `isDraft=true`，校验 10 个构建资产各恰好一个、均已 `uploaded` 且有 `sha256:` 摘要，再用 `scripts/release-assets.mjs manifest` 从四个 `.sig` 统一生成 `latest.json` 并核对版本与七个平台条目；随后把 `latest.json` 摘要追加到 `SHA256SUMS.txt`，经 `scripts/release-assets.mjs upload-files` 上传这两项，最后执行 `gh release edit --draft=false --latest=true`。任一平台失败时不会发布，草稿不会被客户端看到；可在同一提交上重跑失败任务，或修复后提升版本号重新发版。已正式发布的版本不会被覆盖。
- **构建下载页**：`发布 Release` 成功后自动运行；也可以用 `deploy_only` 单独补部署。它执行 `pnpm build:pages`（读取已发布 Release 的版本、大小、SHA-256 填入 `site/index.html`，同时构建 `VITE_VV_DEMO=1` 的在线示例），清理本次运行残留的旧 Pages 产物后用 `actions/configure-pages`、`actions/upload-pages-artifact` 上传 `dist-pages`。
- **部署下载页**：单独的 `deploy-pages` 任务只负责等待 `github-pages` 产物并调用 `actions/deploy-pages` 发布到 GitHub Pages。上传与部署分开可以避免产物刚上传时尚未可见；清理旧产物则保证同一运行重跑不会出现多份同名产物。
- 发布标签还需在 **Settings → Secrets and variables → Actions** 配置 `TAURI_SIGNING_PRIVATE_KEY`（私钥内容，不是路径）与 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`。这是 Tauri 更新包的签名密钥，与 Apple 公证 / Windows 代码签名证书是两件事；私钥和密码不要提交到仓库，并请离线备份。
- 当前产物未配置 Apple 公证和 Windows 代码签名证书，macOS 首次打开可能需要在「系统设置 → 隐私与安全性」中放行（或右键 → 打开），Windows SmartScreen 也可能提示；正式分发前建议配置 Apple Developer ID 与 Windows 代码签名证书。

完整的发版检查表、产物清单、签名密钥维护和失败处理见 [`docs/release.md`](docs/release.md)。

### 在线更新

更新入口只对**打包安装后的原生桌面端**开放：打开右上角齿轮 →「在线更新」，或使用启动时自动检查后出现在顶栏的「有更新」按钮。每次启动默认静默检查一次，可在更新页关闭「启动时自动检查更新」；手动点击「检查更新」可随时重新检查。

1. 应用从 [`src-tauri/tauri.conf.json`](src-tauri/tauri.conf.json) 配置的 `https://github.com/liwuge/vv/releases/latest/download/latest.json` 读取已发布版本，并与当前版本比较。网络请求遵循全局代理设置（跟随系统 / 自定义 / 不使用）；自定义代理不可用时会在更新页显示错误，不会回退到直连。
2. 点击「下载并安装」后，Rust 后端重新核对版本，从 HTTPS 地址下载更新包，显示下载进度，并用内置公钥校验 Tauri 更新签名。版本已变化、签名无效、下载失败或安装器启动失败都会显示错误，可以重试。
3. 校验通过后自动打开系统安装器：Windows 使用被动模式（可见进度，不需要手动点下一步）的 NSIS `setup.exe`，安装后自动重新打开 VV；macOS 替换应用包后自动重启到新版本；Linux 使用 Tauri 更新插件支持的安装格式。
4. 安装包会先保存到系统缓存目录的 `vv-update-*` 文件。Windows 在把控制权交给安装器前删除已下载的包；macOS / Linux 在安装返回或失败后删除。若删除失败或进程被中断，下次启动会清理残留的缓存包。Windows 安装器插件复制到系统临时目录的 `vv-*-installer.exe` / `.msi` 副本也会在更新后的应用启动时清理（只删除明确匹配的文件与已空的目录）。

浏览器预览、在线示例和 WebStorm 开发模式不提供在线更新：它们没有已安装的签名应用包可供替换，设置页会显示原因并禁用操作。

**发布可被更新的版本：**

1. 当前仓库的 `tauri.conf.json` 已配置更新公钥；请将与之匹配的私钥内容保存到 GitHub Secret `TAURI_SIGNING_PRIVATE_KEY`，私钥密码保存到 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`。如果尚未生成密钥，可运行 `corepack pnpm tauri signer generate -w ~/.tauri/vv-updater.key`，再把生成的公钥写入 `plugins.updater.pubkey` 并重新打包。私钥和密码不要提交到仓库。
2. 把 `package.json`、`src-tauri/Cargo.toml`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.lock` 的版本一起提高（例如 `0.1.28`），运行 `node scripts/release-version.mjs` 确认四处一致，同时更新 [`.github/release-notes.md`](.github/release-notes.md)，然后提交并推送到 `main`。
3. 创建并推送标签（`git tag -a v0.1.28 -m "VV v0.1.28" && git push origin v0.1.28`），或在 Actions → Release → Run workflow 勾选 `publish=true`。工作流会自动创建/复用草稿 Release，等三个平台全部构建成功并校验 `latest.json`、`.sig`、`SHA256SUMS.txt` 后正式发布、设为 latest，再部署官网；任一平台失败时草稿保持未发布。只要推送标签即可，不必守着 Actions 等打包完成。`releases/latest` 只指向已发布且非 prerelease 的最新版本；草稿或预发布版不会被已安装客户端看到。
4. 已经安装 `v0.1.1` 或之后版本的客户端，会在下一次检查时看到新版本。更早的 `v0.1.0` 预构建包不包含在线更新功能，需要先手动安装一次 `v0.1.1`。签名私钥必须始终匹配安装包内的公钥，否则更新会被拒绝；详细维护流程见 [`docs/release.md`](docs/release.md)。

## 两种运行模式

| 能力 | 原生桌面应用（Tauri） | 浏览器预览（`dev` / `preview`） |
| --- | --- | --- |
| 资料库与设置存储 | 应用数据目录中的 SQLite 数据库 `vv.db` | localStorage |
| 访问密码与自动锁 | Argon2id 哈希写入本地 SQLite 数据库 | PBKDF2 哈希写入 localStorage |
| 全屏查看器 / 全屏播放 | 支持；图片可按钮、键盘或左右滑动切换 | 同样可用 |
| 后台运行与系统托盘 | 关闭窗口隐藏到托盘，进程与下载继续 | 不支持，关闭页面即离开 |
| 隐藏与隐藏锁 | 解锁后已隐藏条目并入全部项目并显示「已隐藏」；加密保存在 `vv.db` 的隐藏空间记录中 | 不提供入口 |
| 下载目录选择 | 调用系统文件夹选择器（macOS 为 `choose folder`） | 填写绝对路径，选择按钮提示不可用 |
| 链接解析 | Rust 请求真实来源页 / X 公开元数据 / yt-dlp 多站点 / MissAV 页面与 HLS 代理 / 可选外部服务 | 本地规则，不跨域联网 |
| HTTP 下载 | 真实写入磁盘、进度、取消、删除 | 约 18 MB 进度的界面模拟，不写磁盘 |
| yt-dlp 视频下载 | 经本机 yt-dlp 下载 X、Instagram、MissAV 与其它支持站点（X / Instagram 按来源使用已保存的 Cookie；MissAV 走 HLS + Referer），进度、取消、删除 | 界面模拟，不写磁盘 |
| yt-dlp / ffmpeg 下载 | 从 GitHub Release 下载 yt-dlp / ffmpeg，校验 SHA-256 并自动保存路径 | 不提供下载入口，仅显示说明 |
| 磁力下载 | 通过 librqbit 按 BitTorrent 下载真实文件（单文件或文件夹），显示进度并可取消 | 浏览器下载一个 `.magnet` 文本文件 |
| 在线更新 | 已安装桌面端可检查、签名校验并安装更新 | 不支持，仅显示说明 |
| 本地文件播放 / 定位 | 通过 Tauri asset 协议与系统文件管理器 | 取决于浏览器策略 |

**浏览器预览是界面演示与开发用途，不是真实下载器。** 自动锁按应用内最近一次键盘、指针、滚轮、触摸或焦点活动计时；切到后台时不累计前台操作，但回到前台若已超过空闲阈值会先要求解锁。

## 设置

设置只有一个入口：右上角齿轮。侧栏底部不再重复放设置按钮。设置面板分八个目录。表单设置点「保存设置」生效；X / Instagram Cookie 的保存/清除/从浏览器读取、Telegram 登录与退出和 yt-dlp / ffmpeg 下载完成后立即生效，并自动保存工具路径：

- **外观**：浅色、深色、跟随系统。
- **下载与解析**：下载目录输入框和原生系统「选择」按钮、外部解析服务地址、导入链接时自动解析、详情页内嵌视频加载时机（默认点击视频时加载，也可设为打开详情页即加载）、图片缓存统计与清空。目录留空时原生端使用系统「下载」目录下的 `vv/`；可填绝对路径或 `~/…`，下载时自动创建。包含多张原图的图集下载会在该目录内额外创建以项目标题命名的子文件夹，同组原图统一保存其中。下载队列中同一项目的原图合并为一个项目任务，而不是每个文件单独占一行。图片缓存区显示已缓存张数、占用与目录，可刷新统计；清空缓存不会删除项目或已下载文件。
- **X / Instagram**：查看 X Cookie、Instagram Cookie、yt-dlp、ffmpeg 的检测状态（可用时显示版本与路径）。打开设置会自动扫描本机 PATH 与常见安装位置：检测到的 yt-dlp / ffmpeg 路径会自动写入设置并锁定输入框；未检测到时可在设置页一键下载到应用数据目录（显示进度，校验 SHA-256 并探测版本后自动填入并锁定），也可以手动填写路径。X 区可粘贴 Cookie 请求头或 Cookie-Editor 导出的 JSON 保存 X 登录 Cookie（至少 `auth_token` 与 `ct0`）；Instagram 区同样支持 Cookie-Editor JSON、Cookie 请求头或 Netscape 格式（需要 `sessionid`，建议同时提供 `csrftoken`）。两者可分别随时清除，保存成功后按钮下方会持续显示已保存的 Cookie 条数与关键字段状态，清除后也会提示。也可以点「从 Chrome 读取」或「从 Edge 读取」从已登录的浏览器读取 Cookie（支持 macOS 与 Windows，具体方式与限制见下文；只读取对应站点 Cookie，不上传）。Cookie 保存、清除与浏览器读取立即生效，不依赖「保存设置」；公开内容无需 Cookie，敏感或受限内容才需要。
- **Telegram**：登录本人的 Telegram 账号以读取并下载受限频道中链接指向的单条消息。填写在 my.telegram.org 的 API development tools 创建的 API ID 与 API Hash 及带国家码的手机号，发送并输入验证码；若账号开启两步验证，再输入两步验证密码。设置页内置申请步骤、推荐填写项、`At least 5 characters` 与 `Too many attempts. Please try again later.` 等常见表单报错的处理说明。登录后可退出登录或清除本机保存的凭据与会话。API 凭据与登录会话只保存在本机应用数据目录 `telegram/`，不写入设置、资料库、导出或备份，也不保存验证码与两步验证密码。连接失败时可检查 `telegram` 来源的代理；MTProto 仅支持 `socks5://` / `socks5h://`；若浏览器预览解析受限频道失败，请登录本人账号。
- **网络与代理**：跟随系统、自定义、不使用代理；全局代理地址和各来源的分来源规则。X 的公开元数据请求与工具下载按 `x` 来源规则；Instagram 的 yt-dlp 解析与下载按 `instagram`，其它 yt-dlp 站点按 `ytdlp`，MissAV 页面解析、HLS 本地代理与下载按 `missav`，HTTP 下载按任务来源选代理。Telegram 的 MTProto 登录、解析与下载按 `telegram` 来源规则，只支持 `socks5://` / `socks5h://` 代理；填写其它协议时会明确提示，不会回退直连。
- **访问与安全**：自动锁定分钟数、修改密码、立即锁定。修改锁定时间后需要点「保存设置」；锁定后打开播放器、设置等浮层会先关闭，再进入锁屏。密码写入进行中会暂时阻止关闭设置或重复提交。
- **访问与安全 · 局域网访问**：可设置 1024–65535 的端口（默认 17890）并开启 / 停止内置局域网访问；开启后列出局域网地址与本机地址，可一键复制，端口在停止后重新开启时生效。开关即时生效，修改访问密码会使已有局域网登录失效。同一局域网中的手机或电脑用浏览器打开地址，并通过电脑的访问密码登录；局域网端是只读的，登录 Cookie 12 小时后过期。此功能使用 HTTP 明文传输，请只在可信局域网中开启。
- **在线更新**：查看当前版本、手动检查、下载与安装进度、失败重试和启动时自动检查开关。更新会按上述流程校验并清理安装包；详细说明见「在线更新」。
- **数据与备份**（仅原生桌面端）：查看数据库路径、大小、SQLite 版本、媒体条目与下载记录数量以及隐藏空间是否已配置。可「立即备份」创建完整 SQLite 快照，可在备份历史中恢复或删除快照；「导出 SQL」生成带表结构、事务和 INSERT 语句的 `.sql` 文件，「导入 SQL」会完全替换当前数据库，并在导入或恢复前自动保存一份安全备份。导入或恢复会刷新页面；存在进行中的下载任务时需先等待完成或取消。数据库包含媒体库、设置、下载记录、访问锁哈希与已加密的隐藏空间配置；Cookie、媒体缓存、工具和已下载到磁盘的文件不在数据库备份或 SQL 导出内。

X / Instagram 与其它 yt-dlp 站点下载依赖外部 yt-dlp 和可选的 ffmpeg。打开「设置 → 依赖和 Cookie」会自动扫描 PATH 与常见安装位置，已安装的工具路径会写入设置并锁定输入框。未找到时可一键下载：yt-dlp 取 GitHub API 的 latest release 资产与摘要，并与 `SHA2-256SUMS` 交叉校验；ffmpeg 取 `eugeneware/ffmpeg-static` b6.1.1 的固定平台资产，并用内置 SHA-256 与 GitHub Release 摘要核对。也可用 `brew install yt-dlp ffmpeg` 安装或手动填写路径。未安装 yt-dlp 时 X 元数据仍可走公开接口解析，Instagram 帖子会尝试通过网页媒体接口读取封面与元数据，MissAV 解析也不依赖 yt-dlp，但 yt-dlp 多站点解析与视频下载不可用（MissAV 下载需要 yt-dlp 与 ffmpeg）。

「从 Chrome 读取 / 从 Edge 读取」支持 macOS 与 Windows 10 1709+ / Windows 11 上的 Chrome / Edge：会扫描用户数据目录下 Default 与 Profile N 的 Cookie 数据库，按站点过滤（`x.com` / `twitter.com` 及其子域， Instagram 仅限 `instagram.com` 及其子域），过滤过期 Cookie，并优先选择含登录关键字段的 profile（X 需 `auth_token` 与 `ct0`，Instagram 需 `sessionid`）。macOS 使用系统钥匙串中的 Chrome Safe Storage / Microsoft Edge Safe Storage 获取主密钥并解密 Chromium `v10` Cookie（首次可能弹出钥匙串授权，需点「允许」）；Windows 从 Chrome / Edge 的 `Local State` 读取 `os_crypt.encrypted_key`，经当前用户 DPAPI 解包主密钥，在内存中解密旧版 `v10` / `v11` AES-256-GCM Cookie；读取前把数据库连同 WAL 等旁文件复制到仅当前用户的临时目录，读完立即删除。Windows 上 Chrome / Edge 的新版 App-Bound Encryption（`v20`）不会被绕过，检测到时会提示在浏览器开发者工具中复制 Cookie 请求头后手动粘贴；旧版 `v10` / `v11` 可自动读取。成功后才替换对应站点的 Cookie jar；仅在本机读取，不上传 Cookie，不保存钥匙串密码。授权被拒绝、取消或等待超时不会修改已有 Cookie，可改用手动粘贴。

下载队列有进行中的任务时，顶部会显示一张网络状态卡：合计下载速度取所有活跃任务速度之和；网络状态包含可达性、延迟与当前线路（直连 / 代理 / 系统）；出口 IP 的归属地区来自 `https://myip.ipip.net/` 的纯文本响应。探测按代表任务的来源（优先下载中的任务）套用对应代理规则，打开队列或来源变化时立即请求，并约每 25 秒刷新或可手动刷新；探测失败只影响状态卡，不会中断下载。该状态不写入磁盘。浏览器预览使用模拟网络信息，不会发真实探测请求。

隐藏不是单独页面或分组，也不在设置面板中：侧栏底部「隐藏」是隐藏锁（设置隐藏密码、解锁或重新上锁）；卡片 / 详情里的「隐藏」切换条目的隐藏属性。其密码规则、恢复码与加密方式见「隐藏与隐藏锁」一节。

## 数据、访问密码与下载文件

原生端通过 Tauri `app_data_dir` 保存：

| 文件 | 内容 |
| --- | --- |
| `vv.db` | 本地 SQLite 数据库（Unix 上权限 0600），只需这一个主文件即可备份数据：`library` 表保存未隐藏的媒体条目（含图集、收藏与最近浏览时间），`settings` 表保存设置，`downloads` 表保存下载任务，`app_state` 表保存访问锁哈希与加密的隐藏空间记录，`meta` 表保存初始化与迁移标记。重启时仍处于活动状态的任务会标记为中断并清理临时文件 |
| `backups/` | SQLite 快照目录（0700）：手动备份 `vv-backup-*.sqlite3`，导入前、恢复前的自动安全备份也在这里；快照文件权限 0600 |
| `x_cookies.txt` | 仅在保存 X Cookie 后存在；Netscape 格式的 X/Twitter Cookie jar（0600），不写入资料库或设置文件 |
| `instagram_cookies.txt` | 仅在保存 Instagram Cookie 后存在；Netscape 格式的 Instagram Cookie jar（0600），不写入资料库或设置文件 |
| `telegram/` | 仅在登录 Telegram 后存在（目录 0700）：`account.json`（0600，API 凭据与账号手机号）、`session.sqlite3` 及其 WAL/SHM（0600，MTProto 登录会话）；不包含在 SQLite 备份或 SQL 导出中 |
| `tools/` | 在设置页下载的 yt-dlp / ffmpeg 可执行文件；未下载时不存在 |

图片缓存不放在 `app_data_dir`，而是位于 Tauri `app_cache_dir` 下的 `vv-media-cache/`：文件按图片 URL 的 SHA-256 加扩展名命名，不保存明文 URL 清单；缓存不影响资料库导出。桌面端单张图片最大 64 MiB，非图片响应不会写入缓存，可通过设置页的「清空媒体缓存」整体清除。

设置页的 yt-dlp / ffmpeg 下载会先写入 `tools/` 下的隐藏临时文件，校验 SHA-256 并通过 `--version` 探测后，再替换为最终文件并自动保存路径；失败或校验不通过会删除临时文件，不替换已有工具。下载请求会使用 `x` 来源的代理规则。从 Chrome / Edge 导入时只把目标站点 Cookie 写入 `x_cookies.txt` / `instagram_cookies.txt`，不保存钥匙串密码或 DPAPI 主密钥；macOS 直接只读打开浏览器数据库，Windows 会把数据库临时复制到仅当前用户可用的目录并在读取结束后删除。

Telegram 的 API 凭据与 MTProto 登录会话单独保存在 `telegram/` 下：`account.json`（API ID、API Hash、手机号与可选用户名）、`session.sqlite3` 及其 WAL/SHM 文件；Unix 上目录权限 0700、文件 0600，Windows 上位于当前用户的应用数据目录。它们不写入 `vv.db`、设置、导出 SQL 或 SQLite 备份；验证码与两步验证密码不会保存，未完成的登录在重启后需重新发送验证码。退出登录会调用 Telegram `sign_out` 并删除本地会话与账号文件。

macOS 的典型目录是 `~/Library/Application Support/com.vv.library/`，其他平台遵循 Tauri 约定。原生端使用 SQLite 数据库 `vv.db` 保存资料库、设置、下载任务、访问锁哈希和加密的隐藏空间记录；状态修改在 SQLite 事务中提交，数据库与备份文件在 Unix 上仅当前用户可读写（0600），备份目录为 0700。首次启动新版本时会自动读取旧的 `library.json`、`settings.json`、`downloads.json`、`access.json`、`hidden_vault.json` 并一次性迁移到 `vv.db`；迁移在单个事务中完成，原 JSON 文件保留在原位但不再作为当前数据，迁移标记防止重复导入。旧文件损坏时迁移会报错并保留原数据，不会静默覆盖。浏览器预览仍使用 localStorage。

**访问保护是应用界面层的锁，不是磁盘加密。** 除加密保存的隐藏项目外，资料库、设置和下载记录仍以明文保存在本机 SQLite 数据库中；`vv.db` 与 SQLite 备份快照在 Unix 上使用仅当前用户可读写的 `0600` 权限，Windows 依赖当前用户配置目录的访问控制。数据库和 localStorage 的访问记录都只有不可还原的密码哈希，没有明文密码。原生端访问密码没有找回或重置入口，忘记密码需要自行备份后处理应用数据（隐藏密码可用恢复码重置，见下节）。锁定不等于暂停后台下载：已有下载可由 Rust 后端继续运行，重新解锁后可查看队列。需要保密的数据请同时依赖操作系统账户与磁盘加密。

- **文件命名**：过滤 `/\:*?"<>|` 与控制字符，限制长度并保留合法扩展名，自动追加 `(1)`、`(2)` 避免覆盖。
- **HTTP 下载**：流式单文件，进度约 240 ms 更新一次、约 1 秒持久化一次；写入同目录隐藏临时文件，核对声明的长度后完成改名。仅支持 `http(s)`；`.m3u8` 是播放列表而非单个媒体文件，因此只允许在线播放，自动解析、手动编辑和原生下载入口都会拒绝把它当作视频下载；原生入口还检查 HLS MIME 与响应开头的 `#EXTM3U` 清单标记，避免没有后缀的播放列表被另存为视频，也不会把分片自动合并成单文件。
- **磁力下载（BitTorrent）**：桌面端下载队列用每个任务独立的 librqbit 会话下载磁力，临时数据位于下载目录中的隐藏文件夹 `.名称.任务ID.magnet`，DHT 与节点连接走直连（不套用 HTTP 代理设置）。macOS 若默认路由是 `utun` / `ppp` 等 VPN 隧道，会从系统路由表找出物理网卡（如 `en0`），仅将 DHT 与 BitTorrent 连接绑定到该网卡，同时使用真实 IP 的 DHT bootstrap 节点并停用 tracker（此时系统 DNS 往往会返回 VPN 的虚拟地址，tracker 主机名不可用；VPN 环境外仍使用系统 DNS 与 tracker）。磁力会在原有 `tr` 之外去重追加一组公共 tracker（17 个 UDP、34 个 HTTP/HTTPS，librqbit 不会为 magnet URL 合并 `AddTorrentOptions.trackers`），并开启 TCP 与 uTP。DHT bootstrap 默认使用 5 个公共节点；非 VPN 路径还会启用 IPv6、UPnP 端口映射、每 120 秒重新 announce tracker，每任务 peer 上限为 256、每 peer 请求窗口为 512，连接 / 读写 / 保活超时分别为 20 / 180 / 20 秒；VPN 路径保持 IPv4-only 并沿用上面的物理网卡 + 静态 DHT 地址 + 关 tracker 方案。元数据最长等待 60 秒，期间界面显示「正在获取磁力元数据…」（不再显示固定的 4%），超时后任务失败并提示检查做种与网络。进度约每 240 ms 更新一次；取消、失败或移除活动任务会删除临时文件夹。完成后单文件种子按真实扩展名保存（没有可识别后缀时默认 `.mp4`，重名自动追加序号），多文件种子保存为下载目录中的同名文件夹（已存在则使用 `名称 (2)` 等）。内置播放器与详情内嵌视频在播放本地文件夹时，会自动挑选其中最大的视频文件；删除本地文件（含队列中的「删除文件」与条目的「同时删除本地文件」）支持递归删除这类文件夹，仍会拒绝符号链接。
- **yt-dlp 视频下载**：X 帖子、Instagram、MissAV 与 yt-dlp 白名单站点链接在下载队列中走 yt-dlp（需安装 yt-dlp，推荐同时安装 ffmpeg）；下载到下载目录内的隐藏临时目录，完成后把最大成品文件改名移动到预留位置。X Cookie / Instagram Cookie 会按任务来源通过 `--cookies` 交给 yt-dlp（不会交叉使用），代理遵循对应来源规则。MissAV 会先重新读取页面（原域名被拦截时自动换用镜像）、解码 packed JS 得到 HLS 地址，再把 HLS 地址连同实际成功页面的 `--referer` 交给 yt-dlp（不把页面 URL 直接交给 yt-dlp），HLS 播放地址可能过期。取消、失败或移除活动任务会清理临时目录；重试会重新解析帖子链接，因为媒体直链会过期。下载保留 `--no-playlist`，轮播 / 多条目帖子只保存首个条目。公开预览解析出的 Telegram 单条消息视频直链不经过 yt-dlp，而是直接走 HTTP 下载；该类签名地址会过期，若下载失败可重新解析。登录 Telegram 账号后的受限频道媒体则走 MTProto（下载类型 `telegram`）：通过已登录的 Telegram 客户端逐块写入下载目录的隐藏临时文件 `.名称.任务ID.telegram`，显示进度与速度；取消、失败或移除活动任务会清理临时文件。可下载目标消息的图片、视频、音频或文件，不依赖会过期的 CDN 链接。
- **完成与取消**：取消会终止活动请求并清理本次临时文件，不会把取消的任务重新标为完成，也不会误删同名的既有成品；服务器提前截断响应时任务会失败并允许重试。
- **重启恢复**：未完成任务不会自动续传，而是变为失败并可重试；已完成文件不受影响。
- **删除与下载的关系**：删除条目会取消该条目的活跃下载，并移除资料库或隐藏项目记录与浏览记录。默认保留硬盘上的文件；条目有本地路径时，可在删除确认弹窗（卡片、详情或隐藏项目的「删除项目」都会打开它）勾选「同时删除已下载的本地文件」（默认不勾选），成功后会删除该本地文件或 BitTorrent 多文件目录，并同步清除下载队列中的任务记录和本地路径（隐藏项目的本地路径同样会写回加密的隐藏空间记录）。后端只允许删除绝对路径的普通文件或已下载的文件夹，会拒绝符号链接；删除失败时条目与任务记录保留，便于重试或打开原位置检查。下载队列里的「删除文件」仍是独立的快捷操作，需再次确认。

## 隐藏与隐藏锁

隐藏是资料库条目的属性，不是独立分组，也没有独立列表。卡片 / 详情里的「隐藏」会把条目从 `vv.db` 的 `library` 表移入同一数据库里加密的隐藏空间记录；第一次使用要设置 6–128 个字符的隐藏密码（输入两次），密码设置后不能在应用内修改，忘记时只能用恢复码重设。设置成功后会一次性显示 256 位随机恢复码（64 位十六进制，按 8 组显示），必须勾选「已保存恢复码」后才能继续；关闭后无法再次查看。

- 侧栏底部的「隐藏」是隐藏锁：锁定时，隐藏条目不出现在列表、搜索、计数、标签 / 来源筛选或 SQL 导出中。解锁后，全部项目会合并显示隐藏条目，并附带紫红色「已隐藏」徽标；可直接搜索「已隐藏」筛选，收藏、编辑、播放、下载、刷新等操作和工作台中的普通条目一致。再次点「隐藏」会立即上锁并从全部项目中移除它们。
 - 侧栏「浏览」分组也提供「已隐藏」快捷筛选。解锁后点它只显示带「已隐藏」属性的项目，计数独立；锁定时点它会先打开解锁 / 设置隐藏密码流程，若取消则在空状态中可直接再次解锁。上锁不会清空当前筛选，但隐藏条目会立即从所有列表、计数和筛选中移除。
- 「批量管理」也支持批量隐藏 / 取消隐藏：选中普通项目后点「隐藏」，隐藏锁已解锁时直接隐藏（已隐藏的项目会跳过）；未解锁时先打开解锁 / 设置隐藏密码流程，完成后继续隐藏。选中带「已隐藏」徽标的项目后可批量取消隐藏。
- 忘记密码时在解锁窗口选「使用恢复码」，输入恢复码并设置新密码。重设成功后旧密码失效，恢复码仍然有效。
- 解锁后的隐藏条目只在当前会话的内存中明文存在。重启应用、手动上锁、应用锁屏或空闲自动锁定都会重新上锁，清空内存中的解锁会话并恢复隐藏状态。
- 可逐项「取消隐藏」回到普通资料库条目（保留原记录），或永久删除（不回资料库）；若记录了本地路径，永久删除确认时可勾选同时删除已下载的本地文件。隐藏期间完成的下载会把本地路径写回隐藏条目；在下载队列「删除文件」也会清除对应隐藏条目的本地路径。
- 桌面端把隐藏项目保存在应用数据目录 `vv.db` 的加密隐藏空间记录中（数据库文件 0600，状态更新在 SQLite 事务中提交）。所有隐藏项目共用一个 32 字节随机数据密钥（DEK），由 Argon2id 从隐藏密码和恢复码分别派生两个密钥，用 ring 的 CHACHA20_POLY1305 AEAD 独立包裹；条目使用该 DEK 加密。不保存明文密码、恢复码或明文条目。隐藏条目不会以明文进入 SQL 导出，即使当前已解锁；导出的 SQL 里只有加密后的隐藏空间记录。
- 隐藏锁只加密已隐藏条目记录及其媒体地址，不加密已经下载到磁盘的文件。解锁后，屏幕、内存、系统缓存与截图仍可能看到明文内容；离开设备请手动上锁或依赖系统锁屏。
- 浏览器预览不提供隐藏锁入口；隐藏密码不能修改或找回，恢复码只显示一次，丢失后无法恢复隐藏内容。

## 链接识别与解析策略

| 输入 | 初识别 | 本地解析行为 |
| --- | --- | --- |
| `https://x.com/…`、`twitter.com/…` | `x` | 先尝试可选的外部解析服务；失败或未配置时，用 X 状态 ID 依次请求 fxtwitter v2、fxtwitter v1 与 vxtwitter 的公开元数据（读取标题/正文、作者、日期、封面、照片或视频、标签与年份，并自动加「图片 / 视频 / GIF」类型标签）；都失败或拿不到媒体时，再用本机 yt-dlp 兜底解析 |
| `https://www.instagram.com/reel/…`、`/p/…` 等 | `instagram` | 先交给本机 yt-dlp 解析（可使用保存的 Instagram Cookie），视频帖自动加「视频」等类型标签。若 yt-dlp 失败（例如纯图片轮播帖报 `No video formats found`），再请求 Instagram 网页媒体接口 `api/v1/media/{pk}/info/`：把全部原图地址收进 `images`（首图也作封面），读取标题、作者、正文、年份与 `#标签`，并加「图片」/「视频」类型标签；没有视频地址时保存为图片帖，详情页展示作品图集，可按项目下载全部原图（不经过 yt-dlp）；有视频时详情页可内嵌播放。两者都失败保留占位与警告 |
| YouTube、TikTok、Bilibili、Vimeo、Reddit、微博、小红书等 33 个白名单站点 | `ytdlp` | 直接交给本机 yt-dlp 解析，按站点自动加「视频 / 音频 / 图片 / GIF」等类型标签；失败保留占位与警告 |
| `https://t.me/…`、`telegram.me/…` | `telegram` | 单条消息链接（`t.me/<频道>/<消息>`、`t.me/s/<频道>/<消息>` 及 `?embed=1`）按目标 `data-post` 只解析该条：读取正文、作者、日期、视频（CDN 直链）与时长，或全部照片；视频直链同时作为播放 / 下载地址，直接走 HTTP 下载，不走 yt-dlp。未登录 Telegram 时使用以上公开预览；登录后「设置 → Telegram」会优先通过 MTProto 读取受限频道的目标消息（正文、频道名、日期、媒体类型 / 大小 / 时长与压缩缩略图），不保存 CDN 播放 / 下载直链，图片、视频、音频与文件由下载队列经 MTProto 下载。公开预览被 Telegram 限制（如成人频道提示）时保留链接，尽力读取普通页 Open Graph 摘要并加入 warnings 提示需在 Telegram 内查看；非单条链接及其他失败情况仍走通用页面元数据 / JSON-LD，保留占位与警告 |
| `https://missav.ai/…` 及镜像域名 | `missav` | 使用 Firefox 指纹的 wreq 客户端（按 `missav` 来源代理）读取页面：原域名被 Cloudflare 挑战或读取失败时，按相同路径和查询参数依次尝试 missav.media / missav.mrst.one / missav.ws / missav.ai 镜像，选首个含 HLS 的页面；重复的 `og:video:tag` 优先作为标签，通用 keywords 仅作补充；提取 Open Graph 标题、封面、出演、时长、年份，并解码页面里的 packed JavaScript 得到 HLS 播放地址。详情页内嵌播放 / 内置播放器会经本机 `127.0.0.1` HLS 代理加载（重写播放列表、附带 Referer / Origin，规避 CORS）；下载队列走 yt-dlp（HLS 地址 + `--referer`）。所有镜像都被 Cloudflare 挑战、页面结构变化或找不到 HLS 时保留占位与警告 |
| 视频扩展名结尾的 HTTP(S) 地址 | 域名判定 | 直接得到播放/下载地址，无需抓取页面；m3u8 仅作在线播放 |
| `magnet:?xt=urn:btih:…` | `magnet` | 校验 btih、提取可选 `dn` 名称并标准化为磁力记录；单条链接的「解析预览」用仅元数据模式读取 BitTorrent 文件清单，展示实际种子名称、全部文件路径、大小、文件数与总大小（跳过合成 padding 文件），最多等待 60 秒；读取失败保留占位并提示，不根据文件名推测番号或查询影片库 |

X 公开元数据请求使用应用自身的 User-Agent（`vv/` 加版本号），避免 vxtwitter 的 Cloudflare 把浏览器 UA 当作挑战而返回 403。X 公开接口可能随平台策略、内容可见性或地区网络情况变动，公开元数据不需要登录 Cookie；受限内容可在「设置 → 依赖和 Cookie」保存自己的 X Cookie，供 yt-dlp 解析与下载使用（至少需要 `auth_token` 与 `ct0`）；Instagram 使用同一设置页的 Instagram Cookie 区（`sessionid`，建议同时带 `csrftoken`）。复制直接媒体直链是否可用取决于源站允许。若公开元数据与 yt-dlp 都失败，原始链接仍会保存并给出警告，可设置 X 专属代理/全局代理，或配置外部解析服务后重新解析。为避免向无关域名泄露，X 的公开 API 请求与 X 的 yt-dlp 调用按 `x` 来源规则；Instagram 的 yt-dlp 解析与下载按 `instagram`，其它 yt-dlp 站点按 `ytdlp` 来源选代理。Instagram 先交给 yt-dlp，失败时再尝试 Instagram 网页媒体接口（使用已保存的 Instagram Cookie，按 `instagram` 来源代理）；YouTube、TikTok、Bilibili 等白名单站点直接交给 yt-dlp 解析；失败会保留占位与警告；自动类型标签根据接口字段、扩展名、编码与尺寸等元数据推断。对普通网页和小站，Rust 会从静态 HTML 读取 Open Graph / Twitter Card、常见 `meta`、video/source、内联媒体地址，并解析 `application/ld+json`（含 `@graph`、`mainEntity`、`itemListElement`）中的 `VideoObject`、`Movie`、`TVEpisode`、`Article` 等类型，用于补全 JSON-LD 标题、作者、出演、封面、简介、时长（ISO 8601，如 `PT1M30S`）、发布日期年份、关键词和 `contentUrl` 媒体地址。抓取只做静态 HTML 读取，不执行页面脚本，也不绕过登录或付费限制。响应大小与超时有限制；远程 HTML 与数据库里的访问记录是数据而非指令。MissAV 页面在 Cloudflare 后，普通 reqwest / curl 请求会收到 403 或验证页，因此 Rust 用 wreq 的 Firefox135 指纹模拟并按 `missav` 来源代理请求；原域名被挑战时，会对同一路径自动尝试 missav.media、missav.mrst.one、missav.ws、missav.ai 镜像，下载时用实际成功页面的 origin 作 Referer；页面中的 HLS 地址位于 packed JS 内，需要本地解码。HLS 播放列表与分片通过内存中的本地 127.0.0.1 代理转发（重写播放列表、附带 Referer / Origin，只允许与初始 HLS 同 host 的地址），不会写入磁盘，应用退出后会话失效。下载时会重新读取页面取得新鲜的 HLS 地址并带页面 Referer。

番号查询通过 Jina Reader（`https://r.jina.ai/`）读取 JavDB 搜索页，选中候选后读取 `https://javdb.com/v/<id>` 详情页，并解析影片资料、样例预览图与磁力链接（`magnet:?xt=urn:btih:…` 的 `dn` 名称、大小、文件数、发布日期与 HD / 字幕标记）。读取 JavDB 页面时按 `missav` 来源代理规则、90 秒超时，遇到 429 / 5xx 会短暂重试一次；封面与预览图经 `wsrv.nl` 图片代理加载。JavDB 直连受地区限制时依赖 Jina Reader；Jina Reader 或 JavDB 不可用、限流或页面改版都会使查询明确失败。导入资料库时按番号构造 `https://missav.ai/en/<番号>` 并解析 MissAV 播放页，把 MissAV 播放链接、HLS 播放地址、JavDB 磁力、预览图、出演、标签与简介一并保存；播放走 MissAV HLS，下载优先使用已有磁力。MissAV 页面解析失败时仍会保存 JavDB 磁力条目并提示原因；重复导入旧的仅磁力条目时会补上 MissAV 播放链接。一次输入多个番号时会按顺序逐个查询 JavDB，避免并行请求触发限流；批量结果中可勾选、全选、逐项切换磁力并一次导入选中项，默认优先选择带 HD / 字幕标记的磁力。该能力仅在桌面端提供。

未登录 Telegram 时，Telegram 单条消息链接不需要 Cookie：解析器依次请求官方消息嵌入预览（`t.me/<频道>/<消息>?embed=1&mode=tme`）、公开频道预览（`t.me/s/<频道>/<消息>`）并读取普通消息页，按 `data-post` 锁定目标消息，避免把同页前后消息混进来。视频的 CDN 地址通常带过期 token，重新解析即可刷新；图片帖只保存原图 URL 列表。若 Telegram 对频道显示 “This channel can’t be displayed…” 等限制提示，解析会保留原链接，读取普通消息页可见的 Open Graph 标题 / 简介 / 封面并加入明确警告，不会宣称得到媒体。频道私密、已删除或网页结构变化时同样保留占位并给出警告。

在「设置 → Telegram」登录本人账号后，解析器会优先调用 MTProto：用频道用户名与消息 ID 直接读取单条消息，支持受限频道的图片、视频、音频与文件；媒体描述保存在 `telegramMedia`（类型、文件名、MIME、大小、时长与尺寸），封面使用压缩缩略图 data URL。MTProto 成功解析会清除公开预览留下的旧 CDN 播放 / 下载地址。下载在下载队列中另行通过 MTProto 完成，不依赖 yt-dlp。账号未登录时仍使用上述公开预览；登录后 MTProto 失败会降级到公开预览并在 warnings 中说明原因。VV 不会自动加入频道或代为注册，只读取当前账号本来有权限查看的消息。连接按 `telegram` 来源规则选代理，只支持 `socks5://` / `socks5h://`；代理失败会明确提示，不会回退直连。

## 外部解析服务约定

在「设置 → 下载与解析」填写 HTTP(S) 地址后，后端会向它发送：

```http
POST /v1/resolve HTTP/1.1
Content-Type: application/json
Accept: application/json
```

```json
{ "url": "https://example.com/media/123", "source": "web" }
```

服务应返回和 `ResolveResult` 同名字段的 camelCase JSON：

```json
{
  "source": "web",
  "sourceUrl": "https://example.com/media/123",
  "title": "示例媒体",
  "author": "创作者",
  "performers": ["出演者 A"],
  "tags": ["剧情", "高清"],
  "description": "简介",
  "coverUrl": "https://cdn.example.com/cover.jpg",
  "playbackUrl": "https://cdn.example.com/video.m3u8",
  "downloadUrl": "https://cdn.example.com/video.mp4",
  "durationSec": 1234.5,
  "year": 2025,
  "warnings": []
}
```

除 `title` 外字段均可缺失；后端补入原始链接、修正来源标识与默认标题、清洗文本并合并警告。外部服务失败后仍尝试对应来源的本地读取（如 X 公开元数据、yt-dlp 多站点解析或普通网页静态解析）。外部服务地址与来源相关网络请求同样遵循代理设置。

## 代理说明

- **跟随系统**：不读取系统代理配置，按普通网络请求发送；VPN / TUN 等系统层路由由操作系统处理。
- **自定义代理**：支持 `http://`、`https://`、`socks5://`、`socks5h://`、`socks4://`、`socks4a://`；分来源规则优先级高于全局规则。
- **不使用代理**：全局直连，分来源规则仍可单独指定。
- 代理覆盖 Rust 后端的来源页解析、X 公开元数据、yt-dlp / ffmpeg 下载、yt-dlp 对 X / Instagram / 其它站点的解析与下载、MissAV 页面解析与 HLS 本地代理（wreq 浏览器模拟）、外部解析服务请求、HTTP 下载与在线更新检查/下载、下载队列的网络状态与出口 IP 归属地区探测。普通视频播放的网络访问由浏览器/操作系统代理与来源站 CORS 决定；MissAV 的 HLS 播放经本地代理，因此遵循应用的 `missav` 来源代理规则。Telegram 的 MTProto 连接、解析与下载按 `telegram` 来源规则选代理，但只支持 `socks5://` / `socks5h://`；不支持 HTTP(S) 或 SOCKS4，连接或代理解析失败会明确提示，不会回退直连。

## 目录结构

```text
vv/
├── site/                      # 官网静态页（index.html、styles.css、main.js、assets）
├── scripts/
│   ├── dev-macos.sh           # WebStorm / 终端用桌面开发启动脚本
│   ├── build-pages.mjs        # 读取已发布 Release 元数据；官网 + 在线示例 → dist-pages/
│   ├── release-version.mjs    # 校验四处版本号一致并输出版本
│   └── serve-pages.mjs        # 本地预览 GitHub Pages 产物
├── src/
│   ├── components/
│   │   ├── ui/                # 按钮、输入、弹窗、开关、徽标
│   │   ├── LockScreen.vue     # 首次设密、解锁、错误
│   │   ├── AppToolbar.vue     # 顶栏、导入与更多操作菜单、设置/侧栏/锁定按钮
│   │   ├── ToolbarActionsMenu.vue # 「更多」菜单：番号查询、新建、下载队列与资料管理
│   │   ├── AppSidebar.vue     # 桌面与移动侧栏容器
│   │   ├── SidebarContent.vue # 浏览/收藏/最近及可折叠分面
│   │   ├── LibraryHeader.vue  # 筛选摘要、排序维度与方向
│   │   ├── BatchToolbar.vue  # 批量编辑：选择、标签、收藏、隐藏、缓存与删除
│   │   ├── ImportProgressBar.vue # 后台导入实时进度条（点击可重新打开导入窗口）
│   │   ├── MediaCard.vue      # 卡片操作（含收藏、已隐藏徽标、隐藏与删除）
│   │   ├── DeleteConfirmDialog.vue
│   │   ├── SettingsDialog.vue # 八目录设置（含 X / Instagram、Telegram、数据与备份、在线更新与发布说明）
│   │   ├── TelegramSettingsPanel.vue # Telegram 账号登录、验证码 / 两步验证与退出
│   │   ├── 详情、导入、编辑（含资源轮播）、播放、下载队列等对话框
│   │   ├── JavdbLookupDialog.vue # 番号查询：单个查询、批量结果与选中导入、影片资料与磁力列表
│   │   ├── DuplicateDialog.vue # 按来源地址分组去重，展示各项信息并选择保留项
│   │   ├── MediaViewer.vue     # 全屏图片查看器（按钮 / 键盘 / 滑动切换）
│   │   ├── VirtualMediaGrid.vue # 按视口懒加载的卡片网格（仅渲染可见行）
│   │   ├── TagEditorDialog.vue  # 新建 / 编辑 / 删除标签并选择所属项目
│   │   └── HiddenVaultDialog.vue # 隐藏锁设置、解锁与恢复码
│   ├── lib/
│   │   ├── auth.ts            # 密码规则、空闲判定、Web PBKDF2
│   │   ├── backend.ts         # Tauri / 浏览器双后端适配
│   │   ├── demo.ts            # 在线示例的虚构资料与演示媒体地址
│   │   ├── legacySamples.ts   # 清理遗留内置演示条目
│   │   ├── library.ts         # 纯函数筛选、排序、分面、计数
│   │   ├── sources.ts         # 来源识别、磁力校验、本地规则
│   │   ├── virtual-grid.ts    # 自适应列宽 / 行高与可见行区间（懒加载计算）
│   │   ├── releaseNotes.ts    # 发布说明 Markdown 小块解析（无 v-html）
│   │   ├── settings.ts        # 默认值与校验
│   │   ├── media-cache.ts     # 收集可缓存封面 / 图集图片、来源与进度文案
│   │   ├── tags.ts            # 标签名校验、冲突检测与批量编辑 / 删除计划
│   │   ├── duplicates.ts       # 来源地址规范化、重复分组与保留 / 删除计划
│   │   ├── video-handoff.ts    # 将内嵌视频及其 Hls.js 会话移交给全屏播放器（不重载）
│   │   ├── sources.test.ts、auth.test.ts
│   │   └── types.ts
│   ├── stores/                # Pinia：资料库、设置、队列、认证、UI、更新、toast、全屏查看器、隐藏锁、图片缓存与后台导入
│   ├── styles/                # Tailwind 入口与主题变量
│   ├── App.vue                # 认证门控、空闲计时、懒加载工作台、隐藏锁对话框与全屏查看器
│   └── main.ts
├── src-tauri/
│   ├── src/
│   │   ├── lib.rs             # Tauri 命令注册、系统目录选择
│   │   ├── access.rs          # Argon2id 访问记录、验证、改密、单测
│   │   ├── models.rs          # 后端数据结构与默认设置
│   │   ├── network.rs         # 代理模式、分来源规则、HTTP 客户端与网络/出口 IP 探测
│   │   ├── resolver.rs        # 静态网页/JSON-LD/X 元数据、Instagram 媒体接口 / yt-dlp 多站点、MissAV 与磁力、Telegram 公开预览
│   │   ├── telegram.rs        # Telegram MTProto 登录、受限频道消息读取与媒体下载（grammers）
│   │   ├── downloads.rs       # 队列状态机与 HTTP / yt-dlp / BitTorrent 磁力下载（含 MissAV HLS）
│   │   ├── x.rs               # X / Instagram Cookie jar、yt-dlp 定位/解析/下载与进度解析
│   │   ├── x_tools.rs         # 设置页 yt-dlp / ffmpeg 一键下载、SHA-256 校验与进度事件
│   │   ├── missav.rs          # MissAV 页面解析、packed JS HLS 解码与浏览器模拟客户端
│   │   ├── javdb.rs           # 番号查询：经 Jina Reader 读取 JavDB，解析候选、影片资料、预览图与磁力
│   │   ├── hls_proxy.rs       # 本机 127.0.0.1 HLS 代理（Referer/CORS、播放列表重写）
│   │   ├── media_cache.rs     # 封面 / 图集图片缓存：URL 哈希、来源 Cookie/代理、大小上限与统计
│   │   ├── hidden_vault.rs     # 隐藏项目：Argon2id + CHACHA20_POLY1305 加密、恢复码与内存解锁会话
│   │   ├── tray.rs             # 系统托盘菜单、关闭窗口隐藏与 Dock 重新显示
│   │   ├── browser_cookies.rs # Chrome / Edge Cookie 数据库读取（macOS 钥匙串 + Windows 旧版 DPAPI/AES-GCM；只取 X / Instagram）
│   │   ├── browser_cookies/windows.rs # Windows DPAPI 主密钥、winsqlite3 只读快照与 v10 / v11 Cookie 解密
│   │   ├── update.rs          # 更新检查、签名校验、打开安装器、安装包清理
│   │   ├── db.rs               # SQLite 表结构、事务读写、旧 JSON 迁移、快照备份与 SQL 导入导出
│   │   ├── db_tests.rs         # SQLite 持久化、迁移、备份与安全导入导出测试
│   │   └── storage.rs         # 应用数据目录与旧版 JSON 读取（仅一次性迁移）
│   ├── capabilities/default.json
│   ├── icons/
│   ├── tauri.conf.json        # devUrl http://127.0.0.1:1420
│   └── Cargo.toml
├── .github/release-notes.md   # 发布说明（Release 工作流写入草稿）
├── .github/workflows/release.yml # 唯一发布工作流：准备 → 三平台构建 → 发布 → 部署下载页
├── docs/
│   ├── architecture.svg      # 总体架构图（README）
│   ├── preview.png
│   └── release.md             # 发版、在线更新签名与故障排查指南
├── public/demo/               # 在线示例的封面 SVG 与短片（MP4 / HLS）
├── release/vv-0.1.0-macos-arm64.zip # 旧版预构建归档（不含在线更新）
├── package.json
├── pnpm-lock.yaml
├── vite.config.ts
└── LICENSE
```

## 边界

- 不包含账号系统、云同步、自建 HLS 转封装 / DRM 移除或通用来源站点反爬策略。MissAV 的页面访问使用浏览器指纹模拟（wreq Firefox135）和代理；Cloudflare 挑战（包括全部镜像）或站点改版仍可能让它失败。
- 番号查询依赖 Jina Reader 与 JavDB 的页面结构；受地区限制、限流、网络阻塞或站点改版影响时可能失败。它不绕过登录或付费限制；导入的磁力由桌面端 BitTorrent 引擎下载，速度取决于种子健康度、DHT / 公共 tracker 与网络环境，无法保证可下载或达到特定速度。预览图与封面通过第三方图片代理 `wsrv.nl` 加载。
- X 能力覆盖元数据解析、作品图集收集与视频下载；纯图片帖会在详情中展示接口返回的全部原图，可按项目下载全部原图，受限内容可能需要登录 Cookie。Instagram 先由 yt-dlp 解析；纯图片轮播帖（yt-dlp 报 `No video formats found`）会改读 Instagram 网页媒体接口，收集全部原图到 `images`，把首图作为封面并保存标题、作者、正文、年份与标签，详情页展示作品图集，可按项目下载全部原图；该接口通常需要已登录的 Instagram Cookie，并遵循 `instagram` 来源代理。Instagram 视频与白名单站点由 yt-dlp 解析，失败时保留占位记录；有视频时，轮播 / 多条目帖子只解析并下载首个可用视频条目，不整组下载。MissAV 解析不依赖 yt-dlp：页面解析与 HLS 播放通过 Rust 的 wreq 浏览器模拟和本机 HLS 代理，下载经 yt-dlp；页面结构、Cloudflare 验证（镜像也可能被拦）、HLS 地址过期或缺少代理都可能导致失败。X 公开接口与 yt-dlp 提取器可能随平台策略变化而失效，受限内容需要登录 Cookie。Telegram 公开预览受限的频道须在「设置 → Telegram」使用本人账号登录；登录后只读取目标链接指向的单条消息，不合并相册 / 多消息组，也不支持邀请链接、注册、发送消息或自动加入频道；非媒体消息只保留可用文本元数据。MTProto 连接仅支持 SOCKS5 代理。
- 详情内嵌播放和内置播放器的 HLS 地址会先注册到本机 127.0.0.1 临时代理（只允许同 host 子资源、会话只保存在内存、不写盘）；该代理仅服务桌面端 HLS 播放，普通浏览器预览无法绕过 CORS / Referer 限制。图片帖的项目原图下载以项目为单位：详情页只提供「下载项目原图」入口，下载队列中同一项目的原图归为一组、合并显示「已保存 x / y 张」，取消、重试、删除文件与移除任务都作用于整个项目；后端每个原图仍走普通 HTTP 下载（类型为 `gallery` 并带条目 `itemId`），但不会把单张原图写回条目的本地视频路径（不会把条目变成本地视频），整组完成才显示一条完成提示。多张原图的图集下载会在下载目录内创建以项目标题命名的子文件夹（标题中的路径分隔符等非法字符会被替换，过长的标题会截断），单个图集直接保存到下载目录；Instagram CDN 图片 URL 常以 .heic 结尾但实际返回 JPEG，文件名按 .jpg 保存。
- 「图片 / 视频 / GIF / 音频」类型标签依据接口字段、扩展名、编码、尺寸等元数据推断（也保留原有 `#标签`），不是对媒体文件的逐字节探测。
- 设置页的 yt-dlp / ffmpeg 下载需要访问 GitHub；网络受限时可在「网络与代理」设置 `x` 来源的代理。自动下载使用 GitHub Release 公布的 SHA-256 校验值，校验或探测失败不会替换已有工具；浏览器预览不提供下载入口。
- 从浏览器读取 Cookie 支持 macOS 与 Windows 10 1709+ / Windows 11 上的 Chrome / Edge：macOS 依赖系统钥匙串授权与 Chromium `v10` Cookie 格式，Windows 支持旧版 DPAPI 主密钥与 `v10` / `v11` AES-256-GCM Cookie。Windows 新版 App-Bound Encryption（`v20`）不会被绕过，会提示改为手动粘贴；Safari、其它平台或未来加密格式变化也需要手动粘贴。浏览器须已登录对应站点，授权 / 解密失败不会修改已有 Cookie。
- 浏览器预览没有真实磁盘写入、系统目录选择器、代理、真实后端解析、真实下载或图片缓存能力；需要这些能力请运行 Tauri 桌面应用。
- 图片缓存仅桌面端提供，缓存文件是明文、按 URL 哈希命名并位于应用缓存目录；清空缓存或取消收藏 / 隐藏项目不会自动移除已有缓存文件，只有设置页的「清空媒体缓存」会整体删除它们。
- 小站 JSON-LD 和静态 `<video>` 只能覆盖页面实际公开的数据；动态渲染、签名 URL、登录或反爬限制仍可能让解析退回占位记录。
- 全屏查看器与全屏播放器覆盖客户端可视区域，受 WebView 支持的媒体格式限制；图集在首尾之间循环切换。
- 系统托盘后台仅桌面端提供：关闭窗口只是隐藏，进程与下载继续；托盘菜单「退出 VV」或系统退出命令才会结束进程。托盘创建失败时关闭窗口仍直接退出。
- 隐藏锁仅桌面端提供，浏览器预览不显示入口；隐藏密码设置后不能修改，只能通过恢复码重设；恢复码只显示一次，丢失后无法恢复。它把隐藏作为资料库属性加密保存，而不是独立列表；只加密已隐藏条目记录与媒体地址，不加密已下载到磁盘的文件；解锁后内容仍可能在屏幕、内存或系统缓存中出现，应用访问锁屏、自动锁或重启会重新上锁。
- 访问锁是本地应用层保护，除已隐藏条目外不提供资料库或下载文件的加密方案，也不限制同一操作系统账户直接读取应用数据目录。

## License

Apache-2.0，见 [LICENSE](LICENSE)。
