use std::time::Duration;

use regex::Regex;
use serde::{Deserialize, Serialize};
use url::Url;

use crate::models::AppSettings;
use crate::network::build_client;

const JINA_PREFIX: &str = "https://r.jina.ai/";
const JAVDB_ORIGIN: &str = "https://javdb.com";
const IMAGE_PROXY_ORIGIN: &str = "https://wsrv.nl/";
const REQUEST_TIMEOUT: Duration = Duration::from_secs(90);
const RETRY_DELAY: Duration = Duration::from_millis(2000);
const MAX_PREVIEW_IMAGES: usize = 40;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JavdbMagnet {
    pub uri: String,
    pub hash: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size_label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size_bytes: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file_count: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub published_at: Option<String>,
    pub hd: bool,
    pub subtitled: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JavdbMovie {
    pub id: String,
    pub code: String,
    pub title: String,
    pub page_url: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cover_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub release_date: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duration_sec: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rating: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rating_count: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub maker: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub series: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub director: Option<String>,
    pub performers: Vec<String>,
    pub tags: Vec<String>,
    pub preview_images: Vec<String>,
    pub magnets: Vec<JavdbMagnet>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JavdbCandidate {
    pub id: String,
    pub code: String,
    pub title: String,
    pub page_url: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cover_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rating: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rating_count: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub release_date: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JavdbLookup {
    pub query: String,
    pub matched: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub movie: Option<JavdbMovie>,
    pub candidates: Vec<JavdbCandidate>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub warnings: Vec<String>,
}

enum LookupRequest {
    Movie(String),
    Search(String),
}

pub async fn lookup(settings: &AppSettings, input: &str) -> Result<JavdbLookup, String> {
    let raw = input.trim();
    let request = parse_lookup_request(raw)?;
    let client = build_client(settings, "missav", Some(REQUEST_TIMEOUT))?;
    match request {
        LookupRequest::Movie(id) => {
            let text = fetch_jina(&client, &movie_page_url(&id)).await?;
            let movie = parse_movie(&text, &id)?;
            Ok(JavdbLookup {
                query: raw.to_string(),
                matched: true,
                movie: Some(movie),
                candidates: Vec::new(),
                warnings: Vec::new(),
            })
        }
        LookupRequest::Search(query) => {
            if normalize_code(&query).is_empty() {
                return Err("请输入番号或关键词".into());
            }
            let text = fetch_jina(&client, &search_page_url(&query)?).await?;
            let candidates = parse_search(&text);
            let wanted = normalize_code(&query);
            if let Some(found) = candidates
                .iter()
                .find(|candidate| normalize_code(&candidate.code) == wanted)
                .cloned()
            {
                let detail = fetch_jina(&client, &movie_page_url(&found.id)).await?;
                let movie = parse_movie(&detail, &found.id)?;
                return Ok(JavdbLookup {
                    query: raw.to_string(),
                    matched: true,
                    movie: Some(movie),
                    candidates: Vec::new(),
                    warnings: Vec::new(),
                });
            }
            let warnings = if candidates.is_empty() {
                vec!["未找到匹配的影片，请检查番号或尝试更短的关键词。".to_string()]
            } else {
                vec!["未找到与输入完全一致的番号，以下为相关候选。".to_string()]
            };
            Ok(JavdbLookup {
                query: raw.to_string(),
                matched: false,
                movie: None,
                candidates,
                warnings,
            })
        }
    }
}

fn parse_lookup_request(raw: &str) -> Result<LookupRequest, String> {
    let raw = raw.trim();
    if raw.is_empty() {
        return Err("请输入番号或关键词".into());
    }
    let lower = raw.to_ascii_lowercase();
    let maybe_url = if lower.starts_with("http://") || lower.starts_with("https://") {
        Url::parse(raw).ok()
    } else if (lower.contains("javdb") || lower.contains("missav")) && raw.contains('/') {
        Url::parse(&format!("https://{raw}")).ok()
    } else {
        None
    };
    let Some(url) = maybe_url else {
        return Ok(LookupRequest::Search(raw.to_string()));
    };
    let host = url.host_str().unwrap_or("").to_ascii_lowercase();
    if host.contains("javdb") {
        let segments: Vec<&str> = url
            .path_segments()
            .map(|value| value.collect())
            .unwrap_or_default();
        if let Some(position) = segments.iter().position(|segment| *segment == "v") {
            if let Some(id) = segments
                .get(position + 1)
                .filter(|value| is_valid_movie_id(value))
            {
                return Ok(LookupRequest::Movie((*id).to_string()));
            }
        }
        if url.path().contains("search") {
            if let Some((_, value)) = url.query_pairs().find(|(key, _)| key == "q") {
                let query = value.trim().to_string();
                if !query.is_empty() {
                    return Ok(LookupRequest::Search(query));
                }
            }
        }
        return Err("无法从 JavDB 链接中识别影片编号。".into());
    }
    if host.contains("missav") {
        let segments: Vec<&str> = url
            .path_segments()
            .map(|value| value.collect())
            .unwrap_or_default();
        for segment in segments.iter().rev() {
            if let Some(code) = code_from_path_segment(segment) {
                return Ok(LookupRequest::Search(code));
            }
        }
        return Err("无法从 MissAV 链接中识别番号，请输入如 SSIS-348 的番号。".into());
    }
    Err("请输入番号（例如 SSIS-348）或 JavDB 影片链接".into())
}

fn is_valid_movie_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 24
        && value
            .chars()
            .all(|character| character.is_ascii_alphanumeric())
}

fn code_from_path_segment(segment: &str) -> Option<String> {
    let candidate = segment.replace('_', "-");
    let pattern = Regex::new(r"(?i)^([a-z0-9]+(?:-[a-z0-9]+)*-\d{2,})").ok()?;
    pattern
        .captures(&candidate)
        .map(|captures| captures[1].to_ascii_uppercase())
}

fn normalize_code(value: &str) -> String {
    value
        .chars()
        .filter(|character| character.is_ascii_alphanumeric())
        .map(|character| character.to_ascii_lowercase())
        .collect()
}

fn movie_page_url(id: &str) -> String {
    format!("{JAVDB_ORIGIN}/v/{id}")
}

fn search_page_url(query: &str) -> Result<String, String> {
    let mut url = Url::parse(&format!("{JAVDB_ORIGIN}/search"))
        .map_err(|error| format!("无法构造 JavDB 搜索地址：{error}"))?;
    url.query_pairs_mut()
        .append_pair("q", query)
        .append_pair("f", "all");
    Ok(url.to_string())
}

async fn fetch_jina(client: &reqwest::Client, target: &str) -> Result<String, String> {
    let jina_url = format!("{JINA_PREFIX}{target}");
    let mut last_error = String::new();
    for attempt in 0..2 {
        let response = client
            .get(&jina_url)
            .header(reqwest::header::ACCEPT, "text/plain")
            .header("X-Return-Format", "markdown")
            .send()
            .await;
        match response {
            Ok(response) => {
                let status = response.status();
                let body = response
                    .text()
                    .await
                    .map_err(|error| format!("读取 JavDB 页面响应失败：{error}"))?;
                if status.is_success() {
                    if body.trim().is_empty() {
                        return Err("JavDB 返回了空页面，请稍后重试。".into());
                    }
                    let lower = body.to_ascii_lowercase();
                    if lower.contains("due to copyright restrictions")
                        || body.contains("版權限制")
                        || body.contains("版权限制")
                    {
                        return Err(
                            "当前网络所在地区被 JavDB 限制访问，请在“设置 → 网络与代理”切换代理节点后重试。".into(),
                        );
                    }
                    return Ok(body);
                }
                if (status.as_u16() == 429 || status.is_server_error()) && attempt == 0 {
                    last_error = format!("JavDB 阅读服务返回 HTTP {}", status.as_u16());
                    tokio::time::sleep(RETRY_DELAY).await;
                    continue;
                }
                let snippet_source: String = body.chars().take(240).collect();
                let snippet = collapse_whitespace(&snippet_source);
                if status.as_u16() == 429 {
                    return Err("JavDB 阅读服务请求过于频繁，请稍后重试。".into());
                }
                return Err(format!(
                    "JavDB 阅读服务返回 HTTP {}：{}",
                    status.as_u16(),
                    snippet
                ));
            }
            Err(error) => {
                last_error = format!("访问 JavDB 失败：{error}");
                if attempt == 0 {
                    tokio::time::sleep(Duration::from_millis(600)).await;
                    continue;
                }
            }
        }
    }
    Err(format!(
        "{last_error}。请检查网络连接或“设置 → 网络与代理”的代理配置。"
    ))
}

struct SearchPatterns {
    link: Regex,
    code: Regex,
    rating: Regex,
    date: Regex,
}

impl SearchPatterns {
    fn new() -> Self {
        Self {
            link: Regex::new(
                r#"\]\((https?://(?:www\.)?javdb\.com/v/([A-Za-z0-9]+)[^)\s]*)(?:\s+"([^"]*)")?\)"#,
            )
            .expect("valid JavDB search link regex"),
            code: Regex::new(r"\*\*([^*]+)\*\*").expect("valid JavDB code regex"),
            rating: Regex::new(r"([0-9]+(?:\.[0-9]+)?), by ([0-9]+) users")
                .expect("valid JavDB rating regex"),
            date: Regex::new(r"\b([0-9]{2})/([0-9]{2})/([0-9]{4})\b")
                .expect("valid JavDB date regex"),
        }
    }
}

fn parse_search(text: &str) -> Vec<JavdbCandidate> {
    let patterns = SearchPatterns::new();
    let mut candidates: Vec<JavdbCandidate> = Vec::new();
    for line in text.lines() {
        let trimmed = line.trim();
        if !trimmed.starts_with('[') {
            continue;
        }
        let Some(captures) = patterns.link.captures(trimmed) else {
            continue;
        };
        let id = captures
            .get(2)
            .map(|value| value.as_str().to_string())
            .unwrap_or_default();
        if !is_valid_movie_id(&id) {
            continue;
        }
        if candidates.iter().any(|candidate| candidate.id == id) {
            continue;
        }
        let code = patterns
            .code
            .captures(trimmed)
            .map(|value| value[1].trim().to_string())
            .filter(|value| value.chars().any(|character| character.is_ascii_digit()))
            .unwrap_or_else(|| id.clone());
        let title = captures
            .get(3)
            .map(|value| clean_inline(value.as_str()))
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| code.clone());
        let (rating, rating_count) = patterns
            .rating
            .captures(trimmed)
            .map(|value| (value[1].parse::<f64>().ok(), value[2].parse::<u32>().ok()))
            .unwrap_or((None, None));
        let release_date = patterns
            .date
            .captures(trimmed)
            .map(|value| format!("{}-{}-{}", &value[3], &value[1], &value[2]));
        let cover_url = extract_urls(trimmed, "/covers/")
            .into_iter()
            .next()
            .map(|url| proxied_image_url(&url, 360));
        candidates.push(JavdbCandidate {
            id: id.clone(),
            code,
            title,
            page_url: movie_page_url(&id),
            cover_url,
            rating,
            rating_count,
            release_date,
        });
    }
    candidates
}

fn parse_movie(text: &str, id: &str) -> Result<JavdbMovie, String> {
    let mut heading = String::new();
    let mut code = String::new();
    let mut title_override = String::new();
    let mut release_date = None;
    let mut duration_sec = None;
    let mut rating = None;
    let mut rating_count = None;
    let mut maker = None;
    let mut series = None;
    let mut director = None;
    let mut performers = Vec::new();
    let mut tags = Vec::new();
    for line in text.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("## ") {
            if heading.is_empty() {
                heading = clean_inline(rest);
            }
            continue;
        }
        let cleaned = clean_inline(trimmed);
        let Some((key, value)) = cleaned.split_once(':') else {
            continue;
        };
        let key = key.trim().to_ascii_lowercase();
        let value = value.trim();
        match key.as_str() {
            "id" => {
                if code.is_empty() {
                    code = value
                        .split_whitespace()
                        .next()
                        .unwrap_or("")
                        .trim_matches('*')
                        .to_string();
                }
            }
            "released date" | "release date" => {
                release_date = parse_release_date(value);
            }
            "duration" => {
                duration_sec = parse_duration(value);
            }
            "director" => {
                director = nonempty_metadata(value);
            }
            "maker" => {
                maker = nonempty_metadata(value);
            }
            "series" => {
                series = nonempty_metadata(value);
            }
            "rating" => {
                let parsed = parse_rating(value);
                rating = parsed.0;
                rating_count = parsed.1;
            }
            "tags" => {
                let parsed = split_names(value);
                if !parsed.is_empty() {
                    tags = parsed;
                }
            }
            "actor(s)" | "actors" | "actor" => {
                let parsed = split_names(value);
                if !parsed.is_empty() {
                    performers = parsed;
                }
            }
            "title" => {
                let trimmed = value.split("| JavDB").next().unwrap_or(value).trim();
                if !trimmed.is_empty() {
                    title_override = trimmed.to_string();
                }
            }
            _ => {}
        }
    }
    if heading.is_empty() && code.is_empty() {
        return Err("未能从 JavDB 页面解析影片信息，请确认番号或稍后重试。".into());
    }
    if code.is_empty() {
        let prefix = Regex::new(r"^([A-Za-z0-9]+(?:-[A-Za-z0-9]+)+)").ok();
        code = prefix
            .and_then(|pattern| pattern.captures(&heading))
            .map(|value| value[1].to_string())
            .unwrap_or_else(|| id.to_ascii_uppercase());
    }
    let mut title = if heading.is_empty() {
        title_override
    } else {
        heading.clone()
    };
    if let Some(prefix) = title.get(..code.len()) {
        if prefix.eq_ignore_ascii_case(&code) {
            if let Some(rest) = title.get(code.len()..) {
                title = rest
                    .trim_start_matches(|character: char| {
                        character.is_whitespace()
                            || character == ':'
                            || character == '：'
                            || character == '-'
                            || character == '|'
                    })
                    .to_string();
            }
        }
    }
    let mut ordered_performers: Vec<&String> = performers.iter().collect();
    ordered_performers.sort_by_key(|value| std::cmp::Reverse(value.chars().count()));
    for performer in ordered_performers {
        if !performer.is_empty() && title.ends_with(performer.as_str()) {
            let cut = title.len().saturating_sub(performer.len());
            if title.is_char_boundary(cut) {
                title.truncate(cut);
                title = title
                    .trim_end_matches(|character: char| {
                        character.is_whitespace()
                            || character == ','
                            || character == '、'
                            || character == '/'
                            || character == '・'
                    })
                    .to_string();
            }
        }
    }
    let title = title.trim().to_string();
    let title = if title.is_empty() {
        code.clone()
    } else {
        title
    };
    Ok(JavdbMovie {
        id: id.to_string(),
        code,
        title,
        page_url: movie_page_url(id),
        cover_url: extract_urls(text, "/covers/")
            .into_iter()
            .next()
            .map(|url| proxied_image_url(&url, 360)),
        release_date,
        duration_sec,
        rating,
        rating_count,
        maker,
        series,
        director,
        performers,
        tags,
        preview_images: parse_preview_images(text),
        magnets: parse_magnets(text),
    })
}

fn parse_release_date(value: &str) -> Option<String> {
    let pattern = Regex::new(r"[0-9]{4}-[0-9]{2}-[0-9]{2}").ok()?;
    pattern.find(value).map(|found| found.as_str().to_string())
}

fn parse_duration(value: &str) -> Option<u32> {
    let hour_pattern = Regex::new(r"(?i)([0-9]+)\s*(?:hours?|hrs?|h)\b").ok()?;
    let minute_pattern = Regex::new(r"(?i)([0-9]+)\s*(?:minutes?|mins?|m)\b").ok()?;
    let hours = hour_pattern
        .captures(value)
        .and_then(|captures| captures[1].parse::<u64>().ok())
        .unwrap_or(0);
    let minutes = minute_pattern
        .captures(value)
        .and_then(|captures| captures[1].parse::<u64>().ok())
        .unwrap_or(0);
    if hours == 0 && minutes == 0 {
        let number = Regex::new(r"[0-9]+").ok()?.find(value)?;
        let seconds = number.as_str().parse::<u64>().ok()? * 60;
        return u32::try_from(seconds).ok().filter(|value| *value > 0);
    }
    let seconds = hours
        .saturating_mul(3600)
        .saturating_add(minutes.saturating_mul(60));
    if seconds == 0 {
        None
    } else {
        Some(u32::try_from(seconds).unwrap_or(u32::MAX))
    }
}

fn parse_rating(value: &str) -> (Option<f64>, Option<u32>) {
    let rating = Regex::new(r"([0-9]+(?:\.[0-9]+)?)")
        .ok()
        .and_then(|pattern| pattern.captures(value))
        .and_then(|captures| captures[1].parse::<f64>().ok());
    let count = Regex::new(r"(?i)by\s+([0-9]+)\s+users")
        .ok()
        .and_then(|pattern| pattern.captures(value))
        .and_then(|captures| captures[1].parse::<u32>().ok());
    (rating, count)
}

fn parse_preview_images(text: &str) -> Vec<String> {
    let Some(pattern) = Regex::new(r#"https?://[^\s\)\"'\]<>]+"#).ok() else {
        return Vec::new();
    };
    let mut images = Vec::new();
    for matched in pattern.find_iter(text) {
        let decoded = html_escape::decode_html_entities(matched.as_str()).into_owned();
        if !decoded.contains("/samples/") {
            continue;
        }
        let normalized = decoded.replace("_s_", "_l_");
        if !images.contains(&normalized) {
            images.push(normalized);
        }
        if images.len() >= MAX_PREVIEW_IMAGES {
            break;
        }
    }
    images
        .into_iter()
        .map(|url| proxied_image_url(&url, 960))
        .collect()
}

/// JavDB 的图片 CDN 会对数据中心/部分网络直接返回 Cloudflare 403。
/// 图片统一经 wsrv.nl 图片代理重新编码，既能在桌面 WebView 中显示，也避免把 403 图片地址写入资料库。
fn proxied_image_url(original: &str, width: u32) -> String {
    let mut url = Url::parse(IMAGE_PROXY_ORIGIN).expect("valid image proxy URL");
    {
        let mut query = url.query_pairs_mut();
        query.append_pair("url", original);
        query.append_pair("w", &width.to_string());
        query.append_pair("output", "jpg");
    }
    url.to_string()
}

fn parse_magnets(text: &str) -> Vec<JavdbMagnet> {
    let size_pattern =
        Regex::new(r"(?i)([0-9]+(?:\.[0-9]+)?)\s*(GB|MB|TB)").expect("valid magnet size regex");
    let file_pattern =
        Regex::new(r"(?i)([0-9]+)\s+file\(s\)").expect("valid magnet file count regex");
    let hd_pattern =
        Regex::new(r"(?i)(?:^|[^A-Za-z0-9])HD(?:[^A-Za-z0-9]|$)").expect("valid HD token regex");
    let date_pattern = Regex::new(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}$").expect("valid date regex");
    let name_size_pattern = Regex::new(r"(?i)\s+[0-9]+(?:\.[0-9]+)?\s*(?:GB|MB|TB)\s*$")
        .expect("valid name suffix regex");
    let subtitle_pattern =
        Regex::new(r"(?:^|[^A-Za-z])SUB(?:[^A-Za-z]|$)").expect("valid subtitle token regex");
    let lines: Vec<&str> = text.lines().collect();
    let mut magnets = Vec::new();
    for (index, raw_line) in lines.iter().enumerate() {
        let line = raw_line.trim();
        let Some(start) = line.find("magnet:?") else {
            continue;
        };
        let token = line[start..]
            .split_whitespace()
            .next()
            .unwrap_or("")
            .trim_end_matches(|character: char| {
                character == ')' || character == '"' || character == ']' || character == '>'
            });
        let uri = html_escape::decode_html_entities(token).into_owned();
        let Some(hash) = magnet_hash(&uri) else {
            continue;
        };
        if magnets
            .iter()
            .any(|existing: &JavdbMagnet| existing.hash == hash)
        {
            continue;
        }
        let label = match line.find("](") {
            Some(marker) if marker < start => {
                line[..marker].trim_start_matches('[').trim().to_string()
            }
            _ => String::new(),
        };
        let name = {
            let stem = label.split(',').next().unwrap_or(&label).trim();
            let stem = name_size_pattern.replace(stem, "").trim().to_string();
            if stem.is_empty() {
                label.clone()
            } else {
                stem
            }
        };
        let upper_label = label.to_ascii_uppercase();
        let size = size_pattern.captures(&label).and_then(|captures| {
            let amount = captures[1].parse::<f64>().ok()?;
            let multiplier = match captures[2].to_ascii_uppercase().as_str() {
                "GB" => 1024_f64.powi(3),
                "TB" => 1024_f64.powi(4),
                _ => 1024_f64.powi(2),
            };
            Some((
                format!("{} {}", &captures[1], captures[2].to_ascii_uppercase()),
                (amount * multiplier).round() as u64,
            ))
        });
        let file_count = file_pattern
            .captures(&label)
            .and_then(|captures| captures[1].parse::<u32>().ok());
        let published_at = lines
            .iter()
            .skip(index + 1)
            .map(|value| value.trim())
            .find(|value| !value.is_empty())
            .filter(|value| date_pattern.is_match(value))
            .map(|value| value.to_string());
        magnets.push(JavdbMagnet {
            uri,
            hash,
            name,
            size_label: size.as_ref().map(|value| value.0.clone()),
            size_bytes: size.map(|value| value.1),
            file_count,
            published_at,
            hd: hd_pattern.is_match(&label),
            subtitled: upper_label.contains("SUBTITLE")
                || upper_label.contains("CNSUB")
                || subtitle_pattern.is_match(&upper_label)
                || label.contains("字幕"),
        });
    }
    magnets
}

fn magnet_hash(uri: &str) -> Option<String> {
    let lower = uri.to_ascii_lowercase();
    let pattern = Regex::new(r"xt=urn(?::|%3a)btih(?::|%3a)([a-z0-9]+)").ok()?;
    let hash = pattern.captures(&lower)?.get(1)?.as_str().to_string();
    let hex = hash.len() == 40 && hash.chars().all(|character| character.is_ascii_hexdigit());
    let base32 = hash.len() == 32
        && hash
            .chars()
            .all(|character| character.is_ascii_lowercase() || ('2'..='7').contains(&character));
    if hex || base32 {
        Some(hash)
    } else {
        None
    }
}

fn extract_urls(text: &str, needle: &str) -> Vec<String> {
    let Ok(pattern) = Regex::new(r#"https?://[^\s\)\"'\]<>]+"#) else {
        return Vec::new();
    };
    let mut found = Vec::new();
    for matched in pattern.find_iter(text) {
        let decoded = html_escape::decode_html_entities(matched.as_str()).into_owned();
        let decoded = decoded
            .trim_end_matches(|character: char| {
                character == '.' || character == ',' || character == ';'
            })
            .to_string();
        if decoded.contains(needle) && !found.contains(&decoded) {
            found.push(decoded);
        }
    }
    found
}

fn clean_inline(raw: &str) -> String {
    let image_pattern = Regex::new(r"!\[[^\]]*\]\([^)]*\)").expect("valid markdown image regex");
    let link_pattern = Regex::new(r"\[([^\]]*)\]\([^)]*\)").expect("valid markdown link regex");
    let without_images = image_pattern.replace_all(raw, "");
    let without_links = link_pattern.replace_all(&without_images, "$1");
    let decoded = html_escape::decode_html_entities(&without_links).into_owned();
    let mut text = decoded
        .replace("**", "")
        .replace("__", "")
        .replace('\u{60}', "");
    text = collapse_whitespace(&text);
    text.trim().to_string()
}

fn collapse_whitespace(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn split_names(value: &str) -> Vec<String> {
    let mut names = Vec::new();
    for part in value.split(|character: char| {
        character == ','
            || character == '，'
            || character == '、'
            || character == ';'
            || character == '；'
    }) {
        let name = part.trim();
        if !name.is_empty() && !names.iter().any(|existing: &String| existing == name) {
            names.push(name.to_string());
        }
    }
    names
}

fn nonempty_metadata(value: &str) -> Option<String> {
    let trimmed = value.trim();
    if trimmed.is_empty() || trimmed == "-" || trimmed.eq_ignore_ascii_case("n/a") {
        None
    } else {
        Some(trimmed.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn proxy_original(url: &str) -> String {
        let parsed = Url::parse(url).expect("valid proxied image URL");
        parsed
            .query_pairs()
            .find(|(key, _)| key == "url")
            .map(|(_, value)| value.into_owned())
            .expect("proxied URL should carry the original URL")
    }

    const SEARCH_SAMPLE: &str = r#"[Playable CN![Image 2](https://c0.jdbstatic.com/covers/dq/DqZW8.jpg) **SSIS-348** 测试标题 小倉七海 4.43, by 1708 users 03/08/2022 CnSub DL](https://javdb.com/v/DqZW8 "测试标题 小倉七海")
[Playable![Image 3](https://c0.jdbstatic.com/covers/12/12wg9.jpg) **SSIS-378** 另一个作品 4.12, by 1508 users 04/12/2022 DL](https://javdb.com/v/12wg9 "另一个作品")
[Playable CN![Image 4](https://c0.jdbstatic.com/covers/r7/R7epD.jpg) **SSIS-348** 重复候选 4.43, by 1708 users 03/08/2022 DL](https://javdb.com/v/DqZW8 "重复候选")
[not a movie](https://javdb.com/search?q=SSIS-348)"#;

    const DETAIL_SAMPLE: &str = r##"# Header
Title: 不应采用的页面标题 | JavDB, Online information source for adult movies
## **SSIS-348****测试标题 小倉七海**
[![Image 6](https://c0.jdbstatic.com/covers/dq/DqZW8.jpg) ![Image 7](https://javdb.com/packs/media/images/btn-play.svg)Watch Full Movie](https://javdb.com/v/DqZW8/play)
**ID:**[SSIS](https://javdb.com/video_codes/SSIS)-348[](https://javdb.com/v/DqZW8 "Copy ID")
**Released Date:**2022-03-08
**Duration:**120 minute(s)
**Director:**[サッポロ太郎](https://javdb.com/directors/NwQ3)
**Maker:**[S1 NO.1 STYLE](https://javdb.com/makers/7R?f=download)
**Series:**[测试系列](https://javdb.com/series/bx1e)
**Rating:**4.43, by 1708 users
**Tags:**[Beautiful Girl Movie](https://javdb.com/tags?c7=312),[Big Tits](https://javdb.com/tags?c4=17),[Solowork](https://javdb.com/tags?c7=28)
**Actor(s):**[小倉七海](https://javdb.com/actors/5EKND), [羽田](https://javdb.com/actors/353Pe)
[![Image 9: 1](https://c0.jdbstatic.com/samples/dq/DqZW8_s_0.jpg)](https://c0.jdbstatic.com/samples/dq/DqZW8_l_0.jpg)[![Image 10: 2](https://c0.jdbstatic.com/samples/dq/DqZW8_s_1.jpg)](https://c0.jdbstatic.com/samples/dq/DqZW8_l_1.jpg)
[SSIS-348 HD 5.17GB, 1 file(s)](magnet:?xt=urn:btih:c260f6b47472b09db17bb2bcebb3f9d0565f2393&dn=[javdb.com]SSIS-348 "Right click and select \"Copy Link\"")

2022-03-04

[ssis-348-C.torrent HD Subtitle 5.05GB, 4 file(s)](magnet:?xt=urn:btih:a5ed093c74ecb5ca9133c7572cda94443f4bb481&dn=[javdb.com]ssis-348-C.torrent "Right click and select \"Copy Link\"")

2022-03-08

[SSIS-348 1.71GB](magnet:?xt=urn:btih:d557bbfa2c1477b22af0d8cf5d535e6d0a2b91fc&dn=[javdb.com]SSIS-348 "Copy Link")

2022-03-04

[SSIS-348 duplicate](magnet:?xt=urn:btih:c260f6b47472b09db17bb2bcebb3f9d0565f2393)
"##;

    #[test]
    fn normalizes_codes_for_matching() {
        assert_eq!(normalize_code("SSIS-348"), "ssis348");
        assert_eq!(normalize_code(" ssis_348 "), "ssis348");
        assert_eq!(normalize_code("SSIS348"), "ssis348");
    }

    #[test]
    fn classifies_codes_and_supported_urls() {
        assert!(
            matches!(parse_lookup_request("SSIS-348"), Ok(LookupRequest::Search(value)) if value == "SSIS-348")
        );
        assert!(
            matches!(parse_lookup_request("https://javdb.com/v/DqZW8"), Ok(LookupRequest::Movie(value)) if value == "DqZW8")
        );
        assert!(
            matches!(parse_lookup_request("https://javdb.com/v/DqZW8/play"), Ok(LookupRequest::Movie(value)) if value == "DqZW8")
        );
        assert!(
            matches!(parse_lookup_request("https://javdb.com/search?q=SSIS-348&f=all"), Ok(LookupRequest::Search(value)) if value == "SSIS-348")
        );
        assert!(
            matches!(parse_lookup_request("https://missav.ws/ssis-348"), Ok(LookupRequest::Search(value)) if value == "SSIS-348")
        );
        assert!(parse_lookup_request("https://example.com/something").is_err());
        assert!(parse_lookup_request("   ").is_err());
    }

    #[test]
    fn parses_search_candidates_without_duplicates() {
        let candidates = parse_search(SEARCH_SAMPLE);
        assert_eq!(candidates.len(), 2);
        assert_eq!(candidates[0].id, "DqZW8");
        assert_eq!(candidates[0].code, "SSIS-348");
        assert_eq!(candidates[0].title, "测试标题 小倉七海");
        assert_eq!(candidates[0].rating, Some(4.43));
        assert_eq!(candidates[0].rating_count, Some(1708));
        assert_eq!(candidates[0].release_date.as_deref(), Some("2022-03-08"));
        let cover = candidates[0].cover_url.as_deref().expect("candidate cover");
        assert_eq!(
            proxy_original(cover),
            "https://c0.jdbstatic.com/covers/dq/DqZW8.jpg"
        );
        assert!(cover.starts_with("https://wsrv.nl/"));
        assert!(cover.contains("w=360"));
        assert_eq!(candidates[0].page_url, "https://javdb.com/v/DqZW8");
        assert_eq!(candidates[1].code, "SSIS-378");
        assert_eq!(
            proxy_original(candidates[1].cover_url.as_deref().expect("second cover")),
            "https://c0.jdbstatic.com/covers/12/12wg9.jpg"
        );
    }

    #[test]
    fn parses_detail_metadata_previews_and_magnets() {
        let movie = parse_movie(DETAIL_SAMPLE, "DqZW8").expect("detail should parse");
        assert_eq!(movie.code, "SSIS-348");
        assert_eq!(movie.title, "测试标题");
        assert_eq!(movie.release_date.as_deref(), Some("2022-03-08"));
        assert_eq!(movie.duration_sec, Some(7200));
        assert_eq!(movie.rating, Some(4.43));
        assert_eq!(movie.rating_count, Some(1708));
        assert_eq!(movie.director.as_deref(), Some("サッポロ太郎"));
        assert_eq!(movie.maker.as_deref(), Some("S1 NO.1 STYLE"));
        assert_eq!(movie.series.as_deref(), Some("测试系列"));
        assert_eq!(
            movie.performers,
            vec!["小倉七海".to_string(), "羽田".to_string()]
        );
        assert_eq!(
            movie.tags,
            vec![
                "Beautiful Girl Movie".to_string(),
                "Big Tits".to_string(),
                "Solowork".to_string()
            ]
        );
        assert_eq!(movie.preview_images.len(), 2);
        assert_eq!(
            proxy_original(&movie.preview_images[0]),
            "https://c0.jdbstatic.com/samples/dq/DqZW8_l_0.jpg"
        );
        assert_eq!(
            proxy_original(&movie.preview_images[1]),
            "https://c0.jdbstatic.com/samples/dq/DqZW8_l_1.jpg"
        );
        assert!(movie.preview_images[0].starts_with("https://wsrv.nl/"));
        assert!(movie.preview_images[0].contains("w=960"));
        assert_eq!(
            proxy_original(movie.cover_url.as_deref().expect("movie cover")),
            "https://c0.jdbstatic.com/covers/dq/DqZW8.jpg"
        );
        assert_eq!(movie.magnets.len(), 3);
        let first = &movie.magnets[0];
        assert_eq!(first.hash, "c260f6b47472b09db17bb2bcebb3f9d0565f2393");
        assert_eq!(first.name, "SSIS-348 HD");
        assert_eq!(first.size_label.as_deref(), Some("5.17 GB"));
        assert_eq!(
            first.size_bytes,
            Some((5.17_f64 * 1024_f64.powi(3)).round() as u64)
        );
        assert_eq!(first.file_count, Some(1));
        assert_eq!(first.published_at.as_deref(), Some("2022-03-04"));
        assert!(first.hd);
        assert!(!first.subtitled);
        assert_eq!(
            first.uri,
            "magnet:?xt=urn:btih:c260f6b47472b09db17bb2bcebb3f9d0565f2393&dn=[javdb.com]SSIS-348"
        );
        let second = &movie.magnets[1];
        assert_eq!(second.name, "ssis-348-C.torrent HD Subtitle");
        assert_eq!(second.file_count, Some(4));
        assert_eq!(second.published_at.as_deref(), Some("2022-03-08"));
        assert!(second.subtitled);
    }

    #[test]
    fn magnet_hash_supports_hex_and_base32_and_rejects_invalid() {
        assert_eq!(
            magnet_hash("magnet:?xt=urn:btih:C260F6B47472B09DB17BB2BCEBB3F9D0565F2393"),
            Some("c260f6b47472b09db17bb2bcebb3f9d0565f2393".to_string())
        );
        assert_eq!(
            magnet_hash("magnet:?xt=urn:btih:ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"),
            Some("abcdefghijklmnopqrstuvwxyz234567".to_string())
        );
        assert!(magnet_hash("magnet:?xt=urn:btih:not-a-hash").is_none());
    }

    #[test]
    fn parses_duration_variants() {
        assert_eq!(parse_duration("120 minute(s)"), Some(7200));
        assert_eq!(parse_duration("1 hour(s) 30 minute(s)"), Some(5400));
        assert_eq!(parse_duration("90"), Some(5400));
    }

    #[test]
    fn falls_back_to_trimmed_page_title_without_heading() {
        let movie = parse_movie(
            "Title: MIDE-001 标题 | JavDB, Online information source for adult movies\n**ID:**MIDE-001",
            "abcd",
        )
        .expect("metadata title fallback should parse");
        assert_eq!(movie.code, "MIDE-001");
        assert_eq!(movie.title, "标题");
    }

    #[test]
    fn builds_proxied_image_urls_with_original_encoded() {
        let proxied = proxied_image_url("https://c0.jdbstatic.com/samples/dq/DqZW8_l_0.jpg", 960);
        assert!(proxied.starts_with("https://wsrv.nl/?url="));
        assert!(proxied.contains("w=960"));
        let parsed = Url::parse(&proxied).unwrap();
        let pairs: Vec<(String, String)> = parsed
            .query_pairs()
            .map(|(key, value)| (key.to_string(), value.to_string()))
            .collect();
        assert!(pairs.iter().any(|(key, value)| key == "url"
            && value == "https://c0.jdbstatic.com/samples/dq/DqZW8_l_0.jpg"));
        assert!(pairs
            .iter()
            .any(|(key, value)| key == "output" && value == "jpg"));
    }
}
