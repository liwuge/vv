//! Windows cookie import for Chrome and Edge.
//!
//! Chromium's legacy Windows cookies (`v10` / `v11`) use AES-256-GCM with a
//! master key stored in `Local State` and wrapped by the current user's DPAPI.
//! Newer Chrome/Edge releases can use App-Bound Encryption instead (`v20`); that
//! format is intentionally not decrypted here, and the user is asked to paste
//! cookies manually. No cookie value is ever logged.

use std::ffi::{c_int, c_void, CStr, CString};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine as _;
use windows_sys::Win32::Foundation::{FreeLibrary, GetLastError, LocalFree, HMODULE};
use windows_sys::Win32::Security::Cryptography::{CryptUnprotectData, CRYPT_INTEGER_BLOB};
use windows_sys::Win32::System::LibraryLoader::{
    GetProcAddress, LoadLibraryExW, LOAD_LIBRARY_SEARCH_SYSTEM32,
};

use super::{
    cookie_expiration, decode_hex, decrypt_windows_cookie, domain_allowed, has_login_cookies,
    select_profile_cookies, serialize_cookies, strip_dpapi_key_prefix, Browser, DbRow,
    ImportedCookie, Site, WINDOWS_GCM_KEY_LEN,
};

const COOKIE_QUERY: &str = "SELECT host_key, name, value, hex(encrypted_value) AS encrypted_hex, path, expires_utc, is_secure, is_httponly, has_expires FROM cookies";
const SQLITE_OK: c_int = 0;
const SQLITE_ROW: c_int = 100;
const SQLITE_DONE: c_int = 101;
const SQLITE_OPEN_READONLY: c_int = 1;

fn data_dir(browser: Browser) -> Result<PathBuf, String> {
    let local_app_data = std::env::var_os("LOCALAPPDATA")
        .filter(|value| !value.is_empty())
        .ok_or_else(|| "无法确定 Windows 用户数据目录（LOCALAPPDATA）。".to_string())?;
    let base = PathBuf::from(local_app_data);
    Ok(match browser {
        Browser::Chrome => base.join("Google").join("Chrome").join("User Data"),
        Browser::Edge => base.join("Microsoft").join("Edge").join("User Data"),
    })
}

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
        let modern = dir.join("Network").join("Cookies");
        let legacy = dir.join("Cookies");
        let database = if modern.is_file() {
            modern
        } else if legacy.is_file() {
            legacy
        } else {
            continue;
        };
        let Ok(metadata) = std::fs::metadata(&database) else {
            continue;
        };
        let modified = metadata.modified().unwrap_or(SystemTime::UNIX_EPOCH);
        databases.push((database, modified));
    }
    databases.sort_by(|left, right| right.1.cmp(&left.1).then_with(|| left.0.cmp(&right.0)));
    Ok(databases
        .into_iter()
        .map(|(database, _)| database)
        .collect())
}

fn discover_cookie_databases(browser: Browser) -> Result<Vec<PathBuf>, String> {
    let root = data_dir(browser)?;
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

/// Deletes the private temporary copy of a cookie database as soon as reading ends.
struct TempCookieDir(PathBuf);

impl Drop for TempCookieDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn new_temp_cookie_dir() -> Result<TempCookieDir, String> {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_nanos())
        .unwrap_or(0);
    let path =
        std::env::temp_dir().join(format!("vv-cookie-import-{}-{nanos}", std::process::id()));
    std::fs::create_dir_all(&path).map_err(|error| format!("无法创建临时目录：{error}"))?;
    Ok(TempCookieDir(path))
}

fn with_suffix(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.as_os_str().to_os_string();
    name.push(suffix);
    PathBuf::from(name)
}

type Sqlite3OpenV2 =
    unsafe extern "system" fn(*const u8, *mut *mut c_void, c_int, *const u8) -> c_int;
type Sqlite3PrepareV2 = unsafe extern "system" fn(
    *mut c_void,
    *const u8,
    c_int,
    *mut *mut c_void,
    *mut *const u8,
) -> c_int;
type Sqlite3Step = unsafe extern "system" fn(*mut c_void) -> c_int;
type Sqlite3Finalize = unsafe extern "system" fn(*mut c_void) -> c_int;
type Sqlite3CloseV2 = unsafe extern "system" fn(*mut c_void) -> c_int;
type Sqlite3Errmsg = unsafe extern "system" fn(*mut c_void) -> *const u8;
type Sqlite3ColumnText = unsafe extern "system" fn(*mut c_void, c_int) -> *const u8;
type Sqlite3ColumnBytes = unsafe extern "system" fn(*mut c_void, c_int) -> c_int;
type Sqlite3ColumnInt64 = unsafe extern "system" fn(*mut c_void, c_int) -> i64;

struct SqliteModule(HMODULE);

impl Drop for SqliteModule {
    fn drop(&mut self) {
        unsafe {
            FreeLibrary(self.0);
        }
    }
}

struct SqliteApi {
    _module: SqliteModule,
    open_v2: Sqlite3OpenV2,
    prepare_v2: Sqlite3PrepareV2,
    step: Sqlite3Step,
    finalize: Sqlite3Finalize,
    close_v2: Sqlite3CloseV2,
    errmsg: Sqlite3Errmsg,
    column_text: Sqlite3ColumnText,
    column_bytes: Sqlite3ColumnBytes,
    column_int64: Sqlite3ColumnInt64,
}

fn sqlite_symbol<T>(module: HMODULE, name: &[u8]) -> Result<T, String> {
    let procedure = unsafe { GetProcAddress(module, name.as_ptr()) }.ok_or_else(|| {
        format!(
            "SQLite 接口不可用：{}",
            String::from_utf8_lossy(&name[..name.len() - 1])
        )
    })?;
    // Every SQLite symbol used here is an `extern "system"` function pointer.
    Ok(unsafe { std::mem::transmute_copy(&procedure) })
}

impl SqliteApi {
    /// `winsqlite3.dll` ships with Windows 10 1709+ and Windows 11, so no extra
    /// native dependency is needed. Only load it from System32.
    fn load() -> Result<Self, String> {
        let dll: Vec<u16> = "winsqlite3.dll"
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect();
        let module = unsafe {
            LoadLibraryExW(
                dll.as_ptr(),
                std::ptr::null_mut(),
                LOAD_LIBRARY_SEARCH_SYSTEM32,
            )
        };
        if module.is_null() {
            return Err(format!(
                "无法加载 Windows 系统 SQLite 组件 winsqlite3.dll（错误码 {}）。",
                unsafe { GetLastError() }
            ));
        }
        let module = SqliteModule(module);
        Ok(Self {
            open_v2: sqlite_symbol(module.0, b"sqlite3_open_v2\0")?,
            prepare_v2: sqlite_symbol(module.0, b"sqlite3_prepare_v2\0")?,
            step: sqlite_symbol(module.0, b"sqlite3_step\0")?,
            finalize: sqlite_symbol(module.0, b"sqlite3_finalize\0")?,
            close_v2: sqlite_symbol(module.0, b"sqlite3_close_v2\0")?,
            errmsg: sqlite_symbol(module.0, b"sqlite3_errmsg\0")?,
            column_text: sqlite_symbol(module.0, b"sqlite3_column_text\0")?,
            column_bytes: sqlite_symbol(module.0, b"sqlite3_column_bytes\0")?,
            column_int64: sqlite_symbol(module.0, b"sqlite3_column_int64\0")?,
            _module: module,
        })
    }
}

fn sqlite_error(api: &SqliteApi, db: *mut c_void, fallback: String) -> String {
    if db.is_null() {
        return fallback;
    }
    let pointer = unsafe { (api.errmsg)(db) };
    if pointer.is_null() {
        return fallback;
    }
    let message = unsafe { CStr::from_ptr(pointer as *const std::ffi::c_char) }
        .to_string_lossy()
        .into_owned();
    if message.trim().is_empty() {
        fallback
    } else {
        message
    }
}

fn column_text(api: &SqliteApi, statement: *mut c_void, index: c_int) -> String {
    let pointer = unsafe { (api.column_text)(statement, index) };
    if pointer.is_null() {
        return String::new();
    }
    let length = unsafe { (api.column_bytes)(statement, index) };
    if length <= 0 {
        return String::new();
    }
    let bytes = unsafe { std::slice::from_raw_parts(pointer, length as usize) };
    String::from_utf8_lossy(bytes).into_owned()
}

fn query_cookie_rows(api: &SqliteApi, db: *mut c_void) -> Result<Vec<DbRow>, String> {
    let mut statement: *mut c_void = std::ptr::null_mut();
    let prepared = unsafe {
        (api.prepare_v2)(
            db,
            COOKIE_QUERY.as_ptr(),
            -1,
            &mut statement,
            std::ptr::null_mut(),
        )
    };
    if prepared != SQLITE_OK {
        return Err(sqlite_error(
            api,
            db,
            format!("sqlite3_prepare_v2 返回 {prepared}"),
        ));
    }

    let mut rows = Vec::new();
    let mut failure: Option<String> = None;
    loop {
        let stepped = unsafe { (api.step)(statement) };
        if stepped == SQLITE_ROW {
            rows.push(DbRow {
                host_key: column_text(api, statement, 0),
                name: column_text(api, statement, 1),
                value: column_text(api, statement, 2),
                encrypted_hex: column_text(api, statement, 3),
                path: column_text(api, statement, 4),
                expires_utc: unsafe { (api.column_int64)(statement, 5) },
                is_secure: unsafe { (api.column_int64)(statement, 6) },
                is_httponly: unsafe { (api.column_int64)(statement, 7) },
                has_expires: unsafe { (api.column_int64)(statement, 8) },
            });
        } else if stepped == SQLITE_DONE {
            break;
        } else {
            failure = Some(sqlite_error(
                api,
                db,
                format!("sqlite3_step 返回 {stepped}"),
            ));
            break;
        }
    }
    unsafe {
        (api.finalize)(statement);
    }
    match failure {
        Some(error) => Err(error),
        None => Ok(rows),
    }
}

/// Reads a snapshot copy so a running (or locked) browser database is not modified.
fn read_cookie_rows_once(
    api: &SqliteApi,
    database: &Path,
    browser: Browser,
) -> Result<Vec<DbRow>, String> {
    let temporary = new_temp_cookie_dir()?;
    let copy = temporary.0.join("Cookies");
    std::fs::copy(database, &copy).map_err(|error| {
        format!(
            "无法读取 {} 的 Cookie 数据库（可能被浏览器占用）：{error}。请关闭 {} 后重试。",
            browser.display_name(),
            browser.display_name()
        )
    })?;
    for suffix in ["-wal", "-shm", "-journal"] {
        let source = with_suffix(database, suffix);
        if source.is_file() {
            let _ = std::fs::copy(source, with_suffix(&copy, suffix));
        }
    }

    let path = copy.to_string_lossy().into_owned();
    let c_path = CString::new(path.as_bytes()).map_err(|_| "临时数据库路径无效。".to_string())?;
    let mut db: *mut c_void = std::ptr::null_mut();
    let opened = unsafe {
        (api.open_v2)(
            c_path.as_ptr() as *const u8,
            &mut db,
            SQLITE_OPEN_READONLY,
            std::ptr::null(),
        )
    };
    if opened != SQLITE_OK {
        let detail = sqlite_error(api, db, format!("sqlite3_open_v2 返回 {opened}"));
        if !db.is_null() {
            unsafe {
                (api.close_v2)(db);
            }
        }
        return Err(detail);
    }

    let rows = query_cookie_rows(api, db);
    unsafe {
        (api.close_v2)(db);
    }
    rows
}

async fn read_cookie_rows(database: &Path, browser: Browser) -> Result<Vec<DbRow>, String> {
    let mut last_error = String::new();
    for attempt in 0..3u64 {
        match load_and_read_cookie_rows(database, browser) {
            Ok(rows) => return Ok(rows),
            Err(error) => {
                last_error = error;
                if attempt < 2 {
                    tokio::time::sleep(Duration::from_millis(200 * (attempt + 1))).await;
                }
            }
        }
    }
    Err(last_error)
}

/// A WIN32 module handle is a `*mut c_void` and is not `Send`. Keep the non-`Send`
/// SQLite API inside a synchronous attempt so it never lives across the retry sleep.
fn load_and_read_cookie_rows(database: &Path, browser: Browser) -> Result<Vec<DbRow>, String> {
    let api = SqliteApi::load()?;
    read_cookie_rows_once(&api, database, browser)
}

fn dpapi_unprotect(data: &[u8]) -> Result<Vec<u8>, String> {
    if data.is_empty() {
        return Err("Windows DPAPI 数据为空。".to_string());
    }
    let length = u32::try_from(data.len()).map_err(|_| "Windows DPAPI 数据过大。".to_string())?;
    let input = CRYPT_INTEGER_BLOB {
        cbData: length,
        pbData: data.as_ptr() as *mut u8,
    };
    let mut output = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: std::ptr::null_mut(),
    };
    let ok = unsafe {
        CryptUnprotectData(
            &input,
            std::ptr::null_mut(),
            std::ptr::null(),
            std::ptr::null(),
            std::ptr::null(),
            0,
            &mut output,
        )
    };
    if ok == 0 {
        let code = unsafe { GetLastError() };
        return Err(format!(
            "Windows DPAPI 解密失败（错误码 {code}）。请确认当前 Windows 用户就是登录该浏览器的用户。"
        ));
    }
    let bytes = if output.pbData.is_null() {
        Vec::new()
    } else {
        unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize) }.to_vec()
    };
    if !output.pbData.is_null() {
        unsafe {
            LocalFree(output.pbData as *mut c_void);
        }
    }
    Ok(bytes)
}

/// Reads `os_crypt.encrypted_key` from Local State and unwraps it with the current
/// Windows user's DPAPI. This is the legacy Windows Chromium cookie key, not the
/// App-Bound (`app_bound_encrypted_key`, `v20`) key.
fn read_dpapi_master_key(browser: Browser) -> Result<[u8; WINDOWS_GCM_KEY_LEN], String> {
    let local_state = data_dir(browser)?.join("Local State");
    let raw = std::fs::read_to_string(&local_state).map_err(|error| {
        format!(
            "无法读取 {} 的 Local State：{error}。请确认已打开过 {}。",
            browser.display_name(),
            browser.display_name()
        )
    })?;
    let json: serde_json::Value = serde_json::from_str(raw.trim_start_matches('\u{feff}'))
        .map_err(|error| {
            format!(
                "解析 {} 的 Local State 失败：{error}",
                browser.display_name()
            )
        })?;
    let encoded = json
        .pointer("/os_crypt/encrypted_key")
        .and_then(serde_json::Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| {
            format!(
                "{} 的 Local State 中没有可用的 os_crypt.encrypted_key，无法解密 Cookie。可能已启用 App-Bound Encryption，请手动粘贴 Cookie。",
                browser.display_name()
            )
        })?;
    let wrapped = BASE64.decode(encoded).map_err(|error| {
        format!(
            "{} 的 Local State 中 Cookie 密钥不是有效的 base64：{error}",
            browser.display_name()
        )
    })?;
    let wrapped = strip_dpapi_key_prefix(&wrapped).ok_or_else(|| {
        format!(
            "{} 的 Cookie 主密钥格式不受支持（缺少 DPAPI 前缀），可能已启用 App-Bound Encryption。请手动粘贴 Cookie。",
            browser.display_name()
        )
    })?;
    let key = dpapi_unprotect(wrapped)?;
    if key.len() != WINDOWS_GCM_KEY_LEN {
        return Err(format!(
            "{} 的 Cookie 主密钥长度异常（{} 字节），无法解密。",
            browser.display_name(),
            key.len()
        ));
    }
    let mut key_bytes = [0u8; WINDOWS_GCM_KEY_LEN];
    key_bytes.copy_from_slice(&key);
    Ok(key_bytes)
}

fn cookie_value_windows(row: &DbRow, key: Option<&[u8; WINDOWS_GCM_KEY_LEN]>) -> Option<String> {
    if !row.value.is_empty() {
        return Some(row.value.clone());
    }
    let encrypted = decode_hex(row.encrypted_hex.trim())?;
    decrypt_windows_cookie(&row.host_key, &encrypted, key?)
}

fn cookie_from_row_windows(
    row: &DbRow,
    site: Site,
    key: Option<&[u8; WINDOWS_GCM_KEY_LEN]>,
    now_unix: i64,
) -> Option<ImportedCookie> {
    if !domain_allowed(&row.host_key, site) {
        return None;
    }
    let name = row.name.trim();
    if name.is_empty() {
        return None;
    }
    let value = cookie_value_windows(row, key)?;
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

fn cookies_from_rows_windows(
    rows: &[DbRow],
    site: Site,
    key: Option<&[u8; WINDOWS_GCM_KEY_LEN]>,
    now_unix: i64,
) -> Vec<ImportedCookie> {
    rows.iter()
        .filter_map(|row| cookie_from_row_windows(row, site, key, now_unix))
        .collect()
}

fn app_bound_message(browser: Browser, site: Site) -> String {
    format!(
        "检测到 {} 的 {} Cookie 使用新版 App-Bound Encryption（v20）加密，当前无法自动从本机数据库读取。请在已登录的 {} 中按 F12 打开开发者工具 → 网络（Network）→ 刷新 {} 页面 → 复制任意请求的 Cookie 请求头，粘贴到上方输入框手动保存。公开帖子无需 Cookie。",
        browser.display_name(),
        site.display_name(),
        browser.display_name(),
        site.display_name()
    )
}

pub(super) async fn read_site_cookies(browser_raw: &str, site: Site) -> Result<String, String> {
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
    let mut key: Option<[u8; WINDOWS_GCM_KEY_LEN]> = None;
    let mut candidates: Vec<Vec<ImportedCookie>> = Vec::new();
    let mut saw_site_cookie = false;
    let mut saw_legacy_cookie = false;
    let mut saw_app_bound_cookie = false;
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
        for row in &site_rows {
            if !row.value.is_empty() {
                continue;
            }
            let Some(encrypted) = decode_hex(row.encrypted_hex.trim()) else {
                continue;
            };
            if encrypted.starts_with(b"v10") || encrypted.starts_with(b"v11") {
                saw_legacy_cookie = true;
            } else if encrypted.starts_with(b"v20") {
                saw_app_bound_cookie = true;
            }
        }
        if saw_legacy_cookie && key.is_none() {
            key = Some(read_dpapi_master_key(browser)?);
        }
        let cookies = cookies_from_rows_windows(&rows, site, key.as_ref(), now_unix);
        if !cookies.is_empty() {
            candidates.push(cookies);
        }
    }

    if let Some(cookies) = select_profile_cookies(candidates, site) {
        if has_login_cookies(&cookies, site) || !saw_app_bound_cookie {
            return serialize_cookies(&cookies);
        }
        return Err(app_bound_message(browser, site));
    }
    if saw_app_bound_cookie {
        return Err(app_bound_message(browser, site));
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
    if saw_legacy_cookie {
        return Err(format!(
            "无法解密 {} 的 {} Cookie。请确认当前 Windows 用户已登录 {}，或手动粘贴 Cookie。",
            browser.display_name(),
            site.display_name(),
            browser.display_name()
        ));
    }
    Err(format!(
        "{} 中的 {} Cookie 已过期或不可用。请重新登录 {} 后重试，或手动粘贴 Cookie。",
        browser.display_name(),
        site.display_name(),
        site.display_name()
    ))
}
