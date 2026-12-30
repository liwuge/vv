mod access;
mod browser_cookies;
mod db;
mod downloads;
mod hidden_vault;
mod hls_proxy;
mod javdb;
mod lan_server;
mod media_cache;
mod missav;
mod models;
mod network;
mod resolver;
mod storage;
mod telegram;
mod tray;
mod update;
mod x;
mod x_tools;

use std::path::{Path, PathBuf};
use std::process::Command;

use tauri::{AppHandle, Manager};

use crate::downloads::DownloadState;
use crate::models::{AppSettings, DownloadJob, DownloadRequest, MediaItem, ResolveResult};
use crate::storage::data_dir;
use tauri_plugin_dialog::DialogExt;

pub use network::NetworkInfo;
pub use x::InstagramCookieStatus;

// Library and settings writes send whole in-memory snapshots. Serialize them
// with backup restore/import so a snapshot captured before the replacement
// cannot silently overwrite the newly restored database afterwards.
static DATABASE_WRITE_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

pub(crate) fn database_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(data_dir(app)?.join(db::DB_FILE))
}

pub(crate) async fn read_settings(app: &AppHandle) -> Result<AppSettings, String> {
    let path = database_path(app)?;
    tokio::task::spawn_blocking(move || db::load_settings(&path))
        .await
        .map_err(|error| format!("读取设置时任务异常：{error}"))?
}

pub(crate) async fn write_settings(app: &AppHandle, settings: &AppSettings) -> Result<(), String> {
    let _guard = DATABASE_WRITE_LOCK.lock().await;
    let mut settings = settings.clone();
    settings.auto_lock_minutes = access::normalize_auto_lock_minutes(settings.auto_lock_minutes);
    let path = database_path(app)?;
    tokio::task::spawn_blocking(move || db::save_settings(&path, &settings))
        .await
        .map_err(|error| format!("保存设置时任务异常：{error}"))?
}

#[tauri::command]
async fn load_library(app: AppHandle) -> Result<Option<Vec<MediaItem>>, String> {
    let path = database_path(&app)?;
    tokio::task::spawn_blocking(move || db::load_library(&path))
        .await
        .map_err(|error| format!("读取媒体库时任务异常：{error}"))?
}

#[tauri::command]
async fn save_library(app: AppHandle, items: Vec<MediaItem>) -> Result<(), String> {
    let _guard = DATABASE_WRITE_LOCK.lock().await;
    let path = database_path(&app)?;
    tokio::task::spawn_blocking(move || db::save_library(&path, &items))
        .await
        .map_err(|error| format!("保存媒体库时任务异常：{error}"))?
}

#[tauri::command]
async fn load_settings(app: AppHandle) -> Result<Option<AppSettings>, String> {
    let path = database_path(&app)?;
    let settings = tokio::task::spawn_blocking(move || db::load_settings(&path))
        .await
        .map_err(|error| format!("读取设置时任务异常：{error}"))??;
    Ok(Some(settings))
}

#[tauri::command]
async fn save_settings(app: AppHandle, settings: AppSettings) -> Result<(), String> {
    write_settings(&app, &settings).await
}

async fn refresh_runtime_after_database_replace(app: &AppHandle) -> Result<(), String> {
    app.state::<hidden_vault::HiddenVaultState>()
        .clear_session();
    app.state::<DownloadState>()
        .reload_from_database(app)
        .await
        .map_err(|error| format!("数据已更换，但刷新下载队列失败，请重启应用：{error}"))?;
    lan_server::reload_after_database_change(app).await;
    Ok(())
}

#[tauri::command]
async fn database_info(app: AppHandle) -> Result<db::DatabaseInfo, String> {
    let path = database_path(&app)?;
    tokio::task::spawn_blocking(move || db::database_info(&path))
        .await
        .map_err(|error| format!("读取数据库信息时任务异常：{error}"))?
}

#[tauri::command]
async fn database_list_backups(app: AppHandle) -> Result<Vec<db::BackupInfo>, String> {
    let path = database_path(&app)?;
    tokio::task::spawn_blocking(move || db::list_backups(&path))
        .await
        .map_err(|error| format!("读取备份列表时任务异常：{error}"))?
}

#[tauri::command]
async fn database_create_backup(app: AppHandle) -> Result<db::BackupInfo, String> {
    let _guard = DATABASE_WRITE_LOCK.lock().await;
    let path = database_path(&app)?;
    tokio::task::spawn_blocking(move || db::create_backup(&path))
        .await
        .map_err(|error| format!("创建数据库备份时任务异常：{error}"))?
}

#[tauri::command]
async fn database_delete_backup(app: AppHandle, name: String) -> Result<(), String> {
    let _guard = DATABASE_WRITE_LOCK.lock().await;
    let path = database_path(&app)?;
    tokio::task::spawn_blocking(move || db::delete_backup(&path, &name))
        .await
        .map_err(|error| format!("删除数据库备份时任务异常：{error}"))?
}

#[tauri::command]
async fn database_restore_backup(
    app: AppHandle,
    name: String,
) -> Result<db::RestoreResult, String> {
    let _guard = DATABASE_WRITE_LOCK.lock().await;
    if app.state::<DownloadState>().has_running_downloads().await {
        return Err("当前有下载任务正在进行，请等待完成或取消后再恢复备份。".into());
    }
    let path = database_path(&app)?;
    let restored = tokio::task::spawn_blocking(move || db::restore_backup(&path, &name))
        .await
        .map_err(|error| format!("恢复数据库备份时任务异常：{error}"))??;
    refresh_runtime_after_database_replace(&app).await?;
    Ok(restored)
}

#[tauri::command]
async fn export_sql_file(app: AppHandle) -> Result<Option<db::SqlExportResult>, String> {
    let dialog = app
        .dialog()
        .file()
        .set_title("导出 SQL 数据")
        .add_filter("SQL 文件", &["sql"])
        .set_file_name(format!(
            "vv-export-{}.sql",
            chrono::Utc::now().format("%Y%m%d-%H%M%S")
        ));
    let selected = tokio::task::spawn_blocking(move || dialog.blocking_save_file())
        .await
        .map_err(|error| format!("打开导出位置选择器时任务异常：{error}"))?;
    let Some(selected) = selected else {
        return Ok(None);
    };
    let mut target = selected
        .into_path()
        .map_err(|error| format!("无法使用所选导出路径：{error}"))?;
    let has_sql_extension = target
        .extension()
        .and_then(|extension| extension.to_str())
        .map(|extension| extension.eq_ignore_ascii_case("sql"))
        .unwrap_or(false);
    if !has_sql_extension {
        target.set_extension("sql");
    }
    let path = database_path(&app)?;
    let _guard = DATABASE_WRITE_LOCK.lock().await;
    let exported = tokio::task::spawn_blocking(move || db::export_sql(&path, &target))
        .await
        .map_err(|error| format!("导出 SQL 数据时任务异常：{error}"))??;
    Ok(Some(exported))
}

#[tauri::command]
async fn import_sql_file(app: AppHandle) -> Result<Option<db::SqlImportResult>, String> {
    let dialog = app
        .dialog()
        .file()
        .set_title("导入 SQL 数据")
        .add_filter("SQL 文件", &["sql"]);
    let selected = tokio::task::spawn_blocking(move || dialog.blocking_pick_file())
        .await
        .map_err(|error| format!("打开 SQL 文件选择器时任务异常：{error}"))?;
    let Some(selected) = selected else {
        return Ok(None);
    };
    let sql_path = selected
        .into_path()
        .map_err(|error| format!("无法使用所选 SQL 文件：{error}"))?;
    let _guard = DATABASE_WRITE_LOCK.lock().await;
    if app.state::<DownloadState>().has_running_downloads().await {
        return Err("当前有下载任务正在进行，请等待完成或取消后再导入数据。".into());
    }
    let path = database_path(&app)?;
    let imported = tokio::task::spawn_blocking(move || db::import_sql(&path, &sql_path))
        .await
        .map_err(|error| format!("导入 SQL 数据时任务异常：{error}"))??;
    refresh_runtime_after_database_replace(&app).await?;
    Ok(Some(imported))
}

fn access_path(app: &AppHandle) -> Result<PathBuf, String> {
    database_path(app)
}

#[tauri::command]
fn access_has_password(app: AppHandle) -> Result<bool, String> {
    access::has_password(&access_path(&app)?)
}

#[tauri::command]
async fn access_setup(app: AppHandle, password: String) -> Result<(), String> {
    let _guard = DATABASE_WRITE_LOCK.lock().await;
    let path = access_path(&app)?;
    tokio::task::spawn_blocking(move || access::setup(&path, &password))
        .await
        .map_err(|error| format!("设置访问密码时任务异常：{error}"))?
}

#[tauri::command]
async fn access_unlock(app: AppHandle, password: String) -> Result<(), String> {
    let path = access_path(&app)?;
    tokio::task::spawn_blocking(move || access::unlock(&path, &password))
        .await
        .map_err(|error| format!("验证访问密码时任务异常：{error}"))?
}

#[tauri::command]
async fn access_change_password(
    app: AppHandle,
    lan_state: tauri::State<'_, lan_server::LanServerState>,
    current_password: String,
    new_password: String,
) -> Result<(), String> {
    let _guard = DATABASE_WRITE_LOCK.lock().await;
    let path = access_path(&app)?;
    tokio::task::spawn_blocking(move || {
        access::change_password(&path, &current_password, &new_password)
    })
    .await
    .map_err(|error| format!("修改访问密码时任务异常：{error}"))??;
    lan_state.clear_sessions().await;
    Ok(())
}

#[tauri::command]
async fn pick_directory(
    app: AppHandle,
    default_path: Option<String>,
) -> Result<Option<String>, String> {
    let suggestions = match default_path
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        // A stale or mistyped path should not prevent opening the picker; it
        // simply falls back to the platform's home directory below.
        Some(raw) => expand_tilde(raw).ok(),
        None => match read_settings(&app).await {
            Ok(settings) if !settings.download_dir.trim().is_empty() => {
                expand_tilde(&settings.download_dir).ok()
            }
            _ => None,
        },
    };
    let start = suggestions
        .as_ref()
        .filter(|path| path.is_absolute())
        .and_then(|path| {
            if path.is_dir() {
                Some(path.clone())
            } else {
                path.parent()
                    .filter(|parent| parent.is_dir())
                    .map(Path::to_path_buf)
            }
        })
        .or_else(|| {
            std::env::var_os("HOME")
                .or_else(|| std::env::var_os("USERPROFILE"))
                .map(PathBuf::from)
        });
    tokio::task::spawn_blocking(move || choose_directory(start.as_deref()))
        .await
        .map_err(|error| format!("打开文件夹选择器时任务异常：{error}"))?
}

#[cfg(target_os = "macos")]
fn choose_directory(start: Option<&Path>) -> Result<Option<String>, String> {
    let mut script = "POSIX path of (choose folder with prompt \"选择 VV 的下载目录\"".to_string();
    if let Some(start) = start {
        let escaped = start
            .to_string_lossy()
            .replace('\\', "\\\\")
            .replace('"', "\\\"");
        script.push_str(&format!(" default location (POSIX file \"{escaped}\")"));
    }
    script.push(')');
    let output = Command::new("osascript")
        .args(["-e", &script])
        .output()
        .map_err(|error| format!("无法打开系统文件夹选择器：{error}"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).to_lowercase();
        if stderr.contains("-128") || stderr.contains("cancel") || stderr.contains("取消") {
            return Ok(None);
        }
        return Err(format!(
            "文件夹选择器未能完成：{}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    let raw = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if raw.is_empty() {
        return Ok(None);
    }
    Ok(normalize_macos_selection(&raw))
}

#[cfg(target_os = "macos")]
fn normalize_macos_selection(raw: &str) -> Option<String> {
    let raw = raw.trim();
    if raw == "/" {
        return Some(raw.to_string());
    }
    Some(raw.trim_end_matches('/').to_string()).filter(|value| !value.is_empty())
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::normalize_macos_selection;

    #[test]
    fn macos_folder_results_preserve_root_and_trim_only_trailing_separators() {
        assert_eq!(normalize_macos_selection("/"), Some("/".into()));
        assert_eq!(
            normalize_macos_selection("/Users/you/Downloads/"),
            Some("/Users/you/Downloads".into())
        );
        assert_eq!(
            normalize_macos_selection("/Users/you/My Folder"),
            Some("/Users/you/My Folder".into())
        );
        assert_eq!(normalize_macos_selection("   "), None);
    }
}

#[cfg(target_os = "windows")]
fn choose_directory(start: Option<&Path>) -> Result<Option<String>, String> {
    let selected = start
        .map(|path| path.to_string_lossy().replace('\'', "''"))
        .unwrap_or_default();
    let script = format!(
        "Add-Type -AssemblyName System.Windows.Forms; $dialog = New-Object System.Windows.Forms.FolderBrowserDialog; $dialog.Description = '选择 VV 的下载目录'; if ('{selected}') {{ $dialog.SelectedPath = '{selected}' }}; if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {{ [Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Write-Output $dialog.SelectedPath }}"
    );
    let output = Command::new("powershell")
        .args(["-NoProfile", "-STA", "-Command", &script])
        .output()
        .map_err(|error| format!("无法打开系统文件夹选择器：{error}"))?;
    if !output.status.success() {
        return Err(format!(
            "文件夹选择器未能完成：{}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    let raw = String::from_utf8_lossy(&output.stdout).trim().to_string();
    Ok((!raw.is_empty()).then_some(raw))
}

#[cfg(all(unix, not(target_os = "macos")))]
fn choose_directory(start: Option<&Path>) -> Result<Option<String>, String> {
    if let Ok(output) = Command::new("zenity")
        .args([
            "--file-selection",
            "--directory",
            "--title=选择 VV 的下载目录",
        ])
        .output()
    {
        if output.status.success() {
            let raw = String::from_utf8_lossy(&output.stdout).trim().to_string();
            return Ok((!raw.is_empty()).then_some(raw));
        }
        if output.status.code() == Some(1) && output.stderr.is_empty() {
            return Ok(None);
        }
    }
    if let Ok(output) = Command::new("kdialog")
        .args(["--getexistingdirectory"])
        .arg(start.unwrap_or(Path::new(".")))
        .output()
    {
        if output.status.success() {
            let raw = String::from_utf8_lossy(&output.stdout).trim().to_string();
            return Ok((!raw.is_empty()).then_some(raw));
        }
        if output.status.code() == Some(1) && output.stderr.is_empty() {
            return Ok(None);
        }
        return Err(format!(
            "文件夹选择器未能完成：{}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    Err("未找到可用的系统文件夹选择器（需要 zenity 或 kdialog）。".into())
}

#[tauri::command]
async fn resolve_url(
    app: AppHandle,
    state: tauri::State<'_, telegram::TelegramState>,
    input: String,
) -> Result<ResolveResult, String> {
    let settings = read_settings(&app).await?;
    let cookie_jars = x::cookie_jars(&app);
    if telegram::parse_message_link(&input).is_some() {
        match telegram::lookup_message(&app, &state, &settings, &input).await {
            telegram::TelegramLookup::Resolved(result) => return Ok(*result),
            telegram::TelegramLookup::NotConfigured => {}
            telegram::TelegramLookup::NotAuthorized => {
                let mut result = resolver::resolve(&input, &settings, &cookie_jars).await?;
                result.warnings.insert(
                    0,
                    "Telegram 登录尚未完成，当前为公开预览结果。请在 设置 → Telegram 完成验证码或两步验证登录。".into(),
                );
                return Ok(result);
            }
            telegram::TelegramLookup::Failed(error) => {
                let mut result = resolver::resolve(&input, &settings, &cookie_jars).await?;
                result
                    .warnings
                    .insert(0, format!("Telegram 登录账号解析失败：{error}"));
                return Ok(result);
            }
        }
    }
    resolver::resolve(&input, &settings, &cookie_jars).await
}

#[tauri::command]
async fn inspect_magnet(input: String) -> Result<models::MagnetContent, String> {
    downloads::inspect_magnet(&input).await
}

#[tauri::command]
async fn javdb_lookup(app: AppHandle, input: String) -> Result<javdb::JavdbLookup, String> {
    let settings = read_settings(&app).await?;
    javdb::lookup(&settings, &input).await
}

#[tauri::command]
async fn telegram_status(
    app: AppHandle,
    state: tauri::State<'_, telegram::TelegramState>,
) -> Result<telegram::TelegramStatus, String> {
    let settings = read_settings(&app).await?;
    telegram::telegram_status(&app, &state, &settings).await
}

#[tauri::command]
async fn telegram_request_code(
    app: AppHandle,
    state: tauri::State<'_, telegram::TelegramState>,
    input: telegram::TelegramRequestCodeInput,
) -> Result<telegram::TelegramStatus, String> {
    let settings = read_settings(&app).await?;
    telegram::telegram_request_code(&app, &state, &settings, input).await
}

#[tauri::command]
async fn telegram_submit_code(
    app: AppHandle,
    state: tauri::State<'_, telegram::TelegramState>,
    input: telegram::TelegramCodeInput,
) -> Result<telegram::TelegramStatus, String> {
    let settings = read_settings(&app).await?;
    telegram::telegram_submit_code(&app, &state, &settings, input).await
}

#[tauri::command]
async fn telegram_submit_password(
    app: AppHandle,
    state: tauri::State<'_, telegram::TelegramState>,
    input: telegram::TelegramPasswordInput,
) -> Result<telegram::TelegramStatus, String> {
    let settings = read_settings(&app).await?;
    telegram::telegram_submit_password(&app, &state, &settings, input).await
}

#[tauri::command]
async fn telegram_logout(
    app: AppHandle,
    state: tauri::State<'_, telegram::TelegramState>,
) -> Result<telegram::TelegramStatus, String> {
    let settings = read_settings(&app).await?;
    telegram::telegram_logout(&app, &state, &settings).await
}

#[tauri::command]
async fn x_status(app: AppHandle) -> Result<x::XStatus, String> {
    let mut settings = read_settings(&app).await?;
    let status = x::status(&app, &settings).await?;
    let mut changed = false;
    if settings.x_ytdlp_path.trim().is_empty()
        && status.ytdlp_available
        && !status.ytdlp_path.is_empty()
    {
        settings.x_ytdlp_path = status.ytdlp_path.clone();
        changed = true;
    }
    if settings.x_ffmpeg_path.trim().is_empty()
        && status.ffmpeg_available
        && !status.ffmpeg_path.is_empty()
    {
        settings.x_ffmpeg_path = status.ffmpeg_path.clone();
        changed = true;
    }
    if changed {
        // Persist the path discovered on this machine so the settings field can
        // show it (and stay read-only) instead of saying "not found" on reopen.
        write_settings(&app, &settings).await?;
    }
    Ok(status)
}

#[tauri::command]
async fn x_save_cookies(app: AppHandle, input: String) -> Result<x::XStatus, String> {
    let settings = read_settings(&app).await?;
    let jar = x::cookie_jar_path(&app)?;
    x::save_cookies(&jar, &input)?;
    x::status(&app, &settings).await
}

/// Serialize keychain-backed browser cookie imports so two prompts cannot overlap.
static BROWSER_COOKIE_IMPORT_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[tauri::command]
async fn x_import_browser_cookies(app: AppHandle, browser: String) -> Result<x::XStatus, String> {
    let _guard = BROWSER_COOKIE_IMPORT_LOCK.lock().await;
    let json = browser_cookies::import_x_cookies(&browser).await?;
    let jar = x::cookie_jar_path(&app)?;
    x::save_cookies(&jar, &json)?;
    let settings = read_settings(&app).await?;
    x::status(&app, &settings).await
}

#[tauri::command]
async fn x_clear_cookies(app: AppHandle) -> Result<x::XStatus, String> {
    let settings = read_settings(&app).await?;
    let jar = x::cookie_jar_path(&app)?;
    x::clear_cookies(&jar)?;
    x::status(&app, &settings).await
}

#[tauri::command]
async fn instagram_cookie_status(app: AppHandle) -> Result<InstagramCookieStatus, String> {
    let jar = x::instagram_cookie_jar_path(&app)?;
    Ok(x::instagram_cookie_info(&jar))
}

#[tauri::command]
async fn instagram_save_cookies(
    app: AppHandle,
    input: String,
) -> Result<InstagramCookieStatus, String> {
    let jar = x::instagram_cookie_jar_path(&app)?;
    x::save_instagram_cookies(&jar, &input)?;
    Ok(x::instagram_cookie_info(&jar))
}

#[tauri::command]
async fn instagram_clear_cookies(app: AppHandle) -> Result<InstagramCookieStatus, String> {
    let jar = x::instagram_cookie_jar_path(&app)?;
    x::clear_instagram_cookies(&jar)?;
    Ok(x::instagram_cookie_info(&jar))
}

#[tauri::command]
async fn instagram_import_browser_cookies(
    app: AppHandle,
    browser: String,
) -> Result<InstagramCookieStatus, String> {
    let _guard = BROWSER_COOKIE_IMPORT_LOCK.lock().await;
    let json = browser_cookies::import_instagram_cookies(&browser).await?;
    let jar = x::instagram_cookie_jar_path(&app)?;
    x::save_instagram_cookies(&jar, &json)?;
    Ok(x::instagram_cookie_info(&jar))
}

#[tauri::command]
async fn x_download_tool(
    app: AppHandle,
    state: tauri::State<'_, x_tools::XToolsState>,
    tool: String,
) -> Result<x::XStatus, String> {
    x_tools::download_tool(&app, state.inner(), &tool).await
}

#[tauri::command]
async fn network_status(app: AppHandle, source: String) -> Result<NetworkInfo, String> {
    let settings = read_settings(&app).await?;
    network::probe_network(&settings, &source).await
}

#[tauri::command]
async fn hls_proxy_url(
    app: AppHandle,
    url: String,
    source: String,
    referer: Option<String>,
) -> Result<String, String> {
    hls_proxy::proxy_url(&app, &url, &source, referer.as_deref()).await
}

#[tauri::command]
async fn list_downloads(
    state: tauri::State<'_, DownloadState>,
) -> Result<Vec<DownloadJob>, String> {
    downloads::list_downloads(state).await
}

#[tauri::command]
async fn start_download(
    app: AppHandle,
    state: tauri::State<'_, DownloadState>,
    request: DownloadRequest,
) -> Result<DownloadJob, String> {
    // Read the persisted settings here instead of asking the renderer to send a
    // second copy; this keeps the command arguments aligned with the backend API
    // and ensures a download always uses the latest proxy and directory values.
    let settings = read_settings(&app).await?;
    downloads::start_download(app, state, settings, request).await
}

#[tauri::command]
async fn cancel_download(
    app: AppHandle,
    state: tauri::State<'_, DownloadState>,
    id: String,
) -> Result<(), String> {
    downloads::cancel_download(app, state, id).await
}

#[tauri::command]
async fn remove_download(
    app: AppHandle,
    state: tauri::State<'_, DownloadState>,
    id: String,
    delete_file: bool,
) -> Result<(), String> {
    downloads::remove_download(app, state, id, delete_file).await
}

#[tauri::command]
async fn delete_local_file(path: String) -> Result<(), String> {
    downloads::delete_local_file(path).await
}

#[tauri::command]
async fn resolve_local_media(path: String) -> Result<String, String> {
    downloads::resolve_local_media(path).await
}

#[tauri::command]
fn open_external(url: String) -> Result<(), String> {
    let parsed =
        url::Url::parse(url.trim()).map_err(|_| "要打开的链接不是有效 URL。".to_string())?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("只能打开 http 或 https 页面链接。".into());
    }
    open_in_system(parsed.as_str())
}

#[tauri::command]
fn reveal_path(path: String) -> Result<(), String> {
    let path = expand_tilde(path.trim())?;
    if !path.is_absolute() {
        return Err("只能定位到绝对路径的文件。".into());
    }
    if !path.exists() {
        return Err(format!("文件或文件夹不存在：{}", path.display()));
    }
    reveal_in_system(&path)
}

fn expand_tilde(raw: &str) -> Result<PathBuf, String> {
    if raw.is_empty() {
        return Err("路径为空。".into());
    }
    if raw == "~" || raw.starts_with("~/") || raw.starts_with("~\\") {
        let home = std::env::var_os("HOME")
            .or_else(|| std::env::var_os("USERPROFILE"))
            .ok_or_else(|| "无法确定用户主目录。".to_string())?;
        let suffix = raw[1..].trim_start_matches(['/', '\\']);
        Ok(PathBuf::from(home).join(suffix))
    } else {
        Ok(PathBuf::from(raw))
    }
}

#[cfg(target_os = "macos")]
fn open_in_system(target: &str) -> Result<(), String> {
    Command::new("open")
        .arg(target)
        .status()
        .map_err(|error| format!("无法调用系统打开方式：{error}"))
        .and_then(|status| {
            if status.success() {
                Ok(())
            } else {
                Err("系统未能打开链接。".into())
            }
        })
}

#[cfg(target_os = "windows")]
fn open_in_system(target: &str) -> Result<(), String> {
    Command::new("cmd")
        .args(["/C", "start", "", target])
        .status()
        .map_err(|error| format!("无法调用系统打开方式：{error}"))
        .and_then(|status| {
            if status.success() {
                Ok(())
            } else {
                Err("系统未能打开链接。".into())
            }
        })
}

#[cfg(all(unix, not(target_os = "macos")))]
fn open_in_system(target: &str) -> Result<(), String> {
    Command::new("xdg-open")
        .arg(target)
        .status()
        .map_err(|error| format!("无法调用系统打开方式：{error}"))
        .and_then(|status| {
            if status.success() {
                Ok(())
            } else {
                Err("系统未能打开链接。".into())
            }
        })
}

#[cfg(target_os = "macos")]
fn reveal_in_system(path: &Path) -> Result<(), String> {
    Command::new("open")
        .arg("-R")
        .arg(path)
        .status()
        .map_err(|error| format!("无法调用访达定位文件：{error}"))
        .and_then(|status| {
            if status.success() {
                Ok(())
            } else {
                Err("访达未能定位该文件。".into())
            }
        })
}

#[cfg(target_os = "windows")]
fn reveal_in_system(path: &Path) -> Result<(), String> {
    if path.is_file() {
        Command::new("explorer")
            .arg(format!("/select,{}", path.display()))
            .spawn()
            .map(|_| ())
            .map_err(|error| format!("无法调用资源管理器定位文件：{error}"))
    } else {
        Command::new("explorer")
            .arg(path)
            .spawn()
            .map(|_| ())
            .map_err(|error| format!("无法调用资源管理器打开目录：{error}"))
    }
}

#[cfg(all(unix, not(target_os = "macos")))]
fn reveal_in_system(path: &Path) -> Result<(), String> {
    let directory = if path.is_file() {
        path.parent().unwrap_or(path)
    } else {
        path
    };
    Command::new("xdg-open")
        .arg(directory)
        .status()
        .map_err(|error| format!("无法调用文件管理器定位文件：{error}"))
        .and_then(|status| {
            if status.success() {
                Ok(())
            } else {
                Err("文件管理器未能打开该位置。".into())
            }
        })
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let handle = app.handle().clone();
            let database = database_path(&handle).map_err(std::io::Error::other)?;
            let data_dir = data_dir(&handle).map_err(std::io::Error::other)?;
            db::migrate_legacy_json(&database, &data_dir).map_err(std::io::Error::other)?;
            update::cleanup_update_cache(&handle);
            app.manage(DownloadState::load(&handle));
            app.manage(update::UpdateState::default());
            app.manage(x_tools::XToolsState::default());
            app.manage(hidden_vault::HiddenVaultState::default());
            app.manage(lan_server::LanServerState::default());
            app.manage(telegram::TelegramState::default());
            let handle_for_lan = handle.clone();
            tauri::async_runtime::spawn(async move {
                lan_server::restore(&handle_for_lan).await;
            });
            if let Err(error) = tray::setup(app) {
                eprintln!("VV：无法创建系统托盘（{error}），关闭窗口将直接退出。");
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            load_library,
            save_library,
            load_settings,
            save_settings,
            database_info,
            database_list_backups,
            database_create_backup,
            database_delete_backup,
            database_restore_backup,
            export_sql_file,
            import_sql_file,
            access_has_password,
            access_setup,
            access_unlock,
            access_change_password,
            lan_server::lan_access_status,
            lan_server::lan_access_start,
            lan_server::lan_access_stop,
            hidden_vault::hidden_vault_status,
            hidden_vault::hidden_vault_setup,
            hidden_vault::hidden_vault_unlock,
            hidden_vault::hidden_vault_list,
            hidden_vault::hidden_vault_lock,
            hidden_vault::hidden_vault_add,
            hidden_vault::hidden_vault_remove,
            hidden_vault::hidden_vault_recover,
            pick_directory,
            resolve_url,
            inspect_magnet,
            javdb_lookup,
            telegram_status,
            telegram_request_code,
            telegram_submit_code,
            telegram_submit_password,
            telegram_logout,
            x_status,
            x_save_cookies,
            x_import_browser_cookies,
            x_clear_cookies,
            instagram_cookie_status,
            instagram_save_cookies,
            instagram_import_browser_cookies,
            instagram_clear_cookies,
            x_download_tool,
            network_status,
            hls_proxy_url,
            media_cache::media_cache_fetch,
            media_cache::media_cache_lookup,
            media_cache::media_cache_stats,
            media_cache::media_cache_clear,
            list_downloads,
            start_download,
            cancel_download,
            remove_download,
            delete_local_file,
            resolve_local_media,
            open_external,
            reveal_path,
            update::check_for_update,
            update::install_update,
        ])
        .build(tauri::generate_context!())
        .expect("error while building vv")
        .run(tray::handle_run_event);
}
