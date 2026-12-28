use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager};
use tokio::io::AsyncWriteExt;
use url::Url;

const CACHE_DIR_NAME: &str = "vv-media-cache";
const MAX_MEDIA_ENTRY_BYTES: u64 = 64 * 1024 * 1024;
const MAX_MEDIA_CACHE_TOTAL_BYTES: u64 = 256 * 1024 * 1024;
const MAX_MEDIA_CACHE_ENTRIES: usize = 1024;
const FETCH_TIMEOUT: Duration = Duration::from_secs(30);
const EXTENSIONS: [&str; 7] = ["jpg", "png", "webp", "gif", "avif", "bmp", "svg"];

// Serialize publishing and clearing so one operation cannot delete a file
// that another operation has just chosen as its final cache entry.
static CACHE_MUTATION: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaCacheEntry {
    pub url: String,
    pub path: String,
    pub bytes: u64,
    pub content_type: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaCacheStats {
    pub count: u64,
    pub bytes: u64,
    pub dir: String,
}

fn cache_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_cache_dir()
        .map(|dir| dir.join(CACHE_DIR_NAME))
        .map_err(|error| format!("无法确定媒体缓存目录：{error}"))
}

/// Trim only; the trimmed URL is both the request URL and the cache key input.
fn normalize_url(raw: &str) -> Result<&str, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("链接为空。".into());
    }
    let parsed = Url::parse(trimmed).map_err(|_| "链接不是有效的 URL。".to_string())?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("仅支持 http 或 https 链接。".into());
    }
    if parsed.host_str().is_none() {
        return Err("链接缺少主机名。".into());
    }
    Ok(trimmed)
}

fn cache_key(url: &str) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let digest = Sha256::digest(url.as_bytes());
    let mut out = String::with_capacity(digest.len() * 2);
    for byte in digest.iter() {
        out.push(HEX[(byte >> 4) as usize] as char);
        out.push(HEX[(byte & 0x0f) as usize] as char);
    }
    out
}

fn mime_for_extension(extension: &str) -> Option<&'static str> {
    match extension {
        "jpg" => Some("image/jpeg"),
        "png" => Some("image/png"),
        "webp" => Some("image/webp"),
        "gif" => Some("image/gif"),
        "avif" => Some("image/avif"),
        "bmp" => Some("image/bmp"),
        "svg" => Some("image/svg+xml"),
        _ => None,
    }
}

fn extension_for_content_type(content_type: &str) -> Option<&'static str> {
    let mime = content_type
        .split(';')
        .next()
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase();
    match mime.as_str() {
        "image/jpeg" | "image/jpg" | "image/pjpeg" => Some("jpg"),
        "image/png" => Some("png"),
        "image/webp" => Some("webp"),
        "image/gif" => Some("gif"),
        "image/avif" => Some("avif"),
        "image/bmp" | "image/x-ms-bmp" => Some("bmp"),
        "image/svg+xml" | "image/svg" => Some("svg"),
        _ => None,
    }
}

fn extension_for_url(url: &str) -> Option<&'static str> {
    let path = Url::parse(url).ok()?.path().to_string();
    let name = path.rsplit('/').next().unwrap_or(path.as_str());
    let (_, extension) = name.rsplit_once('.')?;
    match extension.to_ascii_lowercase().as_str() {
        "jpg" | "jpeg" => Some("jpg"),
        "png" => Some("png"),
        "webp" => Some("webp"),
        "gif" => Some("gif"),
        "avif" => Some("avif"),
        "bmp" => Some("bmp"),
        "svg" => Some("svg"),
        _ => None,
    }
}

/// Choose a safe, known image extension. A real content type wins over the URL;
/// the URL is only consulted when the response type is missing or octet-stream.
fn resolve_image_extension(content_type: Option<&str>, url: &str) -> Result<&'static str, String> {
    let content_type = content_type
        .map(str::trim)
        .filter(|value| !value.is_empty());
    match content_type {
        Some(raw) => {
            let mime = raw
                .split(';')
                .next()
                .unwrap_or_default()
                .trim()
                .to_ascii_lowercase();
            if mime == "application/octet-stream" {
                return extension_for_url(url)
                    .ok_or_else(|| "无法从链接判断图片格式。".to_string());
            }
            if !mime.starts_with("image/") {
                return Err(format!("返回的内容类型不是图片（{raw}）。"));
            }
            extension_for_content_type(raw).ok_or_else(|| format!("不支持的图片格式（{mime}）。"))
        }
        None => extension_for_url(url).ok_or_else(|| "无法从链接判断图片格式。".to_string()),
    }
}

fn referer_header(referer: Option<&str>, source: &str) -> Option<String> {
    if let Some(candidate) = referer.map(str::trim).filter(|value| !value.is_empty()) {
        if let Ok(parsed) = Url::parse(candidate) {
            if matches!(parsed.scheme(), "http" | "https") && parsed.host_str().is_some() {
                return Some(parsed.as_str().to_string());
            }
        }
    }
    match source.trim().to_ascii_lowercase().as_str() {
        "x" => Some("https://x.com/".to_string()),
        "instagram" => Some("https://www.instagram.com/".to_string()),
        _ => None,
    }
}

/// Only the matching source's saved cookies are ever sent.
fn source_cookie_header(app: &AppHandle, source: &str) -> Option<String> {
    let source_key = source.trim().to_ascii_lowercase();
    let site = match source_key.as_str() {
        "x" => &crate::x::X_COOKIE_SITE,
        "instagram" => &crate::x::INSTAGRAM_COOKIE_SITE,
        _ => return None,
    };
    let jars = crate::x::cookie_jars(app);
    let jar = jars.for_source(&source_key)?;
    crate::x::cookie_header(jar, site)
}

async fn find_cached(dir: &Path, url: &str) -> Result<Option<MediaCacheEntry>, String> {
    let hash = cache_key(url);
    for extension in EXTENSIONS {
        let path = dir.join(format!("{hash}.{extension}"));
        let metadata = match tokio::fs::symlink_metadata(&path).await {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(error) => return Err(format!("无法读取媒体缓存：{error}")),
        };
        if !metadata.is_file() {
            continue;
        }
        let Some(content_type) = mime_for_extension(extension) else {
            continue;
        };
        return Ok(Some(MediaCacheEntry {
            url: url.to_string(),
            path: path.to_string_lossy().into_owned(),
            bytes: metadata.len(),
            content_type: Some(content_type.to_string()),
        }));
    }
    Ok(None)
}

async fn directory_stats(dir: &Path) -> Result<MediaCacheStats, String> {
    let mut count: u64 = 0;
    let mut bytes: u64 = 0;
    match tokio::fs::read_dir(dir).await {
        Ok(mut entries) => loop {
            let entry = entries
                .next_entry()
                .await
                .map_err(|error| format!("无法读取媒体缓存目录：{error}"))?;
            let Some(entry) = entry else { break };
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.starts_with('.') || name.ends_with(".part") {
                continue;
            }
            let metadata = match tokio::fs::symlink_metadata(entry.path()).await {
                Ok(metadata) => metadata,
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
                Err(error) => return Err(format!("无法读取媒体缓存：{error}")),
            };
            if !metadata.is_file() {
                continue;
            }
            count += 1;
            bytes = bytes.saturating_add(metadata.len());
        },
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(format!("无法读取媒体缓存目录：{error}")),
    }
    Ok(MediaCacheStats {
        count,
        bytes,
        dir: dir.to_string_lossy().into_owned(),
    })
}

async fn clear_directory(dir: &Path) -> Result<MediaCacheStats, String> {
    let _mutation = CACHE_MUTATION.lock().await;
    match tokio::fs::read_dir(dir).await {
        Ok(mut entries) => loop {
            let entry = entries
                .next_entry()
                .await
                .map_err(|error| format!("无法读取媒体缓存目录：{error}"))?;
            let Some(entry) = entry else { break };
            let path = entry.path();
            let name = entry.file_name().to_string_lossy().into_owned();
            // Leave hidden/in-progress temporary files to their owners. A
            // completed download will publish and be quota-checked afterwards.
            if name.starts_with('.') || name.ends_with(".part") {
                continue;
            }
            let metadata = match tokio::fs::symlink_metadata(&path).await {
                Ok(metadata) => metadata,
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
                Err(error) => return Err(format!("无法读取媒体缓存：{error}")),
            };
            // Never follow symlinks or recurse into directories: only regular
            // files directly inside this dedicated cache directory are ours.
            if !metadata.is_file() {
                continue;
            }
            match tokio::fs::remove_file(&path).await {
                Ok(()) => {}
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(error) => return Err(format!("清理媒体缓存失败：{error}")),
            }
        },
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(MediaCacheStats {
                count: 0,
                bytes: 0,
                dir: dir.to_string_lossy().into_owned(),
            });
        }
        Err(error) => return Err(format!("无法读取媒体缓存目录：{error}")),
    }
    directory_stats(dir).await
}

/// Evict the oldest regular cache files until both cache quotas are satisfied.
/// Hidden and `.part` files never count as entries and are never removed here.
async fn prune_directory(
    dir: &Path,
    max_bytes: u64,
    max_entries: usize,
    protect: Option<&Path>,
) -> Result<(), String> {
    let mut files = Vec::new();
    let mut entries = match tokio::fs::read_dir(dir).await {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(format!("无法读取媒体缓存目录：{error}")),
    };
    while let Some(entry) = entries
        .next_entry()
        .await
        .map_err(|error| format!("无法读取媒体缓存目录：{error}"))?
    {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') || name.ends_with(".part") {
            continue;
        }
        let path = entry.path();
        let metadata = match tokio::fs::symlink_metadata(&path).await {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(error) => return Err(format!("无法读取媒体缓存：{error}")),
        };
        if !metadata.is_file() {
            continue;
        }
        let modified = metadata.modified().unwrap_or(SystemTime::UNIX_EPOCH);
        files.push((modified, path, metadata.len()));
    }

    let mut total_bytes: u64 = files.iter().map(|(_, _, bytes)| *bytes).sum();
    let mut total_entries = files.len();
    files.sort_by(|left, right| left.0.cmp(&right.0).then_with(|| left.1.cmp(&right.1)));
    for (_, path, bytes) in files {
        if total_bytes <= max_bytes && total_entries <= max_entries {
            break;
        }
        if protect.is_some_and(|protected| protected == path) {
            continue;
        }
        match tokio::fs::remove_file(&path).await {
            Ok(()) => {
                total_bytes = total_bytes.saturating_sub(bytes);
                total_entries = total_entries.saturating_sub(1);
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                total_bytes = total_bytes.saturating_sub(bytes);
                total_entries = total_entries.saturating_sub(1);
            }
            Err(_) => {}
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn media_cache_lookup(
    app: AppHandle,
    url: String,
) -> Result<Option<MediaCacheEntry>, String> {
    let normalized = normalize_url(&url)?;
    let dir = cache_dir(&app)?;
    find_cached(&dir, normalized).await
}

#[tauri::command]
pub async fn media_cache_fetch(
    app: tauri::AppHandle,
    url: String,
    source: String,
    referer: Option<String>,
) -> Result<MediaCacheEntry, String> {
    let normalized = normalize_url(&url).map_err(|error| format!("无法下载封面：{error}"))?;
    let dir = cache_dir(&app).map_err(|error| format!("无法下载封面：{error}"))?;
    let cached = find_cached(&dir, normalized)
        .await
        .map_err(|error| format!("无法下载封面：{error}"))?;
    if let Some(entry) = cached {
        return Ok(entry);
    }

    let settings = crate::read_settings(&app)
        .await
        .map_err(|error| format!("无法下载封面：读取网络设置失败：{error}"))?;
    let source = source.trim();
    let client = crate::network::build_client(&settings, source, Some(FETCH_TIMEOUT))
        .map_err(|error| format!("无法下载封面：{error}"))?;

    let mut request = client.get(normalized).header(
        reqwest::header::ACCEPT,
        "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
    );
    if let Some(value) = referer_header(referer.as_deref(), source) {
        request = request.header(reqwest::header::REFERER, value);
    }
    if let Some(value) = source_cookie_header(&app, source) {
        request = request.header(reqwest::header::COOKIE, value);
    }

    let response = request.send().await.map_err(|error| {
        // Keep hidden-project URLs out of returned/logged error text.
        if error.is_timeout() {
            format!("无法下载封面：请求超时：{}", error.without_url())
        } else {
            format!("无法下载封面：网络请求失败：{}", error.without_url())
        }
    })?;
    let status = response.status();
    if !status.is_success() {
        return Err(format!(
            "无法下载封面：服务器返回 HTTP {}。",
            status.as_u16()
        ));
    }
    if response
        .content_length()
        .is_some_and(|length| length > MAX_MEDIA_ENTRY_BYTES)
    {
        return Err("无法下载封面：图片文件过大（超过 64 MiB 限制）。".into());
    }
    let header_content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .map(str::trim)
        .filter(|value| !value.is_empty());
    let extension = resolve_image_extension(header_content_type, normalized)
        .map_err(|error| format!("无法下载封面：{error}"))?;
    let content_type = mime_for_extension(extension).map(str::to_string);

    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(|error| format!("无法下载封面：无法创建缓存目录：{error}"))?;
    let hash = cache_key(normalized);
    let temp_path = dir.join(format!("{hash}.{}.part", uuid::Uuid::new_v4().simple()));
    if let Err(error) = download_body(response, &temp_path).await {
        let _ = tokio::fs::remove_file(&temp_path).await;
        return Err(format!("无法下载封面：{error}"));
    }
    let final_path = dir.join(format!("{hash}.{extension}"));
    let _mutation = CACHE_MUTATION.lock().await;
    // Another fetch for the same URL may have published while this response
    // was downloading. Reuse its entry and discard our temporary copy.
    match find_cached(&dir, normalized).await {
        Ok(Some(existing)) => {
            let _ = tokio::fs::remove_file(&temp_path).await;
            return Ok(existing);
        }
        Ok(None) => {}
        Err(error) => {
            let _ = tokio::fs::remove_file(&temp_path).await;
            return Err(format!("无法下载封面：{error}"));
        }
    }
    if let Err(error) = tokio::fs::rename(&temp_path, &final_path).await {
        let _ = tokio::fs::remove_file(&temp_path).await;
        return Err(format!("无法下载封面：保存缓存文件失败：{error}"));
    }
    let metadata = tokio::fs::metadata(&final_path)
        .await
        .map_err(|error| format!("无法下载封面：无法读取缓存文件：{error}"))?;
    // The requested cover itself is always kept. Older files are best-effort
    // evicted; a cleanup failure must not turn a successful download into an error.
    let _ = prune_directory(
        &dir,
        MAX_MEDIA_CACHE_TOTAL_BYTES,
        MAX_MEDIA_CACHE_ENTRIES,
        Some(&final_path),
    )
    .await;
    Ok(MediaCacheEntry {
        url: normalized.to_string(),
        path: final_path.to_string_lossy().into_owned(),
        bytes: metadata.len(),
        content_type,
    })
}

async fn download_body(mut response: reqwest::Response, temp_path: &Path) -> Result<(), String> {
    let mut file = tokio::fs::File::create(temp_path)
        .await
        .map_err(|error| format!("无法创建临时缓存文件：{error}"))?;
    let mut total: u64 = 0;
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|error| format!("下载中断：{}", error.without_url()))?
    {
        if chunk.is_empty() {
            continue;
        }
        let next = total.saturating_add(u64::try_from(chunk.len()).unwrap_or(u64::MAX));
        if next > MAX_MEDIA_ENTRY_BYTES {
            return Err("图片文件过大（超过 64 MiB 限制）。".into());
        }
        file.write_all(&chunk)
            .await
            .map_err(|error| format!("写入缓存文件失败：{error}"))?;
        total = next;
    }
    file.flush()
        .await
        .map_err(|error| format!("写入缓存文件失败：{error}"))?;
    drop(file);
    Ok(())
}

#[tauri::command]
pub async fn media_cache_stats(app: AppHandle) -> Result<MediaCacheStats, String> {
    let dir = cache_dir(&app)?;
    directory_stats(&dir).await
}

#[tauri::command]
pub async fn media_cache_clear(app: AppHandle) -> Result<MediaCacheStats, String> {
    let dir = cache_dir(&app)?;
    clear_directory(&dir).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cache_key_trims_and_is_lowercase_sha256_hex() {
        let url = "https://example.com/a.jpg";
        let key = cache_key(url);
        assert_eq!(key.len(), 64);
        assert_eq!(
            key,
            "276a1ac00ba4f0ea47eeeafca24284f41bc78dc593af1f048615aceba44ab9d9"
        );
        assert_eq!(
            key,
            cache_key(normalize_url("  https://example.com/a.jpg\n").unwrap())
        );
        assert!(key
            .chars()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()));
    }

    #[test]
    fn only_http_and_https_urls_are_accepted() {
        assert_eq!(
            normalize_url(" \t https://example.com/a.jpg \n").unwrap(),
            "https://example.com/a.jpg"
        );
        assert!(normalize_url("http://example.com/a.jpg").is_ok());
        assert!(normalize_url("file:///etc/passwd").is_err());
        assert!(normalize_url("data:image/png;base64,AAAA").is_err());
        assert!(normalize_url("ftp://example.com/a.jpg").is_err());
        assert!(normalize_url("   ").is_err());
    }

    #[test]
    fn extension_comes_from_valid_content_type_else_url_path() {
        assert_eq!(
            resolve_image_extension(Some("image/jpeg"), "https://e/a.webp").unwrap(),
            "jpg"
        );
        assert_eq!(
            resolve_image_extension(Some("IMAGE/PNG; charset=binary"), "https://e/a.jpg").unwrap(),
            "png"
        );
        assert_eq!(
            resolve_image_extension(Some("image/webp"), "https://e/a").unwrap(),
            "webp"
        );
        assert_eq!(
            resolve_image_extension(Some("image/gif"), "https://e/a").unwrap(),
            "gif"
        );
        assert_eq!(
            resolve_image_extension(Some("image/avif"), "https://e/a").unwrap(),
            "avif"
        );
        assert_eq!(
            resolve_image_extension(Some("image/bmp"), "https://e/a").unwrap(),
            "bmp"
        );
        assert_eq!(
            resolve_image_extension(Some("image/svg+xml"), "https://e/a").unwrap(),
            "svg"
        );
        assert_eq!(
            resolve_image_extension(Some("application/octet-stream"), "https://e/a.PNG?size=1")
                .unwrap(),
            "png"
        );
        assert_eq!(
            resolve_image_extension(None, "https://e/a.jpeg#fragment").unwrap(),
            "jpg"
        );
        assert!(resolve_image_extension(None, "https://e/a.html").is_err());
        assert!(resolve_image_extension(Some("text/html"), "https://e/a.png").is_err());
        assert!(resolve_image_extension(Some("application/json"), "https://e/a.png").is_err());
        assert!(resolve_image_extension(Some("image/tiff"), "https://e/a.png").is_err());
        assert!(resolve_image_extension(Some("application/octet-stream"), "https://e/a").is_err());
    }

    #[test]
    fn referer_keeps_valid_caller_value_and_defaults_by_source() {
        assert_eq!(
            referer_header(Some(" https://example.com/page "), "x").as_deref(),
            Some("https://example.com/page")
        );
        assert_eq!(referer_header(None, "x").as_deref(), Some("https://x.com/"));
        assert_eq!(
            referer_header(Some("  "), "instagram").as_deref(),
            Some("https://www.instagram.com/")
        );
        assert_eq!(referer_header(Some("file:///etc/passwd"), "web"), None);
        assert_eq!(referer_header(None, "web"), None);
    }

    #[tokio::test]
    async fn cache_lookup_and_cleanup_use_only_expected_files() {
        let dir = std::env::temp_dir().join(format!(
            "vv-media-cache-test-{}",
            uuid::Uuid::new_v4().simple()
        ));
        let url = "https://example.com/a.jpg";
        let hash = cache_key(url);
        tokio::fs::create_dir_all(&dir).await.unwrap();
        let final_path = dir.join(format!("{hash}.png"));
        tokio::fs::write(&final_path, b"hello").await.unwrap();
        tokio::fs::write(dir.join(format!("{hash}.test.part")), b"part")
            .await
            .unwrap();

        let entry = find_cached(&dir, url).await.unwrap().unwrap();
        assert_eq!(entry.url, url);
        assert_eq!(entry.path, final_path.to_string_lossy());
        assert_eq!(entry.bytes, 5);
        assert_eq!(entry.content_type.as_deref(), Some("image/png"));
        assert!(find_cached(&dir, "https://example.com/missing.jpg")
            .await
            .unwrap()
            .is_none());

        let stats = directory_stats(&dir).await.unwrap();
        assert_eq!(stats.count, 1);
        assert_eq!(stats.bytes, 5);
        let cleared = clear_directory(&dir).await.unwrap();
        assert_eq!(cleared.count, 0);
        assert_eq!(cleared.bytes, 0);
        assert!(dir.is_dir());
        assert!(!final_path.exists());

        tokio::fs::remove_dir_all(&dir).await.unwrap();
        let missing = directory_stats(&dir).await.unwrap();
        assert_eq!((missing.count, missing.bytes), (0, 0));
    }

    #[tokio::test]
    async fn cache_pruning_evicts_oldest_files_and_keeps_the_new_entry() {
        let dir = std::env::temp_dir().join(format!(
            "vv-media-cache-prune-test-{}",
            uuid::Uuid::new_v4().simple()
        ));
        tokio::fs::create_dir_all(&dir).await.unwrap();
        let old = dir.join("old.jpg");
        let current = dir.join("current.jpg");
        let temp = dir.join("pending.jpg.part");
        let hidden = dir.join(".keep");
        tokio::fs::write(&old, vec![1u8; 10]).await.unwrap();
        tokio::fs::write(&current, vec![2u8; 10]).await.unwrap();
        tokio::fs::write(&temp, vec![3u8; 10]).await.unwrap();
        tokio::fs::write(&hidden, vec![4u8; 10]).await.unwrap();
        let epoch = SystemTime::UNIX_EPOCH + Duration::from_secs(1_700_000_000);
        std::fs::File::open(&old)
            .unwrap()
            .set_modified(epoch)
            .unwrap();
        std::fs::File::open(&current)
            .unwrap()
            .set_modified(epoch + Duration::from_secs(10))
            .unwrap();

        prune_directory(&dir, 10, 1, Some(&current)).await.unwrap();
        assert!(!old.exists());
        assert!(current.exists());
        assert!(temp.exists());
        assert!(hidden.exists());

        // Even when the protected entry alone exceeds the budget it survives.
        prune_directory(&dir, 5, 0, Some(&current)).await.unwrap();
        assert!(current.exists());

        // Without a protected entry the quota removes the remaining regular file.
        prune_directory(&dir, 5, 0, None).await.unwrap();
        assert!(!current.exists());
        assert!(temp.exists());
        assert!(hidden.exists());
        tokio::fs::remove_dir_all(&dir).await.unwrap();
    }
}
