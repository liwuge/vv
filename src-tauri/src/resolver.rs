use std::collections::HashMap;
use std::path::Path;
use std::sync::LazyLock;
use std::time::Duration;

use chrono::Datelike;
use regex::Regex;
use reqwest::Client;
use url::form_urlencoded;
use url::Url;

use crate::models::{AppSettings, ResolveResult};
use crate::network::build_client;

const MAX_HTML_BYTES: usize = 3 * 1024 * 1024;
const KNOWN_SOURCES: [&str; 8] = [
    "x",
    "instagram",
    "ytdlp",
    "telegram",
    "missav",
    "magnet",
    "local",
    "web",
];

/// Hosts handled by the generic yt-dlp resolver. Keep this list in sync with
/// the frontend's supported-site list.
const YTDLP_HOSTS: [&str; 33] = [
    "youtube.com",
    "youtu.be",
    "youtube-nocookie.com",
    "tiktok.com",
    "douyin.com",
    "bilibili.com",
    "b23.tv",
    "vimeo.com",
    "soundcloud.com",
    "twitch.tv",
    "reddit.com",
    "redd.it",
    "facebook.com",
    "fb.watch",
    "dailymotion.com",
    "dai.ly",
    "weibo.com",
    "weibo.cn",
    "xiaohongshu.com",
    "xhslink.com",
    "threads.net",
    "pinterest.com",
    "pin.it",
    "linkedin.com",
    "streamable.com",
    "imgur.com",
    "snapchat.com",
    "vk.com",
    "rumble.com",
    "odysee.com",
    "nicovideo.jp",
    "bandcamp.com",
    "mixcloud.com",
];

fn host_matches(host: &str, base: &str) -> bool {
    host == base || host.ends_with(&format!(".{base}"))
}
const X_METADATA_USER_AGENT: &str = concat!("vv/", env!("CARGO_PKG_VERSION"));

static META_TAG_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?is)<meta\b[^>]*>").expect("meta regex is valid"));
static MEDIA_TAG_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?is)<(?:video|source)\b[^>]*>").expect("media tag regex is valid")
});

#[derive(Debug, Clone)]
pub struct MagnetInfo {
    pub uri: String,
    pub hash: String,
    pub display_name: Option<String>,
}

pub fn parse_magnet(input: &str) -> Result<MagnetInfo, String> {
    let trimmed = input.trim();
    let rest = trimmed
        .get(..7)
        .filter(|prefix| prefix.eq_ignore_ascii_case("magnet:"))
        .map(|_| &trimmed[7..])
        .ok_or_else(|| "不是有效的磁力链接".to_string())?;
    let query = rest.strip_prefix('?').unwrap_or(rest);
    let mut hash: Option<String> = None;
    let mut display_name: Option<String> = None;

    for (key, value) in form_urlencoded::parse(query.as_bytes()) {
        let value = value.trim().to_string();
        if key == "xt" {
            let lower = value.to_ascii_lowercase();
            if let Some(btih) = lower.strip_prefix("urn:btih:") {
                let candidate = value[value.len() - btih.len()..].trim();
                let valid_hex =
                    candidate.len() == 40 && candidate.chars().all(|c| c.is_ascii_hexdigit());
                let valid_base32 = candidate.len() == 32
                    && candidate
                        .chars()
                        .all(|c| c.is_ascii_uppercase() || ('2'..='7').contains(&c));
                if valid_hex || valid_base32 {
                    hash = Some(candidate.to_string());
                }
            }
        } else if key == "dn" && !value.is_empty() && display_name.is_none() {
            display_name = Some(value);
        }
    }

    let hash = hash.ok_or_else(|| "磁力链接格式不完整：缺少 btih 哈希或参数".to_string())?;
    Ok(MagnetInfo {
        uri: trimmed.to_string(),
        hash,
        display_name,
    })
}

fn detect_source(url: &Url) -> &'static str {
    let host = url
        .host_str()
        .unwrap_or_default()
        .trim_start_matches("www.")
        .to_ascii_lowercase();
    if host_matches(&host, "x.com") || host_matches(&host, "twitter.com") {
        "x"
    } else if ["instagram.com", "instagr.am", "ddinstagram.com"]
        .iter()
        .any(|base| host_matches(&host, base))
    {
        "instagram"
    } else if ["t.me", "telegram.me", "telegram.dog"]
        .iter()
        .any(|base| host_matches(&host, base))
    {
        "telegram"
    } else if host.contains("missav.") {
        "missav"
    } else if YTDLP_HOSTS.iter().any(|base| host_matches(&host, base)) {
        "ytdlp"
    } else {
        "web"
    }
}

fn extension_of(url: &Url) -> Option<String> {
    let segment = url.path_segments()?.next_back()?;
    let (_, extension) = segment.rsplit_once('.')?;
    let extension = extension.to_ascii_lowercase();
    if extension.is_empty() || extension.len() > 6 {
        None
    } else {
        Some(extension)
    }
}

fn is_video_extension(extension: &str) -> bool {
    matches!(
        extension,
        "mp4" | "webm" | "mov" | "m4v" | "m3u8" | "ogv" | "mkv"
    )
}

fn is_media_url(value: &str) -> bool {
    Url::parse(value)
        .ok()
        .and_then(|url| extension_of(&url))
        .map(|extension| is_video_extension(&extension))
        .unwrap_or(false)
}

fn last_segment(url: &Url) -> String {
    let Some(mut segments) = url.path_segments() else {
        return String::new();
    };
    segments
        .rfind(|segment| !segment.is_empty())
        .map(|segment| {
            percent_encoding::percent_decode_str(segment)
                .decode_utf8_lossy()
                .into_owned()
        })
        .unwrap_or_default()
}

fn humanize_filename(value: &str) -> String {
    let without_ext = match value.rsplit_once('.') {
        Some((stem, extension))
            if !stem.is_empty()
                && extension.len() <= 5
                && extension.chars().all(|c| c.is_ascii_alphanumeric()) =>
        {
            stem
        }
        _ => value,
    };
    let mut words = Vec::new();
    for word in without_ext.split(['-', '_']) {
        let word = word.trim();
        if word.is_empty() {
            continue;
        }
        let mut chars = word.chars();
        if let Some(first) = chars.next() {
            let mut humanized = String::new();
            if first.is_ascii_lowercase() {
                humanized.push(first.to_ascii_uppercase());
            } else {
                humanized.push(first);
            }
            humanized.push_str(chars.as_str());
            words.push(humanized);
        }
    }
    words.join(" ")
}

fn local_title(url: &Url, source: &str) -> (String, Option<String>) {
    let segments: Vec<&str> = url.path_segments().map(|s| s.collect()).unwrap_or_default();
    match source {
        "x" => {
            if let Some(index) = segments.iter().position(|segment| *segment == "status") {
                let id = segments.get(index + 1).copied().unwrap_or_default();
                let account = index
                    .checked_sub(1)
                    .and_then(|position| segments.get(position).copied())
                    .filter(|name| {
                        !name.is_empty()
                            && !matches!(*name, "i" | "web" | "home" | "intent" | "com")
                            && !name.chars().all(|c| c.is_ascii_digit())
                    });
                let title = if id.is_empty() {
                    "X 帖子".to_string()
                } else {
                    format!("X 帖子 #{id}")
                };
                return (title, account.map(|name| format!("@{name}")));
            }
            ("X 链接".to_string(), None)
        }
        "telegram" => {
            if segments.first().copied() == Some("s") && segments.len() >= 3 {
                let channel = segments[1];
                let id = segments[2];
                if id.chars().all(|c| c.is_ascii_digit()) && !id.is_empty() {
                    return (
                        format!("{channel} · 消息 {id}"),
                        Some(format!("@{channel}")),
                    );
                }
            }
            if segments.len() >= 2
                && segments[1].chars().all(|c| c.is_ascii_digit())
                && !segments[1].is_empty()
            {
                let channel = segments[0];
                return (
                    format!("{channel} · 消息 {}", segments[1]),
                    Some(format!("@{channel}")),
                );
            }
            ("Telegram 链接".to_string(), None)
        }
        "missav" => {
            let slug = last_segment(url);
            let humanized = humanize_filename(&slug);
            let title = if humanized.is_empty() {
                "MissAV 视频".to_string()
            } else {
                humanized
            };
            (title, None)
        }
        "instagram" => {
            let code = segments
                .iter()
                .rev()
                .find(|segment| {
                    !segment.is_empty() && !matches!(**segment, "reel" | "reels" | "p" | "tv")
                })
                .copied()
                .unwrap_or_default();
            if code.is_empty() {
                ("Instagram 帖子".to_string(), None)
            } else {
                (format!("Instagram 帖子 #{code}"), None)
            }
        }
        "ytdlp" => {
            let host = url
                .host_str()
                .unwrap_or("yt-dlp")
                .trim_start_matches("www.");
            (format!("{host} 视频"), None)
        }
        _ => {
            let host = url
                .host_str()
                .unwrap_or("网页")
                .trim_start_matches("www.")
                .to_string();
            let slug = humanize_filename(&last_segment(url));
            if slug.is_empty()
                || (slug.chars().count() <= 3 && !slug.chars().any(|c| c.is_ascii_alphabetic()))
            {
                (format!("{host} 页面"), None)
            } else {
                (slug, None)
            }
        }
    }
}

fn placeholder_for(input: &str, url: &Url, source: &str) -> ResolveResult {
    let (title, author) = local_title(url, source);
    ResolveResult {
        source: source.to_string(),
        source_url: input.to_string(),
        title,
        author,
        ..Default::default()
    }
}

fn direct_media_result(input: &str, url: &Url, source: &str, extension: &str) -> ResolveResult {
    let filename = last_segment(url);
    let title = humanize_filename(&filename);
    let title = if title.is_empty() {
        format!("{} 视频", source_label(source))
    } else {
        title
    };
    let hls = extension == "m3u8";
    ResolveResult {
        source: source.to_string(),
        source_url: input.to_string(),
        title,
        playback_url: Some(url.to_string()),
        download_url: if hls { None } else { Some(url.to_string()) },
        ..Default::default()
    }
}

fn source_label(source: &str) -> &'static str {
    match source {
        "x" => "X",
        "instagram" => "Instagram",
        "ytdlp" => "yt-dlp",
        "telegram" => "Telegram",
        "missav" => "MissAV",
        "magnet" => "磁力",
        "local" => "本地",
        _ => "网页",
    }
}

/// Resolve a link into metadata. Magnet links and direct media URLs are
/// handled locally. An optional external resolver is tried first for web
/// pages; on failure, vv falls back to a conservative HTML metadata fetch
/// (OpenGraph / title / video tags), and always preserves the original link.
pub async fn resolve(
    input: &str,
    settings: &AppSettings,
    cookie_jars: &crate::x::CookieJars,
) -> Result<ResolveResult, String> {
    let input = input.trim();
    if input.is_empty() {
        return Err("请先粘贴一个链接".into());
    }

    if input
        .get(..7)
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case("magnet:"))
    {
        let MagnetInfo {
            uri,
            hash,
            display_name,
        } = parse_magnet(input)?;
        let short_hash = hash
            .chars()
            .take(10)
            .collect::<String>()
            .to_ascii_uppercase();
        return Ok(ResolveResult {
            source: "magnet".into(),
            source_url: uri,
            title: display_name.unwrap_or_else(|| format!("磁力 · {short_hash}")),
            description: Some(format!("磁力哈希：{hash}")),
            ..Default::default()
        });
    }

    let url = Url::parse(input).map_err(|_| {
        "无法识别链接：请粘贴完整的 http(s) 页面、视频直链或 magnet 磁力链接".to_string()
    })?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err("仅支持 http(s) 链接或 magnet 磁力链接".into());
    }
    if url.host_str().unwrap_or_default().is_empty() {
        return Err("链接缺少主机名，请检查是否完整".into());
    }

    let source = detect_source(&url);
    if let Some(extension) = extension_of(&url) {
        if is_video_extension(&extension) {
            return Ok(direct_media_result(input, &url, source, &extension));
        }
    }

    let mut warnings: Vec<String> = Vec::new();
    let mut fallback = placeholder_for(input, &url, source);

    let resolver_url = settings.resolver_url.trim();
    if !resolver_url.is_empty() {
        match call_external(input, source, settings).await {
            Ok(mut resolved) => {
                apply_external_defaults(&mut resolved, &url, input, source, &fallback.title);
                return Ok(resolved);
            }
            Err(error) => {
                warnings.push(format!(
                    "外部解析服务不可用（{error}），已尝试本地读取来源页。"
                ));
            }
        }
    }

    if source == "x" {
        match fetch_x_public(&url, input, settings, cookie_jars.for_source("x")).await {
            Ok(resolved) => return Ok(resolved),
            Err(error) => {
                warnings.push(format!("公共 X 元数据读取失败（{error}）"));
            }
        }
        fallback.warnings = if warnings.is_empty() {
            vec!["X 原页面通常需要登录；公共元数据服务暂时不可用，已保留链接并生成本地占位信息。可检查 X 代理设置、填写外部解析服务，或在详情页手动补充标题、封面与标签。".into()]
        } else {
            warnings.push(
                "已保留原链接并生成本地占位信息；可检查网络与 X 代理设置，或在详情页手动补充信息。"
                    .into(),
            );
            warnings
        };
        return Ok(fallback);
    }

    if source == "telegram" && telegram_message_target(&url).is_some() {
        let mut resolved = resolve_telegram(&url, input, settings).await;
        if !warnings.is_empty() {
            let mut combined = std::mem::take(&mut warnings);
            combined.append(&mut resolved.warnings);
            resolved.warnings = combined;
        }
        return Ok(resolved);
    }

    if source == "instagram" {
        match resolve_instagram(&url, input, settings, cookie_jars.for_source("instagram")).await {
            Ok(resolved) => return Ok(resolved),
            Err(error) => {
                warnings.push(format!("Instagram 解析失败（{error}）"));
                fallback.warnings = warnings;
                return Ok(fallback);
            }
        }
    }

    if source == "ytdlp" {
        match crate::x::resolve_with_ytdlp(
            &url,
            input,
            settings,
            cookie_jars.for_source(source),
            source,
        )
        .await
        {
            Ok(resolved) => return Ok(resolved),
            Err(error) => {
                warnings.push(format!("{} 解析失败（{error}）", source_label(source)));
                fallback.warnings = warnings;
                return Ok(fallback);
            }
        }
    }

    if source == "missav" {
        match crate::missav::resolve(&url, input, settings).await {
            Ok(resolved) => return Ok(resolved),
            Err(error) => {
                warnings.push(format!("MissAV 解析失败（{error}）"));
                fallback.warnings = warnings;
                return Ok(fallback);
            }
        }
    }

    match build_client(settings, source, Some(Duration::from_secs(25))) {
        Ok(client) => match fetch_html(&client, input).await {
            Ok(html) => {
                enrich_from_html(&html, &url, source, &mut fallback);
                // Warnings from a failed external resolver are useful, but a
                // successful local scrape means the fallback itself succeeded.
                fallback.warnings = warnings.clone();
            }
            Err(error) => {
                warnings.push(format!(
                    "无法读取来源页（{error}），已保留链接并生成本地占位信息。"
                ));
            }
        },
        Err(error) => {
            warnings.push(format!("本地读取来源页失败：{error}"));
        }
    }

    if fallback.playback_url.is_none() && fallback.download_url.is_none() {
        match crate::x::resolve_with_ytdlp(&url, input, settings, None, "ytdlp").await {
            Ok(mut resolved) => {
                // Keep every useful field the HTML pass found when the yt-dlp
                // result does not provide its own value.
                if resolved.cover_url.is_none() {
                    resolved.cover_url = fallback.cover_url.take();
                }
                if resolved.description.is_none() {
                    resolved.description = fallback.description.take();
                }
                if resolved.author.is_none() {
                    resolved.author = fallback.author.take();
                }
                if resolved.performers.is_empty() {
                    resolved.performers = std::mem::take(&mut fallback.performers);
                }
                if resolved.duration_sec.is_none() {
                    resolved.duration_sec = fallback.duration_sec.take();
                }
                if resolved.year.is_none() {
                    resolved.year = fallback.year.take();
                }
                for tag in std::mem::take(&mut fallback.tags) {
                    if !resolved
                        .tags
                        .iter()
                        .any(|existing| existing.eq_ignore_ascii_case(&tag))
                    {
                        resolved.tags.push(tag);
                    }
                }
                return Ok(resolved);
            }
            Err(error) => {
                if !is_unsupported_ytdlp_error(&error) {
                    warnings.push(format!("yt-dlp 兜底解析失败（{error}）"));
                }
            }
        }
    }

    fallback.warnings = warnings;
    Ok(fallback)
}

fn is_unsupported_ytdlp_error(error: &str) -> bool {
    let lower = error.to_ascii_lowercase();
    lower.contains("unsupported url")
        || lower.contains("no suitable extractor")
        || lower.contains("不支持的链接")
        || lower.contains("不支持该链接")
}

fn push_unique_tag(tags: &mut Vec<String>, tag: &str) {
    if !tags
        .iter()
        .any(|existing| existing.eq_ignore_ascii_case(tag))
    {
        tags.push(tag.to_string());
    }
}

fn x_status_id(url: &Url) -> Option<String> {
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
    if !allowed_host {
        return None;
    }
    let segments: Vec<&str> = url
        .path_segments()?
        .filter(|segment| !segment.is_empty())
        .collect();
    if let Some(index) = segments
        .iter()
        .position(|segment| segment.eq_ignore_ascii_case("status"))
    {
        if let Some(id) = segments.get(index + 1) {
            if (1..=25).contains(&id.len()) && id.chars().all(|c| c.is_ascii_digit()) {
                return Some((*id).to_string());
            }
        }
    }
    segments
        .first()
        .filter(|id| (5..=25).contains(&id.len()) && id.chars().all(|c| c.is_ascii_digit()))
        .map(|id| (*id).to_string())
}

/// Extract the channel and message id from a public t.me message link.
/// Both https://t.me/<channel>/<id> and preview links such as
/// https://t.me/s/<channel>/<id> (optionally with an embed query string) work.
fn telegram_message_target(url: &Url) -> Option<(String, String)> {
    let host = url
        .host_str()?
        .trim_start_matches("www.")
        .to_ascii_lowercase();
    if !["t.me", "telegram.me", "telegram.dog"]
        .iter()
        .any(|base| host_matches(&host, base))
    {
        return None;
    }
    let segments: Vec<&str> = url
        .path_segments()?
        .filter(|segment| !segment.is_empty())
        .collect();
    let (channel, id) = match segments.as_slice() {
        ["s", channel, id] | [channel, id] => (*channel, *id),
        _ => return None,
    };
    if channel.is_empty()
        || channel.eq_ignore_ascii_case("s")
        || channel.chars().all(|c| c.is_ascii_digit())
        || !(1..=20).contains(&id.len())
        || !id.chars().all(|c| c.is_ascii_digit())
    {
        return None;
    }
    Some((channel.to_string(), id.to_string()))
}

fn telegram_preview_error(html: &str) -> Option<String> {
    static PREVIEW_ERROR_RE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r#"(?is)<div\b[^>]*\bclass\s*=\s*["'][^"']*\btgme_widget_message_error\b[^"']*["'][^>]*>(.*?)</div\s*>"#,
        )
        .expect("Telegram preview error regex is valid")
    });
    PREVIEW_ERROR_RE
        .captures(html)
        .map(|captures| telegram_html_text(&captures[1]))
        .filter(|message| !message.is_empty())
}

fn telegram_html_text(fragment: &str) -> String {
    static LINE_BREAK_RE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?is)<br\b[^>]*>|</?(?:p|div|blockquote)\b[^>]*>")
            .expect("Telegram line break regex is valid")
    });
    static TAG_RE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?is)<[^>]+>").expect("Telegram tag regex is valid"));
    let spaced = LINE_BREAK_RE.replace_all(fragment, " ");
    let stripped = TAG_RE.replace_all(&spaced, "");
    clean_text(&stripped)
}

fn telegram_style_url(style: &str) -> Option<String> {
    static BACKGROUND_URL_RE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r#"(?is)background-image\s*:\s*url\(\s*['"]?([^'")]+?)['"]?\s*\)"#)
            .expect("Telegram background URL regex is valid")
    });
    BACKGROUND_URL_RE
        .captures(style)
        .and_then(|captures| captures.get(1))
        .map(|value| clean_text(value.as_str()))
        .filter(|value| !value.is_empty())
}

fn telegram_message_block<'a>(html: &'a str, target: &str) -> Option<&'a str> {
    static DIV_RE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?is)<div\b[^>]*>").expect("Telegram div regex is valid"));
    let mut starts: Vec<usize> = Vec::new();
    let mut matched: Option<usize> = None;
    for found in DIV_RE.find_iter(html) {
        let tag = found.as_str();
        if !tag.contains("tgme_widget_message") {
            continue;
        }
        let attrs = parse_attributes(tag);
        let is_message = attrs.get("class").is_some_and(|classes| {
            classes
                .split_whitespace()
                .any(|class| class == "tgme_widget_message")
        });
        if !is_message {
            continue;
        }
        let start = found.start();
        starts.push(start);
        if attrs
            .get("data-post")
            .is_some_and(|post| post.eq_ignore_ascii_case(target))
        {
            matched = Some(start);
        }
    }
    let start = matched?;
    let end = starts
        .into_iter()
        .find(|candidate| *candidate > start)
        .unwrap_or(html.len());
    Some(&html[start..end])
}

fn telegram_message_text(block: &str) -> Option<String> {
    static MESSAGE_TEXT_RE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r#"(?is)<div\b[^>]*\bclass\s*=\s*["'][^"']*\btgme_widget_message_text\b[^"']*["'][^>]*>(.*?)</div\s*>"#,
        )
        .expect("Telegram text regex is valid")
    });
    MESSAGE_TEXT_RE
        .captures(block)
        .map(|captures| telegram_html_text(&captures[1]))
        .filter(|text| !text.is_empty())
}

fn telegram_owner_name(block: &str) -> Option<String> {
    static OWNER_NAME_RE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r#"(?is)<a\b[^>]*\bclass\s*=\s*["'][^"']*\btgme_widget_message_owner_name\b[^"']*["'][^>]*>(.*?)</a\s*>"#,
        )
        .expect("Telegram owner regex is valid")
    });
    OWNER_NAME_RE
        .captures(block)
        .map(|captures| telegram_html_text(&captures[1]))
        .filter(|name| !name.is_empty())
}

fn telegram_message_datetime(block: &str) -> Option<String> {
    static TIME_TAG_RE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?is)<time\b[^>]*>").expect("Telegram time regex is valid"));
    for tag in TIME_TAG_RE.find_iter(block) {
        let attrs = parse_attributes(tag.as_str());
        if let Some(value) = attrs.get("datetime") {
            let value = clean_text(value);
            if !value.is_empty() {
                return Some(value);
            }
        }
    }
    None
}

fn telegram_duration_seconds(raw: &str) -> Option<f64> {
    let parts: Vec<&str> = raw.trim().split(':').collect();
    if parts.is_empty()
        || parts.len() > 3
        || parts
            .iter()
            .any(|part| part.is_empty() || !part.chars().all(|c| c.is_ascii_digit()))
    {
        return None;
    }
    let mut total: u64 = 0;
    for part in parts {
        let value = part.parse::<u64>().ok()?;
        total = total.saturating_mul(60).saturating_add(value);
    }
    Some(total as f64)
}

fn telegram_video_duration(block: &str) -> Option<f64> {
    static VIDEO_DURATION_RE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r#"(?is)<time\b[^>]*\bclass\s*=\s*["'][^"']*\bmessage_video_duration\b[^"']*["'][^>]*>(.*?)</time\s*>"#,
        )
        .expect("Telegram video duration regex is valid")
    });
    VIDEO_DURATION_RE
        .captures(block)
        .map(|captures| telegram_html_text(&captures[1]))
        .and_then(|duration| telegram_duration_seconds(&duration))
        .filter(|seconds| *seconds > 0.0)
}

fn telegram_video_url(block: &str, base: &Url) -> Option<String> {
    let mut fallback = None;
    for tag in MEDIA_TAG_RE.find_iter(block) {
        let attrs = parse_attributes(tag.as_str());
        for key in ["src", "data-src"] {
            let Some(raw) = attrs.get(key) else {
                continue;
            };
            let Some(url) = absolute_http_url(base, raw) else {
                continue;
            };
            if is_media_url(&url) {
                return Some(url);
            }
            fallback.get_or_insert(url);
        }
    }
    fallback
}

fn telegram_video_thumbnail(block: &str, base: &Url) -> Option<String> {
    static VIDEO_THUMB_RE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r#"(?is)<i\b[^>]*\bclass\s*=\s*["'][^"']*\btgme_widget_message_video_thumb\b[^"']*["'][^>]*>"#,
        )
        .expect("Telegram video thumb regex is valid")
    });
    let tag = VIDEO_THUMB_RE.find(block)?.as_str();
    let attrs = parse_attributes(tag);
    let raw = attrs
        .get("style")
        .and_then(|style| telegram_style_url(style))?;
    absolute_http_url(base, &raw)
}

fn telegram_photo_urls(block: &str, base: &Url) -> Vec<String> {
    static ANCHOR_RE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?is)<a\b[^>]*>").expect("Telegram anchor regex is valid"));
    let mut images: Vec<String> = Vec::new();
    for tag in ANCHOR_RE.find_iter(block) {
        if !tag.as_str().contains("tgme_widget_message_photo_wrap") {
            continue;
        }
        let attrs = parse_attributes(tag.as_str());
        let is_photo = attrs.get("class").is_some_and(|classes| {
            classes
                .split_whitespace()
                .any(|class| class == "tgme_widget_message_photo_wrap")
        });
        if !is_photo {
            continue;
        }
        let Some(raw) = attrs
            .get("style")
            .and_then(|style| telegram_style_url(style))
        else {
            continue;
        };
        let Some(url) = absolute_http_url(base, &raw) else {
            continue;
        };
        if !images.contains(&url) {
            images.push(url);
        }
    }
    images
}

fn parse_telegram_message(html: &str, input: &str, url: &Url) -> Option<ResolveResult> {
    let (channel, id) = telegram_message_target(url)?;
    let block = telegram_message_block(html, &format!("{channel}/{id}"))?;
    let (fallback_title, fallback_author) = local_title(url, "telegram");
    let text = telegram_message_text(block).unwrap_or_default();
    let cleaned_text = clean_text(&text);
    let images = telegram_photo_urls(block, url);
    let video_url = telegram_video_url(block, url);
    let video_thumbnail = telegram_video_thumbnail(block, url);
    let duration = telegram_video_duration(block);
    let cover_url = images.first().cloned().or(video_thumbnail);
    let mut tags = extract_hashtags(&cleaned_text);
    if !images.is_empty() {
        push_unique_tag(&mut tags, "图片");
    }
    if video_url.is_some() {
        push_unique_tag(&mut tags, "视频");
    }
    let mut result = ResolveResult {
        source: "telegram".into(),
        source_url: input.to_string(),
        title: x_title(&cleaned_text, &fallback_title),
        author: telegram_owner_name(block).or(fallback_author),
        description: (!cleaned_text.is_empty()).then(|| truncate_chars(&cleaned_text, 2000)),
        cover_url,
        images,
        tags,
        year: year_from_date(telegram_message_datetime(block).as_deref()),
        ..Default::default()
    };
    if result.description.as_deref() == Some(result.title.as_str()) {
        result.description = None;
    }
    if let Some(video_url) = video_url {
        set_media_urls(&mut result, &video_url);
    }
    if result.duration_sec.is_none() {
        result.duration_sec = duration;
    }
    Some(result)
}

async fn resolve_telegram(url: &Url, input: &str, settings: &AppSettings) -> ResolveResult {
    let mut fallback = placeholder_for(input, url, "telegram");
    let Some((channel, id)) = telegram_message_target(url) else {
        return fallback;
    };
    let client = match build_client(settings, "telegram", Some(Duration::from_secs(25))) {
        Ok(client) => client,
        Err(error) => {
            fallback.warnings = vec![format!("本地读取 Telegram 页面失败：{error}")];
            return fallback;
        }
    };
    let mut errors: Vec<String> = Vec::new();
    for candidate in [
        format!("https://t.me/{channel}/{id}?embed=1&mode=tme"),
        format!("https://t.me/s/{channel}/{id}"),
    ] {
        match fetch_html(&client, &candidate).await {
            Ok(html) => {
                if let Some(resolved) = parse_telegram_message(&html, input, url) {
                    return resolved;
                }
                if let Some(error) = telegram_preview_error(&html) {
                    if !errors.contains(&error) {
                        errors.push(error);
                    }
                }
            }
            Err(error) => {
                if !errors.contains(&error) {
                    errors.push(error);
                }
            }
        }
    }
    let canonical = format!("https://t.me/{channel}/{id}");
    match fetch_html(&client, &canonical).await {
        Ok(html) => enrich_from_html(&html, url, "telegram", &mut fallback),
        Err(error) => {
            if !errors.contains(&error) {
                errors.push(error);
            }
        }
    }
    if errors.is_empty() {
        errors.push("公开预览页中没有找到该消息".into());
    }
    fallback.warnings = vec![format!(
        "Telegram 消息预览不可用（{}）；已保留原始链接并尝试读取页面摘要。若该频道限制了网页预览，请在 Telegram 内查看。",
        errors.join("；")
    )];
    fallback
}

async fn fetch_json_limited(client: &Client, endpoint: &str) -> Result<serde_json::Value, String> {
    const MAX_JSON_BYTES: usize = 2 * 1024 * 1024;
    let mut response = client
        .get(endpoint)
        .header("Accept", "application/json")
        // vxtwitter sits behind Cloudflare and serves an HTML challenge
        // (HTTP 403) to the shared browser User-Agent. These public metadata
        // APIs accept the app's own identifier, so override it for X calls.
        .header("User-Agent", X_METADATA_USER_AGENT)
        .send()
        .await
        .map_err(|error| format!("网络请求失败：{error}"))?;
    let status = response.status();
    if !status.is_success() {
        return Err(format!("返回 HTTP {}", status.as_u16()));
    }
    let mut body: Vec<u8> = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|error| format!("读取响应失败：{error}"))?
    {
        let remaining = MAX_JSON_BYTES.saturating_sub(body.len());
        if remaining == 0 {
            return Err("响应内容超过大小限制".into());
        }
        let take = chunk.len().min(remaining);
        if chunk.len() > remaining {
            return Err("响应内容超过大小限制".into());
        }
        body.extend_from_slice(&chunk[..take]);
    }
    serde_json::from_slice(&body).map_err(|error| format!("返回内容不是有效 JSON：{error}"))
}

const INSTAGRAM_WEB_USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36";
const MAX_INSTAGRAM_JSON_BYTES: usize = 8 * 1024 * 1024;

fn instagram_shortcode(url: &Url) -> Option<String> {
    let segments: Vec<&str> = url.path_segments()?.filter(|s| !s.is_empty()).collect();
    let index = segments
        .iter()
        .position(|segment| matches!(*segment, "p" | "reel" | "reels" | "tv"))?;
    let code = *segments.get(index + 1)?;
    if (4..=24).contains(&code.len())
        && code
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        Some(code.to_string())
    } else {
        None
    }
}

fn instagram_shortcode_to_pk(code: &str) -> Option<u64> {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut value: u64 = 0;
    for byte in code.bytes() {
        let index = ALPHABET.iter().position(|candidate| *candidate == byte)? as u64;
        value = value.checked_mul(64)?.checked_add(index)?;
    }
    Some(value)
}

fn instagram_best_candidate(candidates: Option<&Vec<serde_json::Value>>) -> Option<String> {
    let mut best: Option<(u64, &str)> = None;
    for candidate in candidates? {
        let Some(url) = candidate
            .get("url")
            .and_then(serde_json::Value::as_str)
            .map(str::trim)
            .filter(|url| !url.is_empty())
        else {
            continue;
        };
        let width = candidate
            .get("width")
            .and_then(serde_json::Value::as_u64)
            .unwrap_or(0);
        let height = candidate
            .get("height")
            .and_then(serde_json::Value::as_u64)
            .unwrap_or(0);
        let area = width.saturating_mul(height);
        if best.is_none_or(|(best_area, _)| area > best_area) {
            best = Some((area, url));
        }
    }
    best.map(|(_, url)| url.to_string())
}

fn instagram_api_error(value: &serde_json::Value, status: Option<u16>) -> String {
    let message = value
        .get("message")
        .and_then(serde_json::Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    let require_login = value
        .get("require_login")
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(false);
    if require_login {
        return "需要登录 Instagram（请到 设置 → X / Instagram 粘贴 Cookie 或从 Chrome / Edge 读取）"
            .to_string();
    }
    match status {
        Some(code) if message.is_empty() => format!("Instagram 媒体接口返回 HTTP {code}"),
        Some(code) => format!("Instagram 媒体接口返回 HTTP {code}：{message}"),
        None if message.is_empty() => "Instagram 媒体接口返回失败".to_string(),
        None => message.to_string(),
    }
}

/// Read an Instagram post through the same web endpoint yt-dlp uses. The
/// extractor drops image-only carousel items, so this fallback supplies their
/// cover image, caption, author, tags and year.
async fn fetch_instagram_media(
    url: &Url,
    input: &str,
    settings: &AppSettings,
    cookie_jar: Option<&Path>,
) -> Result<ResolveResult, String> {
    let shortcode = instagram_shortcode(url)
        .ok_or_else(|| "链接中没有可识别的 Instagram 帖子代码".to_string())?;
    let pk = instagram_shortcode_to_pk(&shortcode)
        .ok_or_else(|| "无法解析 Instagram 帖子编号".to_string())?;
    let endpoint = format!("https://www.instagram.com/api/v1/media/{pk}/info/");
    let client = build_client(settings, "instagram", Some(Duration::from_secs(20)))?;
    let mut request = client
        .get(&endpoint)
        .header("User-Agent", INSTAGRAM_WEB_USER_AGENT)
        .header("Accept", "*/*")
        .header("Accept-Language", "en-US,en;q=0.9")
        .header(
            "sec-ch-ua",
            r#""Chromium";v="152", "Not?A_Brand";v="24", "Google Chrome";v="152""#,
        )
        .header("sec-ch-ua-mobile", "?0")
        .header("sec-ch-ua-platform", "\"Windows\"")
        .header("sec-fetch-site", "none")
        .header("sec-fetch-mode", "navigate")
        .header("sec-fetch-user", "?1")
        .header("sec-fetch-dest", "document")
        .header("upgrade-insecure-requests", "1")
        .header("priority", "u=0, i")
        .header("cache-control", "max-age=0")
        .header("x-ig-app-id", "936619743392459")
        .header("x-asbd-id", "359341")
        .header("x-ig-www-claim", "0")
        .header("origin", "https://www.instagram.com")
        .header("referer", "https://www.instagram.com/");
    if let Some(cookie) =
        cookie_jar.and_then(|jar| crate::x::cookie_header(jar, &crate::x::INSTAGRAM_COOKIE_SITE))
    {
        request = request.header("Cookie", cookie);
    }
    let mut response = request
        .send()
        .await
        .map_err(|error| format!("网络请求失败：{error}"))?;
    let status = response.status();
    let mut body: Vec<u8> = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|error| format!("读取响应失败：{error}"))?
    {
        let remaining = MAX_INSTAGRAM_JSON_BYTES.saturating_sub(body.len());
        if remaining == 0 {
            return Err("响应内容超过大小限制".into());
        }
        let take = chunk.len().min(remaining);
        if chunk.len() > remaining {
            return Err("响应内容超过大小限制".into());
        }
        body.extend_from_slice(&chunk[..take]);
    }
    let value: serde_json::Value = serde_json::from_slice(&body).map_err(|_| {
        "Instagram 媒体接口返回的内容不是有效 JSON（可能需要登录或验证）".to_string()
    })?;
    if !status.is_success() {
        return Err(instagram_api_error(&value, Some(status.as_u16())));
    }
    let fallback_title = local_title(url, "instagram").0;
    parse_instagram_media_info(&value, input, &fallback_title)
}

fn parse_instagram_media_info(
    value: &serde_json::Value,
    input: &str,
    fallback_title: &str,
) -> Result<ResolveResult, String> {
    if value.get("status").and_then(serde_json::Value::as_str) != Some("ok") {
        return Err(instagram_api_error(value, None));
    }
    let item = value
        .get("items")
        .and_then(serde_json::Value::as_array)
        .and_then(|items| items.first())
        .ok_or_else(|| "Instagram 媒体接口没有返回帖子内容".to_string())?;
    let caption = item
        .pointer("/caption/text")
        .and_then(serde_json::Value::as_str)
        .or_else(|| item.get("caption").and_then(serde_json::Value::as_str))
        .unwrap_or("")
        .trim()
        .to_string();
    let username = item
        .pointer("/user/username")
        .and_then(serde_json::Value::as_str)
        .map(str::trim)
        .filter(|name| !name.is_empty());
    let full_name = item
        .pointer("/user/full_name")
        .and_then(serde_json::Value::as_str)
        .map(clean_text)
        .filter(|name| !name.is_empty());
    let author =
        full_name.or_else(|| username.map(|name| format!("@{}", name.trim_start_matches('@'))));
    let title_text = username
        .map(|name| format!("Post by {}", name.trim_start_matches('@')))
        .unwrap_or_else(|| fallback_title.to_string());

    let carousel = item
        .get("carousel_media")
        .and_then(serde_json::Value::as_array)
        .filter(|items| !items.is_empty());
    let nodes: Vec<&serde_json::Value> = carousel
        .map(|items| items.iter().collect())
        .unwrap_or_else(|| vec![item]);

    let mut has_image = false;
    let mut has_video = false;
    let mut cover: Option<String> = None;
    let mut video_url: Option<String> = None;
    let mut images: Vec<String> = Vec::new();
    for node in nodes {
        let is_video = node.get("media_type").and_then(serde_json::Value::as_i64) == Some(2)
            || node
                .get("video_versions")
                .and_then(serde_json::Value::as_array)
                .is_some_and(|versions| !versions.is_empty());
        let image = instagram_best_candidate(
            node.pointer("/image_versions2/candidates")
                .and_then(serde_json::Value::as_array),
        )
        .or_else(|| {
            node.get("thumbnail_url")
                .and_then(serde_json::Value::as_str)
                .map(str::to_string)
        });
        if is_video {
            has_video = true;
            if video_url.is_none() {
                video_url = instagram_best_candidate(
                    node.get("video_versions")
                        .and_then(serde_json::Value::as_array),
                );
            }
        } else if image.is_some() {
            has_image = true;
            if let Some(image_url) = &image {
                if !images.contains(image_url) {
                    images.push(image_url.clone());
                }
            }
        }
        if cover.is_none() {
            cover = image;
        }
    }
    if !has_image && !has_video {
        return Err("Instagram 媒体接口没有返回可用的图片或视频".to_string());
    }

    let cleaned_description = clean_text(&caption);
    let mut tags = extract_hashtags(&caption);
    if has_image {
        push_unique_tag(&mut tags, "图片");
    }
    if has_video {
        push_unique_tag(&mut tags, "视频");
    }
    let year = item
        .get("taken_at")
        .and_then(serde_json::Value::as_i64)
        .and_then(|seconds| chrono::DateTime::<chrono::Utc>::from_timestamp(seconds, 0))
        .map(|date| date.year() as i64);
    let mut result = ResolveResult {
        source: "instagram".to_string(),
        source_url: input.to_string(),
        title: x_title(&title_text, fallback_title),
        author,
        tags,
        description: (!cleaned_description.is_empty())
            .then(|| truncate_chars(&cleaned_description, 2000)),
        cover_url: cover,
        images,
        duration_sec: item
            .get("video_duration")
            .and_then(serde_json::Value::as_f64)
            .filter(|duration| *duration > 0.0),
        year,
        ..Default::default()
    };
    if result.description.as_deref() == Some(result.title.as_str()) {
        result.description = None;
    }
    if let Some(url) = video_url {
        set_media_urls(&mut result, &url);
    }
    Ok(result)
}

async fn resolve_instagram(
    url: &Url,
    input: &str,
    settings: &AppSettings,
    cookie_jar: Option<&Path>,
) -> Result<ResolveResult, String> {
    match crate::x::resolve_with_ytdlp(url, input, settings, cookie_jar, "instagram").await {
        Ok(mut resolved) => {
            if resolved.playback_url.is_some() || resolved.download_url.is_some() {
                return Ok(resolved);
            }
            match fetch_instagram_media(url, input, settings, cookie_jar).await {
                Ok(fallback) => {
                    if resolved.title.trim().is_empty() {
                        resolved.title = fallback.title;
                    }
                    if resolved.author.is_none() {
                        resolved.author = fallback.author;
                    }
                    if resolved.cover_url.is_none() {
                        resolved.cover_url = fallback.cover_url;
                    }
                    if resolved.description.is_none() {
                        resolved.description = fallback.description;
                    }
                    if resolved.year.is_none() {
                        resolved.year = fallback.year;
                    }
                    if resolved.duration_sec.is_none() {
                        resolved.duration_sec = fallback.duration_sec;
                    }
                    if resolved.images.is_empty() {
                        resolved.images = fallback.images;
                    }
                    for tag in fallback.tags {
                        push_unique_tag(&mut resolved.tags, &tag);
                    }
                    Ok(resolved)
                }
                Err(error) => {
                    resolved
                        .warnings
                        .push(format!("Instagram 媒体接口读取失败（{error}）"));
                    Ok(resolved)
                }
            }
        }
        Err(ytdlp_error) => match fetch_instagram_media(url, input, settings, cookie_jar).await {
            Ok(resolved) => Ok(resolved),
            Err(api_error) => Err(format!(
                "yt-dlp：{ytdlp_error}；Instagram 媒体接口：{api_error}"
            )),
        },
    }
}

pub(crate) fn truncate_chars(text: &str, limit: usize) -> String {
    let count = text.chars().count();
    if count <= limit {
        return text.to_string();
    }
    let mut shortened: String = text.chars().take(limit).collect();
    shortened.push('…');
    shortened
}

pub(crate) fn x_title(text: &str, fallback: &str) -> String {
    let cleaned = clean_text(text);
    if cleaned.is_empty() {
        fallback.to_string()
    } else {
        truncate_chars(&cleaned, 72)
    }
}

pub(crate) fn extract_hashtags(text: &str) -> Vec<String> {
    static HASHTAG_RE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"[#＃]([\p{L}\p{N}_]+)").expect("hashtag regex is valid"));
    dedupe_tags(
        HASHTAG_RE
            .captures_iter(text)
            .filter_map(|captures| captures.get(1).map(|capture| capture.as_str().to_string())),
    )
}

fn year_from_date(raw: Option<&str>) -> Option<i64> {
    static YEAR_RE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"\b(19|20)\d{2}\b").expect("year regex is valid"));
    let value = raw?;
    YEAR_RE
        .find(value)
        .and_then(|found| found.as_str().parse::<i64>().ok())
}

/// Collect every photo URL from a fxtwitter media object, preserving the
/// gallery order and dropping blank or repeated entries. This mirrors
/// x-download's `_fxtwitter_extract`: its gallery is the full `media.photos`
/// list, with the first photo also used as the thumbnail.
fn fx_photo_urls(media: Option<&serde_json::Value>) -> Vec<String> {
    let mut images = Vec::new();
    let Some(photos) = media
        .and_then(|media| media.get("photos"))
        .and_then(|photos| photos.as_array())
    else {
        return images;
    };
    for photo in photos {
        if let Some(url) = photo.get("url").and_then(|value| value.as_str()) {
            push_unique_photo_url(&mut images, url);
        }
    }
    images
}

fn push_unique_photo_url(images: &mut Vec<String>, raw: &str) {
    let url = raw.trim();
    if !url.is_empty() && !images.iter().any(|existing| existing == url) {
        images.push(url.to_string());
    }
}

fn x_post_author(author: Option<&serde_json::Value>) -> Option<String> {
    author
        .and_then(|author| {
            author
                .get("name")
                .and_then(|value| value.as_str())
                .filter(|name| !name.trim().is_empty())
                .or_else(|| author.get("screen_name").and_then(|value| value.as_str()))
        })
        .map(clean_text)
        .filter(|name| !name.is_empty())
}

fn x_post_description(text: &str) -> Option<String> {
    let cleaned = clean_text(text);
    (!cleaned.is_empty()).then(|| truncate_chars(&cleaned, 2000))
}

fn fx_cover_url(images: &[String], videos: Option<&Vec<serde_json::Value>>) -> Option<String> {
    images.first().cloned().or_else(|| {
        videos
            .and_then(|videos| videos.first())
            .and_then(|video| video.get("thumbnail_url"))
            .and_then(|value| value.as_str())
            .filter(|url| !url.trim().is_empty())
            .map(str::to_string)
    })
}

/// Fill the fields shared by every X parser and apply video URLs if present.
fn finish_x_result(
    mut result: ResolveResult,
    video_url: Option<&str>,
    duration: Option<f64>,
) -> ResolveResult {
    if result.description.as_deref() == Some(result.title.as_str()) {
        result.description = None;
    }
    if let Some(video_url) = video_url {
        set_media_urls(&mut result, video_url);
    }
    if result.duration_sec.is_none() && duration.is_some_and(|value| value > 0.0) {
        result.duration_sec = duration;
    }
    result
}

fn parse_fx_tweet(
    value: &serde_json::Value,
    input: &str,
    fallback_title: &str,
) -> Result<ResolveResult, String> {
    let tweet = value
        .get("tweet")
        .filter(|tweet| tweet.is_object())
        .ok_or_else(|| {
            value
                .get("message")
                .and_then(|message| message.as_str())
                .unwrap_or("响应缺少帖子字段")
                .to_string()
        })?;
    let text = tweet
        .get("text")
        .and_then(|value| value.as_str())
        .unwrap_or_default();
    let author = x_post_author(tweet.get("author"));
    let media = tweet.get("media");
    let images = fx_photo_urls(media);
    let videos = media
        .and_then(|media| media.get("videos"))
        .and_then(|videos| videos.as_array());
    let cover_url = fx_cover_url(&images, videos);
    let video = videos.and_then(|videos| {
        videos.iter().find_map(|video| {
            video
                .get("url")
                .and_then(|value| value.as_str())
                .or_else(|| {
                    video
                        .get("variants")
                        .and_then(|variants| variants.as_array())
                        .and_then(|variants| {
                            variants
                                .iter()
                                .filter_map(|variant| {
                                    variant.get("url").and_then(|value| value.as_str())
                                })
                                .find(|url| is_media_url(url))
                        })
                })
        })
    });
    let duration = videos
        .and_then(|videos| videos.first())
        .and_then(|video| video.get("duration"))
        .and_then(|value| value.as_f64());
    let mut tags = extract_hashtags(text);
    if !images.is_empty() {
        push_unique_tag(&mut tags, "图片");
    }
    if videos.is_some_and(|videos| !videos.is_empty()) {
        push_unique_tag(&mut tags, "视频");
    }
    let result = ResolveResult {
        source: "x".into(),
        source_url: input.to_string(),
        title: x_title(text, fallback_title),
        author,
        description: x_post_description(text),
        cover_url,
        images,
        tags,
        year: year_from_date(tweet.get("created_at").and_then(|value| value.as_str())),
        ..Default::default()
    };
    Ok(finish_x_result(result, video, duration))
}

/// Height encoded in a video URL such as .../vid/avc1/1920x1080/abc.mp4.
fn fx_url_height(url: &str) -> u64 {
    static DIMENSION_RE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"/(\d{2,5})x(\d{2,5})(?:/|$)").expect("dimension regex is valid")
    });
    DIMENSION_RE
        .captures(url)
        .and_then(|captures| captures.get(2))
        .and_then(|height| height.as_str().parse::<u64>().ok())
        .unwrap_or(0)
}

/// fxtwitter v2 payload: { "status": { text, author, media: { photos, videos } } }.
fn parse_fx_status(
    value: &serde_json::Value,
    input: &str,
    fallback_title: &str,
) -> Result<ResolveResult, String> {
    let status = value
        .get("status")
        .filter(|status| status.is_object())
        .ok_or_else(|| {
            value
                .get("message")
                .and_then(|message| message.as_str())
                .unwrap_or("响应缺少帖子字段")
                .to_string()
        })?;
    let text = status
        .get("text")
        .and_then(|value| value.as_str())
        .unwrap_or_default();
    let author = x_post_author(status.get("author"));
    let media = status.get("media");
    let images = fx_photo_urls(media);
    let videos = media
        .and_then(|media| media.get("videos"))
        .and_then(|videos| videos.as_array());
    let cover_url = fx_cover_url(&images, videos);

    // Pick the best non-HLS mp4 across the video formats. The v2 payload often
    // omits height on individual formats, so fall back to the dimensions in the
    // URL, then to the video's own height.
    let mut best: Option<(u64, f64, String)> = None;
    let mut hls_fallback: Option<String> = None;
    let mut consider = |url: &str, height: u64, bitrate: f64| {
        let is_hls =
            url.contains(".m3u8") || url.split('?').next().unwrap_or(url).ends_with(".m3u8");
        if is_hls {
            if hls_fallback.is_none() {
                hls_fallback = Some(url.to_string());
            }
            return;
        }
        let candidate = (height, bitrate, url.to_string());
        if best
            .as_ref()
            .map(|(best_height, best_bitrate, _)| {
                (candidate.0, candidate.1) > (*best_height, *best_bitrate)
            })
            .unwrap_or(true)
        {
            best = Some(candidate);
        }
    };
    if let Some(videos) = videos {
        for video in videos {
            let video_height = video
                .get("height")
                .and_then(|value| value.as_u64())
                .unwrap_or(0);
            if let Some(url) = video.get("url").and_then(|value| value.as_str()) {
                let height = if video_height > 0 {
                    video_height
                } else {
                    fx_url_height(url)
                };
                consider(url, height, 0.0);
            }
            if let Some(formats) = video.get("formats").and_then(|value| value.as_array()) {
                for format in formats {
                    let Some(url) = format.get("url").and_then(|value| value.as_str()) else {
                        continue;
                    };
                    let height = format
                        .get("height")
                        .and_then(|value| value.as_u64())
                        .filter(|height| *height > 0)
                        .unwrap_or_else(|| fx_url_height(url));
                    let height = if height > 0 { height } else { video_height };
                    let bitrate = format
                        .get("bitrate")
                        .and_then(|value| value.as_f64())
                        .or_else(|| format.get("tbr").and_then(|value| value.as_f64()))
                        .unwrap_or(0.0);
                    consider(url, height, bitrate);
                }
            }
        }
    }
    let video_url = best.map(|(_, _, url)| url).or(hls_fallback);
    let duration = videos
        .and_then(|videos| videos.first())
        .and_then(|video| video.get("duration"))
        .and_then(|value| value.as_f64());
    let mut tags = extract_hashtags(text);
    if !images.is_empty() {
        push_unique_tag(&mut tags, "图片");
    }
    if videos.is_some_and(|videos| !videos.is_empty()) {
        push_unique_tag(&mut tags, "视频");
    }
    let result = ResolveResult {
        source: "x".into(),
        source_url: input.to_string(),
        title: x_title(text, fallback_title),
        author,
        description: x_post_description(text),
        cover_url,
        images,
        tags,
        year: year_from_date(status.get("created_at").and_then(|value| value.as_str())),
        ..Default::default()
    };
    Ok(finish_x_result(result, video_url.as_deref(), duration))
}

fn parse_vx_tweet(
    value: &serde_json::Value,
    input: &str,
    fallback_title: &str,
) -> Result<ResolveResult, String> {
    let tweet = value
        .get("tweet")
        .filter(|tweet| tweet.is_object())
        .unwrap_or(value);
    let text = tweet
        .get("text")
        .and_then(|value| value.as_str())
        .ok_or_else(|| {
            value
                .get("error")
                .and_then(|error| error.as_str())
                .or_else(|| tweet.get("error").and_then(|error| error.as_str()))
                .unwrap_or("响应缺少帖子字段")
                .to_string()
        })?;
    let author = tweet
        .get("user_name")
        .and_then(|value| value.as_str())
        .filter(|name| !name.trim().is_empty())
        .or_else(|| {
            tweet
                .get("user_screen_name")
                .and_then(|value| value.as_str())
        })
        .map(|name| clean_text(name.trim_start_matches('@')))
        .filter(|name| !name.is_empty());
    let media = tweet
        .get("media_extended")
        .and_then(|value| value.as_array());
    let images = media
        .map(|entries| {
            let mut images = Vec::new();
            for entry in entries {
                if entry.get("type").and_then(|value| value.as_str()) == Some("image") {
                    if let Some(url) = entry.get("url").and_then(|value| value.as_str()) {
                        push_unique_photo_url(&mut images, url);
                    }
                }
            }
            images
        })
        .unwrap_or_default();
    let cover = media
        .and_then(|media| {
            media.iter().find_map(|entry| {
                let kind = entry
                    .get("type")
                    .and_then(|value| value.as_str())
                    .unwrap_or_default();
                if kind == "image" {
                    entry.get("url").and_then(|value| value.as_str())
                } else {
                    entry
                        .get("thumbnail_url")
                        .and_then(|value| value.as_str())
                        .or_else(|| entry.get("url").and_then(|value| value.as_str()))
                }
            })
        })
        .or_else(|| tweet.get("thumbnail_url").and_then(|value| value.as_str()));
    let cover_url = images
        .first()
        .cloned()
        .or_else(|| cover.map(str::to_string));
    let video = media.and_then(|media| {
        media.iter().find_map(|entry| {
            let kind = entry
                .get("type")
                .and_then(|value| value.as_str())
                .unwrap_or_default();
            if kind == "video" || kind == "gif" {
                entry.get("url").and_then(|value| value.as_str())
            } else {
                None
            }
        })
    });
    let duration_sec = media.and_then(|media| {
        media.iter().find_map(|entry| {
            let kind = entry
                .get("type")
                .and_then(|value| value.as_str())
                .unwrap_or_default();
            if kind == "video" || kind == "gif" {
                entry
                    .get("duration_millis")
                    .and_then(|value| value.as_f64())
                    .filter(|millis| *millis > 0.0)
                    .map(|millis| millis / 1000.0)
            } else {
                None
            }
        })
    });
    let mut tags = extract_hashtags(text);
    if let Some(entries) = media {
        let mut has_image = false;
        let mut has_video = false;
        let mut has_gif = false;
        for entry in entries {
            match entry
                .get("type")
                .and_then(|value| value.as_str())
                .unwrap_or_default()
            {
                "image" => has_image = true,
                "video" => has_video = true,
                "gif" => has_gif = true,
                _ => {}
            }
        }
        if has_image {
            push_unique_tag(&mut tags, "图片");
        }
        if has_video {
            push_unique_tag(&mut tags, "视频");
        }
        if has_gif {
            push_unique_tag(&mut tags, "GIF");
        }
    }
    let result = ResolveResult {
        source: "x".into(),
        source_url: input.to_string(),
        title: x_title(text, fallback_title),
        author,
        description: x_post_description(text),
        cover_url,
        images,
        tags,
        year: year_from_date(
            tweet
                .get("date")
                .and_then(|value| value.as_str())
                .or_else(|| tweet.get("created_at").and_then(|value| value.as_str())),
        ),
        ..Default::default()
    };
    Ok(finish_x_result(result, video, duration_sec))
}

async fn fetch_x_public(
    url: &Url,
    input: &str,
    settings: &AppSettings,
    cookie_jar: Option<&Path>,
) -> Result<ResolveResult, String> {
    let id = x_status_id(url).ok_or_else(|| "链接中没有可识别的帖子编号".to_string())?;
    let client = build_client(settings, "x", Some(Duration::from_secs(18)))?;
    let fallback_title = local_title(url, "x").0;
    let endpoints = [
        (
            "fxtwitter",
            format!("https://api.fxtwitter.com/2/status/{id}"),
            "v2",
        ),
        (
            "fxtwitter",
            format!("https://api.fxtwitter.com/status/{id}"),
            "v1",
        ),
        (
            "vxtwitter",
            format!("https://api.vxtwitter.com/Twitter/status/{id}"),
            "vx",
        ),
    ];
    let mut failures = Vec::new();
    for (name, endpoint, kind) in endpoints {
        match fetch_json_limited(&client, &endpoint).await {
            Ok(value) => {
                let parsed = match kind {
                    "v2" => parse_fx_status(&value, input, &fallback_title),
                    "v1" => parse_fx_tweet(&value, input, &fallback_title),
                    _ => parse_vx_tweet(&value, input, &fallback_title),
                };
                match parsed {
                    Ok(result) => return Ok(result),
                    Err(error) => failures.push(format!("{name}：{error}")),
                }
            }
            Err(error) => failures.push(format!("{name}：{error}")),
        }
    }
    match crate::x::resolve_with_ytdlp(url, input, settings, cookie_jar, "x").await {
        Ok(result) => return Ok(result),
        Err(error) => failures.push(format!("yt-dlp：{error}")),
    }
    Err(failures.join("；"))
}

async fn call_external(
    input: &str,
    source: &str,
    settings: &AppSettings,
) -> Result<ResolveResult, String> {
    let endpoint =
        Url::parse(settings.resolver_url.trim()).map_err(|_| "地址不是有效 URL".to_string())?;
    if !matches!(endpoint.scheme(), "http" | "https") {
        return Err("地址只支持 http 或 https".into());
    }
    let client = build_client(settings, source, Some(Duration::from_secs(32)))?;
    let response = client
        .post(endpoint)
        .header("Accept", "application/json")
        .json(&serde_json::json!({ "url": input, "source": source }))
        .send()
        .await
        .map_err(|error| format!("请求失败：{error}"))?;
    let status = response.status();
    if !status.is_success() {
        return Err(format!("返回 HTTP {}", status.as_u16()));
    }
    response
        .json::<ResolveResult>()
        .await
        .map_err(|error| format!("返回内容不是有效的解析结果：{error}"))
}

fn apply_external_defaults(
    result: &mut ResolveResult,
    url: &Url,
    input: &str,
    detected_source: &str,
    fallback_title: &str,
) {
    if !KNOWN_SOURCES.contains(&result.source.trim()) {
        result.source = detected_source.to_string();
    } else {
        result.source = result.source.trim().to_string();
    }
    result.source_url = input.to_string();
    if result.title.trim().is_empty() {
        result.title = fallback_title.to_string();
    } else {
        result.title = clean_text(&result.title);
    }
    if let Some(author) = result.author.take() {
        let cleaned = clean_text(&author);
        result.author = (!cleaned.is_empty()).then_some(cleaned);
    }
    if let Some(description) = result.description.take() {
        let cleaned = clean_text(&description);
        result.description = (!cleaned.is_empty()).then_some(cleaned);
    }
    result.tags = dedupe_tags(std::mem::take(&mut result.tags));
    result.performers = std::mem::take(&mut result.performers)
        .into_iter()
        .map(|name| clean_text(&name))
        .filter(|name| !name.is_empty())
        .collect();
    result.cover_url = result
        .cover_url
        .take()
        .and_then(|raw| absolute_http_url(url, &raw));
    result.playback_url = result
        .playback_url
        .take()
        .and_then(|raw| absolute_http_url(url, &raw));
    result.download_url = result
        .download_url
        .take()
        .and_then(|raw| absolute_http_url(url, &raw));
    let mut images = Vec::new();
    for raw in std::mem::take(&mut result.images) {
        if let Some(image) = absolute_http_url(url, &raw) {
            if !images.contains(&image) {
                images.push(image);
            }
        }
    }
    result.images = images;
}

async fn fetch_html(client: &Client, input: &str) -> Result<String, String> {
    let mut response = client
        .get(input)
        .header("Accept", "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5")
        .header("Accept-Language", "zh-CN,zh;q=0.9,en;q=0.8")
        .send()
        .await
        .map_err(|error| format!("网络请求失败：{error}"))?;
    let status = response.status();
    if !status.is_success() {
        return Err(format!("来源站返回 HTTP {}", status.as_u16()));
    }
    if let Some(content_type) = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .map(|value| value.to_ascii_lowercase())
    {
        let textual = content_type.contains("html")
            || content_type.contains("text/plain")
            || content_type.contains("xml");
        if !textual {
            return Err(format!("来源返回了非网页内容（{content_type}）"));
        }
    }

    let mut body: Vec<u8> = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|error| format!("读取来源页失败：{error}"))?
    {
        let remaining = MAX_HTML_BYTES.saturating_sub(body.len());
        if remaining == 0 {
            break;
        }
        let take = chunk.len().min(remaining);
        body.extend_from_slice(&chunk[..take]);
        if body.len() >= MAX_HTML_BYTES {
            break;
        }
    }
    Ok(String::from_utf8_lossy(&body).into_owned())
}

pub(crate) fn clean_text(raw: &str) -> String {
    let decoded = html_escape::decode_html_entities(raw);
    decoded.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn clean_page_title(raw: &str) -> String {
    let mut title = clean_text(raw);
    let lower = title.to_ascii_lowercase();
    for suffix in [
        " - missav",
        " | missav",
        " - missav.ai",
        " | missav.ai",
        " - missav.com",
        " | missav.com",
    ] {
        if lower.ends_with(suffix) {
            let keep = title.len().saturating_sub(suffix.len());
            title.truncate(keep);
            title = title.trim().to_string();
            break;
        }
    }
    title
}

pub(crate) fn dedupe_tags<I>(raw: I) -> Vec<String>
where
    I: IntoIterator<Item = String>,
{
    let mut result = Vec::new();
    for tag in raw {
        let normalized = tag
            .trim()
            .trim_matches(|c: char| c == '#' || c == '＃' || c.is_whitespace())
            .to_string();
        if normalized.is_empty()
            || normalized.chars().count() > 28
            || normalized.chars().any(|c| c == '\n' || c == '\r')
        {
            continue;
        }
        if !result
            .iter()
            .any(|existing: &String| existing.eq_ignore_ascii_case(&normalized))
        {
            result.push(normalized);
        }
        if result.len() >= 12 {
            break;
        }
    }
    result
}

fn absolute_http_url(base: &Url, raw: &str) -> Option<String> {
    let value = clean_text(raw);
    if value.is_empty() {
        return None;
    }
    let joined = base.join(&value).ok()?;
    if matches!(joined.scheme(), "http" | "https") {
        Some(joined.to_string())
    } else {
        None
    }
}

fn parse_attributes(tag: &str) -> HashMap<String, String> {
    static ATTRIBUTE_RE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r##"(?is)([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))"##,
        )
        .expect("attribute regex is valid")
    });
    let mut attrs = HashMap::new();
    for captures in ATTRIBUTE_RE.captures_iter(tag) {
        let key = captures[1].to_ascii_lowercase();
        let value = captures
            .get(2)
            .or_else(|| captures.get(3))
            .or_else(|| captures.get(4))
            .map(|group| group.as_str())
            .unwrap_or_default();
        attrs.entry(key).or_insert_with(|| value.to_string());
    }
    attrs
}

pub(crate) fn extract_meta(html: &str) -> HashMap<String, String> {
    let mut meta = HashMap::new();
    for tag in META_TAG_RE.find_iter(html) {
        let attrs = parse_attributes(tag.as_str());
        let Some(key) = attrs
            .get("property")
            .or_else(|| attrs.get("name"))
            .or_else(|| attrs.get("itemprop"))
            .map(|value| value.trim().to_ascii_lowercase())
        else {
            continue;
        };
        let Some(content) = attrs.get("content") else {
            continue;
        };
        let value = clean_text(content);
        if !value.is_empty() {
            meta.entry(key).or_insert(value);
        }
    }
    meta
}

/// Collect every value for one metadata key in document order. `extract_meta`
/// keeps only the first occurrence; that is fine for singleton Open Graph
/// fields but loses repeated MissAV `og:video:tag` entries.
pub(crate) fn extract_meta_values(html: &str, key: &str) -> Vec<String> {
    let target = key.trim().to_ascii_lowercase();
    let mut values = Vec::new();
    for tag in META_TAG_RE.find_iter(html) {
        let attrs = parse_attributes(tag.as_str());
        let Some(name) = attrs
            .get("property")
            .or_else(|| attrs.get("name"))
            .or_else(|| attrs.get("itemprop"))
            .map(|value| value.trim().to_ascii_lowercase())
        else {
            continue;
        };
        if name != target {
            continue;
        }
        let Some(content) = attrs.get("content") else {
            continue;
        };
        let value = clean_text(content);
        if !value.is_empty() {
            values.push(value);
        }
    }
    values
}

pub(crate) fn pick<'a>(meta: &'a HashMap<String, String>, keys: &[&str]) -> Option<&'a str> {
    keys.iter()
        .find_map(|key| meta.get(*key).map(|value| value.as_str()))
}

fn extract_title_from_html(html: &str, meta: &HashMap<String, String>) -> Option<String> {
    if let Some(value) = pick(meta, &["og:title", "twitter:title", "headline"]) {
        let cleaned = clean_page_title(value);
        if !cleaned.is_empty() {
            return Some(cleaned);
        }
    }
    static TITLE_RE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?is)<title\b[^>]*>(.*?)</title>").expect("title regex is valid")
    });
    TITLE_RE
        .captures(html)
        .and_then(|captures| captures.get(1))
        .map(|group| clean_page_title(group.as_str()))
        .filter(|title| !title.is_empty())
}

fn extract_video_candidates(html: &str, base: &Url) -> Vec<String> {
    let mut candidates: Vec<String> = Vec::new();
    let unescaped = html.replace("\\/", "/");

    for tag in MEDIA_TAG_RE.find_iter(&unescaped) {
        let attrs = parse_attributes(tag.as_str());
        for key in ["src", "data-src"] {
            if let Some(raw) = attrs.get(key) {
                if let Some(url) = absolute_http_url(base, raw) {
                    if is_media_url(&url) {
                        candidates.push(url);
                    }
                }
            }
        }
    }

    static INLINE_MEDIA_RE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r#"(?i)(?:https?:)?//[^\s"'<>\\]+?\.(?:m3u8|mp4|webm|mov|m4v|ogv|mkv)(?:\?[^\s"'<>\\]*)?"#,
        )
        .expect("inline media regex is valid")
    });
    for found in INLINE_MEDIA_RE.find_iter(&unescaped) {
        let mut raw = found
            .as_str()
            .trim_end_matches([')', ';', ',', '}', ']'])
            .to_string();
        if raw.starts_with("//") {
            raw = format!("https:{raw}");
        }
        if let Some(url) = absolute_http_url(base, &raw) {
            if is_media_url(&url) {
                candidates.push(url);
            }
        }
    }

    let mut seen = Vec::new();
    candidates.retain(|url| {
        if seen.contains(url) {
            false
        } else {
            seen.push(url.clone());
            true
        }
    });
    candidates
}

fn set_media_urls(result: &mut ResolveResult, media_url: &str) {
    if result.playback_url.is_none() {
        result.playback_url = Some(media_url.to_string());
    }
    let hls = Url::parse(media_url)
        .ok()
        .and_then(|url| extension_of(&url))
        .map(|extension| extension == "m3u8")
        .unwrap_or(false);
    if !hls && result.download_url.is_none() {
        result.download_url = Some(media_url.to_string());
    }
}

fn collect_json_ld_nodes(
    value: &serde_json::Value,
    output: &mut Vec<serde_json::Value>,
    depth: usize,
) {
    if depth > 4 || output.len() >= 64 {
        return;
    }
    match value {
        serde_json::Value::Array(items) => {
            for item in items {
                collect_json_ld_nodes(item, output, depth + 1);
            }
        }
        serde_json::Value::Object(_) => {
            output.push(value.clone());
            for key in ["@graph", "mainEntity", "itemListElement"] {
                if let Some(child) = value.get(key) {
                    collect_json_ld_nodes(child, output, depth + 1);
                }
            }
        }
        _ => {}
    }
}

fn extract_json_ld_nodes(html: &str) -> Vec<serde_json::Value> {
    static JSON_LD_RE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r#"(?is)<script\b[^>]*\btype\s*=\s*["']application/ld\+json(?:\s*;[^"']*)?["'][^>]*>(.*?)</script\s*>"#,
        )
        .expect("json-ld script regex is valid")
    });
    let mut nodes = Vec::new();
    for captures in JSON_LD_RE.captures_iter(html).take(16) {
        let Some(payload) = captures.get(1) else {
            continue;
        };
        let cleaned = payload
            .as_str()
            .trim()
            .trim_start_matches("<!--")
            .trim_end_matches("-->")
            .trim();
        let cleaned = cleaned
            .trim_start_matches("<![CDATA[")
            .trim_end_matches("]]>")
            .trim();
        if let Ok(value) = serde_json::from_str::<serde_json::Value>(cleaned) {
            collect_json_ld_nodes(&value, &mut nodes, 0);
        }
    }
    nodes
}

fn json_ld_text(value: &serde_json::Value) -> Option<String> {
    match value {
        serde_json::Value::String(text) => {
            let cleaned = clean_text(text);
            (!cleaned.is_empty()).then_some(cleaned)
        }
        serde_json::Value::Array(items) => items.iter().find_map(json_ld_text),
        serde_json::Value::Object(_) => value
            .get("name")
            .and_then(json_ld_text)
            .or_else(|| value.get("headline").and_then(json_ld_text))
            .or_else(|| value.get("@id").and_then(json_ld_text)),
        _ => None,
    }
}

fn json_ld_first_url(value: &serde_json::Value) -> Option<String> {
    match value {
        serde_json::Value::String(text) => {
            let trimmed = text.trim();
            (!trimmed.is_empty()).then_some(trimmed.to_string())
        }
        serde_json::Value::Array(items) => items.iter().find_map(json_ld_first_url),
        serde_json::Value::Object(_) => value
            .get("url")
            .and_then(json_ld_first_url)
            .or_else(|| value.get("contentUrl").and_then(json_ld_first_url))
            .or_else(|| value.get("@id").and_then(json_ld_first_url)),
        _ => None,
    }
}

fn json_ld_names(value: &serde_json::Value) -> Vec<String> {
    match value {
        serde_json::Value::String(text) => text
            .split([',', '，', '|'])
            .map(clean_text)
            .filter(|name| !name.is_empty() && name.chars().count() <= 80)
            .collect(),
        serde_json::Value::Array(items) => items.iter().flat_map(json_ld_names).collect(),
        serde_json::Value::Object(_) => value
            .get("name")
            .and_then(json_ld_text)
            .filter(|name| name.chars().count() <= 80)
            .into_iter()
            .collect(),
        _ => Vec::new(),
    }
}

fn rich_result_priority(node: &serde_json::Value) -> Option<u8> {
    let types: Vec<String> = match node.get("@type") {
        Some(serde_json::Value::String(kind)) => vec![kind.to_ascii_lowercase()],
        Some(serde_json::Value::Array(kinds)) => kinds
            .iter()
            .filter_map(|kind| kind.as_str())
            .map(str::to_ascii_lowercase)
            .collect(),
        _ => Vec::new(),
    };
    types
        .iter()
        .filter_map(|kind| {
            let local = kind.rsplit('/').next().unwrap_or(kind);
            match local {
                // Prefer a specific video/creative-work object over a generic
                // article included in the same page's structured data.
                "videoobject" | "movie" | "tvepisode" | "episode" | "clip" | "videogallery"
                | "musicvideoobject" => Some(0),
                "socialmediaposting" => Some(1),
                "article" | "newsarticle" => Some(2),
                _ => None,
            }
        })
        .min()
}

fn parse_iso_duration(value: &str) -> Option<f64> {
    static ISO_DURATION_RE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$")
            .expect("ISO duration regex is valid")
    });
    let captures = ISO_DURATION_RE.captures(value.trim())?;
    let days = captures
        .get(1)
        .and_then(|value| value.as_str().parse::<f64>().ok())
        .unwrap_or(0.0);
    let hours = captures
        .get(2)
        .and_then(|value| value.as_str().parse::<f64>().ok())
        .unwrap_or(0.0);
    let minutes = captures
        .get(3)
        .and_then(|value| value.as_str().parse::<f64>().ok())
        .unwrap_or(0.0);
    let seconds = captures
        .get(4)
        .and_then(|value| value.as_str().parse::<f64>().ok())
        .unwrap_or(0.0);
    let total = days * 86_400.0 + hours * 3_600.0 + minutes * 60.0 + seconds;
    (total > 0.0).then_some(total)
}

fn enrich_from_json_ld(
    html: &str,
    base: &Url,
    allow_title_fallback: bool,
    result: &mut ResolveResult,
) {
    let nodes = extract_json_ld_nodes(html);
    let preferred = nodes
        .iter()
        .enumerate()
        .filter_map(|(index, node)| {
            rich_result_priority(node).map(|priority| (priority, index, node))
        })
        .min_by_key(|(priority, index, _)| (*priority, *index))
        .map(|(_, _, node)| node);
    let Some(node) = preferred.or_else(|| {
        nodes
            .iter()
            .find(|node| node.get("headline").is_some() && node.get("contentUrl").is_some())
    }) else {
        return;
    };

    if allow_title_fallback {
        if let Some(title) = node
            .get("headline")
            .or_else(|| node.get("name"))
            .and_then(json_ld_text)
            .map(|title| clean_page_title(&title))
            .filter(|title| !title.is_empty())
        {
            result.title = truncate_chars(&title, 180);
        }
    }
    if result.description.is_none() {
        result.description = node
            .get("description")
            .and_then(json_ld_text)
            .map(|description| truncate_chars(&description, 900))
            .filter(|description| !description.is_empty());
    }
    if result.author.is_none() {
        result.author = node
            .get("author")
            .or_else(|| node.get("creator"))
            .map(json_ld_names)
            .unwrap_or_default()
            .into_iter()
            .find(|name| !name.starts_with("http://") && !name.starts_with("https://"));
    }
    if result.cover_url.is_none() {
        result.cover_url = node
            .get("thumbnailUrl")
            .or_else(|| node.get("thumbnail"))
            .or_else(|| node.get("image"))
            .and_then(json_ld_first_url)
            .and_then(|raw| absolute_http_url(base, &raw));
    }
    if result.tags.is_empty() {
        if let Some(keywords) = node.get("keywords").map(json_ld_names) {
            result.tags = dedupe_tags(keywords);
        }
    }
    if result.performers.is_empty() {
        result.performers = dedupe_tags(
            node.get("actor")
                .into_iter()
                .chain(node.get("director"))
                .flat_map(json_ld_names),
        );
    }
    if result.year.is_none() {
        result.year = node
            .get("datePublished")
            .or_else(|| node.get("uploadDate"))
            .and_then(|value| value.as_str())
            .and_then(|date| year_from_date(Some(date)));
    }
    if result.duration_sec.is_none() {
        result.duration_sec = node
            .get("duration")
            .and_then(|value| value.as_str())
            .and_then(parse_iso_duration);
    }
    if result.playback_url.is_none() || result.download_url.is_none() {
        for key in ["contentUrl", "video"] {
            let Some(raw) = node.get(key).and_then(json_ld_first_url) else {
                continue;
            };
            let Some(candidate) = absolute_http_url(base, &raw) else {
                continue;
            };
            if is_media_url(&candidate) {
                set_media_urls(result, &candidate);
            }
            if result.playback_url.is_some() && result.download_url.is_some() {
                break;
            }
        }
    }
}

fn enrich_from_html(html: &str, base: &Url, source: &str, result: &mut ResolveResult) {
    let meta = extract_meta(html);
    let initial_title = result.title.clone();
    let extracted_title = extract_title_from_html(html, &meta);
    // A typed JSON-LD video/creative-work entry is usually more specific than
    // a generic <title> such as the site name or section heading.
    let allow_structured_title = result.title == initial_title
        || extracted_title.is_none()
        || extracted_title.as_deref() == Some(result.title.as_str());

    if let Some(title) = extracted_title {
        result.title = title;
    }

    if result.author.is_none() {
        if let Some(author) = pick(&meta, &["author", "article:author", "creator"]) {
            if !author.starts_with("http://")
                && !author.starts_with("https://")
                && author.chars().count() <= 80
            {
                result.author = Some(clean_text(author));
            }
        }
    }

    if let Some(description) = pick(
        &meta,
        &["og:description", "twitter:description", "description"],
    ) {
        let truncated: String = description.chars().take(900).collect();
        if !truncated.is_empty() {
            result.description = Some(truncated);
        }
    }

    if result.cover_url.is_none() {
        if let Some(cover) = pick(
            &meta,
            &[
                "og:image",
                "og:image:url",
                "og:image:secure_url",
                "twitter:image",
                "twitter:image:src",
                "thumbnailurl",
                "image",
            ],
        ) {
            result.cover_url = absolute_http_url(base, cover);
        }
    }

    if result.tags.is_empty() {
        if let Some(keywords) = pick(&meta, &["keywords", "video:tag"]) {
            let tags: Vec<String> = keywords
                .split([',', '，', '|'])
                .map(|tag| tag.trim().to_string())
                .filter(|tag| !tag.is_empty())
                .collect();
            result.tags = dedupe_tags(tags);
        }
    }

    if result.playback_url.is_none() || result.download_url.is_none() {
        if let Some(candidate) = pick(
            &meta,
            &[
                "og:video:url",
                "og:video:secure_url",
                "og:video",
                "twitter:player:stream",
                "contenturl",
                "video:content_url",
            ],
        ) {
            if let Some(video_url) = absolute_http_url(base, candidate) {
                if is_media_url(&video_url) {
                    set_media_urls(result, &video_url);
                }
            }
        }
    }

    if result.playback_url.is_none() || result.download_url.is_none() {
        for candidate in extract_video_candidates(html, base) {
            let hls = extension_of(&Url::parse(&candidate).expect("validated candidate URL"))
                .map(|extension| extension == "m3u8")
                .unwrap_or(false);
            if !hls && result.download_url.is_none() {
                set_media_urls(result, &candidate);
                continue;
            }
            if result.playback_url.is_none() {
                set_media_urls(result, &candidate);
            }
            if result.playback_url.is_some() && (result.download_url.is_some() || hls) {
                break;
            }
        }
    }

    enrich_from_json_ld(html, base, allow_structured_title, result);

    // For MissAV-like pages, ensure a generic title isn't left behind when
    // we already found a real OpenGraph or <title> value above. No metadata
    // is invented when the page has none.
    if result.source != source {
        result.source = source.to_string();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn magnet_extracts_hash_and_display_name() {
        let info = parse_magnet(
            "magnet:?xt=urn:btih:11223344556677889900aabbccddeeff00112233&dn=After%20Hours%20Archive%2002&tr=udp%3A%2F%2Ftracker.example%3A1337",
        )
        .unwrap();
        assert_eq!(info.hash, "11223344556677889900aabbccddeeff00112233");
        assert_eq!(info.display_name.as_deref(), Some("After Hours Archive 02"));
        assert!(info.uri.starts_with("magnet:?xt="));
    }

    #[test]
    fn magnet_requires_btih() {
        let error = parse_magnet("magnet:?dn=NoHash").unwrap_err();
        assert!(error.contains("btih"));
    }

    #[test]
    fn magnet_accepts_base32_hash() {
        let info = parse_magnet("magnet:?xt=urn:btih:ABCDEFGHIJKLMNOPQRSTUVWXYZ234567").unwrap();
        assert_eq!(info.hash.len(), 32);
    }

    #[test]
    fn detects_sources() {
        assert_eq!(
            detect_source(&Url::parse("https://x.com/art/status/1").unwrap()),
            "x"
        );
        assert_eq!(
            detect_source(&Url::parse("https://twitter.com/art/status/1").unwrap()),
            "x"
        );
        assert_eq!(
            detect_source(&Url::parse("https://t.me/channel/17").unwrap()),
            "telegram"
        );
        assert_eq!(
            detect_source(&Url::parse("https://missav.ai/en/slug").unwrap()),
            "missav"
        );
        assert_eq!(
            detect_source(&Url::parse("https://example.com/video").unwrap()),
            "web"
        );
        for link in [
            "https://www.instagram.com/reel/CDUMkliABpa/",
            "https://instagram.com/p/BQ0eAlwhDrw/",
            "https://instagr.am/p/abc/",
            "https://ddinstagram.com/p/abc/",
            "https://cdn.instagram.com/p/abc/",
        ] {
            assert_eq!(
                detect_source(&Url::parse(link).unwrap()),
                "instagram",
                "{link}"
            );
        }
        for link in [
            "https://www.youtube.com/watch?v=abc",
            "https://youtu.be/abc",
            "https://music.youtube.com/watch?v=abc",
            "https://vt.tiktok.com/ZS123/",
            "https://www.bilibili.com/video/BV1xx",
            "https://b23.tv/abc",
            "https://www.reddit.com/r/videos/comments/x/",
            "https://fb.watch/abc/",
            "https://www.xiaohongshu.com/explore/abc",
            "https://www.threads.net/@a/post/abc",
            "https://pin.it/abc",
            "https://www.nicovideo.jp/watch/sm1",
        ] {
            assert_eq!(detect_source(&Url::parse(link).unwrap()), "ytdlp", "{link}");
        }
        assert_eq!(
            detect_source(&Url::parse("https://notyoutube.com/watch?v=abc").unwrap()),
            "web"
        );
        assert_eq!(
            detect_source(&Url::parse("https://notinstagram.com/p/abc/").unwrap()),
            "web"
        );
    }

    #[test]
    fn humanizes_file_names() {
        assert_eq!(
            humanize_filename("night-flight_demo.mp4"),
            "Night Flight Demo"
        );
        assert_eq!(humanize_filename("After%20Hours"), "After%20Hours");
    }

    #[test]
    fn local_titles_for_x_and_telegram() {
        let x = Url::parse("https://x.com/artarchive_demo/status/000000000000000001").unwrap();
        let (title, author) = local_title(&x, "x");
        assert_eq!(title, "X 帖子 #000000000000000001");
        assert_eq!(author.as_deref(), Some("@artarchive_demo"));

        let tg = Url::parse("https://t.me/vv_artarchive_demo/17").unwrap();
        let (title, author) = local_title(&tg, "telegram");
        assert_eq!(title, "vv_artarchive_demo · 消息 17");
        assert_eq!(author.as_deref(), Some("@vv_artarchive_demo"));
    }

    #[test]
    fn telegram_message_target_accepts_post_and_preview_links() {
        for (link, expected) in [
            (
                "https://t.me/demo_news/441?embed=1&mode=tme",
                Some(("demo_news", "441")),
            ),
            ("https://t.me/s/demo_news/441", Some(("demo_news", "441"))),
            (
                "https://telegram.me/demo_news/17",
                Some(("demo_news", "17")),
            ),
            ("https://sub.t.me/demo_news/17", Some(("demo_news", "17"))),
        ] {
            let url = Url::parse(link).unwrap();
            assert_eq!(
                telegram_message_target(&url)
                    .as_ref()
                    .map(|(channel, id)| (channel.as_str(), id.as_str())),
                expected,
                "{link}"
            );
        }
        for link in [
            "https://t.me/demo_news",
            "https://t.me/s/demo_news",
            "https://t.me/+invite",
            "https://t.me/c/123/456",
            "https://t.me/demo_news/not-a-number",
            "https://t.me/demo_news/441/video",
            "https://example.com/demo_news/441",
        ] {
            assert!(
                telegram_message_target(&Url::parse(link).unwrap()).is_none(),
                "{link}"
            );
        }
        assert_eq!(
            detect_source(&Url::parse("https://sub.t.me/demo_news/441").unwrap()),
            "telegram"
        );
    }

    #[test]
    fn telegram_video_message_parses_metadata_and_direct_media() {
        let html = r##"<html><body>
<div class="tgme_widget_message preview js-widget_message" data-post="demo_news/441">
  <div class="tgme_widget_message_author accent_color"><a class="tgme_widget_message_owner_name" href="https://t.me/demo_news"><span dir="auto">Demo News</span></a></div>
  <a class="tgme_widget_message_video_player js-message_video_player" href="https://t.me/demo_news/441">
    <i class="tgme_widget_message_video_thumb" style="background-image:url('https://cdn.example/thumb.jpg')"></i>
    <video src="https://cdn.example/clip.mp4?token=a&amp;b=2" class="tgme_widget_message_video js-message_video"></video>
    <time class="message_video_duration js-message_video_duration">1:06</time>
  </a>
  <div class="tgme_widget_message_text js-message_text" dir="auto"><b>Hello</b> world<br/>#Clip #Demo</div>
  <div class="tgme_widget_message_footer"><a class="tgme_widget_message_date" href="https://t.me/demo_news/441"><time datetime="2026-05-14T16:08:31+00:00" class="datetime">May 14</time></a></div>
</div>
</body></html>"##;
        let input = "https://t.me/demo_news/441?embed=1&mode=tme";
        let url = Url::parse(input).unwrap();
        let result = parse_telegram_message(html, input, &url).unwrap();
        assert_eq!(result.source, "telegram");
        assert_eq!(result.source_url, input);
        assert_eq!(result.title, "Hello world #Clip #Demo");
        assert!(result.description.is_none());
        assert_eq!(result.author.as_deref(), Some("Demo News"));
        assert_eq!(
            result.cover_url.as_deref(),
            Some("https://cdn.example/thumb.jpg")
        );
        assert_eq!(
            result.playback_url.as_deref(),
            Some("https://cdn.example/clip.mp4?token=a&b=2")
        );
        assert_eq!(result.download_url, result.playback_url);
        assert_eq!(result.duration_sec, Some(66.0));
        assert_eq!(result.year, Some(2026));
        assert_eq!(result.tags, vec!["Clip", "Demo", "视频"]);
        assert!(result.images.is_empty());
        assert!(result.warnings.is_empty());
        assert!(telegram_preview_error(html).is_none());
    }

    #[test]
    fn telegram_photo_message_selects_target_block_and_all_photos() {
        let html = r##"<html><body>
<div class="tgme_widget_message js-widget_message" data-post="demo_news/441">
  <a class="tgme_widget_message_video_player" href="https://t.me/demo_news/441"><video src="https://cdn.example/wrong.mp4"></video></a>
  <div class="tgme_widget_message_text js-message_text">Wrong block #wrong</div>
</div>
<div class="tgme_widget_message js-widget_message" data-post="demo_news/442">
  <a class="tgme_widget_message_owner_name" href="https://t.me/demo_news"><span dir="auto">Demo News</span></a>
  <a class="tgme_widget_message_photo_wrap 12345" href="https://t.me/demo_news/442" style="width:800px;background-image:url('https://cdn.example/one.jpg?a=1&amp;b=2')"><div class="tgme_widget_message_photo" style="padding-top:100%"></div></a>
  <a class="tgme_widget_message_photo_wrap 67890" href="https://t.me/demo_news/442" style="width:800px;background-image:url('https://cdn.example/two.jpg')"><div class="tgme_widget_message_photo" style="padding-top:100%"></div></a>
  <div class="tgme_widget_message_text js-message_text" dir="auto">Two <b>photos</b> #Gallery</div>
  <a class="tgme_widget_message_date" href="https://t.me/demo_news/442"><time datetime="2025-07-19T17:57:31+00:00" class="time">17:57</time></a>
</div>
<div class="tgme_widget_message js-widget_message" data-post="demo_news/443">
  <div class="tgme_widget_message_text js-message_text">Next block #next</div>
</div>
</body></html>"##;
        let input = "https://t.me/demo_news/442";
        let url = Url::parse(input).unwrap();
        let result = parse_telegram_message(html, input, &url).unwrap();
        assert_eq!(result.title, "Two photos #Gallery");
        assert_eq!(result.author.as_deref(), Some("Demo News"));
        assert_eq!(
            result.images,
            vec![
                "https://cdn.example/one.jpg?a=1&b=2".to_string(),
                "https://cdn.example/two.jpg".to_string()
            ]
        );
        assert_eq!(result.cover_url, result.images.first().cloned());
        assert!(result.playback_url.is_none());
        assert!(result.download_url.is_none());
        assert_eq!(result.tags, vec!["Gallery", "图片"]);
        assert_eq!(result.year, Some(2025));
        assert!(result.duration_sec.is_none());
    }

    #[test]
    fn telegram_preview_errors_and_invalid_clock_values_are_handled() {
        let restricted = r##"<div class="tgme_widget_message_error" dir="auto">This channel can’t be displayed because it was used to spread pornographic content.</div>"##;
        assert_eq!(
            telegram_preview_error(restricted).as_deref(),
            Some("This channel can’t be displayed because it was used to spread pornographic content.")
        );
        let message = r##"<div class="tgme_widget_message js-widget_message" data-post="demo_news/441"><div class="tgme_widget_message_error" dir="auto"></div></div>"##;
        assert!(telegram_preview_error(message).is_none());
        let url = Url::parse("https://t.me/demo_news/441").unwrap();
        assert!(parse_telegram_message(
            "<html><body>No preview</body></html>",
            "https://t.me/demo_news/441",
            &url
        )
        .is_none());
        assert_eq!(telegram_duration_seconds("0:06"), Some(6.0));
        assert_eq!(telegram_duration_seconds("1:02:03"), Some(3723.0));
        assert_eq!(telegram_duration_seconds(""), None);
        assert_eq!(telegram_duration_seconds("1:xx"), None);
    }

    #[test]
    fn direct_mp4_is_playable_and_downloadable() {
        let input = "https://cdn.example.com/media/Night-Flight.mp4?token=abc";
        let url = Url::parse(input).unwrap();
        let extension = extension_of(&url).unwrap();
        let result = direct_media_result(input, &url, "web", &extension);
        assert_eq!(result.source, "web");
        assert_eq!(result.title, "Night Flight");
        assert_eq!(result.playback_url.as_deref(), Some(input));
        assert_eq!(result.download_url.as_deref(), Some(input));
    }

    #[test]
    fn direct_media_recognizes_mkv_and_ogv_case_insensitively() {
        for (input, extension) in [
            ("https://cdn.example.com/media/Archive.MKV?token=1", "mkv"),
            ("https://cdn.example.com/media/Clip.OGV#part", "ogv"),
        ] {
            let url = Url::parse(input).unwrap();
            assert_eq!(extension_of(&url).as_deref(), Some(extension));
            assert!(is_media_url(input));
            let result = direct_media_result(input, &url, "web", extension);
            assert_eq!(result.playback_url.as_deref(), Some(input));
            assert_eq!(result.download_url.as_deref(), Some(input));
        }
    }

    #[test]
    fn direct_hls_has_no_http_file_download() {
        let input = "https://cdn.example.com/hls/index.m3u8";
        let url = Url::parse(input).unwrap();
        let result = direct_media_result(input, &url, "web", "m3u8");
        assert_eq!(result.playback_url.as_deref(), Some(input));
        assert!(result.download_url.is_none());
    }

    #[test]
    fn enriches_open_graph_metadata_and_video() {
        let html = r#"
            <html><head>
              <title>Fallback title</title>
              <meta content="Night Flight - MissAV" property="og:title">
              <meta property="og:image" content="https://cdn.example.com/cover.jpg?x=1&amp;y=2">
              <meta name="description" content="A quiet &amp; cinematic story.">
              <meta property="og:video" content="https://cdn.example.com/video/master.m3u8">
              <meta name="keywords" content="4K, 剧情, #4K, 户外">
            </head><body></body></html>
        "#;
        let base = Url::parse("https://missav.ai/en/night-flight-demo").unwrap();
        let mut result = placeholder_for(base.as_str(), &base, "missav");
        enrich_from_html(html, &base, "missav", &mut result);
        assert_eq!(result.title, "Night Flight");
        assert_eq!(result.source, "missav");
        assert_eq!(result.source_url, base.as_str());
        assert_eq!(
            result.cover_url.as_deref(),
            Some("https://cdn.example.com/cover.jpg?x=1&y=2")
        );
        assert_eq!(
            result.description.as_deref(),
            Some("A quiet & cinematic story.")
        );
        assert_eq!(result.tags, vec!["4K", "剧情", "户外"]);
        assert_eq!(
            result.playback_url.as_deref(),
            Some("https://cdn.example.com/video/master.m3u8")
        );
        assert!(result.download_url.is_none());
    }

    #[test]
    fn extracts_relative_video_tag_and_http_stream() {
        let html = r#"
            <video controls><source src="/media/trailer.mp4?quality=high"></video>
            <script>window.cdn = "https:\/\/cdn.example.com\/backup\/clip.webm";</script>
        "#;
        let base = Url::parse("https://example.com/watch/episode").unwrap();
        let mut result = placeholder_for(base.as_str(), &base, "web");
        enrich_from_html(html, &base, "web", &mut result);
        assert_eq!(
            result.playback_url.as_deref(),
            Some("https://example.com/media/trailer.mp4?quality=high")
        );
        assert_eq!(
            result.download_url.as_deref(),
            Some("https://example.com/media/trailer.mp4?quality=high")
        );
    }

    #[test]
    fn external_defaults_keep_input_link_and_safe_source() {
        let base = Url::parse("https://x.com/artist/status/42").unwrap();
        let mut external = ResolveResult {
            source: "unknown-network".into(),
            source_url: "https://elsewhere.example/result".into(),
            title: "  A  title  ".into(),
            cover_url: Some("/images/cover.jpg".into()),
            tags: vec!["#4K".into(), "4K".into()],
            ..Default::default()
        };
        apply_external_defaults(&mut external, &base, base.as_str(), "x", "fallback");
        assert_eq!(external.source, "x");
        assert_eq!(external.source_url, "https://x.com/artist/status/42");
        assert_eq!(external.title, "A title");
        assert_eq!(
            external.cover_url.as_deref(),
            Some("https://x.com/images/cover.jpg")
        );
        assert_eq!(external.tags, vec!["4K"]);
    }

    #[test]
    fn external_defaults_normalize_and_dedupe_gallery_images() {
        let base = Url::parse("https://x.com/artist/status/43").unwrap();
        let mut external = ResolveResult {
            source: " x ".into(),
            title: "Post".into(),
            cover_url: Some(" /cover.jpg ".into()),
            images: vec![
                "/gallery/a.jpg".into(),
                " https://x.com/gallery/a.jpg ".into(),
                "".into(),
                "javascript:alert(1)".into(),
                "https://cdn.example/b.jpg".into(),
            ],
            ..Default::default()
        };
        apply_external_defaults(&mut external, &base, base.as_str(), "web", "fallback");
        assert_eq!(external.source, "x");
        assert_eq!(
            external.cover_url.as_deref(),
            Some("https://x.com/cover.jpg")
        );
        assert_eq!(
            external.images,
            vec![
                "https://x.com/gallery/a.jpg".to_string(),
                "https://cdn.example/b.jpg".to_string()
            ]
        );
    }

    #[test]
    fn x_status_id_handles_share_links_and_rejects_non_posts() {
        let share = Url::parse("https://x.com/artist/status/2113250266124317015?s=20").unwrap();
        assert_eq!(x_status_id(&share).as_deref(), Some("2113250266124317015"));
        let mobile = Url::parse("https://mobile.twitter.com/artist/status/123456789").unwrap();
        assert_eq!(x_status_id(&mobile).as_deref(), Some("123456789"));
        let profile = Url::parse("https://x.com/artist").unwrap();
        assert!(x_status_id(&profile).is_none());
        let fake = Url::parse("https://x.com/artist/status/not-a-number").unwrap();
        assert!(x_status_id(&fake).is_none());
        let foreign = Url::parse("https://evil.example/artist/status/123456789").unwrap();
        assert!(x_status_id(&foreign).is_none());
        let ftp = Url::parse("ftp://x.com/artist/status/123456789").unwrap();
        assert!(x_status_id(&ftp).is_none());
    }

    #[test]
    fn fx_tweet_maps_public_metadata_and_media() {
        let payload = serde_json::json!({
            "code": 200,
            "tweet": {
                "text": "A short film #电影 #4K\nSecond line",
                "created_at": "Tue Dec 16 12:00:00 +0000 2025",
                "author": { "name": "Aria Vale", "screen_name": "aria" },
                "media": {
                    "photos": [
                        { "url": "https://pbs.twimg.com/media/cover.jpg" },
                        { "url": "https://pbs.twimg.com/media/second.jpg" }
                    ],
                    "videos": [{
                        "url": "https://video.twimg.com/ext_tw_video/clip.mp4",
                        "thumbnail_url": "https://pbs.twimg.com/ext_tw_video/thumb.jpg",
                        "duration": 42.5
                    }]
                }
            }
        });
        let input = "https://x.com/aria/status/123456789?s=20";
        let result = parse_fx_tweet(&payload, input, "X 帖子 · @aria").unwrap();
        assert_eq!(result.source, "x");
        assert_eq!(result.source_url, input);
        assert_eq!(result.author.as_deref(), Some("Aria Vale"));
        assert_eq!(result.title, "A short film #电影 #4K Second line");
        assert_eq!(
            result.cover_url.as_deref(),
            Some("https://pbs.twimg.com/media/cover.jpg")
        );
        assert_eq!(
            result.images,
            vec![
                "https://pbs.twimg.com/media/cover.jpg".to_string(),
                "https://pbs.twimg.com/media/second.jpg".to_string()
            ]
        );
        assert_eq!(
            result.playback_url.as_deref(),
            Some("https://video.twimg.com/ext_tw_video/clip.mp4")
        );
        assert_eq!(
            result.download_url.as_deref(),
            Some("https://video.twimg.com/ext_tw_video/clip.mp4")
        );
        assert_eq!(result.duration_sec, Some(42.5));
        assert_eq!(result.year, Some(2025));
        assert_eq!(result.tags, vec!["电影", "4K", "图片", "视频"]);
    }

    #[test]
    fn fx_status_v2_prefers_highest_quality_mp4_and_ignores_hls() {
        let payload = serde_json::json!({
            "status": {
                "text": "Ocean at dusk #海边日落",
                "created_at": "Mon Feb 03 12:00:00 +0000 2025",
                "author": { "name": "Aria Vale", "screen_name": "aria" },
                "media": {
                    "photos": [{ "url": "https://pbs.twimg.com/media/cover.jpg" }],
                    "videos": [{
                        "url": "https://video.twimg.com/amplify_video/1/vid/avc1/1920x1080/high.mp4?tag=16",
                        "thumbnail_url": "https://pbs.twimg.com/media/thumb.jpg",
                        "duration": 71.716,
                        "width": 720,
                        "height": 405,
                        "formats": [
                            { "url": "https://video.twimg.com/amplify_video/1/pl/abc.m3u8?tag=16&v=913", "container": "m3u8" },
                            { "url": "https://video.twimg.com/amplify_video/1/vid/avc1/480x270/low.mp4?tag=16", "bitrate": 288000, "container": "mp4" },
                            { "url": "https://video.twimg.com/amplify_video/1/vid/avc1/1280x720/mid.mp4?tag=16", "bitrate": 2176000, "container": "mp4" },
                            { "url": "https://video.twimg.com/amplify_video/1/vid/avc1/1920x1080/high.mp4?tag=16", "bitrate": 10368000, "container": "mp4" }
                        ]
                    }]
                }
            }
        });
        let input = "https://x.com/aria/status/2132163081526493577";
        let result = parse_fx_status(&payload, input, "X 帖子 · @aria").unwrap();
        assert_eq!(result.source, "x");
        assert_eq!(result.source_url, input);
        assert_eq!(result.title, "Ocean at dusk #海边日落");
        assert_eq!(result.author.as_deref(), Some("Aria Vale"));
        assert_eq!(
            result.cover_url.as_deref(),
            Some("https://pbs.twimg.com/media/cover.jpg")
        );
        assert_eq!(
            result.playback_url.as_deref(),
            Some("https://video.twimg.com/amplify_video/1/vid/avc1/1920x1080/high.mp4?tag=16")
        );
        assert_eq!(result.download_url, result.playback_url);
        assert_eq!(result.duration_sec, Some(71.716));
        assert_eq!(result.year, Some(2025));
        assert_eq!(result.tags, vec!["海边日落", "图片", "视频"]);
    }

    #[test]
    fn fx_status_v2_collects_full_photo_gallery_in_order() {
        let payload = serde_json::json!({
            "status": {
                "text": "Portrait set #摄影",
                "author": { "screen_name": "aria" },
                "media": {
                    "photos": [
                        { "url": "https://pbs.twimg.com/media/one.jpg?name=orig" },
                        { "url": "https://pbs.twimg.com/media/two.jpg?name=orig" },
                        { "url": "https://pbs.twimg.com/media/three.jpg?name=orig" },
                        { "url": "https://pbs.twimg.com/media/two.jpg?name=orig" },
                        { "url": "  " },
                        { "width": 1152, "height": 2048 }
                    ]
                }
            }
        });
        let input = "https://x.com/aria/status/2135764627099439165?s=20";
        let result = parse_fx_status(&payload, input, "X 帖子 #2135764627099439165").unwrap();
        assert_eq!(
            result.images,
            vec![
                "https://pbs.twimg.com/media/one.jpg?name=orig".to_string(),
                "https://pbs.twimg.com/media/two.jpg?name=orig".to_string(),
                "https://pbs.twimg.com/media/three.jpg?name=orig".to_string()
            ]
        );
        assert_eq!(
            result.cover_url.as_deref(),
            Some("https://pbs.twimg.com/media/one.jpg?name=orig")
        );
        assert_eq!(result.playback_url, None);
        assert_eq!(result.download_url, None);
        assert_eq!(result.tags, vec!["摄影", "图片"]);
    }

    #[test]
    fn fx_status_v2_with_only_hls_keeps_playback_without_http_download() {
        let payload = serde_json::json!({
            "status": {
                "text": "A quiet clip",
                "author": { "screen_name": "aria" },
                "media": { "videos": [{
                    "thumbnail_url": "https://pbs.twimg.com/media/thumb.jpg",
                    "duration": 9.0,
                    "formats": [{ "url": "https://video.twimg.com/pl/only.m3u8?v=1", "container": "m3u8" }]
                }] }
            }
        });
        let result =
            parse_fx_status(&payload, "https://x.com/aria/status/12345", "X 帖子 #12345").unwrap();
        assert_eq!(result.author.as_deref(), Some("aria"));
        assert_eq!(
            result.cover_url.as_deref(),
            Some("https://pbs.twimg.com/media/thumb.jpg")
        );
        assert_eq!(
            result.playback_url.as_deref(),
            Some("https://video.twimg.com/pl/only.m3u8?v=1")
        );
        assert_eq!(result.download_url, None);
        assert_eq!(result.duration_sec, Some(9.0));
    }

    #[test]
    fn vx_tweet_maps_video_and_returns_api_error_on_empty_payload() {
        let payload = serde_json::json!({
            "text": "Trailer #短片",
            "user_name": "Northstar Studio",
            "date": "Wed Jan 10 08:00:00 +0000 2024",
            "media_extended": [{
                "type": "video",
                "url": "https://video.twimg.com/vx/trailer.mp4",
                "thumbnail_url": "https://pbs.twimg.com/vx/thumb.jpg",
                "duration_millis": 11350
            }]
        });
        let result = parse_vx_tweet(
            &payload,
            "https://x.com/northstar/status/987654321",
            "X 帖子",
        )
        .unwrap();
        assert_eq!(result.title, "Trailer #短片");
        assert_eq!(result.author.as_deref(), Some("Northstar Studio"));
        assert_eq!(
            result.cover_url.as_deref(),
            Some("https://pbs.twimg.com/vx/thumb.jpg")
        );
        assert_eq!(
            result.playback_url.as_deref(),
            Some("https://video.twimg.com/vx/trailer.mp4")
        );
        assert_eq!(result.duration_sec, Some(11.35));
        assert_eq!(result.year, Some(2024));
        assert_eq!(result.tags, vec!["短片", "视频"]);
        let missing = parse_vx_tweet(
            &serde_json::json!({ "error": "not found" }),
            "https://x.com/a/status/1",
            "X 帖子",
        );
        assert_eq!(missing.unwrap_err(), "not found");
    }

    #[test]
    fn pure_image_x_post_gets_image_tag_without_video_tag() {
        let payload = serde_json::json!({
            "status": {
                "text": "A still life #photo",
                "author": { "screen_name": "aria" },
                "media": { "photos": [{ "url": "https://pbs.twimg.com/media/still.jpg" }] }
            }
        });
        let result =
            parse_fx_status(&payload, "https://x.com/aria/status/42", "X 帖子 #42").unwrap();
        assert!(result.tags.iter().any(|tag| tag == "photo"));
        assert!(result.tags.iter().any(|tag| tag == "图片"));
        assert!(!result.tags.iter().any(|tag| tag == "视频"));
    }

    #[test]
    fn vx_tweet_gif_and_image_media_get_type_tags() {
        let payload = serde_json::json!({
            "text": "Animated #motion",
            "media_extended": [
                { "type": "gif", "url": "https://video.twimg.com/vx/a.mp4" },
                { "type": "image", "url": "https://pbs.twimg.com/media/a.jpg" }
            ]
        });
        let result = parse_vx_tweet(&payload, "https://x.com/a/status/1", "X 帖子").unwrap();
        assert!(result.tags.iter().any(|tag| tag == "GIF"));
        assert!(result.tags.iter().any(|tag| tag == "图片"));
        assert_eq!(result.tags.iter().filter(|tag| *tag == "GIF").count(), 1);
        assert_eq!(result.images, vec!["https://pbs.twimg.com/media/a.jpg"]);
        assert_eq!(
            result.cover_url.as_deref(),
            Some("https://pbs.twimg.com/media/a.jpg")
        );
    }

    #[test]
    fn vx_tweet_collects_all_image_media_for_gallery() {
        let payload = serde_json::json!({
            "text": "Gallery",
            "media_extended": [
                { "type": "image", "url": "https://pbs.twimg.com/media/a.jpg" },
                { "type": "video", "url": "https://video.twimg.com/v/clip.mp4", "thumbnail_url": "https://pbs.twimg.com/media/thumb.jpg" },
                { "type": "image", "url": "https://pbs.twimg.com/media/b.jpg" },
                { "type": "image", "url": "https://pbs.twimg.com/media/a.jpg" }
            ]
        });
        let result = parse_vx_tweet(&payload, "https://x.com/a/status/2", "X 帖子").unwrap();
        assert_eq!(
            result.images,
            vec![
                "https://pbs.twimg.com/media/a.jpg".to_string(),
                "https://pbs.twimg.com/media/b.jpg".to_string()
            ]
        );
        assert_eq!(
            result.cover_url.as_deref(),
            Some("https://pbs.twimg.com/media/a.jpg")
        );
        assert_eq!(
            result.download_url.as_deref(),
            Some("https://video.twimg.com/v/clip.mp4")
        );
    }

    #[test]
    fn vx_wrapped_tweet_reads_all_metadata_from_wrapper() {
        let payload = serde_json::json!({
            "tweet": {
                "text": "Wrapped #clip",
                "created_at": "Wed Jan 10 08:00:00 +0000 2024",
                "user_name": "@wrapped",
                "thumbnail_url": "https://pbs.twimg.com/vx/wrap.jpg"
            }
        });
        let result = parse_vx_tweet(&payload, "https://x.com/wrapped/status/9", "X 帖子").unwrap();
        assert_eq!(result.title, "Wrapped #clip");
        assert_eq!(result.author.as_deref(), Some("wrapped"));
        assert_eq!(
            result.cover_url.as_deref(),
            Some("https://pbs.twimg.com/vx/wrap.jpg")
        );
        assert_eq!(result.year, Some(2024));
    }

    #[test]
    fn json_ld_video_object_enriches_small_site_metadata() {
        let html = r#"<html><head><title>Plain page title</title>
          <script type="application/ld+json">
          {"@context":"https://schema.org","@graph":[
            {"@type":"WebSite","name":"Some site"},
            {"@type":"VideoObject","name":"开放日幕后","description":"独立片场的幕后花絮","author":{"name":"岚工作室"},
             "actor":[{"name":"Mina Laurent"},{"name":"Elena Voss"}],"director":{"name":"Sora Kim"},
             "thumbnailUrl":["/thumbs/stage.jpg"],"uploadDate":"2025-05-06T10:00:00+08:00",
             "duration":"PT1M30S","keywords":["幕后","4K"],
             "contentUrl":"https://cdn.example.org/video/stage.m3u8"}
          ]}
          </script></head><body>player</body></html>"#;
        let base = Url::parse("https://small.example.org/watch/42").unwrap();
        let mut result = placeholder_for("https://small.example.org/watch/42", &base, "web");
        enrich_from_html(html, &base, "web", &mut result);
        assert_eq!(result.title, "开放日幕后");
        assert_eq!(result.description.as_deref(), Some("独立片场的幕后花絮"));
        assert_eq!(result.author.as_deref(), Some("岚工作室"));
        assert_eq!(
            result.cover_url.as_deref(),
            Some("https://small.example.org/thumbs/stage.jpg")
        );
        assert_eq!(
            result.playback_url.as_deref(),
            Some("https://cdn.example.org/video/stage.m3u8")
        );
        assert_eq!(result.download_url, None);
        assert_eq!(result.duration_sec, Some(90.0));
        assert_eq!(result.year, Some(2025));
        assert_eq!(result.tags, vec!["幕后", "4K"]);
        assert!(result.performers.contains(&"Mina Laurent".to_string()));
        assert!(result.performers.contains(&"Sora Kim".to_string()));
    }

    #[test]
    fn json_ld_prefers_video_object_over_earlier_article() {
        let html = r#"<html><head><title>Site heading</title>
          <script type="application/ld+json">
          {"@context":"https://schema.org","@graph":[
            {"@type":"WebSite","name":"Some site"},
            {"@type":"NewsArticle","headline":"One article among many","description":"Article summary",
             "image":"https://cdn.example.org/article.jpg","datePublished":"2020-01-01"},
            {"@type":"VideoObject","name":"舞台记录","description":"完整的舞台片段",
             "thumbnailUrl":"https://cdn.example.org/stage.jpg","uploadDate":"2025-05-06",
             "duration":"PT45S","contentUrl":"https://cdn.example.org/stage.mp4"}
          ]}
          </script></head><body>player</body></html>"#;
        let base = Url::parse("https://small.example.org/watch/42").unwrap();
        let mut result = placeholder_for("https://small.example.org/watch/42", &base, "web");
        enrich_from_html(html, &base, "web", &mut result);
        assert_eq!(result.title, "舞台记录");
        assert_eq!(result.description.as_deref(), Some("完整的舞台片段"));
        assert_eq!(
            result.cover_url.as_deref(),
            Some("https://cdn.example.org/stage.jpg")
        );
        assert_eq!(
            result.playback_url.as_deref(),
            Some("https://cdn.example.org/stage.mp4")
        );
        assert_eq!(result.duration_sec, Some(45.0));
        assert_eq!(result.year, Some(2025));
    }

    #[test]
    fn iso_duration_and_microdata_content_url_are_understood() {
        assert_eq!(parse_iso_duration("PT1H2M3.5S"), Some(3723.5));
        assert_eq!(parse_iso_duration("PT0S"), None);
        let html = r#"<meta itemprop="contentUrl" content="https://cdn.example.org/play/trailer.mp4">
                      <meta itemprop="thumbnailUrl" content="https://cdn.example.org/cover/trailer.jpg">"#;
        let base = Url::parse("https://small.example.org/title").unwrap();
        let mut result = ResolveResult {
            title: "Film".into(),
            ..Default::default()
        };
        enrich_from_html(html, &base, "web", &mut result);
        assert_eq!(
            result.playback_url.as_deref(),
            Some("https://cdn.example.org/play/trailer.mp4")
        );
        assert_eq!(
            result.download_url.as_deref(),
            Some("https://cdn.example.org/play/trailer.mp4")
        );
        assert_eq!(
            result.cover_url.as_deref(),
            Some("https://cdn.example.org/cover/trailer.jpg")
        );
    }
}

#[cfg(test)]
mod instagram_media_tests {
    use super::*;

    #[test]
    fn decodes_instagram_shortcodes_and_extracts_codes_from_urls() {
        assert_eq!(
            instagram_shortcode_to_pk("Dg1SNuvEmhA"),
            Some(4_050_223_548_261_886_016)
        );
        assert_eq!(instagram_shortcode_to_pk("bad!"), None);
        for raw in [
            "https://www.instagram.com/p/Dg1SNuvEmhA/?utm_source=ig_web_copy_link",
            "https://instagram.com/reel/Dg1SNuvEmhA/",
            "https://www.instagram.com/tv/Dg1SNuvEmhA",
        ] {
            let url = Url::parse(raw).unwrap();
            assert_eq!(instagram_shortcode(&url).as_deref(), Some("Dg1SNuvEmhA"));
        }
        let profile = Url::parse("https://www.instagram.com/yasal_170/").unwrap();
        assert_eq!(instagram_shortcode(&profile), None);
    }

    #[test]
    fn parses_image_carousel_metadata_and_picks_the_largest_cover() {
        let json = r##"{
          "status": "ok",
          "items": [{
            "media_type": 8,
            "product_type": "carousel_container",
            "carousel_media_count": 2,
            "taken_at": 1797044293,
            "caption": {"text": "#Hsin #WutheingWaves"},
            "user": {"username": "yasal_170", "full_name": "야살"},
            "carousel_media": [
              {"media_type": 1, "image_versions2": {"candidates": [
                {"url": "https://cdn.example/small.jpg", "width": 720, "height": 960},
                {"url": "https://cdn.example/big.jpg", "width": 1440, "height": 1920}
              ]}},
              {"media_type": 1, "image_versions2": {"candidates": [
                {"url": "https://cdn.example/second.jpg", "width": 1440, "height": 960}
              ]}}
            ]
          }]
        }"##;
        let value: serde_json::Value = serde_json::from_str(json).unwrap();
        let result = parse_instagram_media_info(
            &value,
            "https://www.instagram.com/p/Dg1SNuvEmhA/",
            "Instagram 帖子 #Dg1SNuvEmhA",
        )
        .unwrap();
        assert_eq!(result.source, "instagram");
        assert_eq!(result.title, "Post by yasal_170");
        assert_eq!(result.author.as_deref(), Some("야살"));
        assert_eq!(
            result.cover_url.as_deref(),
            Some("https://cdn.example/big.jpg")
        );
        assert_eq!(result.description.as_deref(), Some("#Hsin #WutheingWaves"));
        assert_eq!(result.tags, vec!["Hsin", "WutheingWaves", "图片"]);
        assert_eq!(
            result.images,
            vec![
                "https://cdn.example/big.jpg".to_string(),
                "https://cdn.example/second.jpg".to_string()
            ]
        );
        assert_eq!(result.year, Some(2026));
        assert!(result.playback_url.is_none());
        assert!(result.download_url.is_none());
        assert!(result.warnings.is_empty());
    }

    #[test]
    fn parses_video_posts_with_a_poster_and_largest_video_version() {
        let json = r##"{
          "status": "ok",
          "items": [{
            "media_type": 2,
            "taken_at": 1700000000,
            "caption": {"text": "A clip #demo"},
            "user": {"username": "reel_user"},
            "image_versions2": {"candidates": [
              {"url": "https://cdn.example/poster.jpg", "width": 720, "height": 1280}
            ]},
            "video_versions": [
              {"url": "https://cdn.example/small.mp4", "width": 640, "height": 360},
              {"url": "https://cdn.example/big.mp4", "width": 1280, "height": 720}
            ]
          }]
        }"##;
        let value: serde_json::Value = serde_json::from_str(json).unwrap();
        let result =
            parse_instagram_media_info(&value, "https://www.instagram.com/reel/demo/", "fallback")
                .unwrap();
        assert_eq!(result.title, "Post by reel_user");
        assert_eq!(result.author.as_deref(), Some("@reel_user"));
        assert_eq!(
            result.cover_url.as_deref(),
            Some("https://cdn.example/poster.jpg")
        );
        assert_eq!(result.tags, vec!["demo", "视频"]);
        assert_eq!(
            result.playback_url.as_deref(),
            Some("https://cdn.example/big.mp4")
        );
        assert_eq!(
            result.download_url.as_deref(),
            Some("https://cdn.example/big.mp4")
        );
    }

    #[test]
    fn reports_instagram_login_requirement_and_missing_media() {
        let login: serde_json::Value = serde_json::from_str(
            r#"{"status":"fail","message":"Please wait a few minutes before you try again.","require_login":true}"#,
        )
        .unwrap();
        let error =
            parse_instagram_media_info(&login, "https://www.instagram.com/p/x/", "fallback")
                .unwrap_err();
        assert!(error.contains("需要登录 Instagram"));
        assert!(error.contains("设置 → X / Instagram"));

        let empty: serde_json::Value =
            serde_json::from_str(r#"{"status":"ok","items":[]}"#).unwrap();
        assert!(
            parse_instagram_media_info(&empty, "https://www.instagram.com/p/x/", "fallback")
                .unwrap_err()
                .contains("没有返回帖子内容")
        );
    }
}
