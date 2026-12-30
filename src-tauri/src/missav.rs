use std::time::Duration;

use regex::Regex;
use url::Url;

use crate::models::{AppSettings, ResolveResult};
use crate::network::{effective_proxy, ProxyChoice};
use crate::resolver::{clean_text, dedupe_tags, extract_meta, extract_meta_values, pick};

const PAGE_TIMEOUT: Duration = Duration::from_secs(30);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);

/// MissAV rotates its public host names and blocks some of them per region or
/// exit IP. Keep a short fallback list; the original host is always tried first.
const MIRROR_HOSTS: &[&str] = &["missav.media", "missav.mrst.one", "missav.ws", "missav.ai"];

/// An HLS playlist extracted from a MissAV page, together with the referer
/// that the media CDN requires for playlist and segment requests.
#[derive(Debug, Clone)]
pub struct MissavHls {
    pub url: String,
    pub referer: String,
}

/// Build a browser-emulating wreq client for MissAV. MissAV sits behind a
/// Cloudflare challenge that rejects ordinary reqwest clients; Firefox135
/// emulation plus the configured proxy gets through, matching yt-dlp's
/// browser-impersonation approach.
pub(crate) fn build_client(
    settings: &AppSettings,
    source: &str,
    timeout: Duration,
) -> Result<wreq::Client, String> {
    let mut builder = wreq::Client::builder()
        .emulation(wreq_util::Profile::Firefox135)
        .connect_timeout(CONNECT_TIMEOUT)
        .timeout(timeout);
    match effective_proxy(settings, source)? {
        ProxyChoice::Explicit(proxy) => {
            let proxy = wreq::Proxy::all(&proxy)
                .map_err(|error| format!("无法设置 MissAV 代理：{error}"))?;
            builder = builder.proxy(proxy);
        }
        ProxyChoice::Direct => {
            builder = builder.no_proxy();
        }
        ProxyChoice::Default => {}
    }
    builder
        .build()
        .map_err(|error| format!("无法初始化 MissAV 网络客户端：{error}"))
}

fn missav_origin(url: &Url) -> String {
    let host = url.host_str().unwrap_or("missav.ai");
    format!("{}://{}/", url.scheme(), host)
}

/// MissAV blocks some public hosts behind a Cloudflare challenge while a
/// mirror serves the same path normally. Try the submitted host first, then
/// the known mirrors without changing the video path or query string.
fn mirror_candidates(input: &Url) -> Vec<Url> {
    let mut candidates = vec![input.clone()];
    let current = input.host_str().unwrap_or_default().to_ascii_lowercase();
    if !current.contains("missav.") {
        return candidates;
    }
    for host in MIRROR_HOSTS {
        if current == *host {
            continue;
        }
        let mut candidate = input.clone();
        if candidate.set_host(Some(host)).is_ok()
            && !candidates.iter().any(|existing| existing == &candidate)
        {
            candidates.push(candidate);
        }
    }
    candidates
}

fn is_challenge_page(html: &str) -> bool {
    let lower = html.to_ascii_lowercase();
    lower.contains("just a moment") || lower.contains("__cf_chl") || lower.contains("cf-chl-")
}

async fn fetch_page(
    client: &wreq::Client,
    url: &Url,
    referer: Option<&str>,
) -> Result<String, String> {
    let mut request = client.get(url.as_str()).header(
        "Accept",
        "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    );
    if let Some(referer) = referer {
        request = request.header("Referer", referer);
    }
    let response = request
        .send()
        .await
        .map_err(|error| format!("读取 MissAV 页面失败：{error}"))?;
    let status = response.status();
    let html = response
        .text()
        .await
        .map_err(|error| format!("读取 MissAV 页面失败：{error}"))?;
    // A Cloudflare challenge can arrive with either a 403 or a 200 status, so
    // inspect the body before reporting the HTTP status.
    if is_challenge_page(&html) {
        return Err("MissAV 返回了浏览器验证页面，请稍后重试或检查 MissAV 的代理设置".into());
    }
    if !status.is_success() {
        return Err(format!("MissAV 返回 HTTP {}", status.as_u16()));
    }
    Ok(html)
}

struct MissavPage {
    html: String,
    url: Url,
    hls_url: Option<String>,
}

async fn fetch_missav_page(client: &wreq::Client, url: &Url) -> Result<MissavPage, String> {
    let candidates = mirror_candidates(url);
    let mut errors: Vec<String> = Vec::new();
    let mut fallback: Option<MissavPage> = None;
    for candidate in candidates {
        match fetch_page(client, &candidate, None).await {
            Ok(html) => {
                let hls_url = extract_hls_url(&html);
                if hls_url.is_some() {
                    return Ok(MissavPage {
                        html,
                        url: candidate,
                        hls_url,
                    });
                }
                if fallback.is_none() {
                    fallback = Some(MissavPage {
                        html,
                        url: candidate,
                        hls_url: None,
                    });
                }
            }
            Err(error) => errors.push(error),
        }
    }
    if let Some(page) = fallback {
        return Ok(page);
    }
    let detail = errors
        .last()
        .cloned()
        .unwrap_or_else(|| "所有镜像都没有返回可读取的页面".to_string());
    Err(format!(
        "无法读取 MissAV 页面（已尝试 {} 个镜像）：{detail}",
        errors.len()
    ))
}

fn default_title(url: &Url) -> String {
    let slug = url
        .path_segments()
        .and_then(|mut segments| segments.rfind(|part| !part.is_empty()))
        .unwrap_or("");
    if slug.is_empty() {
        "MissAV 视频".to_string()
    } else {
        format!("MissAV 视频 {slug}")
    }
}

fn split_people(raw: &str) -> Vec<String> {
    let mut people = Vec::new();
    for part in raw.split([',', '，', '、', '/']) {
        let name = clean_text(part);
        if !name.is_empty() && !people.iter().any(|existing| existing == &name) {
            people.push(name);
        }
    }
    people
}

fn parse_missav_result(
    html: &str,
    input: &str,
    url: &Url,
    hls_url: Option<String>,
) -> ResolveResult {
    let meta = extract_meta(html);
    let title = pick(&meta, &["og:title", "twitter:title", "headline"])
        .map(clean_text)
        .filter(|value| !value.is_empty())
        .or_else(|| {
            let re = Regex::new(r"(?is)<h1\b[^>]*>(.*?)</h1>").ok()?;
            let captures = re.captures(html)?;
            let text = clean_text(captures.get(1)?.as_str());
            (!text.is_empty()).then_some(text)
        })
        .unwrap_or_else(|| default_title(url));
    let cover_url = pick(&meta, &["og:image", "twitter:image"])
        .map(str::to_string)
        .filter(|value| value.starts_with("http"));
    let description = pick(
        &meta,
        &["og:description", "description", "twitter:description"],
    )
    .map(clean_text)
    .filter(|value| !value.is_empty());
    let performers = pick(&meta, &["og:video:actor", "og:video:actors"])
        .map(split_people)
        .unwrap_or_default();
    let author = performers.first().cloned();
    // The generic <meta name="keywords"> list is mostly site-wide wording.
    // Prefer every repeated og:video:tag value (the tags specific to this
    // video), then use keywords only as a fallback / extra candidates.
    let mut tags: Vec<String> = Vec::new();
    for raw in extract_meta_values(html, "og:video:tag") {
        for tag in raw.split([',', '，', '、']) {
            let tag = clean_text(tag);
            if !tag.is_empty() {
                tags.push(tag);
            }
        }
    }
    if let Some(keywords) = meta.get("keywords") {
        for tag in keywords.split([',', '，', '、']) {
            let tag = clean_text(tag);
            if !tag.is_empty() {
                tags.push(tag);
            }
        }
    }
    let mut tags = dedupe_tags(tags);
    if !tags.iter().any(|tag| tag.eq_ignore_ascii_case("视频")) {
        tags.push("视频".into());
    }
    let duration_sec = meta
        .get("og:video:duration")
        .and_then(|value| value.trim().parse::<f64>().ok())
        .filter(|value| *value > 0.0);
    let year = meta
        .get("og:video:release_date")
        .and_then(|value| value.trim().get(..4))
        .and_then(|value| value.parse::<i64>().ok());

    let mut warnings = Vec::new();
    if hls_url.is_none() {
        warnings.push("MissAV 页面中未找到 HLS 播放地址，可能页面结构已更新。".into());
    }
    ResolveResult {
        source: "missav".into(),
        source_url: input.to_string(),
        title,
        author,
        performers,
        tags,
        description,
        cover_url,
        playback_url: hls_url,
        download_url: None,
        duration_sec,
        year,
        images: Vec::new(),
        magnet_content: None,
        telegram_media: None,
        warnings,
    }
}

/// Resolve a MissAV page into metadata plus its HLS playback URL. The page is
/// fetched with Firefox emulation because the site rejects plain HTTP clients.
pub async fn resolve(
    url: &Url,
    input: &str,
    settings: &AppSettings,
) -> Result<ResolveResult, String> {
    let client = build_client(settings, "missav", PAGE_TIMEOUT)?;
    let page = fetch_missav_page(&client, url).await?;
    Ok(parse_missav_result(
        &page.html,
        input,
        &page.url,
        page.hls_url,
    ))
}

/// Fetch a MissAV page again and return just the HLS URL needed by the
/// yt-dlp download path, where the page URL itself is not recognized by
/// yt-dlp's built-in extractors.
pub async fn hls_for_download(input: &str, settings: &AppSettings) -> Result<MissavHls, String> {
    let page_url = Url::parse(input).map_err(|_| "MissAV 链接无效".to_string())?;
    let client = build_client(settings, "missav", PAGE_TIMEOUT)?;
    let page = fetch_missav_page(&client, &page_url).await?;
    let hls_url = page
        .hls_url
        .ok_or_else(|| "MissAV 页面中未找到 HLS 播放地址，请稍后重试".to_string())?;
    Ok(MissavHls {
        url: hls_url,
        referer: missav_origin(&page.url),
    })
}

fn base_n_table() -> &'static [u8] {
    b"0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ"
}

fn encode_base_n(mut value: usize, base: usize) -> String {
    let table = base_n_table();
    if base == 0 || base > table.len() {
        return value.to_string();
    }
    if value == 0 {
        return (table[0] as char).to_string();
    }
    let mut out = Vec::new();
    while value > 0 {
        out.push(table[value % base] as char);
        value /= base;
    }
    out.iter().rev().collect()
}

/// Decode one Dean Edwards-style `eval(function(p,a,c,k,e,...))` packed block.
fn decode_packed_block(block: &str) -> Option<String> {
    let re = Regex::new(r"(?s)\}\('(.+)',(\d+),(\d+),'([^']+)'\.split\('\|'\)")
        .expect("packed codes regex is valid");
    let captures = re.captures(block)?;
    let obfuscated = captures.get(1)?.as_str();
    let base: usize = captures.get(2)?.as_str().parse().ok()?;
    let count: usize = captures.get(3)?.as_str().parse().ok()?;
    let symbols: Vec<&str> = captures.get(4)?.as_str().split('|').collect();
    let mut table = std::collections::HashMap::new();
    for index in (0..count).rev() {
        let key = encode_base_n(index, base);
        let value = symbols.get(index).copied().unwrap_or("");
        let replacement = if value.is_empty() {
            key.clone()
        } else {
            value.to_string()
        };
        table.insert(key, replacement);
    }
    let word_re = Regex::new(r"\b(\w+)\b").expect("word regex is valid");
    let decoded = word_re.replace_all(obfuscated, |captures: &regex::Captures| {
        let word = captures.get(1).map(|m| m.as_str()).unwrap_or_default();
        table.get(word).cloned().unwrap_or_else(|| word.to_string())
    });
    Some(decoded.into_owned())
}

fn decode_packed_blocks(html: &str) -> Vec<String> {
    let starts: Vec<usize> = html
        .match_indices("eval(function(p,a,c,k,e,")
        .map(|(index, _)| index)
        .collect();
    let mut decoded = Vec::new();
    for (index, start) in starts.iter().enumerate() {
        let end = starts.get(index + 1).copied().unwrap_or(html.len());
        if let Some(block) = decode_packed_block(&html[*start..end]) {
            decoded.push(block);
        }
    }
    decoded
}

fn clean_m3u8_url(raw: &str) -> Option<String> {
    let mut value = raw
        .trim()
        .trim_end_matches(['\\', ';', ',', '"', '\''])
        .to_string();
    value = value.replace("\\/", "/");
    value = value.replace("\\u0026", "&").replace("&amp;", "&");
    if value.starts_with("//") {
        value = format!("https:{value}");
    }
    let parsed = Url::parse(&value).ok()?;
    if matches!(parsed.scheme(), "http" | "https")
        && parsed.path().to_ascii_lowercase().ends_with(".m3u8")
    {
        Some(parsed.to_string())
    } else {
        None
    }
}

fn hls_url_from_decoded(decoded: &str) -> Option<String> {
    let source_re = Regex::new(r#"(?i)source\s*=\s*\\?['"]([^'"\\]+\.m3u8[^'"\\]*)\\?['"]"#)
        .expect("source regex is valid");
    if let Some(captures) = source_re.captures(decoded) {
        if let Some(url) = captures.get(1).and_then(|m| clean_m3u8_url(m.as_str())) {
            return Some(url);
        }
    }
    let any_re = Regex::new(r#"https?://[^\s'\"<>\\]+\.m3u8(?:\?[^\s'\"<>\\]*)?"#)
        .expect("m3u8 regex is valid");
    any_re
        .find(decoded)
        .and_then(|m| clean_m3u8_url(m.as_str()))
}

pub fn extract_hls_url(html: &str) -> Option<String> {
    for decoded in decode_packed_blocks(html) {
        if let Some(url) = hls_url_from_decoded(&decoded) {
            return Some(url);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_packed_js_with_base_n_symbols() {
        let html = r#"<script>eval(function(p,a,c,k,e,d){return p}('0 1 2',3,3,'http|source|m3u8'.split('|'),0,{}))</script>"#;
        let decoded = decode_packed_blocks(html);
        assert_eq!(decoded, vec!["http source m3u8".to_string()]);
    }

    #[test]
    fn decodes_base_38_symbols_used_by_current_missav_pages() {
        let mut symbols: Vec<String> = (0..38).map(|index| format!("s{index}")).collect();
        symbols[37] = "playlist".to_string();
        let html = format!(
            r#"<script>eval(function(p,a,c,k,e,d){{return p}}('B',38,38,'{}'.split('|'),0,{{}}))</script>"#,
            symbols.join("|")
        );
        // 37 in base 38 is "B" (0-9, a-z, A, B) -> "playlist".
        let decoded = decode_packed_blocks(&html);
        assert_eq!(decoded, vec!["playlist".to_string()]);
    }

    #[test]
    fn extracts_hls_url_and_trims_escapes() {
        let decoded = r#"source=\'https://c.surrit.com/abc/playlist.m3u8\';source842=\'https://c.surrit.com/abc/720p/video.m3u8\';"#;
        assert_eq!(
            hls_url_from_decoded(decoded).as_deref(),
            Some("https://c.surrit.com/abc/playlist.m3u8")
        );
        // A trailing escaped backslash must not stay on the URL.
        assert_eq!(
            clean_m3u8_url("https://c.surrit.com/abc/playlist.m3u8\\"),
            Some("https://c.surrit.com/abc/playlist.m3u8".to_string())
        );
    }

    #[test]
    fn parses_metadata_and_tags() {
        let html = r#"<html><head>
            <meta name="keywords" content="北乃まい, 学生服, SM, CMV" />
            <meta property="og:title" content="CMV-215 テスト" />
            <meta property="og:image" content="https://d.surrit.com/cmv-215/cover-n.jpg" />
            <meta property="og:video:release_date" content="2026-12-23" />
            <meta property="og:video:duration" content="6690" />
            <meta property="og:video:actor" content="北乃まい" />
            </head></html>"#;
        let url = Url::parse("https://missav.ai/ja/cmv-215").unwrap();
        let result = parse_missav_result(
            html,
            "https://missav.ai/ja/cmv-215",
            &url,
            Some("https://c.surrit.com/a/playlist.m3u8".into()),
        );
        assert_eq!(result.title, "CMV-215 テスト");
        assert_eq!(result.author.as_deref(), Some("北乃まい"));
        assert_eq!(result.performers, vec!["北乃まい".to_string()]);
        assert_eq!(result.year, Some(2026));
        assert_eq!(result.duration_sec, Some(6690.0));
        assert_eq!(
            result.playback_url.as_deref(),
            Some("https://c.surrit.com/a/playlist.m3u8")
        );
        assert!(result.tags.contains(&"视频".to_string()));
        assert!(result.tags.contains(&"CMV".to_string()));
        assert!(result.warnings.is_empty());
    }

    #[test]
    fn adds_warning_when_hls_is_missing() {
        let url = Url::parse("https://missav.ai/ja/cmv-215").unwrap();
        let result =
            parse_missav_result("<html></html>", "https://missav.ai/ja/cmv-215", &url, None);
        assert!(result.playback_url.is_none());
        assert_eq!(result.warnings.len(), 1);
        assert!(result.title.contains("cmv-215"));
    }

    #[tokio::test]
    #[ignore]
    async fn live_resolves_missav_sample() {
        let settings = AppSettings::default();
        let url = Url::parse("https://missav.ai/ja/cmv-215").unwrap();
        let result = resolve(&url, "https://missav.ai/ja/cmv-215", &settings)
            .await
            .expect("MissAV page should resolve");
        eprintln!("LIVE_MISSAV {:?}", result);
        assert_eq!(result.source, "missav");
        assert!(result.playback_url.is_some());
        assert!(result.title.to_ascii_uppercase().contains("CMV-215"));
    }

    #[test]
    fn mirrors_switch_host_but_keep_path_and_query() {
        let input = Url::parse("https://missav.ai/cn/fc2-ppv-4934852?from=search#top").unwrap();
        let candidates = mirror_candidates(&input);
        assert_eq!(candidates.len(), 4);
        assert_eq!(
            candidates[0].as_str(),
            "https://missav.ai/cn/fc2-ppv-4934852?from=search#top"
        );
        assert!(candidates
            .iter()
            .any(|url| url.host_str() == Some("missav.media")));
        assert!(candidates
            .iter()
            .any(|url| url.host_str() == Some("missav.mrst.one")));
        assert!(candidates
            .iter()
            .any(|url| url.host_str() == Some("missav.ws")));
        for candidate in &candidates {
            assert_eq!(candidate.path(), "/cn/fc2-ppv-4934852");
            assert_eq!(candidate.query(), Some("from=search"));
            assert_eq!(candidate.fragment(), Some("top"));
        }
        assert_eq!(
            mirror_candidates(&Url::parse("https://example.com/video").unwrap()).len(),
            1
        );
    }

    #[test]
    fn challenge_pages_are_detected_without_flagging_real_pages() {
        assert!(is_challenge_page(
            "<html><title>Just a moment...</title></html>"
        ));
        assert!(is_challenge_page(
            "<script>window.__cf_chl_opt = {};</script>"
        ));
        assert!(!is_challenge_page(
            "<html><script src=\"https://challenge-platform.example/script.js\"></script><video></video></html>"
        ));
    }

    #[test]
    fn prefers_repeated_video_tags_over_generic_keywords() {
        let html = r#"<html><head>
            <meta name="keywords" content="站点通用词甲, 站点通用词乙" />
            <meta property="og:title" content="FC2-PPV-4934852 测试" />
            <meta property="og:video:tag" content="业馀" />
            <meta property="og:video:tag" content="自拍" />
            <meta content="G罩杯" property="og:video:tag" />
            <meta property="og:video:tag" content="未经审查" />
            <meta property="og:video:tag" content="皮肤白皙" />
            <meta property="og:video:tag" content="自然" />
            <meta property="og:video:tag" content="生活" />
            <meta property="og:video:tag" content="吞咽" />
            <meta property="og:video:tag" content="漂流" />
            <meta property="og:video:tag" content="美丽的身体" />
            <meta property="og:video:tag" content="出生方式" />
            <meta property="og:video:tag" content="粉状颜色" />
        </head></html>"#;
        let url = Url::parse("https://missav.ai/cn/fc2-ppv-4934852").unwrap();
        let result = parse_missav_result(html, url.as_str(), &url, None);
        assert_eq!(result.tags[0], "业馀");
        assert_eq!(result.tags[1], "自拍");
        assert_eq!(result.tags[2], "G罩杯");
        assert_eq!(result.tags[11], "粉状颜色");
        assert!(result.tags.contains(&"视频".to_string()));
        assert!(!result.tags.iter().any(|tag| tag == "站点通用词甲"));
        assert!(result.tags.len() <= 13);
    }

    #[tokio::test]
    #[ignore]
    async fn live_resolves_missav_fc2_via_mirror() {
        let settings = AppSettings::default();
        let input = "https://missav.ai/cn/fc2-ppv-4934852";
        let url = Url::parse(input).unwrap();
        let result = resolve(&url, input, &settings)
            .await
            .expect("MissAV FC2 page should resolve through a mirror");
        eprintln!("LIVE_MISSAV_FC2 {:?}", result);
        assert_eq!(result.source, "missav");
        assert!(result
            .playback_url
            .as_deref()
            .is_some_and(|url| url.contains(".m3u8")));
        assert!(result
            .cover_url
            .as_deref()
            .is_some_and(|url| url.contains("fc2-ppv-4934852")));
        assert!(result
            .tags
            .iter()
            .any(|tag| tag == "自拍" || tag == "G罩杯"));
        let hls = hls_for_download(input, &settings)
            .await
            .expect("MissAV HLS should resolve for downloads");
        eprintln!("LIVE_MISSAV_FC2_HLS {:?}", hls);
        assert!(hls.url.contains(".m3u8"));
        assert!(hls.referer.starts_with("https://missav."));
    }
}
