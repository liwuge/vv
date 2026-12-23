# VV 发布与在线更新指南

本文对应仓库当前的 [`.github/workflows/package.yml`](../.github/workflows/package.yml) 和 Tauri updater 配置，说明桌面版如何从版本提交变成可被已安装客户端发现的正式更新。当前正式版是 [`v0.1.3`](https://github.com/liwuge/vv/releases/tag/v0.1.3)。

## 触发方式与产物

| 触发方式 | 更新签名 | 产物去向 | 是否创建 Release |
| --- | --- | --- | --- |
| push 到 `main` | 不生成（使用 `src-tauri/tauri.unsigned.conf.json`） | 该次运行的 Actions Artifacts | 否 |
| Actions 页面手动 `Run workflow` | 不生成（同上，普通快照） | 该次运行的 Actions Artifacts | 否 |
| push `v*` 标签 | 使用仓库 Secrets 中的私钥签名 | **Release**（同时保留 Actions Artifacts） | 是，三平台全部成功后自动发布并设为 latest |

三个矩阵任务分别是 macOS Apple Silicon（在 `macos-15-intel` 上交叉编译 `aarch64-apple-darwin`）、macOS Intel（`x86_64-apple-darwin`）和 Windows x64（`x86_64-pc-windows-msvc`）。每个任务都会先运行 `pnpm check` 和 Rust 库测试，再调用 `tauri-action` 打包。Apple Silicon 采用交叉编译是为了避开托管 arm64 runner 长时间排队；如果 runner 容量暂时不足，重跑对应任务即可，不要把不完整的草稿发布出去。

`tauri-action` 在标签构建中负责：

- 创建或更新 `VV vX.Y.Z` 草稿 Release；
- 把安装包、更新包、`.sig` 签名和 `latest.json` 直接上传到 Release 资产；
- 并行上传时合并 `latest.json`，并用 `retryAttempts: 5` 重试，避免重试覆盖其他平台已经写入的条目；
- 通过 `updaterJsonPreferNsis: true` 让 Windows 更新优先使用带 `/UPDATE` 和自动重启能力的 NSIS `setup.exe`。

三个平台全部成功且标签构建完成后，[`publish-release.yml`](../.github/workflows/publish-release.yml) 会由 `workflow_run` 事件触发：它先确认草稿 Release 中 `latest.json`、两个 `.dmg`、两个 `.app.tar.gz`、`setup.exe`、`msi` 及对应 `.sig` 都在，再通过 GitHub API 将草稿 `draft=false` 并设为 latest。任一平台失败时 `conclusion` 不是 `success`，草稿保持未发布；此时可在 Actions → **Publish release** 查看原因，确认无误后也可以手动执行 `gh release edit`。

## 一次正式发版需要哪些资产

以 `v0.1.3` 为例，草稿 Release 中应包含以下文件（`latest.json` 与 `.sig` 是更新元数据，不是可安装包）：

| 资产 | 用途 |
| --- | --- |
| `vv_0.1.3_aarch64.dmg` | macOS Apple Silicon 手动安装 |
| `vv_0.1.3_aarch64.app.tar.gz` + `.sig` | macOS Apple Silicon 在线更新包及签名 |
| `vv_0.1.3_x64.dmg` | macOS Intel 手动安装 |
| `vv_0.1.3_x64.app.tar.gz` + `.sig` | macOS Intel 在线更新包及签名 |
| `vv_0.1.3_x64-setup.exe` + `.sig` | Windows x64 NSIS 安装包，同时是在线更新包 |
| `vv_0.1.3_x64_en-US.msi` + `.sig` | Windows x64 MSI 安装包 |
| `latest.json` | 客户端检查更新所用的版本、平台下载地址和签名清单 |

实际文件名以 `tauri.conf.json` 的版本号和 Tauri 打包器输出为准；Windows 的 NSIS 与 MSI 会分别生成更新签名。`latest.json` 中的平台键包括 `darwin-aarch64`、`darwin-x86_64`、`windows-x86_64` 及其别名。

## 发布前准备

### 1. 同步版本号

发版前确保以下位置的版本一致，例如都改为 `0.1.3`：

- `package.json`
- `src-tauri/Cargo.toml`
- `src-tauri/tauri.conf.json`
- `src-tauri/Cargo.lock`（运行一次 Cargo 检查或构建后确认没有残留旧版本）

安装包和 `latest.json` 的版本取自 `src-tauri/tauri.conf.json`，标签名使用 `v` 前缀，例如版本 `0.1.3` 对应标签 `v0.1.3`。

本地至少运行：

```bash
corepack pnpm check
cargo fmt --manifest-path src-tauri/Cargo.toml --check
cargo test --manifest-path src-tauri/Cargo.toml --lib
```

### 2. 配置更新签名

当前仓库的 `src-tauri/tauri.conf.json` 已经配置了更新公钥。请把与之匹配的私钥**内容**保存到 GitHub Secret `TAURI_SIGNING_PRIVATE_KEY`，把私钥密码保存到 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`；GitHub 托管的构建机上没有你本地的 `~/.tauri/` 文件，所以不能把 Secret 写成文件路径。

如果是从头生成密钥：

```bash
corepack pnpm tauri signer generate -w ~/.tauri/vv-updater.key
```

将生成的 `vv-updater.key.pub` 内容写入 `tauri.conf.json` 的 `plugins.updater.pubkey`，将 `vv-updater.key` 内容与密码写入上述 Secrets。公钥可以随源码提交；私钥和密码不要提交到仓库，并务必离线备份。

签名密钥与 Apple Developer ID / 公证、Windows 代码签名证书是不同层次：前者保护 Tauri 更新包完整性，后者影响系统是否信任安装包来源。

> 密钥轮换需谨慎：已安装的客户端只信任安装包内置的旧公钥。更换公钥后，旧客户端不会自动接受用新密钥签名的更新，通常需要让用户手动安装一次新构建，或继续用旧私钥签署过渡版本。

## 发版步骤

1. 提交版本号和相关改动，确认工作树干净。
2. 创建并推送标签（示例）：

   ```bash
   git tag -a v0.1.3 -m "VV v0.1.3"
   git push origin main
   git push origin v0.1.3
   ```

3. 打开仓库 **Actions → Package desktop apps**，等待三个平台任务全部成功。标签任务会自动创建或更新草稿 Release `VV v0.1.3`。
4. 三个平台全部成功后，**Publish release** 工作流会自动检查草稿资产（`latest.json`、安装包与 `.sig` 是否齐全），把草稿正式发布并设为 latest，无需人工等待。也可以在 GitHub **Releases** 页面检查草稿：`.sig` 是否非空、`latest.json` 的 `version` 是否等于去掉 `v` 的标签版本、三个平台的 URL 和签名是否都存在。
5. 如果自动发布没有发生（例如某个平台失败后重跑），确认三个平台都成功且资产齐全后，可以手动发布草稿：

   ```bash
   gh release edit v0.1.3 --repo liwuge/vv --draft=false --latest
   ```

6. 发布后验证公开更新入口：

   ```bash
   curl -fsSL https://github.com/liwuge/vv/releases/latest/download/latest.json
   ```

   应返回 JSON，且 `version` 为最新正式版本；`releases/latest` 只指向已发布、非草稿、非 prerelease 的最新 Release。

也可以在发布前通过 API 读取草稿的 `latest.json`（草稿资产需要认证）：

```bash
gh release download v0.1.3 --repo liwuge/vv --pattern latest.json --dir /tmp/vv-release-check --clobber
```

## 发布后检查清单

- [ ] Actions 的三个平台任务都是绿色，日志中能看到签名更新包生成。
- [ ] Release 资产数量与上表一致，`.sig` 文件非空。
- [ ] `latest.json` 的 `version` 与标签一致，`darwin-aarch64`、`darwin-x86_64`、`windows-x86_64` 均有 HTTPS 地址和签名。
- [ ] Publish release 工作流已把 Release 发布并设为 latest，`releases/latest/download/latest.json` 返回 200 和正确版本。
- [ ] 用上一正式版的安装包实测一次「检查更新 → 下载并校验 → 自动打开安装器 → 重启后版本变化」，并确认缓存安装包已被清理。
- [ ] 若这次是首次包含在线更新的版本，在发布说明中提醒更早版本先手动安装一次。

## 失败与回滚

- **某个平台失败或 runner 排队超时**：草稿可能只有部分资产。不要发布草稿；先查看失败任务日志，再重跑失败任务，或修复后移动标签到新提交并重新触发。
- **`latest.json` 缺少平台条目**：通常是某个矩阵任务失败或上传冲突。确认该平台任务成功并重新运行；`tauri-action` 的重试会保留其他平台条目，但仍应人工核对最终 `latest.json`。
- **Release 发布后才发现问题**：先不要删除证据，把有问题版本标记为草稿或删除 Release（同时处理标签），然后发布修复版本。已经下载并安装的用户不会被“撤回”自动降级，必要时在发布说明中说明需要手动处理。
- **客户端提示签名无效**：检查 GitHub Secrets 中的私钥是否与当前 `plugins.updater.pubkey` 匹配、密码是否正确，以及发布资产是否来自同一次构建。不要通过关闭签名校验来绕过。
- **`releases/latest` 仍指向旧版**：确认新 Release 不是 draft、不是 prerelease，并且发布时选择了设为 latest。也可以使用 `gh release edit vX.Y.Z --latest` 重新指定。
- **旧版本看不到更新**：`v0.1.0` 预构建包没有在线更新模块；必须先手动安装 `v0.1.1` 或更新版本。`v0.1.1` 是第一个带应用内更新的正式构建。

## 网络与存储说明

标签构建把安装包直接上传到 Release 资产，不依赖把历史安装包保存在 Actions Artifacts 中；`main` 快照仍可使用 Artifacts 下载。Release 资产、`.sig` 和 `latest.json` 是发布产物，提交到 git 的只有源码、文档和 workflow 配置。

如果网络无法直接访问 GitHub，可先修复系统代理或为 git/gh 配置可用代理；这不会影响已经发布到 GitHub 的更新资产。客户端检查更新和下载更新包会遵循 VV 自身的「网络与代理」设置。
