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
pub const INSTAGRAM_COOKIE_JAR_FILE: &str = "instagram_cookies.txt";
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

/// Summary shown for the Instagram cookie disclosure in the settings dialog.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct InstagramCookieStatus {
    pub cookie_saved: bool,
    pub cookie_count: usize,
    pub has_session_id: bool,
    pub has_csrftoken: bool,
}

/// A parsed cookie in the shape required to write a Netscape cookie jar.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Cookie {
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

pub fn instagram_cookie_jar_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(data_dir(app)?.join(INSTAGRAM_COOKIE_JAR_FILE))
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct CookieSite {
    display_name: &'static str,
    file_label: &'static str,
    domains: &'static [&'static str],
    default_domain: &'static str,
}

pub(crate) const X_COOKIE_SITE: CookieSite = CookieSite {
    display_name: "X",
    file_label: "X/Twitter",
    domains: &["x.com", "twitter.com"],
    default_domain: ".x.com",
};

pub(crate) const INSTAGRAM_COOKIE_SITE: CookieSite = CookieSite {
    display_name: "Instagram",
    file_label: "Instagram",
    domains: &["instagram.com", "instagr.am"],
    default_domain: ".instagram.com",
};

impl CookieSite {
    pub(crate) fn allows(&self, domain: &str) -> bool {
        let lowered = domain
            .trim()
            .trim_start_matches("#HttpOnly_")
            .trim_start_matches('.')
            .to_ascii_lowercase();
        self.domains
            .iter()
            .any(|base| lowered == *base || lowered.ends_with(&format!(".{base}")))
    }

    fn domain_list(&self) -> String {
        self.domains.join(" / ")
    }
}

fn cookie_from_json(item: &Value, site: &CookieSite) -> Option<Cookie> {
    let name = item.get("name")?.as_str()?.trim().to_string();
    let value = item.get("value")?.as_str()?.trim().to_string();
    if name.is_empty() || value.is_empty() {
        return None;
    }
    let domain_raw = item
        .get("domain")
        .and_then(Value::as_str)
        .filter(|domain| !domain.trim().is_empty())
        .unwrap_or(site.default_domain);
    if !site.allows(domain_raw) {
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
    Some(Cookie {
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

fn parse_netscape_cookies(text: &str, site: &CookieSite) -> Vec<Cookie> {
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
        if !site.allows(domain) {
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
        cookies.push(Cookie {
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

fn parse_cookie_header(text: &str, site: &CookieSite) -> Vec<Cookie> {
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
            cookies.push(Cookie {
                domain: site.default_domain.into(),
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
fn parse_cookie_input(input: &str, site: &CookieSite) -> Result<Vec<Cookie>, String> {
    let trimmed = input.trim().trim_start_matches('\u{feff}');
    if trimmed.is_empty() {
        return Err(format!(
            "请粘贴 {} Cookie：支持 Cookie-Editor 导出的 JSON、Cookie 请求头，或 Netscape Cookie 文件。",
            site.display_name
        ));
    }
    if trimmed.starts_with('[') || trimmed.starts_with('{') {
        let value: Value = serde_json::from_str(trimmed)
            .map_err(|error| format!("Cookie JSON 解析失败：{error}"))?;
        let items = value
            .as_array()
            .or_else(|| value.get("cookies").and_then(Value::as_array))
            .ok_or_else(|| "Cookie JSON 中缺少 cookies 数组".to_string())?;
        return Ok(items
            .iter()
            .filter_map(|item| cookie_from_json(item, site))
            .collect());
    }
    if trimmed.contains('\t') {
        let cookies = parse_netscape_cookies(trimmed, site);
        if !cookies.is_empty() {
            return Ok(cookies);
        }
    }
    Ok(parse_cookie_header(trimmed, site))
}

fn finalize_cookies(cookies: Vec<Cookie>, site: &CookieSite) -> Result<Vec<Cookie>, String> {
    let mut result: Vec<Cookie> = Vec::new();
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
        if !site.allows(&domain) {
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
        Err(format!(
            "没有找到有效的 {} Cookie。请粘贴 Cookie-Editor 导出的 JSON、Cookie 请求头，或 Netscape Cookie 文件。",
            site.domain_list()
        ))
    } else {
        Ok(result)
    }
}

fn format_netscape_cookie(cookie: &Cookie) -> String {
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

fn preserved_cookie_lines(jar: &Path, site: &CookieSite) -> Vec<String> {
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
            if site.allows(domain) {
                None
            } else {
                Some(line.to_string())
            }
        })
        .collect()
}

fn write_cookie_jar(jar: &Path, content: &str, site: &CookieSite) -> Result<(), String> {
    if let Some(parent) = jar.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent)
                .map_err(|error| format!("无法创建 {} Cookie 目录：{error}", site.display_name))?;
        }
    }
    let temporary = jar.with_extension(format!("tmp-{}", uuid::Uuid::new_v4()));
    let result = (|| -> Result<(), String> {
        use std::io::Write;
        let mut options = std::fs::OpenOptions::new();
        options.create_new(true).write(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options
            .open(&temporary)
            .map_err(|error| format!("无法保存 {} Cookie：{error}", site.display_name))?;
        file.write_all(content.as_bytes())
            .map_err(|error| format!("无法保存 {} Cookie：{error}", site.display_name))?;
        file.sync_all()
            .map_err(|error| format!("无法保存 {} Cookie：{error}", site.display_name))?;
        #[cfg(windows)]
        if jar.exists() {
            let _ = std::fs::remove_file(jar);
        }
        std::fs::rename(&temporary, jar)
            .map_err(|error| format!("无法保存 {} Cookie：{error}", site.display_name))
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&temporary);
    }
    result
}

fn save_cookies_for_site(jar: &Path, input: &str, site: &CookieSite) -> Result<usize, String> {
    let cookies = finalize_cookies(parse_cookie_input(input, site)?, site)?;
    let preserved = preserved_cookie_lines(jar, site);
    let mut content = format!(
        "# Netscape HTTP Cookie File\n# Generated by VV for {}. Keep this file private.\n\n",
        site.file_label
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
    write_cookie_jar(jar, &content, site)?;
    Ok(cookies.len())
}

fn clear_cookies_for_site(jar: &Path, site: &CookieSite) -> Result<(), String> {
    match std::fs::remove_file(jar) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(format!("无法清除 {} Cookie：{error}", site.display_name)),
    }
}

fn read_site_cookies(jar: &Path, site: &CookieSite) -> Vec<Cookie> {
    std::fs::read_to_string(jar)
        .map(|text| parse_netscape_cookies(&text, site))
        .unwrap_or_default()
}

fn has_cookie(cookies: &[Cookie], name: &str) -> bool {
    cookies
        .iter()
        .any(|cookie| cookie.name == name && !cookie.value.is_empty())
}

pub fn save_cookies(jar: &Path, input: &str) -> Result<usize, String> {
    save_cookies_for_site(jar, input, &X_COOKIE_SITE)
}

pub fn clear_cookies(jar: &Path) -> Result<(), String> {
    clear_cookies_for_site(jar, &X_COOKIE_SITE)
}

pub fn cookie_info(jar: &Path) -> CookieInfo {
    let cookies = read_site_cookies(jar, &X_COOKIE_SITE);
    CookieInfo {
        count: cookies.len(),
        has_auth_token: has_cookie(&cookies, "auth_token"),
        has_ct0: has_cookie(&cookies, "ct0"),
    }
}

pub fn save_instagram_cookies(jar: &Path, input: &str) -> Result<usize, String> {
    save_cookies_for_site(jar, input, &INSTAGRAM_COOKIE_SITE)
}

pub fn clear_instagram_cookies(jar: &Path) -> Result<(), String> {
    clear_cookies_for_site(jar, &INSTAGRAM_COOKIE_SITE)
}

pub fn instagram_cookie_info(jar: &Path) -> InstagramCookieStatus {
    let cookies = read_site_cookies(jar, &INSTAGRAM_COOKIE_SITE);
    InstagramCookieStatus {
        cookie_saved: !cookies.is_empty(),
        cookie_count: cookies.len(),
        has_session_id: has_cookie(&cookies, "sessionid"),
        has_csrftoken: has_cookie(&cookies, "csrftoken"),
    }
}

/// Build a `Cookie` request header for the given site from a saved Netscape
/// jar. Used by the Instagram web API fallback, which needs the user's login
/// cookies to read image-only posts that yt-dlp cannot extract.
pub(crate) fn cookie_header(jar: &Path, site: &CookieSite) -> Option<String> {
    let now = chrono::Utc::now().timestamp();
    let header = read_site_cookies(jar, site)
        .into_iter()
        .filter(|cookie| cookie.expires == 0 || cookie.expires > now)
        .map(|cookie| format!("{}={}", cookie.name, cookie.value))
        .collect::<Vec<_>>()
        .join("; ");
    (!header.is_empty()).then_some(header)
}

/// Cookie jars for the sites that support optional login cookies. Other
/// sources must never receive another site's cookies.
#[derive(Debug, Clone, Default)]
pub struct CookieJars {
    pub x: Option<PathBuf>,
    pub instagram: Option<PathBuf>,
}

impl CookieJars {
    pub fn for_source(&self, source: &str) -> Option<&Path> {
        match source {
            "x" => self.x.as_deref(),
            "instagram" => self.instagram.as_deref(),
            _ => None,
        }
    }
}

pub fn cookie_jars(app: &AppHandle) -> CookieJars {
    CookieJars {
        x: cookie_jar_path(app).ok(),
        instagram: instagram_cookie_jar_path(app).ok(),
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
    let id = x_status_id_from_url(&url)?;
    Some(format!("https://x.com/i/status/{id}"))
}

fn x_status_id_from_url(url: &url::Url) -> Option<String> {
    if !matches!(url.scheme(), "http" | "https") {
        return None;
    }
    let host = url.host_str()?.trim_end_matches('.').to_ascii_lowercase();
    let allowed_host = [
        "x.com",
        "twitter.com",
        "fxtwitter.com",
        "vxtwitter.com",
        "fixupx.com",
    ]
    .iter()
    .any(|base| host == *base || host.ends_with(&format!(".{base}")));
    allowed_host.then(|| status_id_from_url(url)).flatten()
}

/// Whether a link names an individual X/Twitter post. Only links that carry a
/// usable status id qualify, so a bare profile URL is not accepted.
#[cfg(test)]
pub fn is_x_status_url(raw: &str) -> bool {
    let Ok(url) = url::Url::parse(raw.trim()) else {
        return false;
    };
    x_status_id_from_url(&url).is_some()
}

fn append_proxy_args(command: &mut Command, settings: &AppSettings, source: &str) {
    match effective_proxy(settings, source) {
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
    source: &str,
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
    append_proxy_args(&mut command, settings, source);
    command.arg(target);
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    command
}

pub(crate) struct DownloadCommandOptions<'a> {
    pub cookie_jar: Option<&'a Path>,
    pub target: &'a str,
    pub work_dir: &'a Path,
    pub has_ffmpeg: bool,
    pub source: &'a str,
    pub referer: Option<&'a str>,
}

pub(crate) fn build_download_command(
    exe: &Path,
    settings: &AppSettings,
    options: DownloadCommandOptions<'_>,
) -> Command {
    let DownloadCommandOptions {
        cookie_jar,
        target,
        work_dir,
        has_ffmpeg,
        source,
        referer,
    } = options;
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
    append_proxy_args(&mut command, settings, source);
    if let Some(referer) = referer {
        command.arg("--referer").arg(referer);
    }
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

pub(crate) fn clean_ytdlp_error(stderr: &str, source: &str) -> String {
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
        message = match source {
            "x" => format!("X 可能需要登录 Cookie，或该帖子不可见（{message}）"),
            "instagram" => format!("Instagram 可能需要登录 Cookie，或内容不可见（{message}）"),
            _ => format!("可能需要登录 Cookie，或内容不可见（{message}）"),
        };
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
    let mut audio_only: FormatPick = None;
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
                if has_audio {
                    consider_format(&mut audio_only, 0, bitrate, url);
                }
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
        if let Some((_, _, url)) = audio_only {
            // Audio-only posts (for example a voice note) still deserve a
            // playable/downloadable URL when yt-dlp lists formats but no video.
            consider_format(&mut muxed, 0, 0.0, &url);
        } else if let Some(url) = info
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

#[derive(Debug, Default, Clone, Copy)]
struct MediaKinds {
    video: bool,
    audio: bool,
    image: bool,
    gif: bool,
}

fn inspect_media_kinds(item: &Value, kinds: &mut MediaKinds) {
    let ext = item
        .get("ext")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_ascii_lowercase();
    if matches!(
        ext.as_str(),
        "jpg" | "jpeg" | "png" | "webp" | "heic" | "avif"
    ) {
        kinds.image = true;
    }
    if ext == "gif" {
        kinds.gif = true;
    }
    let vcodec = item
        .get("vcodec")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let acodec = item
        .get("acodec")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let has_video_codec = !vcodec.is_empty() && !vcodec.eq_ignore_ascii_case("none");
    let has_audio_codec = !acodec.is_empty() && !acodec.eq_ignore_ascii_case("none");
    if has_video_codec {
        kinds.video = true;
    }
    if has_audio_codec {
        kinds.audio = true;
    }
    if matches!(
        ext.as_str(),
        "mp4" | "webm" | "mov" | "mkv" | "m4v" | "ts" | "3gp" | "flv"
    ) {
        kinds.video = true;
    }
    if matches!(
        ext.as_str(),
        "m4a" | "mp3" | "aac" | "opus" | "ogg" | "oga" | "wav" | "flac" | "wma" | "weba"
    ) {
        kinds.audio = true;
    }
    let width = number_i64(item.get("width")).unwrap_or(0);
    let height = number_i64(item.get("height")).unwrap_or(0);
    if (width > 0 || height > 0) && !kinds.image && !kinds.gif {
        kinds.video = true;
    }
}

fn media_kinds_for_node(node: &Value) -> MediaKinds {
    let mut kinds = MediaKinds::default();
    let node_type = node
        .get("_type")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_ascii_lowercase();
    if node_type == "image" {
        kinds.image = true;
    } else if node_type == "gif" {
        kinds.gif = true;
    } else if node_type == "video" {
        kinds.video = true;
    }
    inspect_media_kinds(node, &mut kinds);
    if let Some(formats) = node.get("formats").and_then(Value::as_array) {
        for format in formats {
            inspect_media_kinds(format, &mut kinds);
        }
    }
    kinds
}

fn media_tags_for_node(node: &Value) -> Vec<&'static str> {
    let kinds = media_kinds_for_node(node);
    let mut tags = Vec::new();
    if kinds.video {
        tags.push("视频");
    } else if kinds.audio {
        tags.push("音频");
    }
    if kinds.image {
        tags.push("图片");
    }
    if kinds.gif {
        tags.push("GIF");
    }
    tags
}

/// Collect media-type tags from the selected entry and every playlist entry.
fn ytdlp_media_type_tags(value: &Value, info: &Value) -> Vec<String> {
    let mut tags: Vec<String> = Vec::new();
    let mut add = |node: &Value| {
        for tag in media_tags_for_node(node) {
            if !tags.iter().any(|existing| existing == tag) {
                tags.push(tag.to_string());
            }
        }
    };
    add(info);
    if let Some(entries) = value.get("entries").and_then(Value::as_array) {
        for entry in entries {
            add(entry);
        }
    }
    tags
}

/// Convert a yt-dlp JSON dump payload for a post into a ResolveResult.
pub fn parse_ytdlp_info(
    value: &Value,
    input: &str,
    fallback_title: &str,
    requested_source: &str,
) -> Result<ResolveResult, String> {
    let info =
        select_ytdlp_entry(value).ok_or_else(|| "yt-dlp 没有返回可用的帖子内容".to_string())?;

    let extractor = ["extractor_key", "extractor"]
        .iter()
        .filter_map(|key| {
            value
                .get(*key)
                .and_then(Value::as_str)
                .or_else(|| info.get(*key).and_then(Value::as_str))
        })
        .collect::<Vec<_>>()
        .join(" ")
        .to_ascii_lowercase();
    let source = match requested_source {
        "x" => "x",
        "instagram" => "instagram",
        _ if extractor.contains("instagram") => "instagram",
        _ if extractor.contains("twitter") => "x",
        _ => "ytdlp",
    };
    if let Some(error) = info
        .get("error")
        .and_then(Value::as_str)
        .filter(|error| !error.trim().is_empty())
    {
        return Err(clean_ytdlp_error(error, source));
    }

    let info_description = info
        .get("description")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty());
    let info_title = info
        .get("title")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty());
    let top_title = value
        .get("title")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty());
    let top_description = value
        .get("description")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty());
    let caption = info
        .get("caption")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .or_else(|| {
            value
                .get("caption")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|text| !text.is_empty())
        });
    let is_playlist = value.get("_type").and_then(Value::as_str) == Some("playlist");
    let (title_text, description_text) = if source == "x" {
        let text = info_description.or(info_title).unwrap_or_default();
        (text, text)
    } else {
        let description_text = caption
            .or(info_description)
            .or(top_description)
            .unwrap_or_default();
        let title_text = if is_playlist {
            top_title.or(info_title)
        } else {
            info_title.or(top_title)
        }
        .unwrap_or(description_text);
        (title_text, description_text)
    };

    let uploader_name = |node: &Value| -> Option<String> {
        node.get("uploader")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|name| !name.is_empty())
            .map(crate::resolver::clean_text)
            .filter(|name| !name.is_empty())
    };
    let uploader_id = |node: &Value| -> Option<String> {
        node.get("uploader_id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|name| !name.is_empty())
            .map(|name| format!("@{}", name.trim_start_matches('@')))
    };
    let author = uploader_name(info)
        .or_else(|| uploader_id(info))
        .or_else(|| uploader_name(value))
        .or_else(|| uploader_id(value));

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
        })
        .or_else(|| {
            value
                .get("thumbnail")
                .and_then(Value::as_str)
                .filter(|url| !url.is_empty())
                .map(str::to_string)
        });

    let duration = info
        .get("duration")
        .and_then(Value::as_f64)
        .filter(|duration| *duration > 0.0)
        .or_else(|| {
            value
                .get("duration")
                .and_then(Value::as_f64)
                .filter(|duration| *duration > 0.0)
        });
    let year = number_i64(info.get("timestamp"))
        .or_else(|| number_i64(value.get("timestamp")))
        .or_else(|| number_i64(info.get("release_timestamp")))
        .and_then(year_from_timestamp)
        .or_else(|| {
            info.get("upload_date")
                .and_then(Value::as_str)
                .or_else(|| value.get("upload_date").and_then(Value::as_str))
                .and_then(|date| date.get(..4))
                .and_then(|year| year.parse::<i64>().ok())
        });

    let cleaned_description = crate::resolver::clean_text(description_text);
    let mut hashtags = crate::resolver::extract_hashtags(description_text);
    if source != "x" {
        if let Some(title) = info_title {
            hashtags.extend(crate::resolver::extract_hashtags(title));
        }
    }
    let mut tags = crate::resolver::dedupe_tags(hashtags);
    for media_tag in ytdlp_media_type_tags(value, info) {
        if !tags
            .iter()
            .any(|existing| existing.eq_ignore_ascii_case(&media_tag))
        {
            tags.push(media_tag);
        }
    }

    let mut result = ResolveResult {
        source: source.to_string(),
        source_url: input.to_string(),
        title: crate::resolver::x_title(title_text, fallback_title),
        author,
        description: (!cleaned_description.is_empty())
            .then(|| truncate_chars(&cleaned_description, 2000)),
        cover_url: cover,
        tags,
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
    source: &str,
) -> Result<ResolveResult, String> {
    let source = match source {
        "x" => "x",
        "instagram" => "instagram",
        _ => "ytdlp",
    };
    let target = if source == "x" {
        canonical_x_status_url(url.as_str())
            .ok_or_else(|| "链接中没有可识别的帖子编号".to_string())?
    } else {
        url.as_str().to_string()
    };
    let Some(exe) = find_ytdlp(settings) else {
        return Err("未找到 yt-dlp；可在 设置 → X / Instagram 中下载或填写可执行文件路径".into());
    };
    let jar = if matches!(source, "x" | "instagram") {
        cookie_jar.filter(|path| path.is_file())
    } else {
        None
    };
    let mut command = build_resolve_command(&exe, settings, jar, &target, source);
    let output = match tokio::time::timeout(YTDLP_PARSE_TIMEOUT, command.output()).await {
        Ok(Ok(output)) => output,
        Ok(Err(error)) => return Err(format!("无法运行 yt-dlp：{error}")),
        Err(_) => return Err("yt-dlp 解析超时（90 秒）".into()),
    };
    if !output.status.success() {
        return Err(clean_ytdlp_error(
            &String::from_utf8_lossy(&output.stderr),
            source,
        ));
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    let value: Value = serde_json::from_str(stdout.trim())
        .map_err(|error| format!("yt-dlp 返回内容不是有效 JSON：{error}"))?;
    let fallback = if source == "x" {
        let id = status_id_from_url(url).unwrap_or_default();
        if id.is_empty() {
            "X 帖子".to_string()
        } else {
            format!("X 帖子 #{id}")
        }
    } else if source == "instagram" {
        "Instagram 帖子".to_string()
    } else {
        let host = url
            .host_str()
            .unwrap_or_default()
            .trim_start_matches("www.");
        if host.is_empty() {
            "yt-dlp 视频".to_string()
        } else {
            format!("{host} 视频")
        }
    };
    parse_ytdlp_info(&value, input, &fallback, source)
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

    fn parse_cookie_input_site_for_test(input: &str) -> Result<Vec<Cookie>, String> {
        parse_cookie_input(input, &X_COOKIE_SITE)
    }

    fn temp_jar(name: &str) -> PathBuf {
        let dir = env::temp_dir().join(format!("vv-x-test-{}-{}", name, uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir.join("x_cookies.txt")
    }

    #[test]
    fn parses_cookie_header() {
        let cookies = parse_cookie_input_site_for_test("auth_token=abc; ct0=def; lang=zh").unwrap();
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
        let cookies = parse_cookie_input_site_for_test(json).unwrap();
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
        let cookies = parse_cookie_input_site_for_test(json).unwrap();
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
        let cookies = parse_cookie_input_site_for_test(text).unwrap();
        assert_eq!(cookies.len(), 2);
        assert!(cookies[0].http_only);
        assert_eq!(cookies[0].domain, ".x.com");
    }

    #[test]
    fn rejects_empty_or_foreign_cookies() {
        assert!(parse_cookie_input_site_for_test("   ").is_err());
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
            "x",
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
        assert_eq!(result.tags, vec!["space".to_string(), "视频".to_string()]);
        assert_eq!(
            result.cover_url.as_deref(),
            Some("https://pbs.twimg.com/media/thumb.jpg")
        );
        assert!(result.year.unwrap() >= 2023);
    }

    #[test]
    fn parses_ytdlp_muxed_info_with_download_url() {
        let value = ytdlp_info(false);
        let result = parse_ytdlp_info(
            &value,
            "https://x.com/a/status/123456",
            "X 帖子 #123456",
            "x",
        )
        .unwrap();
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
        let result =
            parse_ytdlp_info(&value, "https://x.com/a/status/123456", "X 帖子", "x").unwrap();
        assert_eq!(result.title, "A muxed clip");
    }

    #[test]
    fn parses_instagram_cookie_header_and_defaults_domain() {
        let cookies = parse_cookie_input(
            "sessionid=abc; csrftoken=def; ds_user_id=1",
            &INSTAGRAM_COOKIE_SITE,
        )
        .unwrap();
        assert_eq!(cookies.len(), 3);
        assert_eq!(cookies[0].name, "sessionid");
        assert_eq!(cookies[0].domain, ".instagram.com");
        assert!(cookies[0].include_subdomains);
        assert!(cookies[0].secure);
    }

    #[test]
    fn instagram_cookie_json_rejects_x_domains_and_subdomains_work() {
        let json = r#"[
            {"name":"sessionid","value":"abc","domain":".instagram.com"},
            {"name":"csrftoken","value":"def","domain":"www.instagram.com"},
            {"name":"auth_token","value":"nope","domain":".x.com"},
            {"name":"other","value":"nope","domain":".example.com"}
        ]"#;
        let cookies = parse_cookie_input(json, &INSTAGRAM_COOKIE_SITE).unwrap();
        assert_eq!(cookies.len(), 2);
        assert_eq!(cookies[0].name, "sessionid");
        assert_eq!(cookies[1].name, "csrftoken");
    }

    #[test]
    fn saves_reads_and_clears_instagram_cookie_status() {
        let dir = env::temp_dir().join(format!("vv-ig-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let jar = dir.join(INSTAGRAM_COOKIE_JAR_FILE);
        let count = save_instagram_cookies(&jar, "sessionid=abc; csrftoken=def").unwrap();
        assert_eq!(count, 2);
        let info = instagram_cookie_info(&jar);
        assert!(info.cookie_saved);
        assert_eq!(info.cookie_count, 2);
        assert!(info.has_session_id);
        assert!(info.has_csrftoken);
        let text = std::fs::read_to_string(&jar).unwrap();
        assert!(text.contains("instagram.com"));
        assert!(!text.contains("auth_token"));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&jar).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }
        // Saving again replaces our own entries but preserves unrelated lines.
        let mut text = std::fs::read_to_string(&jar).unwrap();
        text.push_str(".example.com\tTRUE\t/\tFALSE\t0\tkeep\tkeepme\n");
        std::fs::write(&jar, text).unwrap();
        save_instagram_cookies(&jar, "sessionid=new; csrftoken=fresh").unwrap();
        let text = std::fs::read_to_string(&jar).unwrap();
        assert!(text.contains("sessionid\tnew"));
        assert!(!text.contains("sessionid\tabc"));
        assert!(text.contains("keep\tkeepme"));
        clear_instagram_cookies(&jar).unwrap();
        let info = instagram_cookie_info(&jar);
        assert_eq!(info.cookie_count, 0);
        assert!(!info.cookie_saved);
        assert!(!info.has_session_id);
        assert!(!info.has_csrftoken);
    }

    #[test]
    fn instagram_cookie_status_requires_nonempty_values() {
        let dir = env::temp_dir().join(format!("vv-ig-empty-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let jar = dir.join("instagram_cookies.txt");
        save_instagram_cookies(&jar, "sessionid=; csrftoken=def").unwrap();
        let info = instagram_cookie_info(&jar);
        assert!(!info.has_session_id);
        assert!(info.has_csrftoken);
    }

    #[test]
    fn cookie_header_is_built_only_for_the_matching_site() {
        let dir = env::temp_dir().join(format!("vv-ig-header-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let jar = dir.join("instagram_cookies.txt");
        save_instagram_cookies(&jar, "sessionid=abc; csrftoken=def").unwrap();
        let header = cookie_header(&jar, &INSTAGRAM_COOKIE_SITE).unwrap();
        assert!(header.contains("sessionid=abc"));
        assert!(header.contains("csrftoken=def"));
        assert!(cookie_header(&jar, &X_COOKIE_SITE).is_none());
        assert!(cookie_header(&dir.join("missing.txt"), &INSTAGRAM_COOKIE_SITE).is_none());
    }

    #[test]
    fn cookie_jars_route_only_to_the_owning_source() {
        let jars = CookieJars {
            x: Some(PathBuf::from("/tmp/x_cookies.txt")),
            instagram: Some(PathBuf::from("/tmp/instagram_cookies.txt")),
        };
        assert_eq!(jars.for_source("x"), Some(Path::new("/tmp/x_cookies.txt")));
        assert_eq!(
            jars.for_source("instagram"),
            Some(Path::new("/tmp/instagram_cookies.txt"))
        );
        assert!(jars.for_source("ytdlp").is_none());
        assert!(jars.for_source("web").is_none());
        assert!(CookieJars::default().for_source("x").is_none());
    }

    #[test]
    fn parses_instagram_carousel_source_and_video_tag() {
        let value: Value = serde_json::from_str(
            r#"{
                "_type": "playlist",
                "id": "BQ0eAlwhDrw",
                "title": "Post by instagram",
                "description": "A trip #travel",
                "uploader": "Instagram",
                "extractor": "Instagram",
                "extractor_key": "Instagram",
                "entries": [
                    {"id":"1","title":"Video by instagram","description":"A trip #travel","ext":"mp4","vcodec":"avc1","acodec":"none","width":640,"height":640,
                     "formats":[{"url":"https://cdn.example/1.mp4","ext":"mp4","vcodec":"avc1","acodec":"none","height":640}]},
                    {"id":"2","title":"Video by instagram","description":"A trip #travel","ext":"mp4","vcodec":"avc1","acodec":"none","width":640,"height":640,
                     "formats":[{"url":"https://cdn.example/2.mp4","ext":"mp4","vcodec":"avc1","acodec":"none","height":640}]}
                ]
            }"#,
        )
        .unwrap();
        let result = parse_ytdlp_info(
            &value,
            "https://www.instagram.com/p/BQ0eAlwhDrw/",
            "Instagram 帖子",
            "ytdlp",
        )
        .unwrap();
        assert_eq!(result.source, "instagram");
        assert_eq!(result.title, "Post by instagram");
        assert_eq!(result.description.as_deref(), Some("A trip #travel"));
        assert_eq!(result.author.as_deref(), Some("Instagram"));
        assert!(result.playback_url.is_some());
        assert!(result.tags.iter().any(|tag| tag == "travel"));
        assert!(result.tags.iter().any(|tag| tag == "视频"));
    }

    #[test]
    fn parses_instagram_reel_title_description_and_video_tag() {
        let value: Value = serde_json::from_str(
            r#"{
                "_type": "video",
                "id": "CDUMkliABpa",
                "title": "Video by clippedinandfree",
                "description": "A reel\n#reels",
                "uploader": "Alina",
                "uploader_id": "alina",
                "extractor": "Instagram",
                "duration": 20.0,
                "ext": "mp4",
                "vcodec": "avc1",
                "acodec": "none",
                "width": 640,
                "height": 1136,
                "formats": [{"url":"https://cdn.example/reel.mp4","ext":"mp4","vcodec":"avc1","acodec":"none","height":1136}]
            }"#,
        )
        .unwrap();
        let result = parse_ytdlp_info(
            &value,
            "https://www.instagram.com/reel/CDUMkliABpa/",
            "Instagram 帖子",
            "instagram",
        )
        .unwrap();
        assert_eq!(result.source, "instagram");
        assert_eq!(result.title, "Video by clippedinandfree");
        assert_eq!(result.description.as_deref(), Some("A reel #reels"));
        assert_eq!(result.author.as_deref(), Some("Alina"));
        assert_eq!(result.duration_sec, Some(20.0));
        assert_eq!(
            result.playback_url.as_deref(),
            Some("https://cdn.example/reel.mp4")
        );
        assert!(result.tags.iter().any(|tag| tag == "reels"));
        assert!(result.tags.iter().any(|tag| tag == "视频"));
    }

    #[test]
    fn parses_generic_ytdlp_audio_image_gif_and_video_tags() {
        let audio: Value = serde_json::from_str(
            r#"{"id":"a","title":"Song","ext":"m4a","vcodec":"none","acodec":"mp4a","extractor_key":"Soundcloud",
                "formats":[{"url":"https://cdn.example/song.m4a","ext":"m4a","vcodec":"none","acodec":"mp4a"}]}"#,
        )
        .unwrap();
        let result =
            parse_ytdlp_info(&audio, "https://soundcloud.com/a/song", "fallback", "ytdlp").unwrap();
        assert_eq!(result.source, "ytdlp");
        assert!(result.tags.iter().any(|tag| tag == "音频"));
        assert!(!result.tags.iter().any(|tag| tag == "视频"));

        let image: Value = serde_json::from_str(
            r#"{"id":"p","title":"Photo","_type":"image","ext":"jpg","formats":[{"url":"https://cdn.example/p.jpg","ext":"jpg"}]}"#,
        )
        .unwrap();
        let result =
            parse_ytdlp_info(&image, "https://example.com/p", "fallback", "ytdlp").unwrap();
        assert!(result.tags.iter().any(|tag| tag == "图片"));

        let gif: Value = serde_json::from_str(
            r#"{"id":"g","_type":"gif","ext":"gif","formats":[{"url":"https://cdn.example/g.gif","ext":"gif"}]}"#,
        )
        .unwrap();
        let result = parse_ytdlp_info(&gif, "https://example.com/g", "fallback", "ytdlp").unwrap();
        assert!(result.tags.iter().any(|tag| tag == "GIF"));

        let youtube: Value = serde_json::from_str(
            r#"{"id":"v","title":"My trip","description":"A caption","uploader":"Someone","ext":"mp4","vcodec":"h264","acodec":"mp4a","extractor_key":"Youtube",
                "formats":[{"url":"https://cdn.example/video.mp4","ext":"mp4","vcodec":"h264","acodec":"mp4a"}]}"#,
        )
        .unwrap();
        let result = parse_ytdlp_info(
            &youtube,
            "https://youtube.com/watch?v=v",
            "fallback",
            "ytdlp",
        )
        .unwrap();
        assert_eq!(result.source, "ytdlp");
        assert_eq!(result.title, "My trip");
        assert_eq!(result.description.as_deref(), Some("A caption"));
        assert!(result.tags.iter().any(|tag| tag == "视频"));
    }

    #[test]
    fn clean_ytdlp_error_is_site_aware_but_keeps_common_hints() {
        assert!(clean_ytdlp_error("ERROR: login required", "instagram")
            .contains("Instagram 可能需要登录 Cookie"));
        assert!(clean_ytdlp_error("ERROR: login required", "x").contains("X 可能需要登录 Cookie"));
        assert!(clean_ytdlp_error("ERROR: login required", "ytdlp").contains("可能需要登录 Cookie"));
        assert!(
            clean_ytdlp_error("ERROR: no video could be found in this tweet", "x")
                .contains("没有可下载的视频")
        );
    }
}
