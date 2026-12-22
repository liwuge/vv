use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter};
use tokio::io::AsyncWriteExt;

use crate::network::build_client;
use crate::storage::data_dir;
use crate::x::{ffmpeg_version, ytdlp_version, XStatus};

pub const TOOL_PROGRESS_EVENT: &str = "x://tool-download";
const TOOLS_DIR: &str = "tools";
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(600);
const CHECKSUM_TIMEOUT: Duration = Duration::from_secs(45);
const PROGRESS_INTERVAL: Duration = Duration::from_millis(120);

const YTDLP_RELEASE: &str = "https://github.com/yt-dlp/yt-dlp/releases/latest/download/";
const FFMPEG_RELEASE: &str =
    "https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1/";
const FFMPEG_DARWIN_ARM64_SHA256: &str =
    "a90e3db6a3fd35f6074b013f948b1aa45b31c6375489d39e572bea3f18336584";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum XTool {
    YtDlp,
    Ffmpeg,
}

impl XTool {
    fn parse(raw: &str) -> Result<Self, String> {
        match raw.trim() {
            "yt-dlp" => Ok(Self::YtDlp),
            "ffmpeg" => Ok(Self::Ffmpeg),
            other => Err(format!(
                "不支持的 X 工具“{other}”，只支持 yt-dlp 或 ffmpeg。"
            )),
        }
    }

    fn id(self) -> &'static str {
        match self {
            Self::YtDlp => "yt-dlp",
            Self::Ffmpeg => "ffmpeg",
        }
    }

    fn executable_name(self) -> &'static str {
        match self {
            Self::YtDlp if cfg!(windows) => "yt-dlp.exe",
            Self::YtDlp => "yt-dlp",
            Self::Ffmpeg if cfg!(windows) => "ffmpeg.exe",
            Self::Ffmpeg => "ffmpeg",
        }
    }
}

/// Serialized to the frontend as `x://tool-download`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct XToolProgressEvent {
    tool: &'static str,
    stage: &'static str,
    downloaded: Option<u64>,
    total: Option<u64>,
    message: Option<String>,
}

/// Prevents two tool installations from racing on the same destination path.
#[derive(Default)]
pub struct XToolsState {
    busy: AtomicBool,
}

struct InstallGuard<'a> {
    busy: &'a AtomicBool,
}

impl Drop for InstallGuard<'_> {
    fn drop(&mut self) {
        self.busy.store(false, Ordering::Release);
    }
}

impl XToolsState {
    fn try_acquire(&self) -> Result<InstallGuard<'_>, String> {
        self.busy
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .map(|_| InstallGuard { busy: &self.busy })
            .map_err(|_| "已有 X 工具正在下载，请等待当前任务完成。".to_string())
    }
}

fn emit_progress(
    app: &AppHandle,
    tool: XTool,
    stage: &'static str,
    downloaded: Option<u64>,
    total: Option<u64>,
    message: Option<String>,
) {
    let _ = app.emit(
        TOOL_PROGRESS_EVENT,
        XToolProgressEvent {
            tool: tool.id(),
            stage,
            downloaded,
            total,
            message,
        },
    );
}

fn unsupported_platform(tool: XTool) -> String {
    format!(
        "当前平台（{} / {}）暂不支持一键下载 {}，请手动安装并填写上方可执行文件路径。",
        std::env::consts::OS,
        std::env::consts::ARCH,
        tool.id()
    )
}

fn ytdlp_asset_for(os: &str, arch: &str) -> Option<&'static str> {
    match (os, arch) {
        ("macos", _) => Some("yt-dlp_macos"),
        ("windows", "x86_64") => Some("yt-dlp.exe"),
        ("windows", "aarch64") => Some("yt-dlp_arm64.exe"),
        ("windows", "x86") => Some("yt-dlp_x86.exe"),
        ("linux", "x86_64") => Some("yt-dlp_linux"),
        ("linux", "aarch64") => Some("yt-dlp_linux_aarch64"),
        _ => None,
    }
}

fn ffmpeg_asset_for(os: &str, arch: &str) -> Option<&'static str> {
    match (os, arch) {
        ("macos", "aarch64") => Some("ffmpeg-darwin-arm64"),
        ("macos", "x86_64") => Some("ffmpeg-darwin-x64"),
        ("linux", "x86_64") => Some("ffmpeg-linux-x64"),
        ("linux", "aarch64") => Some("ffmpeg-linux-arm64"),
        ("linux", "x86") => Some("ffmpeg-linux-ia32"),
        ("linux", "arm") => Some("ffmpeg-linux-arm"),
        ("windows", "x86_64") => Some("ffmpeg-win32-x64"),
        _ => None,
    }
}

fn ffmpeg_sha256_for(asset: &str) -> Option<&'static str> {
    match asset {
        "ffmpeg-darwin-arm64" => Some(FFMPEG_DARWIN_ARM64_SHA256),
        "ffmpeg-darwin-x64" => {
            Some("ebdddc936f61e14049a2d4b549a412b8a40deeff6540e58a9f2a2da9e6b18894")
        }
        "ffmpeg-linux-arm" => {
            Some("0afba4a11110e6e402053e0fc14c33a7eb207d7a588688ae87dba471a0f06c71")
        }
        "ffmpeg-linux-arm64" => {
            Some("6bb182d0d75d23028db82e9e4f723ca69b853d055698486e6984ddb2c06fb8ce")
        }
        "ffmpeg-linux-ia32" => {
            Some("c6472eb993612db72ca50893a34137ba11173e60a1a4c028d4660a3f755d2490")
        }
        "ffmpeg-linux-x64" => {
            Some("e7e7fb30477f717e6f55f9180a70386c62677ef8a4d4d1a5d948f4098aa3eb99")
        }
        "ffmpeg-win32-x64" => {
            Some("04e1307997530f9cf2fe35cba2ca7e8875ca91da02f89d6c7243df819c94ad00")
        }
        _ => None,
    }
}

fn is_sha256_hex(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn parse_sha256sums(text: &str, asset: &str) -> Option<String> {
    for line in text.lines() {
        let mut fields = line.split_whitespace();
        let Some(hash) = fields.next() else {
            continue;
        };
        let Some(name) = fields.next() else {
            continue;
        };
        if name.trim_start_matches('*') == asset && is_sha256_hex(hash) {
            return Some(hash.to_ascii_lowercase());
        }
    }
    None
}

fn hex_encode(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for &byte in bytes {
        out.push(HEX[(byte >> 4) as usize] as char);
        out.push(HEX[(byte & 0x0f) as usize] as char);
    }
    out
}

struct DownloadSpec {
    url: String,
    sha256: String,
}

async fn fetch_sha256sums(client: &reqwest::Client) -> Result<String, String> {
    let url = format!("{YTDLP_RELEASE}SHA2-256SUMS");
    let response = client
        .get(&url)
        .send()
        .await
        .map_err(|error| {
            format!("获取 yt-dlp 校验文件失败：{error}。请检查网络，或检查设置 → 网络与代理 中 X 的代理规则。")
        })?;
    if !response.status().is_success() {
        return Err(format!(
            "获取 yt-dlp 校验文件失败：服务器返回 HTTP {}。",
            response.status()
        ));
    }
    response
        .text()
        .await
        .map_err(|error| format!("读取 yt-dlp 校验文件失败：{error}"))
}

async fn resolve_download_spec(
    checksum_client: &reqwest::Client,
    tool: XTool,
) -> Result<DownloadSpec, String> {
    match tool {
        XTool::YtDlp => {
            let asset = ytdlp_asset_for(std::env::consts::OS, std::env::consts::ARCH)
                .ok_or_else(|| unsupported_platform(tool))?;
            let sums = fetch_sha256sums(checksum_client).await?;
            let sha256 = parse_sha256sums(&sums, asset).ok_or_else(|| {
                format!("官方 SHA2-256SUMS 中没有 {asset} 的校验值，无法安全下载。")
            })?;
            Ok(DownloadSpec {
                url: format!("{YTDLP_RELEASE}{asset}"),
                sha256,
            })
        }
        XTool::Ffmpeg => {
            let asset = ffmpeg_asset_for(std::env::consts::OS, std::env::consts::ARCH)
                .ok_or_else(|| unsupported_platform(tool))?;
            let sha256 = ffmpeg_sha256_for(asset).ok_or_else(|| {
                format!(
                    "当前平台暂不支持一键下载 ffmpeg（缺少可验证的 SHA-256 校验值）。请手动安装 ffmpeg 并在上方填写路径。"
                )
            })?;
            Ok(DownloadSpec {
                url: format!("{FFMPEG_RELEASE}{asset}"),
                sha256: sha256.to_string(),
            })
        }
    }
}

async fn download_to_temp(
    app: &AppHandle,
    client: &reqwest::Client,
    tool: XTool,
    url: &str,
    temp: &Path,
) -> Result<(u64, String), String> {
    let mut response = client
        .get(url)
        .header(reqwest::header::ACCEPT, "application/octet-stream")
        .send()
        .await
        .map_err(|error| {
            format!(
                "下载 {} 失败：{error}。请检查网络，或检查设置 → 网络与代理 中 X 的代理规则。",
                tool.id()
            )
        })?;
    if !response.status().is_success() {
        return Err(format!(
            "下载 {} 失败：服务器返回 HTTP {}。",
            tool.id(),
            response.status()
        ));
    }
    let total = response.content_length().filter(|value| *value > 0);
    let mut file = tokio::fs::File::create(temp)
        .await
        .map_err(|error| format!("无法创建临时下载文件：{error}"))?;
    let mut hasher = Sha256::new();
    let mut downloaded: u64 = 0;
    let mut last_emit = Instant::now();
    emit_progress(app, tool, "downloading", Some(0), total, None);

    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|error| format!("下载 {} 时网络中断：{error}", tool.id()))?
    {
        if chunk.is_empty() {
            continue;
        }
        file.write_all(&chunk)
            .await
            .map_err(|error| format!("写入临时下载文件失败：{error}"))?;
        hasher.update(&chunk[..]);
        downloaded += chunk.len() as u64;
        if last_emit.elapsed() >= PROGRESS_INTERVAL {
            emit_progress(app, tool, "downloading", Some(downloaded), total, None);
            last_emit = Instant::now();
        }
    }
    file.flush()
        .await
        .map_err(|error| format!("写入临时下载文件失败：{error}"))?;
    emit_progress(app, tool, "downloading", Some(downloaded), total, None);
    let digest = hex_encode(&hasher.finalize()[..]);
    Ok((downloaded, digest))
}

#[cfg(unix)]
async fn make_executable(path: &Path) -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt;

    let metadata = tokio::fs::metadata(path)
        .await
        .map_err(|error| format!("无法读取下载文件权限：{error}"))?;
    let mut permissions = metadata.permissions();
    permissions.set_mode(0o755);
    tokio::fs::set_permissions(path, permissions)
        .await
        .map_err(|error| format!("无法设置下载文件的可执行权限：{error}"))
}

#[cfg(not(unix))]
async fn make_executable(_path: &Path) -> Result<(), String> {
    Ok(())
}

async fn probe_version(tool: XTool, path: &Path) -> Option<String> {
    match tool {
        XTool::YtDlp => ytdlp_version(path).await,
        XTool::Ffmpeg => ffmpeg_version(path).await,
    }
}

async fn discard_temp(path: &Path) {
    let _ = tokio::fs::remove_file(path).await;
}

async fn install_tool(app: &AppHandle, tool: XTool) -> Result<XStatus, String> {
    let settings = crate::read_settings(app).await?;
    let checksum_client = build_client(&settings, "x", Some(CHECKSUM_TIMEOUT))?;
    let spec = resolve_download_spec(&checksum_client, tool).await?;
    let client = build_client(&settings, "x", Some(DOWNLOAD_TIMEOUT))?;

    let directory = data_dir(app)?.join(TOOLS_DIR);
    tokio::fs::create_dir_all(&directory)
        .await
        .map_err(|error| format!("无法创建工具目录 {}：{error}", directory.display()))?;
    let target = directory.join(tool.executable_name());
    let temp = directory.join(format!(
        ".{}.{}.download",
        tool.executable_name(),
        uuid::Uuid::new_v4()
    ));

    let (bytes, digest) = match download_to_temp(app, &client, tool, &spec.url, &temp).await {
        Ok(value) => value,
        Err(error) => {
            discard_temp(&temp).await;
            return Err(error);
        }
    };
    emit_progress(app, tool, "verifying", Some(bytes), Some(bytes), None);

    if !digest.eq_ignore_ascii_case(&spec.sha256) {
        discard_temp(&temp).await;
        return Err(format!(
            "{} 的 SHA-256 校验失败（期望 {}，实际 {digest}），已删除下载文件。请稍后重试。",
            tool.id(),
            spec.sha256
        ));
    }
    if let Err(error) = make_executable(&temp).await {
        discard_temp(&temp).await;
        return Err(error);
    }
    if probe_version(tool, &temp).await.is_none() {
        discard_temp(&temp).await;
        return Err(format!(
            "{} 已下载并通过校验，但无法在当前系统运行。请确认系统架构是否匹配，或改用手动安装。",
            tool.id()
        ));
    }
    if let Err(error) = tokio::fs::rename(&temp, &target).await {
        discard_temp(&temp).await;
        return Err(format!(
            "无法启用下载的 {}（{}）：{error}",
            tool.id(),
            target.display()
        ));
    }

    let mut latest = crate::read_settings(app).await?;
    let target_string = target.to_string_lossy().to_string();
    match tool {
        XTool::YtDlp => latest.x_ytdlp_path = target_string.clone(),
        XTool::Ffmpeg => latest.x_ffmpeg_path = target_string.clone(),
    }
    if let Err(error) = crate::write_settings(app, &latest).await {
        return Err(format!(
            "{} 已下载并可用，但保存路径失败：{error}。请手动在设置中填写路径 {}。",
            tool.id(),
            target.display()
        ));
    }

    let status = crate::x::status(app, &latest).await?;
    emit_progress(app, tool, "done", Some(bytes), Some(bytes), None);
    Ok(status)
}

pub async fn download_tool(
    app: &AppHandle,
    state: &XToolsState,
    raw_tool: &str,
) -> Result<XStatus, String> {
    let tool = XTool::parse(raw_tool)?;
    let _guard = state.try_acquire()?;
    emit_progress(app, tool, "starting", None, None, None);
    let result = install_tool(app, tool).await;
    if let Err(error) = &result {
        emit_progress(app, tool, "error", None, None, Some(error.clone()));
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hashes_known_content() {
        assert_eq!(
            hex_encode(&Sha256::digest(b"")[..]),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
    }

    #[test]
    fn parses_sha256sums_for_requested_asset() {
        let digest_a = "a".repeat(64);
        let digest_b = "b".repeat(64);
        let text = format!("{digest_a}  yt-dlp_macos\n{digest_b}  yt-dlp.exe\n");
        assert_eq!(
            parse_sha256sums(&text, "yt-dlp_macos"),
            Some(digest_a.clone())
        );
        assert_eq!(parse_sha256sums(&text, "yt-dlp.exe"), Some(digest_b));
        assert_eq!(parse_sha256sums(&text, "yt-dlp_linux"), None);
        assert_eq!(
            parse_sha256sums(&format!("{digest_a}  *yt-dlp_macos\n"), "yt-dlp_macos"),
            Some(digest_a)
        );
        assert_eq!(
            parse_sha256sums("not-a-hash  yt-dlp_macos\n", "yt-dlp_macos"),
            None
        );
    }

    #[test]
    fn selects_assets_per_platform() {
        assert_eq!(ytdlp_asset_for("macos", "aarch64"), Some("yt-dlp_macos"));
        assert_eq!(ytdlp_asset_for("macos", "x86_64"), Some("yt-dlp_macos"));
        assert_eq!(ytdlp_asset_for("windows", "x86_64"), Some("yt-dlp.exe"));
        assert_eq!(
            ytdlp_asset_for("windows", "aarch64"),
            Some("yt-dlp_arm64.exe")
        );
        assert_eq!(ytdlp_asset_for("linux", "x86_64"), Some("yt-dlp_linux"));
        assert_eq!(
            ytdlp_asset_for("linux", "aarch64"),
            Some("yt-dlp_linux_aarch64")
        );
        assert_eq!(ytdlp_asset_for("plan9", "mips"), None);
        assert_eq!(
            ffmpeg_asset_for("macos", "aarch64"),
            Some("ffmpeg-darwin-arm64")
        );
        assert_eq!(
            ffmpeg_asset_for("windows", "x86_64"),
            Some("ffmpeg-win32-x64")
        );
        assert_eq!(ffmpeg_asset_for("plan9", "mips"), None);
        assert!(is_sha256_hex(FFMPEG_DARWIN_ARM64_SHA256));
    }

    #[test]
    fn every_supported_ffmpeg_asset_has_a_sha256_digest() {
        let supported = [
            ("macos", "aarch64"),
            ("macos", "x86_64"),
            ("linux", "x86_64"),
            ("linux", "aarch64"),
            ("linux", "x86"),
            ("linux", "arm"),
            ("windows", "x86_64"),
        ];
        for (os, arch) in supported {
            let asset = ffmpeg_asset_for(os, arch).expect("asset should be supported");
            let digest = ffmpeg_sha256_for(asset).expect("asset should have a digest");
            assert!(is_sha256_hex(digest), "{asset} has an invalid digest");
        }
        assert_eq!(ffmpeg_sha256_for("ffmpeg-darwin-arm64").is_some(), true);
        assert_eq!(ffmpeg_sha256_for("unknown-asset"), None);
    }

    #[test]
    fn parses_only_supported_tool_ids() {
        assert_eq!(XTool::parse("yt-dlp").unwrap(), XTool::YtDlp);
        assert_eq!(XTool::parse(" ffmpeg ").unwrap(), XTool::Ffmpeg);
        assert!(XTool::parse("rm -rf").is_err());
    }

    #[test]
    fn tool_state_prevents_overlapping_installs() {
        let state = XToolsState::default();
        let guard = state.try_acquire().expect("first install should acquire");
        assert!(state.try_acquire().is_err());
        drop(guard);
        assert!(state.try_acquire().is_ok());
    }

    #[test]
    fn progress_event_serializes_as_camel_case() {
        let value = serde_json::to_value(XToolProgressEvent {
            tool: "yt-dlp",
            stage: "downloading",
            downloaded: Some(10),
            total: Some(100),
            message: None,
        })
        .unwrap();
        assert_eq!(value["tool"], "yt-dlp");
        assert_eq!(value["stage"], "downloading");
        assert_eq!(value["downloaded"], 10);
        assert_eq!(value["total"], 100);
        assert!(value["message"].is_null());
    }
}
