use std::env;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use chrono::Datelike;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::AppHandle;
use tokio::process::Command;

use crate::models::{AppSettings, ResolveResult};
use crate::network::{effective_proxy, ProxyChoice};
use crate::storage::data_dir;

pub const COOKIE_JAR_FILE: &str = "x_cookies.txt";
const YTDLP_PARSE_TIMEOUT: Duration = Duration::from_secs(90);
// The standalone yt-dlp build is a Python-packed binary; a cold `--version`
// takes several seconds (6-7s observed inside the app bundle, sometimes more),
// so the old 8s deadline could make a correctly installed binary look broken.
const YTDLP_VERSION_TIMEOUT: Duration = Duration::from_secs(30);
pub const PROGRESS_PREFIX: &str = "VVPROGRESS ";

/// Summary shown in the settings dialog.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct XStatus {
    pub cookie_saved: bool,
    pub cookie_count: usize,
    pub has_auth_token: bool,
    pub has_ct0: bool,
    pub ytdlp_available: bool,
    pub ytdlp_path: String,
    pub ytdlp_version: Option<String>,
    pub ffmpeg_available: bool,
    pub ffmpeg_path: String,
    pub ffmpeg_version: Option<String>,
}

/// A parsed cookie in the shape required to write a Netscape cookie jar.
#[derive(Debug, Clone, PartialEq, Eq)]
struct XCookie {
    domain: String,
    include_subdomains: bool,
    path: String,
    secure: bool,
    expires: i64,
    name: String,
    value: String,
    http_only: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct CookieInfo {
    pub count: usize,
    pub has_auth_token: bool,
    pub has_ct0: bool,
}

pub fn cookie_jar_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(data_dir(app)?.join(COOKIE_JAR_FILE))
}

fn x_domain_allowed(domain: &str) -> bool {
    let lowered = domain
        .trim()
        .trim_start_matches("#HttpOnly_")
        .trim_start_matches('.')
        .to_ascii_lowercase();
    lowered == "x.com"
        || lowered == "twitter.com"
        || lowered.ends_with(".x.com")
        || lowered.ends_with(".twitter.com")
}

fn cookie_from_json(item: &Value) -> Option<XCookie> {
    let name = item.get("name")?.as_str()?.trim().to_string();
    let value = item.get("value")?.as_str()?.trim().to_string();
    if name.is_empty() || value.is_empty() {
        return None;
    }
    let domain_raw = item
        .get("domain")
        .and_then(Value::as_str)
        .filter(|domain| !domain.trim().is_empty())
        .unwrap_or(".x.com");
    if !x_domain_allowed(domain_raw) {
        return None;
    }
    let host_only = item
        .get("hostOnly")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let clean_domain = domain_raw
        .trim()
        .trim_start_matches("#HttpOnly_")
        .trim_start_matches('.')
        .to_ascii_lowercase();
    let include_subdomains = !host_only;
    let domain = if include_subdomains {
        format!(".{clean_domain}")
    } else {
        clean_domain
    };
    let path = item
        .get("path")
        .and_then(Value::as_str)
        .filter(|path| !path.trim().is_empty())
        .unwrap_or("/")
        .to_string();
    let secure = item.get("secure").and_then(Value::as_bool).unwrap_or(true);
    let http_only = item
        .get("httpOnly")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let expires = match item.get("expirationDate") {
        Some(Value::Number(number)) => number.as_f64().unwrap_or(0.0).max(0.0) as i64,
        Some(Value::String(text)) => text.trim().parse::<f64>().unwrap_or(0.0).max(0.0) as i64,
        _ => 0,
    };
    Some(XCookie {
        domain,
        include_subdomains,
        path,
        secure,
        expires,
        name,
        value,
        http_only,
    })
}

fn parse_netscape_cookies(text: &str) -> Vec<XCookie> {
    let mut cookies = Vec::new();
    for line in text.lines() {
        let line = line.trim_end_matches('\r');
        if line.trim().is_empty() {
            continue;
        }
        let (http_only, body) = match line.strip_prefix("#HttpOnly_") {
            Some(rest) => (true, rest),
            None => {
                if line.starts_with('#') {
                    continue;
                }
                (false, line)
            }
        };
        let parts: Vec<&str> = body.splitn(7, '\t').collect();
        if parts.len() < 7 {
            continue;
        }
        let domain = parts[0].trim();
        if !x_domain_allowed(domain) {
            continue;
        }
        let include_subdomains = parts[1].trim().eq_ignore_ascii_case("TRUE");
        let path = if parts[2].trim().is_empty() {
            "/"
        } else {
            parts[2].trim()
        };
        let secure = parts[3].trim().eq_ignore_ascii_case("TRUE");
        let expires = parts[4].trim().parse::<i64>().unwrap_or(0);
        let clean_domain = domain.trim_start_matches('.').to_ascii_lowercase();
        let normalized = if include_subdomains {
            format!(".{clean_domain}")
        } else {
            clean_domain
        };
        cookies.push(XCookie {
            domain: normalized,
            include_subdomains,
            path: path.to_string(),
            secure,
            expires,
            name: parts[5].to_string(),
            value: parts[6].to_string(),
            http_only,
        });
    }
    cookies
}

fn parse_cookie_header(text: &str) -> Vec<XCookie> {
    let mut cookies = Vec::new();
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let line = line
            .strip_prefix("Cookie:")
            .or_else(|| line.strip_prefix("cookie:"))
            .unwrap_or(line)
            .trim();
        for pair in line.split(';') {
            let Some((name, value)) = pair.split_once('=') else {
                continue;
            };
            let name = name.trim();
            let value = value.trim();
            if name.is_empty() || value.is_empty() {
                continue;
            }
            cookies.push(XCookie {
                domain: ".x.com".into(),
                include_subdomains: true,
                path: "/".into(),
                secure: true,
                expires: 0,
                name: name.to_string(),
                value: value.to_string(),
                http_only: false,
            });
        }
    }
    cookies
}

/// Parse the supported cookie import formats: Cookie-Editor JSON (array or a
/// cookies wrapper object), a raw Cookie request header, or a Netscape cookie file.
fn parse_cookie_input(input: &str) -> Result<Vec<XCookie>, String> {
    let trimmed = input.trim().trim_start_matches('\u{feff}');
    if trimmed.is_empty() {
        return Err(
            "请粘贴 X Cookie：支持 Cookie-Editor 导出的 JSON、Cookie 请求头，或 Netscape Cookie 文件。"
                .into(),
        );
    }
    if trimmed.starts_with('[') || trimmed.starts_with('{') {
        let value: Value = serde_json::from_str(trimmed)
            .map_err(|error| format!("Cookie JSON 解析失败：{error}"))?;
        let items = value
            .as_array()
            .or_else(|| value.get("cookies").and_then(Value::as_array))
            .ok_or_else(|| "Cookie JSON 中缺少 cookies 数组".to_string())?;
        return Ok(items.iter().filter_map(cookie_from_json).collect());
    }
    if trimmed.contains('\t') {
        let cookies = parse_netscape_cookies(trimmed);
        if !cookies.is_empty() {
            return Ok(cookies);
        }
    }
    Ok(parse_cookie_header(trimmed))
}

fn finalize_cookies(cookies: Vec<XCookie>) -> Result<Vec<XCookie>, String> {
    let mut result: Vec<XCookie> = Vec::new();
    for mut cookie in cookies {
        cookie.name = cookie.name.trim().to_string();
        cookie.value = cookie.value.trim().to_string();
        if cookie.name.is_empty() || cookie.value.is_empty() {
            continue;
        }
        if cookie
            .name
            .chars()
            .any(|c| matches!(c, '=' | ';' | '\t' | '\r' | '\n'))
        {
            continue;
        }
        if cookie.value.contains('\t') || cookie.value.contains('\r') || cookie.value.contains('\n')
        {
            continue;
        }
        let domain = cookie
            .domain
            .trim()
            .trim_start_matches('.')
            .to_ascii_lowercase();
        if !x_domain_allowed(&domain) {
            continue;
        }
        cookie.domain = if cookie.include_subdomains {
            format!(".{domain}")
        } else {
            domain
        };
        cookie.path = if cookie.path.trim().is_empty() {
            "/".into()
        } else {
            cookie.path.trim().to_string()
        };
        result.retain(|existing| {
            !(existing.name == cookie.name
                && existing.domain == cookie.domain
                && existing.path == cookie.path)
        });
        result.push(cookie);
    }
    if result.is_empty() {
        Err(
            "没有找到有效的 x.com / twitter.com Cookie。请粘贴 Cookie-Editor 导出的 JSON、Cookie 请求头，或 Netscape Cookie 文件。"
                .into(),
        )
    } else {
        Ok(result)
    }
}

fn format_netscape_cookie(cookie: &XCookie) -> String {
    let domain = if cookie.http_only {
        format!("#HttpOnly_{}", cookie.domain)
    } else {
        cookie.domain.clone()
    };
    format!(
        "{}\t{}\t{}\t{}\t{}\t{}\t{}",
        domain,
        if cookie.include_subdomains {
            "TRUE"
        } else {
            "FALSE"
        },
        cookie.path,
        if cookie.secure { "TRUE" } else { "FALSE" },
        cookie.expires,
        cookie.name,
        cookie.value
    )
}

fn preserved_cookie_lines(jar: &Path) -> Vec<String> {
    let Ok(existing) = std::fs::read_to_string(jar) else {
        return Vec::new();
    };
    existing
        .lines()
        .filter_map(|line| {
            let trimmed = line.trim();
            if trimmed.is_empty()
                || (trimmed.starts_with('#') && !trimmed.starts_with("#HttpOnly_"))
            {
                return None;
            }
            let body = trimmed.strip_prefix("#HttpOnly_").unwrap_or(trimmed);
            let domain = body.split('\t').next().unwrap_or("");
            if x_domain_allowed(domain) {
                None
            } else {
                Some(line.to_string())
            }
        })
        .collect()
}

fn write_cookie_jar(jar: &Path, content: &str) -> Result<(), String> {
    if let Some(parent) = jar.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent)
                .map_err(|error| format!("无法创建 X Cookie 目录：{error}"))?;
        }
    }
    std::fs::write(jar, content).map_err(|error| format!("无法保存 X Cookie：{error}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if let Ok(metadata) = std::fs::metadata(jar) {
            let mut permissions = metadata.permissions();
            permissions.set_mode(0o600);
            let _ = std::fs::set_permissions(jar, permissions);
        }
    }
    Ok(())
}

pub fn save_cookies(jar: &Path, input: &str) -> Result<usize, String> {
    let cookies = finalize_cookies(parse_cookie_input(input)?)?;
    let preserved = preserved_cookie_lines(jar);
    let mut content = String::from(
        "# Netscape HTTP Cookie File\n# Generated by VV for X/Twitter. Keep this file private.\n\n",
    );
    for cookie in &cookies {
        content.push_str(&format_netscape_cookie(cookie));
        content.push('\n');
    }
    if !preserved.is_empty() {
        content.push('\n');
        for line in preserved {
            content.push_str(&line);
            content.push('\n');
        }
    }
    write_cookie_jar(jar, &content)?;
    Ok(cookies.len())
}

pub fn clear_cookies(jar: &Path) -> Result<(), String> {
    match std::fs::remove_file(jar) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(format!("无法清除 X Cookie：{error}")),
    }
}

pub fn cookie_info(jar: &Path) -> CookieInfo {
    let Ok(text) = std::fs::read_to_string(jar) else {
        return CookieInfo::default();
    };
    let cookies = parse_netscape_cookies(&text);
    CookieInfo {
        count: cookies.len(),
        has_auth_token: cookies
            .iter()
            .any(|cookie| cookie.name == "auth_token" && !cookie.value.is_empty()),
        has_ct0: cookies
            .iter()
            .any(|cookie| cookie.name == "ct0" && !cookie.value.is_empty()),
    }
}

fn expand_tilde(raw: &str) -> PathBuf {
    if raw == "~" {
        return home_dir().unwrap_or_else(|| PathBuf::from(raw));
    }
    if let Some(rest) = raw.strip_prefix("~/") {
        if let Some(home) = home_dir() {
            return home.join(rest);
        }
    }
    PathBuf::from(raw)
}

fn home_dir() -> Option<PathBuf> {
    env::var_os("HOME")
        .or_else(|| env::var_os("USERPROFILE"))
        .map(PathBuf::from)
}

fn executable_names(base: &str) -> Vec<String> {
    if cfg!(windows) {
        vec![format!("{base}.exe"), base.to_string()]
    } else {
        vec![base.to_string()]
    }
}

fn find_in_path(program: &str) -> Option<PathBuf> {
    let path = env::var_os("PATH")?;
    for directory in env::split_paths(&path) {
        if directory.as_os_str().is_empty() {
            continue;
        }
        for name in executable_names(program) {
            let candidate = directory.join(&name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

/// Locate yt-dlp. An explicitly configured path wins (and disables auto
/// detection when it is wrong so a typo is visible instead of silently ignored).
pub fn find_ytdlp(settings: &AppSettings) -> Option<PathBuf> {
    let configured = settings.x_ytdlp_path.trim();
    if !configured.is_empty() {
        let candidate = expand_tilde(configured);
        if candidate.is_file() {
            return Some(candidate);
        }
        if candidate.is_dir() {
            for name in executable_names("yt-dlp") {
                let child = candidate.join(name);
                if child.is_file() {
                    return Some(child);
                }
            }
        }
        return None;
    }
    if let Some(found) = find_in_path("yt-dlp") {
        return Some(found);
    }
    let mut candidates: Vec<PathBuf> = vec![
        PathBuf::from("/opt/homebrew/bin/yt-dlp"),
        PathBuf::from("/usr/local/bin/yt-dlp"),
        PathBuf::from("/usr/bin/yt-dlp"),
    ];
    if let Some(home) = home_dir() {
        candidates.push(home.join(".local/bin/yt-dlp"));
        candidates.push(home.join(".pyenv/shims/yt-dlp"));
    }
    candidates.into_iter().find(|candidate| candidate.is_file())
}

pub fn find_ffmpeg(settings: &AppSettings, ytdlp: Option<&Path>) -> Option<PathBuf> {
    let configured = settings.x_ffmpeg_path.trim();
    if !configured.is_empty() {
        let candidate = expand_tilde(configured);
        if candidate.is_file() {
            return Some(candidate);
        }
        if candidate.is_dir() {
            for name in executable_names("ffmpeg") {
                let child = candidate.join(name);
                if child.is_file() {
                    return Some(child);
                }
            }
        }
        return None;
    }
    if let Some(directory) = ytdlp.and_then(Path::parent) {
        for name in executable_names("ffmpeg") {
            let candidate = directory.join(name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    if let Some(found) = find_in_path("ffmpeg") {
        return Some(found);
    }
    let mut candidates: Vec<PathBuf> = vec![
        PathBuf::from("/opt/homebrew/bin/ffmpeg"),
        PathBuf::from("/usr/local/bin/ffmpeg"),
        PathBuf::from("/usr/bin/ffmpeg"),
    ];
    if let Some(home) = home_dir() {
        candidates.push(home.join(".local/bin/ffmpeg"));
    }
    candidates.into_iter().find(|candidate| candidate.is_file())
}

pub(crate) async fn ytdlp_version(exe: &Path) -> Option<String> {
    let mut command = Command::new(exe);
    command
        .arg("--version")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    let output = tokio::time::timeout(YTDLP_VERSION_TIMEOUT, command.output())
        .await
        .ok()?
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout);
    text.lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .map(str::to_string)
}

pub(crate) async fn ffmpeg_version(exe: &Path) -> Option<String> {
    let mut command = Command::new(exe);
    command
        .arg("-version")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    let output = tokio::time::timeout(YTDLP_VERSION_TIMEOUT, command.output())
        .await
        .ok()?
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout);
    let first = text.lines().map(str::trim).find(|line| !line.is_empty())?;
    let after = first
        .split_once("version ")
        .map(|(_, rest)| rest)
        .unwrap_or(first);
    after
        .split_whitespace()
        .next()
        .map(|value| value.trim_end_matches(',').to_string())
        .filter(|value| !value.is_empty())
}

pub async fn status(app: &AppHandle, settings: &AppSettings) -> Result<XStatus, String> {
    let jar = cookie_jar_path(app)?;
    let info = cookie_info(&jar);
    let ytdlp = find_ytdlp(settings);
    let ytdlp_path = ytdlp
        .as_ref()
        .map(|path| path.to_string_lossy().to_string())
        .unwrap_or_else(|| settings.x_ytdlp_path.trim().to_string());
    let version = match ytdlp.as_ref() {
        Some(path) => ytdlp_version(path).await,
        None => None,
    };
    let ffmpeg = find_ffmpeg(settings, ytdlp.as_deref());
    let ffmpeg_path = ffmpeg
        .as_ref()
        .map(|path| path.to_string_lossy().to_string())
        .unwrap_or_else(|| settings.x_ffmpeg_path.trim().to_string());
    let ffmpeg_ver = match ffmpeg.as_ref() {
        Some(path) => ffmpeg_version(path).await,
        None => None,
    };
    Ok(XStatus {
        cookie_saved: info.count > 0,
        cookie_count: info.count,
        has_auth_token: info.has_auth_token,
        has_ct0: info.has_ct0,
        ytdlp_available: ytdlp.is_some(),
        ytdlp_path,
        ytdlp_version: version,
        ffmpeg_available: ffmpeg.is_some(),
        ffmpeg_path,
        ffmpeg_version: ffmpeg_ver,
    })
}

fn status_id_from_url(url: &url::Url) -> Option<String> {
    let segments: Vec<&str> = url
        .path_segments()?
        .filter(|segment| !segment.is_empty())
        .collect();
    let index = segments.iter().position(|segment| {
        segment.eq_ignore_ascii_case("status") || segment.eq_ignore_ascii_case("statuses")
    })?;
    let id = segments.get(index + 1)?;
    ((1..=25).contains(&id.len()) && id.chars().all(|c| c.is_ascii_digit()))
        .then(|| (*id).to_string())
}

pub fn canonical_x_status_url(raw: &str) -> Option<String> {
    let url = url::Url::parse(raw.trim()).ok()?;
    let id = status_id_from_url(&url)?;
    Some(format!("https://x.com/i/status/{id}"))
}

/// Whether a link names an individual X/Twitter post. Only links that carry a
/// usable status id qualify, so a bare profile URL is not accepted.
pub fn is_x_status_url(raw: &str) -> bool {
    let Ok(url) = url::Url::parse(raw.trim()) else {
        return false;
    };
    if !matches!(url.scheme(), "http" | "https") {
        return false;
    }
    let Some(host) = url.host_str() else {
        return false;
    };
    let host = host.to_ascii_lowercase();
    let allowed_host = [
        "x.com",
        "twitter.com",
        "fxtwitter.com",
        "vxtwitter.com",
        "fixupx.com",
    ]
    .iter()
    .any(|base| host == *base || host.ends_with(&format!(".{base}")));
    allowed_host && status_id_from_url(&url).is_some()
}

fn append_proxy_args(command: &mut Command, settings: &AppSettings) {
    match effective_proxy(settings, "x") {
        Ok(ProxyChoice::Explicit(url)) => {
            command.arg("--proxy").arg(url);
        }
        Ok(ProxyChoice::Direct) => {
            // An empty --proxy forces yt-dlp to connect directly instead of
            // inheriting HTTP(S)_PROXY from the environment.
            command.arg("--proxy").arg("");
        }
        _ => {}
    }
}

fn build_resolve_command(
    exe: &Path,
    settings: &AppSettings,
    cookie_jar: Option<&Path>,
    target: &str,
) -> Command {
    let mut command = Command::new(exe);
    command.args([
        "--ignore-config",
        "--no-warnings",
        "--skip-download",
        "--dump-single-json",
        "--no-playlist",
        "--socket-timeout",
        "30",
    ]);
    if let Some(jar) = cookie_jar {
        if jar.is_file() {
            command.arg("--cookies").arg(jar);
        }
    }
    append_proxy_args(&mut command, settings);
    command.arg(target);
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    command
}

pub(crate) fn build_download_command(
    exe: &Path,
    settings: &AppSettings,
    cookie_jar: Option<&Path>,
    target: &str,
    work_dir: &Path,
    has_ffmpeg: bool,
) -> Command {
    let mut command = Command::new(exe);
    command.args([
        "--ignore-config",
        "--no-warnings",
        "--newline",
        "--no-playlist",
        "--socket-timeout",
        "30",
        "--retries",
        "3",
        "--fragment-retries",
        "3",
    ]);
    command.arg("--progress-template").arg(format!(
        "download:{PROGRESS_PREFIX}%(progress.downloaded_bytes)s %(progress.total_bytes)s %(progress.total_bytes_estimate)s %(progress.speed)s"
    ));
    command.arg("--merge-output-format").arg("mp4");
    command.arg("--format").arg(if has_ffmpeg {
        "bv*+ba/b"
    } else {
        "best[vcodec!=none][acodec!=none]/best"
    });
    command.arg("--output").arg("vv-media.%(ext)s");
    if let Some(jar) = cookie_jar {
        if jar.is_file() {
            command.arg("--cookies").arg(jar);
        }
    }
    append_proxy_args(&mut command, settings);
    command.arg(target);
    command
        .current_dir(work_dir)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    command
}

fn truncate_chars(text: &str, limit: usize) -> String {
    if text.chars().count() <= limit {
        return text.to_string();
    }
    let mut shortened: String = text.chars().take(limit).collect();
    shortened.push('…');
    shortened
}

pub(crate) fn clean_ytdlp_error(stderr: &str) -> String {
    let lines: Vec<&str> = stderr
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect();
    let error_line = lines
        .iter()
        .rev()
        .find(|line| line.starts_with("ERROR:"))
        .copied()
        .or_else(|| lines.last().copied())
        .unwrap_or("yt-dlp 执行失败");
    let mut message = error_line.trim_start_matches("ERROR:").trim().to_string();
    let lower = message.to_ascii_lowercase();
    if lower.contains("no video could be found in this tweet") {
        message = "该 X 帖子没有可下载的视频（可能是纯文字、图片或受限内容）".into();
    } else if lower.contains("ffmpeg") && lower.contains("not installed") {
        message = "yt-dlp 需要 ffmpeg 来合并音视频，请先安装 ffmpeg".into();
    } else if lower.contains("requested format is not available") {
        message = "没有找到可直接下载的格式（可安装 ffmpeg 后重试）".into();
    } else if lower.contains("login")
        || lower.contains("cookies")
        || lower.contains("sign in")
        || lower.contains("private")
    {
        message = format!("X 可能需要登录 Cookie，或该帖子不可见（{message}）");
    }
    truncate_chars(&message, 400)
}

fn number_i64(value: Option<&Value>) -> Option<i64> {
    let value = value?;
    value
        .as_i64()
        .or_else(|| value.as_f64().map(|number| number as i64))
}

fn year_from_timestamp(seconds: i64) -> Option<i64> {
    chrono::DateTime::<chrono::Utc>::from_timestamp(seconds, 0).map(|date| date.year() as i64)
}

fn select_ytdlp_entry(value: &Value) -> Option<&Value> {
    if value.get("formats").is_some() || value.get("url").is_some() {
        return Some(value);
    }
    let entries = value.get("entries")?.as_array()?;
    entries
        .iter()
        .find(|entry| entry.get("formats").is_some() || entry.get("url").is_some())
}

type FormatPick = Option<(u64, f64, String)>;

fn consider_format(pick: &mut FormatPick, height: u64, bitrate: f64, url: &str) {
    match pick {
        Some((best_height, best_bitrate, _))
            if (height, bitrate) <= (*best_height, *best_bitrate) => {}
        _ => *pick = Some((height, bitrate, url.to_string())),
    }
}

/// Pick the best direct (non-HLS) muxed file, best video-only file and best
/// HLS stream from yt-dlp's format list.
fn select_ytdlp_format_urls(info: &Value) -> (Option<String>, Option<String>, Option<String>) {
    let mut muxed: FormatPick = None;
    let mut video_only: FormatPick = None;
    let mut hls: FormatPick = None;
    let mut saw_video = false;
    if let Some(formats) = info.get("formats").and_then(Value::as_array) {
        for format in formats {
            let Some(url) = format
                .get("url")
                .and_then(Value::as_str)
                .filter(|url| !url.is_empty())
            else {
                continue;
            };
            let extension = format
                .get("ext")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let protocol = format
                .get("protocol")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let height = format.get("height").and_then(Value::as_u64).unwrap_or(0);
            let bitrate = format
                .get("tbr")
                .and_then(Value::as_f64)
                .or_else(|| format.get("bitrate").and_then(Value::as_f64))
                .unwrap_or(0.0);
            let vcodec = format.get("vcodec").and_then(Value::as_str);
            let acodec = format.get("acodec").and_then(Value::as_str);
            let has_video = match vcodec {
                Some(codec) => codec != "none",
                None => height > 0 || matches!(extension, "mp4" | "webm" | "mov" | "mkv" | "m4v"),
            };
            let has_audio = match acodec {
                Some(codec) => codec != "none",
                None => false,
            };
            if !has_video {
                continue;
            }
            saw_video = true;
            let is_hls = protocol.contains("m3u8")
                || extension.eq_ignore_ascii_case("m3u8")
                || url.split('?').next().unwrap_or(url).ends_with(".m3u8");
            if is_hls {
                consider_format(&mut hls, height, bitrate, url);
            } else if has_audio {
                consider_format(&mut muxed, height, bitrate, url);
            } else {
                consider_format(&mut video_only, height, bitrate, url);
            }
        }
    }
    if !saw_video {
        if let Some(url) = info
            .get("url")
            .and_then(Value::as_str)
            .filter(|url| !url.is_empty())
        {
            let is_hls = url.split('?').next().unwrap_or(url).ends_with(".m3u8");
            if is_hls {
                consider_format(&mut hls, 0, 0.0, url);
            } else {
                consider_format(&mut muxed, 0, 0.0, url);
            }
        }
    }
    (
        muxed.map(|(_, _, url)| url),
        video_only.map(|(_, _, url)| url),
        hls.map(|(_, _, url)| url),
    )
}

/// Convert a yt-dlp JSON dump payload for a tweet into ResolveResult.
pub fn parse_ytdlp_info(
    value: &Value,
    input: &str,
    fallback_title: &str,
) -> Result<ResolveResult, String> {
    let info =
        select_ytdlp_entry(value).ok_or_else(|| "yt-dlp 没有返回可用的帖子内容".to_string())?;
    if let Some(error) = info
        .get("error")
        .and_then(Value::as_str)
        .filter(|error| !error.trim().is_empty())
    {
        return Err(clean_ytdlp_error(error));
    }

    let description = info
        .get("description")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty());
    let raw_title = info
        .get("title")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty());
    let text = description.or(raw_title).unwrap_or_default();

    let author = info
        .get("uploader")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .map(crate::resolver::clean_text)
        .filter(|name| !name.is_empty())
        .or_else(|| {
            info.get("uploader_id")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|name| !name.is_empty())
                .map(|name| format!("@{}", name.trim_start_matches('@')))
        });

    let cover = info
        .get("thumbnail")
        .and_then(Value::as_str)
        .filter(|url| !url.is_empty())
        .map(str::to_string)
        .or_else(|| {
            info.get("thumbnails")
                .and_then(Value::as_array)
                .and_then(|items| {
                    items
                        .iter()
                        .rev()
                        .find_map(|item| item.get("url").and_then(Value::as_str))
                })
                .map(str::to_string)
        });

    let duration = info
        .get("duration")
        .and_then(Value::as_f64)
        .filter(|duration| *duration > 0.0);
    let year = number_i64(info.get("timestamp"))
        .or_else(|| number_i64(info.get("release_timestamp")))
        .and_then(year_from_timestamp)
        .or_else(|| {
            info.get("upload_date")
                .and_then(Value::as_str)
                .and_then(|date| date.get(..4))
                .and_then(|year| year.parse::<i64>().ok())
        });

    let mut result = ResolveResult {
        source: "x".into(),
        source_url: input.to_string(),
        title: crate::resolver::x_title(text, fallback_title),
        author,
        description: (!crate::resolver::clean_text(text).is_empty())
            .then(|| truncate_chars(&crate::resolver::clean_text(text), 2000)),
        cover_url: cover,
        tags: crate::resolver::extract_hashtags(text),
        duration_sec: duration,
        year,
        ..Default::default()
    };
    if result.description.as_deref() == Some(result.title.as_str()) {
        result.description = None;
    }

    let (muxed, video_only, hls) = select_ytdlp_format_urls(info);
    if let Some(url) = muxed {
        result.playback_url = Some(url.clone());
        result.download_url = Some(url);
    } else if let Some(url) = video_only {
        result.playback_url = Some(url);
    } else if let Some(url) = hls {
        result.playback_url = Some(url);
    }
    Ok(result)
}

pub async fn resolve_with_ytdlp(
    url: &url::Url,
    input: &str,
    settings: &AppSettings,
    cookie_jar: Option<&Path>,
) -> Result<ResolveResult, String> {
    let target = canonical_x_status_url(url.as_str())
        .ok_or_else(|| "链接中没有可识别的帖子编号".to_string())?;
    let Some(exe) = find_ytdlp(settings) else {
        return Err("未找到 yt-dlp；可安装 yt-dlp，或在 设置 → X 中填写可执行文件路径".into());
    };
    let jar = cookie_jar.filter(|path| path.is_file());
    let mut command = build_resolve_command(&exe, settings, jar, &target);
    let output = match tokio::time::timeout(YTDLP_PARSE_TIMEOUT, command.output()).await {
        Ok(Ok(output)) => output,
        Ok(Err(error)) => return Err(format!("无法运行 yt-dlp：{error}")),
        Err(_) => return Err("yt-dlp 解析超时（90 秒）".into()),
    };
    if !output.status.success() {
        return Err(clean_ytdlp_error(&String::from_utf8_lossy(&output.stderr)));
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    let value: Value = serde_json::from_str(stdout.trim())
        .map_err(|error| format!("yt-dlp 返回内容不是有效 JSON：{error}"))?;
    let id = status_id_from_url(url).unwrap_or_default();
    let fallback = if id.is_empty() {
        "X 帖子".to_string()
    } else {
        format!("X 帖子 #{id}")
    };
    parse_ytdlp_info(&value, input, &fallback)
}

#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct YtDlpProgress {
    pub downloaded: u64,
    pub total: Option<u64>,
    pub speed: Option<f64>,
}

/// Parse one --progress-template line emitted by yt-dlp. NA fields mean the
/// information is not available yet.
pub fn parse_progress_line(line: &str) -> Option<YtDlpProgress> {
    let rest = line.trim().strip_prefix(PROGRESS_PREFIX)?;
    let parts: Vec<&str> = rest.split_whitespace().collect();
    let parse_number = |value: Option<&&str>| -> Option<f64> {
        let value = value?.trim();
        if value.is_empty() || value.eq_ignore_ascii_case("NA") || value == "None" {
            return None;
        }
        value
            .parse::<f64>()
            .ok()
            .filter(|number| number.is_finite())
    };
    let downloaded = parse_number(parts.first())?.max(0.0) as u64;
    let total = parse_number(parts.get(1))
        .or_else(|| parse_number(parts.get(2)))
        .filter(|value| *value > 0.0)
        .map(|value| value as u64);
    let speed = parse_number(parts.get(3)).filter(|value| *value > 0.0);
    Some(YtDlpProgress {
        downloaded,
        total,
        speed,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_jar(name: &str) -> PathBuf {
        let dir = env::temp_dir().join(format!("vv-x-test-{}-{}", name, uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir.join("x_cookies.txt")
    }

    #[test]
    fn parses_cookie_header() {
        let cookies = parse_cookie_input("auth_token=abc; ct0=def; lang=zh").unwrap();
        assert_eq!(cookies.len(), 3);
        assert_eq!(cookies[0].name, "auth_token");
        assert_eq!(cookies[0].domain, ".x.com");
        assert!(cookies[0].include_subdomains);
        assert!(cookies[0].secure);
    }

    #[test]
    fn parses_cookie_editor_json_and_ignores_other_domains() {
        let json = r#"[
            {"name":"auth_token","value":"abc","domain":".x.com","path":"/","secure":true,"httpOnly":true,"sameSite":"Lax","expirationDate":1893456000.5},
            {"name":"ct0","value":"def","domain":"x.com","path":"/","secure":true,"hostOnly":true},
            {"name":"session","value":"zzz","domain":".example.com","path":"/"}
        ]"#;
        let cookies = parse_cookie_input(json).unwrap();
        assert_eq!(cookies.len(), 2);
        assert_eq!(cookies[0].domain, ".x.com");
        assert!(cookies[0].http_only);
        assert_eq!(cookies[0].expires, 1893456000);
        assert_eq!(cookies[1].domain, "x.com");
        assert!(!cookies[1].include_subdomains);
    }

    #[test]
    fn parses_cookie_editor_wrapper_object() {
        let json = r#"{"cookies":[{"name":"auth_token","value":"abc","domain":".twitter.com"}]}"#;
        let cookies = parse_cookie_input(json).unwrap();
        assert_eq!(cookies.len(), 1);
    }

    #[test]
    fn save_and_read_netscape_cookie_jar() {
        let jar = temp_jar("save");
        let count = save_cookies(&jar, "auth_token=abc; ct0=def").unwrap();
        assert_eq!(count, 2);
        let text = std::fs::read_to_string(&jar).unwrap();
        assert!(text.starts_with("# Netscape HTTP Cookie File"));
        assert!(text.contains(".x.com\tTRUE\t/\tTRUE\t0\tauth_token\tabc"));
        let info = cookie_info(&jar);
        assert_eq!(info.count, 2);
        assert!(info.has_auth_token);
        assert!(info.has_ct0);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&jar).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }
        clear_cookies(&jar).unwrap();
        assert_eq!(cookie_info(&jar).count, 0);
    }

    #[test]
    fn save_replaces_x_entries_and_keeps_other_sites() {
        let jar = temp_jar("merge");
        save_cookies(&jar, "auth_token=old; ct0=old").unwrap();
        let mut text = std::fs::read_to_string(&jar).unwrap();
        text.push_str(".example.com\tTRUE\t/\tFALSE\t0\tsession\tkeepme\n");
        std::fs::write(&jar, text).unwrap();
        save_cookies(&jar, "auth_token=new; ct0=fresh").unwrap();
        let text = std::fs::read_to_string(&jar).unwrap();
        assert!(text.contains("\tauth_token\tnew"));
        assert!(!text.contains("\tauth_token\told"));
        assert!(text.contains("session\tkeepme"));
        assert_eq!(cookie_info(&jar).count, 2);
    }

    #[test]
    fn parses_netscape_cookie_file_input() {
        let text = "# Netscape HTTP Cookie File\n#HttpOnly_.x.com\tTRUE\t/\tTRUE\t0\tauth_token\tabc\n.x.com\tTRUE\t/\tTRUE\t0\tct0\tdef\n";
        let cookies = parse_cookie_input(text).unwrap();
        assert_eq!(cookies.len(), 2);
        assert!(cookies[0].http_only);
        assert_eq!(cookies[0].domain, ".x.com");
    }

    #[test]
    fn rejects_empty_or_foreign_cookies() {
        assert!(parse_cookie_input("   ").is_err());
        let json = r#"[{"name":"a","value":"b","domain":".example.com"}]"#;
        let jar = temp_jar("foreign");
        assert!(save_cookies(&jar, json).is_err());
    }

    #[test]
    fn recognises_x_status_urls() {
        assert!(is_x_status_url("https://x.com/jack/status/20"));
        assert!(is_x_status_url(
            "https://twitter.com/jack/status/1234567890?s=20"
        ));
        assert!(is_x_status_url("https://fxtwitter.com/jack/status/20"));
        assert!(!is_x_status_url("https://x.com/jack"));
        assert!(is_x_status_url("https://x.com/artist/status/123"));
        assert!(!is_x_status_url("https://example.com/jack/status/123456"));
        assert!(!is_x_status_url("https://x.com/artist/status/not-a-number"));
        assert!(!is_x_status_url(
            "https://x.com/artist/status/12345678901234567890123456"
        ));
        assert!(!is_x_status_url("ftp://x.com/artist/status/123456"));
        assert_eq!(
            canonical_x_status_url("https://x.com/jack/status/20/photo/1"),
            Some("https://x.com/i/status/20".into())
        );
    }

    #[test]
    fn parses_progress_lines() {
        let progress = parse_progress_line("VVPROGRESS 1024 4096 NA 512.5").unwrap();
        assert_eq!(progress.downloaded, 1024);
        assert_eq!(progress.total, Some(4096));
        assert_eq!(progress.speed, Some(512.5));
        let estimate = parse_progress_line("VVPROGRESS 10 NA 100 NA").unwrap();
        assert_eq!(estimate.total, Some(100));
        assert!(parse_progress_line("not a progress line").is_none());
        assert!(parse_progress_line("VVPROGRESS NA NA NA NA").is_none());
    }

    fn ytdlp_info(video_only: bool) -> Value {
        let json = if video_only {
            r#"{
                "id": "2132163081526493577",
                "description": "NASA test video #space https://t.co/abc",
                "uploader": "NASA",
                "uploader_id": "NASA",
                "thumbnail": "https://pbs.twimg.com/media/thumb.jpg",
                "duration": 71.716,
                "timestamp": 1700000000,
                "formats": [
                    {"format_id": "hls-1", "url": "https://video.twimg.com/x/pl/abc.m3u8?tag=16", "ext": "mp4", "protocol": "m3u8_native", "vcodec": "avc1", "acodec": "mp4a", "height": 720, "tbr": 2000},
                    {"format_id": "480", "url": "https://video.twimg.com/x/480x270/a.mp4", "ext": "mp4", "protocol": "https", "vcodec": "h264", "acodec": "none", "height": 270, "tbr": 288},
                    {"format_id": "1080", "url": "https://video.twimg.com/x/1920x1080/b.mp4", "ext": "mp4", "protocol": "https", "vcodec": "h264", "acodec": "none", "height": 1080, "tbr": 10368},
                    {"format_id": "audio", "url": "https://video.twimg.com/x/audio.m4a", "ext": "m4a", "protocol": "https", "vcodec": "none", "acodec": "mp4a", "tbr": 128}
                ]
            }"#
        } else {
            r#"{
                "id": "1",
                "description": "A muxed clip",
                "uploader": "Test User",
                "thumbnail": "https://pbs.twimg.com/media/thumb.jpg",
                "duration": 12.5,
                "formats": [
                    {"format_id": "480", "url": "https://video.twimg.com/x/480x270/a.mp4", "ext": "mp4", "protocol": "https", "vcodec": "h264", "acodec": "mp4a", "height": 270, "tbr": 288},
                    {"format_id": "1080", "url": "https://video.twimg.com/x/1920x1080/b.mp4", "ext": "mp4", "protocol": "https", "vcodec": "h264", "acodec": "mp4a", "height": 1080, "tbr": 10368}
                ]
            }"#
        };
        serde_json::from_str(json).unwrap()
    }

    #[test]
    fn parses_ytdlp_video_only_info() {
        let value = ytdlp_info(true);
        let result = parse_ytdlp_info(
            &value,
            "https://x.com/NASA/status/2132163081526493577",
            "X 帖子",
        )
        .unwrap();
        assert_eq!(result.source, "x");
        assert_eq!(result.author.as_deref(), Some("NASA"));
        assert_eq!(
            result.playback_url.as_deref(),
            Some("https://video.twimg.com/x/1920x1080/b.mp4")
        );
        assert!(result.download_url.is_none());
        assert_eq!(result.duration_sec, Some(71.716));
        assert_eq!(result.tags, vec!["space".to_string()]);
        assert_eq!(
            result.cover_url.as_deref(),
            Some("https://pbs.twimg.com/media/thumb.jpg")
        );
        assert!(result.year.unwrap() >= 2023);
    }

    #[test]
    fn parses_ytdlp_muxed_info_with_download_url() {
        let value = ytdlp_info(false);
        let result =
            parse_ytdlp_info(&value, "https://x.com/a/status/123456", "X 帖子 #123456").unwrap();
        assert_eq!(
            result.download_url.as_deref(),
            Some("https://video.twimg.com/x/1920x1080/b.mp4")
        );
        assert_eq!(result.playback_url, result.download_url);
        assert_eq!(result.title, "A muxed clip");
        assert_eq!(result.duration_sec, Some(12.5));
    }

    #[test]
    fn parses_ytdlp_playlist_entries() {
        let mut value: Value =
            serde_json::from_str(r#"{"_type":"playlist","entries":[]}"#).unwrap();
        value["entries"] = serde_json::json!([ytdlp_info(false)]);
        let result = parse_ytdlp_info(&value, "https://x.com/a/status/123456", "X 帖子").unwrap();
        assert_eq!(result.title, "A muxed clip");
    }
}
