# VV 发布与在线更新指南

本文对应仓库唯一的发布工作流 [`.github/workflows/release.yml`](../.github/workflows/release.yml) 和 Tauri updater 配置，说明桌面版如何从版本提交变成可被已安装客户端发现的正式更新。当前正式版见 [Releases](https://github.com/liwuge/vv/releases/latest)，官网与在线示例见 <https://liwuge.github.io/vv/> 和 <https://liwuge.github.io/vv/demo/>。

## 工作流一图与触发方式

整个流程都在一个名为 **Release** 的工作流里：

```text
准备 Release → macOS arm64 / macOS x64（Matrix: build-macos）+ Windows x64 → 发布 Release → 构建下载页 → 部署下载页
```

它合并了原来分别出现的 `Package desktop apps`、`Publish release` 和 Pages 工作流，不再使用 `workflow_run`，也不再推 `gh-pages` 分支。触发方式如下：

| 触发 | 准备草稿 / 发布 | 三平台构建 | 部署官网 |
| --- | --- | --- | --- |
| push `v*` 标签 | 读取版本号并校验标签，创建或复用草稿，构建成功后自动发布 | 带更新签名，直传 Release 资产 | 发布成功后自动部署 |
| Actions → Release → Run workflow，`publish=false`（默认）且 `deploy_only=false` | 不创建、不发布 | 只验证打包（unsigned，不生成签名更新包；CI 不运行前端与 Rust 测试，也不上传任何资产） | 不部署 |
| 同上，`publish=true` | 用所选分支的 `package.json` 版本走完整发布；已有标签必须指向当前提交 | 带更新签名，直传 Release 资产 | 发布成功后自动部署 |
| 同上，`deploy_only=true` | 不打包、不发 Release | 跳过 | 用 `site_version`（留空时取 `package.json` 版本）对应的已发布 Release 重建官网并部署 |

`deploy_only=true` 优先于其他输入；`publish=true` 和 `deploy_only=true` 同时勾选时只部署。手动发布建议在 `main` 上触发；如果标签 `v<版本>` 不存在，`准备 Release` 创建的草稿会同时创建一个指向当前提交的标签。已被正式发布的版本不会被覆盖，请提升版本号。

## 各任务做了什么

- **准备 Release**（`prepare`）：`node scripts/release-version.mjs` 读取 `package.json` 的版本，并要求 `src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock` 里的 `vv` 包版本全部一致。标签推送要求标签正好是 `v<版本>`；手动发布时若该标签已存在，也要求它指向当前提交。然后使用 [`.github/release-notes.md`](../.github/release-notes.md) 创建草稿 `VV v<版本>`；同标签已有草稿会复用并刷新说明。已正式发布的版本会令任务失败，避免覆盖。任务输出 `version`、`tag` 与 Release 的数值 `release_id`。
- **macOS arm64 / macOS x64**（`build-macos` 矩阵）：两行分别为 `aarch64-apple-darwin` 与 `x86_64-apple-darwin`，都使用 `macos-26-intel`（在 Intel 托管 runner 上交叉编译 arm64，避开 arm64 runner 的排队）。CI 只负责打包，不运行前端检查和 Rust 测试。`tauri-action` 负责构建（`uploadWorkflowArtifacts: false`），每个平台构建成功后由 `node scripts/release-assets.mjs upload` 把该平台的 `.dmg`、更新用 `.app.tar.gz` 与 `.sig` 直接上传到草稿 Release；上传失败或超时会退避重试，并在重试前重新列出资产清单，已成功且摘要一致的资产会跳过。
- **Windows x64**（`build-windows`）：在 `windows-latest` 上以 `x86_64-pc-windows-msvc` 构建并上传 `setup.exe`、`.msi` 及对应 `.sig`；同样只打包，不在 CI 运行测试。`latest.json` 将 `windows-x86_64` 与 `windows-x86_64-nsis` 都指向带 `/UPDATE` 的 NSIS `setup.exe`，`windows-x86_64-msi` 指向 MSI；这个映射由发布任务的清单生成器明确写出。
- **发布 Release**（`publish`）：需要 `prepare`、`build-macos`、`build-windows` 全部成功。它要求草稿 `isDraft=true`，校验 10 个构建资产各恰好一个、均为 `uploaded` 且带 `sha256:` 摘要；然后由 `node scripts/release-assets.mjs manifest --notes-file .github/release-notes.md` 读取四个 `.sig` 统一生成 `latest.json`，用 `jq` 核对 `version`、七个平台条目的 `url` / `signature` 与 `notes` 非空（说明文件存在但 `notes` 为空会让任务失败）；把 `latest.json` 的 SHA-256 追加到 `SHA256SUMS.txt`，经 `scripts/release-assets.mjs upload-files` 上传这两项，再执行 `gh release edit "$TAG" --draft=false --latest=true`。最后验证 `isDraft=false` 且 `releases/latest` 的标签就是它。任一平台失败时草稿保持未发布。
- **构建下载页**（`pages`）：`发布 Release` 成功后运行；或手动 `deploy_only` 运行。执行 `pnpm build:pages`，经 `actions/configure-pages@v5` 后清理本次运行残留的旧 `github-pages` 产物，再用 `actions/upload-pages-artifact@v3` 上传 `dist-pages`。这个任务不能单独触发，也不依赖 `workflow_run`。
- **部署下载页**（`deploy-pages`）：依赖 `pages` 成功。先轮询 Actions API，确认这次运行恰好有一份 `github-pages` 产物，再经 `actions/deploy-pages@v4` 部署到 `github-pages` environment。把上传与部署拆成两个任务，可避开上传刚完成时产物元数据短暂不可见，以及同一运行重跑时同名产物重复；这两个问题都曾让部署步骤报找不到产物或找到多份产物。

三个构建任务（`build-macos` 两行与 `build-windows`）共用 `prepare` 生成的同一个 `release_id` 向草稿 Release 直传各自平台的资产，不经过 Actions Artifacts（`uploadWorkflowArtifacts: false`）。`tauri-action` 只负责打包；上传由 `scripts/release-assets.mjs upload` 完成，API 请求和上传都有超时、退避重试与结果复核，避免单个平台因一次 GitHub API 连接超时使整次发布失败。`latest.json` 不再由各平台并行合并，而是在三个平台全部构建成功后，由发布任务读取四个 `.sig` 一次生成。没有草稿的验证构建（`release_id` 为空）会带 `--config src-tauri/tauri.unsigned.conf.json`，不生成签名更新包，也跳过上传。

> 仓库 Settings → Pages → Source 必须选择 **GitHub Actions**。发布后下载卡片里的版本、体积和 SHA-256 由 `scripts/build-pages.mjs` 从已正式发布的 Release 读取，无需手改 `site/index.html`。

## 一次正式发版需要哪些资产

以版本 `X.Y.Z`（即当前 `package.json` 的版本）为例，构建任务只上传下表中的 10 个构建资产（两个 `.dmg`、两个 `.app.tar.gz` 及 `.sig`、`setup.exe` 及 `.sig`、`msi` 及 `.sig`）。发布任务校验通过后，再生成并上传 `latest.json` 与 `SHA256SUMS.txt`，最终为 12 项。

| 资产 | 用途 |
| --- | --- |
| `vv_X.Y.Z_aarch64.dmg` | macOS Apple Silicon 手动安装 |
| `vv_X.Y.Z_aarch64.app.tar.gz` + `.sig` | macOS Apple Silicon 在线更新包及签名 |
| `vv_X.Y.Z_x64.dmg` | macOS Intel 手动安装 |
| `vv_X.Y.Z_x64.app.tar.gz` + `.sig` | macOS Intel 在线更新包及签名 |
| `vv_X.Y.Z_x64-setup.exe` + `.sig` | Windows x64 NSIS 安装包，同时是在线更新包 |
| `vv_X.Y.Z_x64_en-US.msi` + `.sig` | Windows x64 MSI 安装包（更新包优先使用 NSIS `.exe`） |
| `latest.json` | 客户端检查更新所用的版本、平台下载地址与签名清单 |
| `SHA256SUMS.txt` | 发布任务校验通过后生成的 11 项资产 SHA-256 清单（含 `latest.json`，不含自身） |

`latest.json` 中必须有 `darwin-aarch64`、`darwin-aarch64-app`、`darwin-x86_64`、`darwin-x86_64-app`、`windows-x86_64`、`windows-x86_64-nsis`、`windows-x86_64-msi`，每个条目的 `url` 与 `signature` 都不能为空，`version` 必须等于 `X.Y.Z`。`notes` 保存本版发布说明，客户端更新面板会按小节渲染（支持标题、段落、列表及行内代码 / 粗体等简单 Markdown）。实际文件名以 `tauri.conf.json` 的版本号和 Tauri 打包器输出为准。

## 发布前准备

### 1. 同步版本号和发布说明

把以下四处一起改为同一个版本（例如 `0.1.9`），并运行校验脚本：

- `package.json`
- `src-tauri/tauri.conf.json`
- `src-tauri/Cargo.toml`
- `src-tauri/Cargo.lock`（`vv` 包的 `version`）

```bash
node scripts/release-version.mjs   # 只输出并通过校验时退出 0
```

脚本要求四处完全一致且是合法 semver。安装包和 `latest.json` 的版本取自 `src-tauri/tauri.conf.json`，标签名是 `vX.Y.Z`。同时更新 [`.github/release-notes.md`](../.github/release-notes.md) 为本版说明；它会被直接写入草稿 Release，也会写入 `latest.json` 的 `notes` 供已安装客户端显示，不会自动替换版本号，里面列出的安装包文件名要随版本更新。

本地至少运行：

```bash
corepack pnpm check
cargo fmt --manifest-path src-tauri/Cargo.toml --check
cargo test --manifest-path src-tauri/Cargo.toml --lib --locked
```

### 2. 配置更新签名与 Pages

仓库的 `src-tauri/tauri.conf.json` 已配置更新公钥。请把与之匹配的私钥**内容**保存到 GitHub Secret `TAURI_SIGNING_PRIVATE_KEY`，把私钥密码保存到 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`；GitHub 托管构建机上没有你本地的 `~/.tauri/` 文件，所以 Secret 不能写成文件路径。

如果是从头生成密钥：

```bash
corepack pnpm tauri signer generate -w ~/.tauri/vv-updater.key
```

把生成的 `vv-updater.key.pub` 内容写入 `tauri.conf.json` 的 `plugins.updater.pubkey`，把 `vv-updater.key` 内容与密码写入上述 Secrets。公钥随源码提交；私钥和密码不要提交到仓库，并请离线备份。

签名密钥与 Apple Developer ID / 公证、Windows 代码签名证书是不同层次：前者保护 Tauri 更新包完整性，后者影响系统是否信任安装包来源。当前产物未配置 Apple 公证与 Windows 商业代码签名，系统首次打开时可能需要用户放行；若要正式分发，应另外配置 Apple Developer ID 与 Windows 代码签名证书。

> 密钥轮换需谨慎：已安装的客户端只信任安装包内置的旧公钥。更换公钥后，旧客户端不会自动接受用新密钥签名的更新，通常需要让用户手动安装一次新构建，或继续用旧私钥签署过渡版本。

GitHub 仓库 Settings → Pages → Source 选择 **GitHub Actions**（`actions/deploy-pages` 要求该来源）。不需要 `gh-pages` 分支，也不需要在 Secrets 中配置 Pages token。

> 如果这个仓库以前用 `gh-pages` 分支发布过 Pages，`github-pages` environment 的「Deployment branches and tags」可能只允许 `main` 和 `gh-pages`。标签触发的部署会因此报 `Tag "v0.1.9" is not allowed to deploy to github-pages due to environment protection rules`，尽管 Release 已经发布成功。请在 Settings → Environments → github-pages → Deployment branches and tags 添加 `v*` 标签规则；或执行：
>
> ```bash
> gh api --method POST repos/liwuge/vv/environments/github-pages/deployment-branch-policies -f name='v*' -f type='tag'
> ```
>
> 修改后在同一 Release 运行里重跑失败的「部署下载页」任务即可，不必重新打包。

### 3. 发布官网与在线示例

`pnpm build:pages` 做两件事：

1. 用 `VITE_VV_DEMO=1`、`VV_BASE=/vv/demo/` 构建在线示例 `/vv/demo/`，用 `site/` 生成官网，复制到 `dist-pages/` 并写入 `.nojekyll`；
2. 向 `https://api.github.com/repos/liwuge/vv/releases/tags/v<版本>` 查询**已正式发布**的 Release（拒绝草稿和 prerelease），读取四个安装包的大小与 SHA-256，并把版本号、下载链接、大小、摘要填入 `site/index.html`。

官网模板中的 `%VV_VERSION%`、`%VV_SIZE_*%`、`%VV_SHA_*%` 等占位符会在这一步全部替换；任何 `%VV_` 或 `%SITE_URL%` 未替换都会让脚本失败。本地提前预览可用已发布版本：

```bash
VV_SITE_VERSION=0.1.7 corepack pnpm build:pages   # 把 0.1.7 换成任意已发布版本
corepack pnpm preview:pages                      # http://127.0.0.1:4180/vv/ 与 /vv/demo/
```

省略 `VV_SITE_VERSION` 时取 `package.json` 的版本。因此 `deploy_only` 想重新部署当前版本时，本地版本号应当对应一个已发布的 Release；也可以传入 `site_version`。页面发布任务使用只读 `github.token` 访问公开的已发布 Release；如果 API 限流或失败，脚本会在构建前报错，可以稍后单独 `deploy_only` 重试，不会部署带占位符的页面。

## 发版步骤

1. 修改上述四处版本号、更新 `.github/release-notes.md`，运行 `node scripts/release-version.mjs`。
2. 提交版本号和本次所有改动，推送 `main`。
3. 创建并推送标签（把 `X.Y.Z` 换成实际版本）：

   ```bash
   git tag -a vX.Y.Z -m "VV vX.Y.Z"
   git push origin main
   git push origin vX.Y.Z
   ```

   推送标签就是发版入口；也可以在 Actions → Release → Run workflow 勾选 `publish=true`。只需要提交与推送，不必守着 Actions 等打包完成。
4. 工作流会自动运行 `准备 Release → macOS arm64 / macOS x64 / Windows x64 → 发布 Release → 部署下载页`。只有三个构建任务都成功，才会把草稿 `draft=false`、设为 latest 并部署 Pages；任何一项失败时不会发布半成品。
5. 等它真的发布后（不要求本地等待）复查：

   ```bash
   curl -fsSL https://github.com/liwuge/vv/releases/latest/download/latest.json
   curl -fsSL https://github.com/liwuge/vv/releases/latest/download/SHA256SUMS.txt
   gh release view vX.Y.Z --repo liwuge/vv --json isDraft,isLatest,assets,url
   ```

   `latest.json` 的 `version` 应为 `X.Y.Z`，`SHA256SUMS.txt` 的摘要应与官网下载卡片一致。官网 <https://liwuge.github.io/vv/> 和在线示例 <https://liwuge.github.io/vv/demo/> 应由本次 `pages` 任务更新。

### 手动验证和补部署

- **只验证打包**：Actions → Release → Run workflow，保持 `publish=false`、`deploy_only=false`。它会用 unsigned 配置在三个平台打包；不创建 Release、不上传资产、不部署 Pages。CI 不再运行前端检查或 Rust 测试，因此这一步只验证各平台能打包；发布前仍请在本地运行上面的检查命令。
- **重试失败或继续已有草稿**：若标签构建中只有某个平台因网络/runner 临时失败，先查看日志；同一提交可重跑失败的构建。需要从 Actions 手动触发时，切到该标签对应的提交/标签，勾选 `publish=true`，工作流会复用已有草稿。不要在已有正式版发布后再以 `publish=true`/重新运行全部任务，否则 `准备 Release` 会拒绝覆盖正式版。
- **只补官网（不重新打包）**：

  ```bash
  gh workflow run release.yml --repo liwuge/vv --ref main -f deploy_only=true  # 可另加 -f site_version=0.1.9
  ```

  或在 Actions → Release → Run workflow 勾选 `deploy_only=true`。`site_version` 留空就用 `package.json` 的版本；它必须是已正式发布（不是草稿）的版本。此路径会跳过 `prepare`、三个构建与 `publish`，只运行「构建下载页」和「部署下载页」两个任务。

- **需要重新发布已失败草稿**：先修复代码，提升版本号并推送新标签；如果只是 runner 临时故障，重跑相同提交的失败任务即可。

## 发布后检查清单

- [ ] `准备 Release`、macOS arm64、macOS x64、Windows x64、`发布 Release` 全部为绿色；两个页面任务均为绿色，或已用 `deploy_only` 补部署。
- [ ] Release 不是草稿、`isLatest` 为 true，资产数为 12（10 个构建资产 + `latest.json` + `SHA256SUMS.txt`），`.sig` 文件非空。
- [ ] `latest.json` 的 `version` 等于标签去掉 `v` 的版本；七个平台键的 `url` 与 `signature` 都非空。
- [ ] `https://github.com/liwuge/vv/releases/latest/download/latest.json` 返回 200 和正确版本，`https://github.com/liwuge/vv/releases/latest/download/SHA256SUMS.txt` 与下载卡片一致。
- [ ] 官网与 `/vv/demo/` 已更新：下载卡片的版本、体积和 SHA-256 都为新版本，三组摘要都可复制。
- [ ] 用上一正式版的安装包实测一次「检查更新 → 下载并校验 → 自动打开安装器 → 重启后版本变化」，并确认缓存安装包已被清理。
- [ ] 若这次是首次包含在线更新的版本，在发布说明中提醒更早版本先手动安装一次。

## 失败与回滚

- **某个平台失败、runner 排队超时或上传失败**：草稿保持未发布，`发布 Release`、`构建下载页` 与 `部署下载页` 都会跳过。检查日志后，在同一提交上重跑失败任务或整个 Release 运行；上传器会自动重试超时，并在重跑时跳过已经上传且摘要一致的资产。不要同时重跑同一个平台的多个任务，也不要手动发布只有部分资产的草稿。
- **`Connect Timeout Error` 或 `api.github.com` 超时**：安装包上传已在构建任务内完成，`scripts/release-assets.mjs` 默认对 API 请求和上传做最多 6 次退避重试；可以用 `VV_RELEASE_HTTP_TIMEOUT_MS` / `VV_RELEASE_UPLOAD_TIMEOUT_MS` 调整超时。若重试后仍失败，重跑失败的构建任务即可；脚本会先重新列出 Release 资产，已上传且 SHA-256 一致的不会重复上传。构建任务不生成也不上传 `latest.json`，因此单个平台的网络故障不会写坏其它平台或更新清单。
- **`latest.json` 生成失败或缺少平台条目**：`latest.json` 只在三个平台全部构建成功后由发布任务统一读取四个 `.sig` 生成；先确认草稿里的 10 个构建资产与四个 `.sig` 非空。常见原因是某个平台的更新包或签名没上传成功；重跑失败的构建/上传后，再重跑 `发布 Release`。不要手工拼接清单绕过校验。
- **`准备 Release` 提示已有正式发布**：说明该版本的 Release 已发布，不要覆盖；提升版本号重新走流程。
- **`发布 Release` 失败在资产校验**：在 Actions 日志里看缺哪个文件/哪个摘要异常；退回修复构建或补重试，不要绕过校验手动把草稿设为正式。
- **Release 已发布但官网没更新**：用以上 `deploy_only=true` 只重建下载页。`build:pages` 的 API 请求失败或占位符未替换时会失败退出，不会把坏页面发出去。
- **Release 发布后才发现问题**：先不要删除证据；可将有问题的 Release 标为草稿或删除（同时处理标签），随后发布修复版本。已经下载安装的用户不会被“撤回”自动降级，必要时在发布说明中说明需要手动处理。
- **客户端提示签名无效**：检查 GitHub Secrets 的私钥是否与当前 `plugins.updater.pubkey` 匹配、密码是否正确，以及资产是否来自同一次构建。不要通过关闭签名校验来绕过。
- **`releases/latest` 仍指向旧版**：确认新 Release 不是 draft、不是 prerelease，且发布任务执行了 `--latest=true`。可手动 `gh release edit vX.Y.Z --latest` 后再补部署。
- **旧版本看不到更新**：`v0.1.0` 预构建包没有在线更新模块，必须先手动安装 `v0.1.1` 或更新版本；`v0.1.1` 是第一个带应用内更新的正式构建。

## 网络与存储说明

所有构建任务把安装包直接上传到 Release 资产，不依赖把历史安装包保存在 Actions Artifacts 中；手动验证打包的产物也不会保留为 Artifacts。Release 资产、`.sig`、`latest.json` 与 `SHA256SUMS.txt` 是发布产物，提交到 git 的只有源码、文档和 workflow 配置。旧方案推过的 `gh-pages` 分支和旧草稿不再参与新的发布流程。

如果网络无法直接访问 GitHub，可先修复系统代理或为 git/gh 配置可用代理；这不会影响已经发布到 GitHub 的更新资产。客户端检查更新和下载更新包会遵循 VV 自身的「网络与代理」设置。
