//! Import X / Instagram login cookies from a local Chrome or Edge profile on macOS.
//!
//! Chromium on macOS encrypts cookie values with AES-128-CBC using a key derived
//! from the "Chrome Safe Storage" / "Microsoft Edge Safe Storage" password in
//! the login keychain. Schema version 24 cookie plaintext starts with a SHA-256
//! hash of the host key. This module reads the database read-only, returns only
//! cookies for the requested site, and never logs cookie values or passwords.
//! Import X / Instagram login cookies from a local Chrome or Edge profile on macOS
//! and Windows.
//!
//! On macOS, Chromium encrypts cookie values with AES-128-CBC using a key derived
//! from the "Chrome Safe Storage" / "Microsoft Edge Safe Storage" password in
//! the login keychain. On Windows, legacy cookies use AES-256-GCM with a key
//! protected by the current user's DPAPI (stored in Local State). Newer
//! Chrome / Edge builds may instead use App-Bound Encryption (v20), which this
//! module cannot decrypt; those cookies need to be pasted manually.
//!
//! Schema version 24 cookie plaintext starts with a SHA-256 hash of the host
//! key. This module reads the database read-only, returns only cookies for the
//! requested site, and never logs cookie values or passwords.

use aes::cipher::{block_padding::Pkcs7, BlockDecryptMut, KeyIvInit};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

#[cfg(target_os = "macos")]
use std::path::{Path, PathBuf};
#[cfg(target_os = "macos")]
use std::process::Stdio;
#[cfg(target_os = "macos")]
use std::time::{Duration, SystemTime, UNIX_EPOCH};

#[cfg(any(target_os = "macos", test))]
const SALT: &[u8] = b"saltysalt";
#[cfg(any(target_os = "macos", test))]
const ITERATIONS: u32 = 1003;
#[cfg(any(target_os = "macos", test))]
const KEY_LEN: usize = 16;
#[cfg(any(target_os = "macos", test))]
const IV: [u8; 16] = [0x20; 16];
#[cfg(any(target_os = "macos", test))]
const V10_PREFIX: &[u8] = b"v10";
const CHROME_EPOCH_OFFSET_SECONDS: i64 = 11_644_473_600;
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
const UNSUPPORTED_MESSAGE: &str =
    "自动读取浏览器 Cookie 目前仅支持 macOS 与 Windows 上的 Chrome 和 Edge，请手动粘贴 Cookie。";
#[cfg(target_os = "windows")]
mod windows;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Site {
    X,
    Instagram,
}

impl Site {
    fn display_name(self) -> &'static str {
        match self {
            Site::X => "X",
            Site::Instagram => "Instagram",
        }
    }

    fn domains(self) -> &'static [&'static str] {
        match self {
            Site::X => &["x.com", "twitter.com"],
            Site::Instagram => &["instagram.com", "instagr.am"],
        }
    }

    fn login_cookie_names(self) -> &'static [&'static str] {
        match self {
            Site::X => &["auth_token", "ct0"],
            Site::Instagram => &["sessionid"],
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Browser {
    Chrome,
    Edge,
}

impl Browser {
    fn parse(raw: &str) -> Result<Self, String> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "chrome" => Ok(Self::Chrome),
            "edge" => Ok(Self::Edge),
            _ => Err(format!(
                "不支持的浏览器「{}」，请使用 Chrome 或 Edge。",
                raw.trim()
            )),
        }
    }

    fn display_name(self) -> &'static str {
        match self {
            Self::Chrome => "Chrome",
            Self::Edge => "Edge",
        }
    }

    #[cfg(target_os = "macos")]
    fn storage_service(self) -> &'static str {
        match self {
            Self::Chrome => "Chrome Safe Storage",
            Self::Edge => "Microsoft Edge Safe Storage",
        }
    }

    #[cfg(target_os = "macos")]
    fn data_dir(self) -> Result<PathBuf, String> {
        let home = std::env::var_os("HOME")
            .filter(|value| !value.is_empty())
            .ok_or_else(|| "无法确定用户主目录。".to_string())?;
        let support = PathBuf::from(home)
            .join("Library")
            .join("Application Support");
        Ok(match self {
            Self::Chrome => support.join("Google").join("Chrome"),
            Self::Edge => support.join("Microsoft Edge"),
        })
    }
}

/// Cookie-Editor JSON shape consumed by `x::save_cookies` / `x::save_instagram_cookies`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
struct ImportedCookie {
    name: String,
    value: String,
    domain: String,
    path: String,
    secure: bool,
    http_only: bool,
    host_only: bool,
    expiration_date: i64,
}

/// One row returned by `/usr/bin/sqlite3 -readonly -json`.
#[derive(Debug, Clone, Default, Deserialize)]
struct DbRow {
    #[serde(default)]
    host_key: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    value: String,
    #[serde(default)]
    encrypted_hex: String,
    #[serde(default)]
    path: String,
    #[serde(default)]
    expires_utc: i64,
    #[serde(default)]
    is_secure: i64,
    #[serde(default)]
    is_httponly: i64,
    #[serde(default)]
    has_expires: i64,
}

/// Derive Chromium's macOS cookie key from the Safe Storage password.
#[cfg(any(target_os = "macos", test))]
fn derive_chrome_key(password: &[u8]) -> [u8; KEY_LEN] {
    let mut key = [0u8; KEY_LEN];
    pbkdf2::pbkdf2_hmac::<sha1::Sha1>(password, SALT, ITERATIONS, &mut key);
    key
}

fn decode_hex(input: &str) -> Option<Vec<u8>> {
    let bytes = input.as_bytes();
    if bytes.len() % 2 != 0 {
        return None;
    }
    let mut decoded = Vec::with_capacity(bytes.len() / 2);
    for pair in bytes.chunks_exact(2) {
        let high = hex_digit(pair[0])?;
        let low = hex_digit(pair[1])?;
        decoded.push((high << 4) | low);
    }
    Some(decoded)
}

fn hex_digit(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

/// Decrypt one `v10` Chromium cookie value and verify its schema-v24 host hash.
#[cfg(any(target_os = "macos", test))]
fn decrypt_chrome_value(host_key: &str, encrypted: &[u8], key: &[u8; KEY_LEN]) -> Option<String> {
    let ciphertext = encrypted.strip_prefix(V10_PREFIX)?;
    if ciphertext.is_empty() || ciphertext.len() % 16 != 0 {
        return None;
    }
    let mut buffer = ciphertext.to_vec();
    let decryptor = cbc::Decryptor::<aes::Aes128>::new_from_slices(key, &IV).ok()?;
    let plaintext = decryptor.decrypt_padded_mut::<Pkcs7>(&mut buffer).ok()?;
    if plaintext.len() < 32 {
        return None;
    }
    let (host_hash, value) = plaintext.split_at(32);
    let expected = Sha256::digest(host_key.as_bytes());
    if host_hash != expected.as_slice() {
        return None;
    }
    std::str::from_utf8(value).ok().map(str::to_owned)
}

#[cfg(any(target_os = "windows", test))]
const WINDOWS_GCM_KEY_LEN: usize = 32;

/// Decrypt a legacy Windows Chromium cookie (`v10` / `v11` prefix, AES-256-GCM).
/// The key comes from the DPAPI-protected `os_crypt.encrypted_key` in Local State.
#[cfg(any(target_os = "windows", test))]
fn decrypt_windows_cookie(
    host_key: &str,
    encrypted: &[u8],
    key: &[u8; WINDOWS_GCM_KEY_LEN],
) -> Option<String> {
    let payload = encrypted
        .strip_prefix(b"v10")
        .or_else(|| encrypted.strip_prefix(b"v11"))?;
    if payload.len() < 12 + 16 {
        return None;
    }
    let (nonce_bytes, ciphertext) = payload.split_at(12);
    let nonce: [u8; 12] = nonce_bytes.try_into().ok()?;
    let unbound = ring::aead::UnboundKey::new(&ring::aead::AES_256_GCM, key).ok()?;
    let aead_key = ring::aead::LessSafeKey::new(unbound);
    let mut in_out = ciphertext.to_vec();
    let plaintext = aead_key
        .open_in_place(
            ring::aead::Nonce::assume_unique_for_key(nonce),
            ring::aead::Aad::empty(),
            &mut in_out,
        )
        .ok()?;
    let expected = Sha256::digest(host_key.as_bytes());
    let value = if plaintext.starts_with(expected.as_slice()) {
        &plaintext[expected.len()..]
    } else {
        &plaintext[..]
    };
    std::str::from_utf8(value).ok().map(str::to_owned)
}

/// Strip Chromium's `DPAPI` prefix from the base64-decoded Windows master key.
#[cfg(any(target_os = "windows", test))]
fn strip_dpapi_key_prefix(wrapped: &[u8]) -> Option<&[u8]> {
    wrapped.strip_prefix(b"DPAPI")
}

/// Match only the allowed site or a real subdomain of it (label boundary).
fn domain_allowed(host_key: &str, site: Site) -> bool {
    let normalized = host_key.trim().trim_start_matches('.').to_ascii_lowercase();
    if normalized.is_empty() {
        return false;
    }
    site.domains().iter().any(|base| {
        normalized == *base
            || normalized
                .strip_suffix(base)
                .is_some_and(|prefix| prefix.ends_with('.'))
    })
}

fn chrome_expiration_unix(expires_utc: i64) -> i64 {
    expires_utc / 1_000_000 - CHROME_EPOCH_OFFSET_SECONDS
}

/// Returns `Some(0)` for a session cookie, `None` once expired.
fn cookie_expiration(expires_utc: i64, has_expires: bool, now_unix: i64) -> Option<i64> {
    if !has_expires || expires_utc == 0 {
        return Some(0);
    }
    let unix = chrome_expiration_unix(expires_utc);
    (unix > now_unix).then_some(unix)
}

#[cfg(any(target_os = "macos", test))]
fn row_needs_key(row: &DbRow) -> bool {
    if !row.value.is_empty() {
        return false;
    }
    decode_hex(row.encrypted_hex.trim()).is_some_and(|encrypted| encrypted.starts_with(V10_PREFIX))
}

#[cfg(any(target_os = "macos", test))]
fn cookie_value(row: &DbRow, key: Option<&[u8; KEY_LEN]>) -> Option<String> {
    if !row.value.is_empty() {
        return Some(row.value.clone());
    }
    let encrypted = decode_hex(row.encrypted_hex.trim())?;
    decrypt_chrome_value(&row.host_key, &encrypted, key?)
}

#[cfg(any(target_os = "macos", test))]
fn cookie_from_row(
    row: &DbRow,
    site: Site,
    key: Option<&[u8; KEY_LEN]>,
    now_unix: i64,
) -> Option<ImportedCookie> {
    if !domain_allowed(&row.host_key, site) {
        return None;
    }
    let name = row.name.trim();
    if name.is_empty() {
        return None;
    }
    let value = cookie_value(row, key)?;
    if value.is_empty() {
        return None;
    }
    let expiration_date = cookie_expiration(row.expires_utc, row.has_expires != 0, now_unix)?;
    let path = if row.path.trim().is_empty() {
        "/".to_string()
    } else {
        row.path.clone()
    };
    Some(ImportedCookie {
        name: name.to_string(),
        value,
        domain: row.host_key.clone(),
        path,
        secure: row.is_secure != 0,
        http_only: row.is_httponly != 0,
        host_only: !row.host_key.starts_with('.'),
        expiration_date,
    })
}

#[cfg(any(target_os = "macos", test))]
fn cookies_from_rows(
    rows: &[DbRow],
    site: Site,
    key: Option<&[u8; KEY_LEN]>,
    now_unix: i64,
) -> Vec<ImportedCookie> {
    rows.iter()
        .filter_map(|row| cookie_from_row(row, site, key, now_unix))
        .collect()
}

fn has_login_cookies(cookies: &[ImportedCookie], site: Site) -> bool {
    site.login_cookie_names().iter().all(|name| {
        cookies
            .iter()
            .any(|cookie| cookie.name.as_str() == *name && !cookie.value.is_empty())
    })
}

/// Candidates arrive newest-Cookies-mtime first. Prefer one with login fields.
fn select_profile_cookies(
    candidates: Vec<Vec<ImportedCookie>>,
    site: Site,
) -> Option<Vec<ImportedCookie>> {
    let mut fallback = None;
    for cookies in candidates {
        if cookies.is_empty() {
            continue;
        }
        if has_login_cookies(&cookies, site) {
            return Some(cookies);
        }
        if fallback.is_none() {
            fallback = Some(cookies);
        }
    }
    fallback
}

fn serialize_cookies(cookies: &[ImportedCookie]) -> Result<String, String> {
    serde_json::to_string(cookies).map_err(|error| format!("无法序列化 Cookie：{error}"))
}

#[cfg(target_os = "macos")]
const SQLITE_BIN: &str = "/usr/bin/sqlite3";
#[cfg(target_os = "macos")]
const SECURITY_BIN: &str = "/usr/bin/security";
#[cfg(target_os = "macos")]
const KEYCHAIN_TIMEOUT: Duration = Duration::from_secs(120);
#[cfg(target_os = "macos")]
const COOKIE_QUERY: &str = "SELECT host_key, name, value, hex(encrypted_value) AS encrypted_hex, path, expires_utc, is_secure, is_httponly, has_expires FROM cookies";

#[cfg(target_os = "macos")]
fn cookie_databases_in(root: &Path) -> Result<Vec<PathBuf>, String> {
    let entries =
        std::fs::read_dir(root).map_err(|error| format!("无法读取用户数据目录：{error}"))?;
    let mut databases: Vec<(PathBuf, SystemTime)> = Vec::new();
    for entry in entries.flatten() {
        let dir = entry.path();
        if !dir.is_dir() {
            continue;
        }
        if entry.file_name().to_string_lossy() == "Guest Profile" {
            continue;
        }
        let database = dir.join("Cookies");
        let Ok(metadata) = std::fs::metadata(&database) else {
            continue;
        };
        if !metadata.is_file() {
            continue;
        }
        let modified = metadata.modified().unwrap_or(SystemTime::UNIX_EPOCH);
        databases.push((database, modified));
    }
    databases.sort_by(|left, right| right.1.cmp(&left.1).then_with(|| left.0.cmp(&right.0)));
    Ok(databases
        .into_iter()
        .map(|(database, _)| database)
        .collect())
}

#[cfg(target_os = "macos")]
fn discover_cookie_databases(browser: Browser) -> Result<Vec<PathBuf>, String> {
    let root = browser.data_dir()?;
    if !root.is_dir() {
        return Err(format!(
            "未找到 {} 的用户数据目录。请确认已安装并打开过 {}。",
            browser.display_name(),
            browser.display_name()
        ));
    }
    cookie_databases_in(&root).map_err(|error| {
        format!(
            "读取 {} 的用户数据目录失败：{error}",
            browser.display_name()
        )
    })
}

#[cfg(target_os = "macos")]
async fn read_cookie_rows(database: &Path, browser: Browser) -> Result<Vec<DbRow>, String> {
    let mut last_stderr = String::new();
    for attempt in 0..3u64 {
        let output = tokio::process::Command::new(SQLITE_BIN)
            .args(["-readonly", "-json"])
            .arg(database)
            .arg(COOKIE_QUERY)
            .stdin(Stdio::null())
            .kill_on_drop(true)
            .output()
            .await
            .map_err(|error| {
                format!(
                    "无法运行 sqlite3 读取 {} 的 Cookie 数据库：{error}",
                    browser.display_name()
                )
            })?;
        if output.status.success() {
            let stdout = String::from_utf8_lossy(&output.stdout);
            let trimmed = stdout.trim();
            if trimmed.is_empty() {
                return Ok(Vec::new());
            }
            return serde_json::from_str::<Vec<DbRow>>(trimmed).map_err(|error| {
                format!(
                    "解析 {} 的 Cookie 数据库失败：{error}",
                    browser.display_name()
                )
            });
        }
        last_stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        let lower = last_stderr.to_ascii_lowercase();
        if (lower.contains("locked") || lower.contains("busy")) && attempt < 2 {
            tokio::time::sleep(Duration::from_millis(250 * (attempt + 1))).await;
            continue;
        }
        break;
    }
    let detail = if last_stderr.is_empty() {
        "sqlite3 返回了错误".to_string()
    } else {
        last_stderr
    };
    Err(format!(
        "读取 {} 的 Cookie 数据库失败：{detail}",
        browser.display_name()
    ))
}

#[cfg(target_os = "macos")]
async fn read_safe_storage_password(browser: Browser) -> Result<String, String> {
    let service = browser.storage_service();
    let mut command = tokio::process::Command::new(SECURITY_BIN);
    command
        .args(["find-generic-password", "-s", service, "-w"])
        .stdin(Stdio::null())
        .kill_on_drop(true);
    let output = match tokio::time::timeout(KEYCHAIN_TIMEOUT, command.output()).await {
        Ok(Ok(output)) => output,
        Ok(Err(error)) => {
            return Err(format!(
                "无法调用 macOS 钥匙串读取「{service}」密码：{error}"
            ));
        }
        Err(_) => {
            return Err("等待钥匙串授权超时，请重试并在系统弹窗中点「允许」。".to_string());
        }
    };
    if output.status.success() {
        let stdout = String::from_utf8_lossy(&output.stdout);
        let password = stdout.trim_end_matches(['\r', '\n']);
        if password.is_empty() {
            return Err(format!(
                "macOS 钥匙串中的「{service}」密码为空。请先打开 {} 并登录后重试。",
                browser.display_name()
            ));
        }
        return Ok(password.to_string());
    }
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    let lower = stderr.to_ascii_lowercase();
    if lower.contains("cancel") || lower.contains("-128") {
        return Err("钥匙串授权被取消，未导入 Cookie。".to_string());
    }
    if lower.contains("denied") || lower.contains("not authorized") || lower.contains("not allowed")
    {
        return Err(
            "钥匙串授权被拒绝，未导入 Cookie。请重试并在系统弹窗中点「允许」。".to_string(),
        );
    }
    if lower.contains("could not be found") || lower.contains("item not found") {
        return Err(format!(
            "未在 macOS 钥匙串中找到「{service}」密码。请先打开 {} 并登录后重试。",
            browser.display_name()
        ));
    }
    let detail = if stderr.is_empty() {
        "security 返回了错误".to_string()
    } else {
        stderr
    };
    Err(format!(
        "读取 macOS 钥匙串中的「{service}」密码失败：{detail}"
    ))
}

#[cfg(target_os = "macos")]
async fn read_site_cookies(browser_raw: &str, site: Site) -> Result<String, String> {
    let browser = Browser::parse(browser_raw)?;
    let databases = discover_cookie_databases(browser)?;
    if databases.is_empty() {
        return Err(format!(
            "在 {} 中没有找到 Cookie 数据库。请先打开 {} 并登录 {} 后重试。",
            browser.display_name(),
            browser.display_name(),
            site.display_name()
        ));
    }
    let now_unix = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_secs() as i64)
        .unwrap_or(0);
    let mut key: Option<[u8; KEY_LEN]> = None;
    let mut candidates: Vec<Vec<ImportedCookie>> = Vec::new();
    let mut saw_site_cookie = false;
    let mut saw_encrypted_cookie = false;
    let mut last_read_error: Option<String> = None;

    for database in &databases {
        let rows = match read_cookie_rows(database, browser).await {
            Ok(rows) => rows,
            Err(error) => {
                last_read_error = Some(error);
                continue;
            }
        };
        let site_rows: Vec<&DbRow> = rows
            .iter()
            .filter(|row| domain_allowed(&row.host_key, site))
            .collect();
        if site_rows.is_empty() {
            continue;
        }
        saw_site_cookie = true;
        if site_rows.iter().any(|row| row_needs_key(row)) {
            saw_encrypted_cookie = true;
            if key.is_none() {
                let password = read_safe_storage_password(browser).await?;
                key = Some(derive_chrome_key(password.as_bytes()));
            }
        }
        let cookies = cookies_from_rows(&rows, site, key.as_ref(), now_unix);
        if !cookies.is_empty() {
            candidates.push(cookies);
        }
    }

    if let Some(cookies) = select_profile_cookies(candidates, site) {
        return serialize_cookies(&cookies);
    }
    if !saw_site_cookie {
        if let Some(error) = last_read_error {
            return Err(error);
        }
        return Err(format!(
            "在 {} 中没有找到 {} 的 Cookie。请确认已在 {} 中登录 {} 后重试。",
            browser.display_name(),
            site.display_name(),
            browser.display_name(),
            site.display_name()
        ));
    }
    if saw_encrypted_cookie {
        return Err(format!(
            "无法解密 {} 的 {} Cookie。请确认钥匙串授权成功，或手动粘贴 Cookie。",
            browser.display_name(),
            site.display_name()
        ));
    }
    Err(format!(
        "{} 中的 {} Cookie 已过期或不可用。请重新登录 {} 后重试，或手动粘贴 Cookie。",
        browser.display_name(),
        site.display_name(),
        site.display_name()
    ))
}

#[cfg(target_os = "windows")]
async fn read_site_cookies(browser_raw: &str, site: Site) -> Result<String, String> {
    windows::read_site_cookies(browser_raw, site).await
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
async fn read_site_cookies(browser_raw: &str, _site: Site) -> Result<String, String> {
    Browser::parse(browser_raw)?;
    Err(UNSUPPORTED_MESSAGE.to_string())
}

/// Read and decrypt X cookies for `browser` ("chrome" or "edge") as Cookie-Editor JSON.
pub async fn import_x_cookies(browser: &str) -> Result<String, String> {
    read_site_cookies(browser, Site::X).await
}

/// Read and decrypt Instagram cookies for `browser` ("chrome" or "edge") as Cookie-Editor JSON.
pub async fn import_instagram_cookies(browser: &str) -> Result<String, String> {
    read_site_cookies(browser, Site::Instagram).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use aes::cipher::BlockEncryptMut;

    fn to_hex(bytes: &[u8]) -> String {
        bytes
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect::<Vec<_>>()
            .join("")
    }

    fn encrypt_v10(host_key: &str, value: &[u8], key: &[u8; KEY_LEN]) -> Vec<u8> {
        let mut plaintext = Sha256::digest(host_key.as_bytes()).to_vec();
        plaintext.extend_from_slice(value);
        let message_len = plaintext.len();
        let mut buffer = vec![0u8; message_len + 16];
        buffer[..message_len].copy_from_slice(&plaintext);
        let encryptor = cbc::Encryptor::<aes::Aes128>::new_from_slices(key, &IV).expect("key/iv");
        let encrypted = encryptor
            .encrypt_padded_mut::<Pkcs7>(&mut buffer, message_len)
            .expect("padding");
        let mut encrypted_value = V10_PREFIX.to_vec();
        encrypted_value.extend_from_slice(encrypted);
        encrypted_value
    }

    fn encrypt_windows_v10(
        value: &[u8],
        host_key: Option<&str>,
        key: &[u8; WINDOWS_GCM_KEY_LEN],
        nonce: [u8; 12],
    ) -> Vec<u8> {
        let mut plaintext = Vec::new();
        if let Some(host_key) = host_key {
            plaintext.extend_from_slice(&Sha256::digest(host_key.as_bytes()));
        }
        plaintext.extend_from_slice(value);
        let aead_key = ring::aead::LessSafeKey::new(
            ring::aead::UnboundKey::new(&ring::aead::AES_256_GCM, key).expect("key"),
        );
        aead_key
            .seal_in_place_append_tag(
                ring::aead::Nonce::assume_unique_for_key(nonce),
                ring::aead::Aad::empty(),
                &mut plaintext,
            )
            .expect("seal");
        let mut output = b"v10".to_vec();
        output.extend_from_slice(&nonce);
        output.extend_from_slice(&plaintext);
        output
    }

    #[test]
    fn decrypts_windows_aes_gcm_cookies_with_and_without_host_digest() {
        let key = [0x42u8; WINDOWS_GCM_KEY_LEN];
        let nonce = [7u8; 12];
        let encrypted = encrypt_windows_v10(b"auth_token=abc", Some(".x.com"), &key, nonce);
        assert!(encrypted.starts_with(b"v10"));
        assert_eq!(
            decrypt_windows_cookie(".x.com", &encrypted, &key).as_deref(),
            Some("auth_token=abc")
        );
        assert!(decrypt_windows_cookie("x.com", &encrypted, &key).is_none());
        let mut wrong_key = key;
        wrong_key[0] ^= 0x01;
        assert!(decrypt_windows_cookie(".x.com", &encrypted, &wrong_key).is_none());
        let mut v11 = encrypted.clone();
        v11[2] = b'1';
        assert_eq!(
            decrypt_windows_cookie(".x.com", &v11, &key).as_deref(),
            Some("auth_token=abc")
        );
        let legacy = encrypt_windows_v10(b"plain_value", None, &key, nonce);
        assert_eq!(
            decrypt_windows_cookie(".x.com", &legacy, &key).as_deref(),
            Some("plain_value")
        );
        assert!(decrypt_windows_cookie(".x.com", b"v20mystery", &key).is_none());
        assert!(decrypt_windows_cookie(".x.com", b"v10", &key).is_none());
        assert_eq!(strip_dpapi_key_prefix(b"DPAPIrest"), Some(&b"rest"[..]));
        assert_eq!(strip_dpapi_key_prefix(b"rest"), None);
    }

    #[test]
    fn derives_chrome_key_with_pbkdf2_vector() {
        assert_eq!(
            to_hex(&derive_chrome_key(b"password")),
            "9395139d5abdba8b749042ad882c0937"
        );
    }

    #[test]
    fn decrypts_openssl_generated_v10_vector() {
        // openssl enc -aes-128-cbc -K 9395...0937 -iv 2020...20 -nosalt
        // over SHA256(b".x.com") || b"test_cookie_value_123", prefixed with b"v10".
        let encrypted = decode_hex(
            "76313077e48714592a659e1f345c6a2306cf25620d8d121d7a39a904b7461da7da78f94aee4b90b77640df63d7b6b6be035a000c569b8c4a78710983061ea8749f271f",
        )
        .unwrap();
        let key = derive_chrome_key(b"password");
        assert_eq!(
            decrypt_chrome_value(".x.com", &encrypted, &key).as_deref(),
            Some("test_cookie_value_123")
        );
        assert_eq!(decrypt_chrome_value("x.com", &encrypted, &key), None);
        assert_eq!(
            decrypt_chrome_value(".x.com", &encrypted, &derive_chrome_key(b"wrong")),
            None
        );
    }

    #[test]
    fn v10_round_trip_rejects_host_hash_mismatch_and_invalid_utf8() {
        let key = derive_chrome_key(b"password");
        let encrypted = encrypt_v10(".x.com", b"auth_token=abc", &key);
        assert!(encrypted.starts_with(b"v10"));
        assert_eq!(
            decrypt_chrome_value(".x.com", &encrypted, &key).as_deref(),
            Some("auth_token=abc")
        );
        assert_eq!(decrypt_chrome_value("x.com", &encrypted, &key), None);
        assert_eq!(decrypt_chrome_value("api.x.com", &encrypted, &key), None);
        let bad_utf8 = encrypt_v10(".x.com", &[0xff, 0xfe], &key);
        assert_eq!(decrypt_chrome_value(".x.com", &bad_utf8, &key), None);
        assert_eq!(decrypt_chrome_value(".x.com", b"v11not-v10", &key), None);
        assert_eq!(decrypt_chrome_value(".x.com", b"v10", &key), None);
    }

    #[test]
    fn converts_chrome_epoch_and_filters_expired_but_not_session() {
        let unix = 1_700_000_000i64;
        let chrome_time = (unix + CHROME_EPOCH_OFFSET_SECONDS) * 1_000_000;
        assert_eq!(
            chrome_expiration_unix(CHROME_EPOCH_OFFSET_SECONDS * 1_000_000),
            0
        );
        assert_eq!(chrome_expiration_unix(chrome_time), unix);
        assert_eq!(cookie_expiration(chrome_time, true, unix - 1), Some(unix));
        assert_eq!(cookie_expiration(chrome_time, true, unix), None);
        assert_eq!(cookie_expiration(chrome_time, true, unix + 1), None);
        assert_eq!(cookie_expiration(0, true, unix), Some(0));
        assert_eq!(cookie_expiration(chrome_time, false, unix), Some(0));
    }

    #[test]
    fn domain_filter_respects_label_boundaries() {
        for host in [
            "x.com",
            ".x.com",
            "www.x.com",
            "api.x.com",
            "twitter.com",
            ".twitter.com",
            "mobile.twitter.com",
            "X.COM",
            "sub.Twitter.com",
        ] {
            assert!(domain_allowed(host, Site::X), "{host}");
        }
        for host in [
            "netflix.com",
            "notx.com",
            "x.com.evil.com",
            "evil-x.com",
            "instagram.com",
            "twitter.com.evil",
            "twitter.com.cn",
            "",
            ".",
        ] {
            assert!(!domain_allowed(host, Site::X), "{host}");
        }
        for host in [
            "instagram.com",
            ".instagram.com",
            "www.instagram.com",
            "instagr.am",
            "i.instagr.am",
            "WWW.INSTAGRAM.COM",
        ] {
            assert!(domain_allowed(host, Site::Instagram), "{host}");
        }
        for host in [
            "twitter.com",
            "x.com",
            "notinstagram.com",
            "instagram.com.evil.com",
            "instagr.am.example.com",
            "netflix.com",
            "",
        ] {
            assert!(!domain_allowed(host, Site::Instagram), "{host}");
        }
    }

    #[test]
    fn parses_sqlite_json_and_maps_rows_to_cookie_editor_json() {
        let now = 1_700_000_000i64;
        let future_utc = (now + 3600 + CHROME_EPOCH_OFFSET_SECONDS) * 1_000_000;
        let past_utc = (now - 3600 + CHROME_EPOCH_OFFSET_SECONDS) * 1_000_000;
        let json = format!(
            r#"[
            {{"host_key": ".x.com", "name": "auth_token", "value": "plain", "encrypted_hex": "", "path": "/", "expires_utc": 0, "is_secure": 1, "is_httponly": 1, "has_expires": 0}},
            {{"host_key": "api.x.com", "name": "ct0", "value": "csrf", "encrypted_hex": "", "path": "", "expires_utc": {future_utc}, "is_secure": 0, "is_httponly": 0, "has_expires": 1}},
            {{"host_key": "netflix.com", "name": "NetflixId", "value": "leak", "encrypted_hex": "", "path": "/", "expires_utc": 0, "is_secure": 1, "is_httponly": 1, "has_expires": 0}},
            {{"host_key": ".x.com", "name": "old", "value": "gone", "encrypted_hex": "", "path": "/", "expires_utc": {past_utc}, "is_secure": 1, "is_httponly": 0, "has_expires": 1}},
            {{"host_key": ".x.com", "name": "badhex", "value": "", "encrypted_hex": "zz", "path": "/", "expires_utc": 0, "is_secure": 1, "is_httponly": 0, "has_expires": 0}},
            {{"host_key": ".x.com", "name": "badcipher", "value": "", "encrypted_hex": "763130ff", "path": "/", "expires_utc": 0, "is_secure": 1, "is_httponly": 0, "has_expires": 0}},
            {{"host_key": ".x.com", "name": "", "value": "nameless", "encrypted_hex": "", "path": "/", "expires_utc": 0, "is_secure": 1, "is_httponly": 0, "has_expires": 0}}
            ]"#
        );
        let rows: Vec<DbRow> = serde_json::from_str(&json).unwrap();
        assert_eq!(rows.len(), 7);
        let cookies = cookies_from_rows(&rows, Site::X, None, now);
        assert_eq!(cookies.len(), 2);
        assert_eq!(cookies[0].name, "auth_token");
        assert_eq!(cookies[0].value, "plain");
        assert_eq!(cookies[0].domain, ".x.com");
        assert!(!cookies[0].host_only);
        assert!(cookies[0].secure);
        assert!(cookies[0].http_only);
        assert_eq!(cookies[0].path, "/");
        assert_eq!(cookies[0].expiration_date, 0);
        assert_eq!(cookies[1].name, "ct0");
        assert_eq!(cookies[1].domain, "api.x.com");
        assert!(cookies[1].host_only);
        assert_eq!(cookies[1].path, "/");
        assert_eq!(cookies[1].expiration_date, now + 3600);
        assert!(has_login_cookies(&cookies, Site::X));
        assert!(!has_login_cookies(&cookies[..1], Site::X));

        let serialized = serde_json::to_value(&cookies[0]).unwrap();
        let object = serialized.as_object().unwrap();
        assert_eq!(object.len(), 8);
        for key in [
            "name",
            "value",
            "domain",
            "path",
            "secure",
            "httpOnly",
            "hostOnly",
            "expirationDate",
        ] {
            assert!(object.contains_key(key), "missing {key}");
        }
        let text = serde_json::to_string(&cookies).unwrap();
        assert!(text.contains("\"httpOnly\":true"));
        assert!(text.contains("\"hostOnly\":false"));
        assert!(text.contains("\"expirationDate\":0"));
        assert!(!text.contains("netflix"));
        assert!(serde_json::from_str::<Vec<DbRow>>("[]").unwrap().is_empty());
    }

    #[test]
    fn validates_browser_parameter() {
        assert_eq!(Browser::parse("chrome"), Ok(Browser::Chrome));
        assert_eq!(Browser::parse("edge"), Ok(Browser::Edge));
        assert_eq!(Browser::parse(" Chrome "), Ok(Browser::Chrome));
        assert_eq!(Browser::parse("EDGE"), Ok(Browser::Edge));
        for invalid in ["", "firefox", "safari", "chromium", "chrome.exe"] {
            let error = Browser::parse(invalid).unwrap_err();
            assert!(error.contains("不支持的浏览器"), "{error}");
        }
    }

    #[tokio::test]
    async fn public_api_rejects_unknown_browser() {
        let error = import_x_cookies("firefox").await.unwrap_err();
        assert!(error.contains("不支持的浏览器"));
        let error = import_instagram_cookies("").await.unwrap_err();
        assert!(error.contains("不支持的浏览器"));
    }

    fn test_cookie(name: &str) -> ImportedCookie {
        ImportedCookie {
            name: name.to_string(),
            value: "value".to_string(),
            domain: ".x.com".to_string(),
            path: "/".to_string(),
            secure: true,
            http_only: false,
            host_only: false,
            expiration_date: 0,
        }
    }

    #[test]
    fn profile_selection_prefers_profiles_with_login_cookies() {
        let newer_guest = vec![test_cookie("guest_id")];
        let partial = vec![test_cookie("auth_token")];
        let older_login = vec![test_cookie("auth_token"), test_cookie("ct0")];
        assert_eq!(
            select_profile_cookies(
                vec![newer_guest.clone(), partial, older_login.clone()],
                Site::X
            ),
            Some(older_login.clone())
        );
        assert_eq!(
            select_profile_cookies(vec![newer_guest.clone()], Site::X),
            Some(newer_guest)
        );
        assert!(select_profile_cookies(Vec::new(), Site::X).is_none());
        let ig_guest = vec![test_cookie("csrftoken")];
        let ig_login = vec![test_cookie("sessionid")];
        assert_eq!(
            select_profile_cookies(vec![ig_guest, ig_login.clone()], Site::Instagram),
            Some(ig_login)
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn discovers_profiles_newest_first_and_skips_guest_profile() {
        use std::fs;
        let base = std::env::temp_dir().join(format!(
            "vv-browser-cookies-test-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let default = base.join("Default");
        let profile = base.join("Profile 1");
        let guest = base.join("Guest Profile");
        let empty = base.join("Profile 2");
        for dir in [&default, &profile, &guest, &empty] {
            fs::create_dir_all(dir).unwrap();
        }
        fs::write(default.join("Cookies"), b"default").unwrap();
        fs::write(profile.join("Cookies"), b"profile").unwrap();
        fs::write(guest.join("Cookies"), b"guest").unwrap();
        let older = SystemTime::UNIX_EPOCH + Duration::from_secs(1_000_000);
        let newer = SystemTime::UNIX_EPOCH + Duration::from_secs(2_000_000);
        fs::File::options()
            .write(true)
            .open(default.join("Cookies"))
            .unwrap()
            .set_modified(older)
            .unwrap();
        fs::File::options()
            .write(true)
            .open(profile.join("Cookies"))
            .unwrap()
            .set_modified(newer)
            .unwrap();
        fs::File::options()
            .write(true)
            .open(guest.join("Cookies"))
            .unwrap()
            .set_modified(newer)
            .unwrap();
        let databases = cookie_databases_in(&base).unwrap();
        assert_eq!(
            databases,
            vec![profile.join("Cookies"), default.join("Cookies")]
        );
        fs::remove_dir_all(&base).unwrap();
    }
}
