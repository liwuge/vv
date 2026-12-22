use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_updater::{Updater, UpdaterExt};

use crate::models::AppSettings;
use crate::network::{effective_proxy, ProxyChoice};

const UPDATE_EVENT: &str = "updater://update";
const UPDATE_CACHE_PREFIX: &str = "vv-update-";
const UPDATE_TEMP_PREFIX: &str = ".vv-update-";
const CHECK_TIMEOUT: Duration = Duration::from_secs(30);
// The trusted updater package can be tens of megabytes on a slow connection.
// Keep an upper bound so a dead server cannot hold the installing state forever.
const INSTALL_TIMEOUT: Duration = Duration::from_secs(15 * 60);
const PROGRESS_INTERVAL: Duration = Duration::from_millis(120);

/// Serializes installer launches. The guard also releases the flag on every
/// error path, including download failures and cancellation by dropping.
#[derive(Default)]
pub struct UpdateState {
    installing: AtomicBool,
}

impl UpdateState {
    pub fn is_installing(&self) -> bool {
        self.installing.load(Ordering::Acquire)
    }

    fn begin_install(&self) -> Result<InstallGuard<'_>, String> {
        self.installing
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .map(|_| InstallGuard {
                installing: &self.installing,
            })
            .map_err(|_| "正在准备或安装更新，请等待当前操作完成。".to_string())
    }
}

struct InstallGuard<'a> {
    installing: &'a AtomicBool,
}

impl Drop for InstallGuard<'_> {
    fn drop(&mut self) {
        self.installing.store(false, Ordering::Release);
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub current_version: String,
    pub version: String,
    pub date: Option<String>,
    pub notes: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProgressEvent {
    pub stage: String,
    pub downloaded: Option<u64>,
    pub total: Option<u64>,
}

fn emit_progress(app: &AppHandle, stage: &str, downloaded: Option<u64>, total: Option<u64>) {
    let _ = app.emit(
        UPDATE_EVENT,
        UpdateProgressEvent {
            stage: stage.to_string(),
            downloaded,
            total,
        },
    );
}

fn update_cache_dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_cache_dir()
        .map_err(|error| format!("无法确定更新缓存目录：{error}"))?
        .join("updates"))
}

fn apply_proxy(
    mut builder: tauri_plugin_updater::UpdaterBuilder,
    settings: &AppSettings,
) -> Result<tauri_plugin_updater::UpdaterBuilder, String> {
    match effective_proxy(settings, "updater")? {
        ProxyChoice::Explicit(raw) => {
            let url = url::Url::parse(&raw)
                .map_err(|error| format!("在线更新使用的代理地址“{raw}”无效：{error}"))?;
            builder = builder.proxy(url);
        }
        ProxyChoice::Direct => builder = builder.no_proxy(),
        ProxyChoice::Default => {}
    }
    Ok(builder)
}

async fn build_updater(
    app: &AppHandle,
    timeout: Duration,
    #[allow(unused_variables)] cleanup_target: Option<Arc<Mutex<Option<PathBuf>>>>,
) -> Result<Updater, String> {
    let settings = crate::read_settings(app).await?;
    let builder = apply_proxy(app.updater_builder().timeout(timeout), &settings)?;

    #[cfg(windows)]
    if let Some(target) = cleanup_target {
        // Runs after the plugin extracted its own installer copy and right
        // before process::exit, so our cached download is never left behind.
        let builder = builder.on_before_exit(move || {
            let path = target.lock().ok().and_then(|guard| guard.clone());
            if let Some(path) = path {
                let _ = remove_update_package(&path);
            }
        });
        return builder
            .build()
            .map_err(|error| format!("无法初始化在线更新：{error}"));
    }
    #[cfg(not(windows))]
    let _ = cleanup_target;

    builder
        .build()
        .map_err(|error| format!("无法初始化在线更新：{error}"))
}

async fn check_update_info(app: &AppHandle) -> Result<Option<UpdateInfo>, String> {
    let updater = build_updater(app, CHECK_TIMEOUT, None).await?;
    let update = updater
        .check()
        .await
        .map_err(|error| format!("检查更新失败：{error}"))?;
    Ok(update.map(|update| UpdateInfo {
        current_version: update.current_version.clone(),
        version: update.version.clone(),
        date: update.date.map(|date| date.to_string()),
        notes: update.body.clone(),
    }))
}

#[tauri::command]
pub async fn check_for_update(
    app: AppHandle,
    state: State<'_, UpdateState>,
) -> Result<Option<UpdateInfo>, String> {
    if state.is_installing() {
        return Err("正在安装更新，请等待当前操作完成。".into());
    }
    check_update_info(&app).await
}

#[tauri::command]
pub async fn install_update(
    app: AppHandle,
    state: State<'_, UpdateState>,
    version: String,
) -> Result<(), String> {
    let _guard = state.begin_install()?;
    let requested_version = version.trim().to_string();
    if requested_version.is_empty() {
        return Err("缺少要安装的更新版本号。".into());
    }

    let cleanup_target: Arc<Mutex<Option<PathBuf>>> = Arc::new(Mutex::new(None));
    let updater = build_updater(&app, INSTALL_TIMEOUT, Some(cleanup_target.clone())).await?;
    // Check again at install time: the release manifest can change after the
    // user was shown a version, and a stale update object must not be installed.
    let update = updater
        .check()
        .await
        .map_err(|error| format!("检查更新失败：{error}"))?
        .ok_or_else(|| "当前已是最新版本，无需更新。".to_string())?;
    if update.version != requested_version {
        return Err("可用更新版本已经变化，请重新检查更新后再试。".into());
    }
    if update.download_url.scheme() != "https" {
        return Err("更新安装包地址不是 HTTPS，已取消下载。".into());
    }

    emit_progress(&app, "downloading", Some(0), None);
    let progress_app = app.clone();
    let mut downloaded: u64 = 0;
    let mut last_emit: Option<Instant> = None;
    let bytes = update
        .download(
            move |chunk: usize, total: Option<u64>| {
                downloaded = downloaded.saturating_add(chunk as u64);
                let now = Instant::now();
                let should_emit = match last_emit {
                    None => true,
                    Some(last) => now.duration_since(last) >= PROGRESS_INTERVAL,
                };
                if should_emit {
                    last_emit = Some(now);
                    emit_progress(&progress_app, "downloading", Some(downloaded), total);
                }
            },
            || {},
        )
        .await
        .map_err(|error| format!("下载或校验更新安装包失败：{error}"))?;
    let downloaded_bytes = bytes.len() as u64;
    emit_progress(
        &app,
        "verifying",
        Some(downloaded_bytes),
        Some(downloaded_bytes),
    );
    update
        .verify(&bytes)
        .map_err(|error| format!("更新安装包签名校验失败：{error}"))?;

    // Keep one controlled package in our cache. It is deleted once installation
    // starts (Windows hook) or finishes (macOS/Linux), and startup sweeps any
    // package left by an interrupted attempt or a failed removal.
    let package_path = write_update_package(&app, &update.version, &bytes)?;
    if let Ok(mut target) = cleanup_target.lock() {
        *target = Some(package_path.clone());
    }
    emit_progress(&app, "installing", Some(downloaded_bytes), None);

    let install_result = match tokio::task::spawn_blocking(move || update.install(&bytes)).await {
        Ok(result) => result.map_err(|error| format!("安装更新失败：{error}")),
        Err(error) => Err(format!("启动更新安装时任务异常：{error}")),
    };
    // Always remove our downloaded package, including when the installer
    // future was cancelled or the blocking task panicked/reported a join error.
    // A failure to unlink is retried by startup cleanup on the next launch.
    let cleanup_result = remove_update_package(&package_path);
    match install_result {
        Ok(()) => {
            // On macOS and Linux the plugin has replaced the bundle and returns;
            // relaunch into the new version. Windows exits inside install().
            if let Err(error) = cleanup_result {
                eprintln!("VV：更新安装包清理失败，将在下次启动时重试：{error}");
            }
            emit_progress(&app, "restarting", None, None);
            app.restart()
        }
        Err(error) => {
            if let Err(cleanup_error) = cleanup_result {
                eprintln!("VV：更新安装包清理失败，将在下次启动时重试：{cleanup_error}");
            }
            Err(error)
        }
    }
}

fn sanitize_version_label(version: &str) -> String {
    let cleaned: String = version
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
        .take(64)
        .collect();
    let cleaned = cleaned.trim_matches('.').to_string();
    if cleaned.is_empty() {
        "update".into()
    } else {
        cleaned
    }
}

fn package_extension(bytes: &[u8]) -> &'static str {
    if bytes.starts_with(b"MZ") {
        "exe"
    } else if bytes.starts_with(&[0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1]) {
        "msi"
    } else if bytes.starts_with(&[0x1F, 0x8B]) {
        "tar.gz"
    } else if bytes.starts_with(b"\x7fELF") {
        "AppImage"
    } else {
        "pkg"
    }
}

fn package_file_name(version: &str, bytes: &[u8]) -> String {
    format!(
        "{UPDATE_CACHE_PREFIX}{}.{}",
        sanitize_version_label(version),
        package_extension(bytes)
    )
}

fn write_update_package(app: &AppHandle, version: &str, bytes: &[u8]) -> Result<PathBuf, String> {
    let dir = update_cache_dir(app)?;
    // An old installer may still be briefly locked by antivirus or the OS.
    // Cleaning it is best-effort; it must not prevent staging this verified update.
    if let Err(error) = cleanup_cache_dir(&dir) {
        eprintln!("VV：清理旧更新安装包失败，将继续保存本次更新：{error}");
    }
    std::fs::create_dir_all(&dir).map_err(|error| format!("无法创建更新缓存目录：{error}"))?;
    let path = dir.join(package_file_name(version, bytes));
    let temp = dir.join(format!("{UPDATE_TEMP_PREFIX}{}.tmp", uuid::Uuid::new_v4()));
    if let Err(error) = std::fs::write(&temp, bytes) {
        let _ = std::fs::remove_file(&temp);
        return Err(format!("无法暂存更新安装包：{error}"));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if let Err(error) = std::fs::set_permissions(&temp, std::fs::Permissions::from_mode(0o600))
        {
            let _ = std::fs::remove_file(&temp);
            return Err(format!("无法限制更新安装包权限：{error}"));
        }
    }
    if let Err(error) = std::fs::rename(&temp, &path) {
        let _ = std::fs::remove_file(&temp);
        return Err(format!("无法保存更新安装包：{error}"));
    }
    Ok(path)
}

fn remove_update_package(path: &Path) -> Result<(), String> {
    match std::fs::remove_file(path) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(format!("无法删除更新安装包：{error}")),
    }
    if let Some(parent) = path.parent() {
        let _ = std::fs::remove_dir(parent);
    }
    Ok(())
}

/// Remove only VV's controlled update cache files. Symlinks and unrelated
/// files are skipped, so a modified directory listing cannot redirect deletion.
fn cleanup_cache_dir(dir: &Path) -> Result<(), String> {
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(format!("无法读取更新缓存目录：{error}")),
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(name) = name.to_str() else {
            continue;
        };
        if !name.starts_with(UPDATE_CACHE_PREFIX) && !name.starts_with(UPDATE_TEMP_PREFIX) {
            continue;
        }
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if !file_type.is_file() {
            continue;
        }
        if let Err(error) = std::fs::remove_file(entry.path()) {
            if error.kind() != std::io::ErrorKind::NotFound {
                return Err(format!("无法清理旧更新安装包：{error}"));
            }
        }
    }
    let _ = std::fs::remove_dir(dir);
    Ok(())
}

/// Tauri's Windows updater extracts an installer copy into an OS temp folder
/// and deliberately leaks that temporary directory before launching it. Once
/// the updated app starts, remove only VV's extracted installer files and
/// then the now-empty staging directory. Never follow symlinks or touch files
/// that the updater did not create.
fn cleanup_updater_staging_in(root: &Path) -> Result<(), String> {
    let entries = match std::fs::read_dir(root) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(format!("无法读取临时目录：{error}")),
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(name) = name.to_str() else {
            continue;
        };
        if !name.starts_with("vv-") || !name.contains("-updater-") {
            continue;
        }
        let path = entry.path();
        let Ok(metadata) = std::fs::symlink_metadata(&path) else {
            continue;
        };
        if !metadata.file_type().is_dir() {
            continue;
        }
        let Ok(children) = std::fs::read_dir(&path) else {
            continue;
        };
        for child in children.flatten() {
            let child_name = child.file_name();
            let Some(child_name) = child_name.to_str() else {
                continue;
            };
            if !child_name.starts_with("vv-")
                || !(child_name.ends_with("-installer.exe")
                    || child_name.ends_with("-installer.msi"))
            {
                continue;
            }
            let Ok(file_type) = child.file_type() else {
                continue;
            };
            if !file_type.is_file() {
                continue;
            }
            if let Err(error) = std::fs::remove_file(child.path()) {
                if error.kind() != std::io::ErrorKind::NotFound {
                    eprintln!("VV：暂时无法清理更新安装器的临时副本：{error}");
                }
            }
        }
        // This only succeeds when no unrelated or still-locked file remains.
        let _ = std::fs::remove_dir(&path);
    }
    Ok(())
}

/// Best-effort startup cleanup. Never prevents the library from opening when
/// the cache directory is unavailable or a package is still locked by Windows.
pub fn cleanup_update_cache(app: &AppHandle) {
    let Ok(dir) = update_cache_dir(app) else {
        return;
    };
    if let Err(error) = cleanup_cache_dir(&dir) {
        eprintln!("VV：启动时清理旧更新安装包失败：{error}");
    }
    if let Err(error) = cleanup_updater_staging_in(&std::env::temp_dir()) {
        eprintln!("VV：启动时清理更新安装器临时副本失败：{error}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn version_labels_cannot_escape_the_update_cache() {
        assert_eq!(sanitize_version_label("1.4.2"), "1.4.2");
        assert_eq!(
            sanitize_version_label("1.0.0-beta.1+build"),
            "1.0.0-beta.1build"
        );
        assert_eq!(sanitize_version_label("../../secret"), "secret");
        assert_eq!(sanitize_version_label(".."), "update");
    }

    #[test]
    fn package_name_uses_safe_label_and_detected_extension() {
        let name = package_file_name("../../1.2.3", b"MZ installer");
        assert_eq!(name, "vv-update-1.2.3.exe");
        assert_eq!(package_extension(b"\x1f\x8b\x08"), "tar.gz");
        assert_eq!(package_extension(b"\x7fELF"), "AppImage");
        assert_eq!(package_extension(b"PK"), "pkg");
    }

    #[test]
    fn cleanup_only_removes_our_cache_files_and_temporary_files() {
        let dir = std::env::temp_dir().join(format!("vv-update-cleanup-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let package = dir.join("vv-update-1.2.3.exe");
        let temporary = dir.join(".vv-update-part.tmp");
        let unrelated = dir.join("keep-me.txt");
        std::fs::write(&package, b"package").unwrap();
        std::fs::write(&temporary, b"partial").unwrap();
        std::fs::write(&unrelated, b"user file").unwrap();
        cleanup_cache_dir(&dir).unwrap();
        assert!(!package.exists());
        assert!(!temporary.exists());
        assert!(unrelated.exists(), "unrelated files must never be deleted");
        assert!(dir.exists(), "non-empty cache directory must be kept");
        std::fs::remove_file(unrelated).unwrap();
        cleanup_cache_dir(&dir).unwrap();
        assert!(!dir.exists());
        // Calling cleanup on a directory that never existed is harmless.
        cleanup_cache_dir(&dir).unwrap();
    }

    #[test]
    fn removing_package_is_idempotent() {
        let dir = std::env::temp_dir().join(format!("vv-update-remove-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let package = dir.join("vv-update-test.pkg");
        std::fs::write(&package, b"installer").unwrap();
        remove_update_package(&package).unwrap();
        assert!(!package.exists());
        remove_update_package(&package).unwrap();
        assert!(!dir.exists());
    }

    #[test]
    fn installing_flag_is_exclusive_and_released_on_error() {
        let state = UpdateState::default();
        assert!(!state.is_installing());
        {
            let _guard = state.begin_install().unwrap();
            assert!(state.is_installing());
            assert!(state.begin_install().is_err());
        }
        assert!(!state.is_installing());
        assert!(state.begin_install().is_ok());
    }

    #[test]
    fn staging_cleanup_only_removes_updater_installer_copies() {
        let root =
            std::env::temp_dir().join(format!("vv-staging-cleanup-test-{}", uuid::Uuid::new_v4()));
        let staging = root.join("vv-0.1.0-updater-abc123");
        let unrelated_dir = root.join("other-updater-dir");
        std::fs::create_dir_all(&staging).unwrap();
        std::fs::create_dir_all(&unrelated_dir).unwrap();
        let installer = staging.join("vv-0.1.0-installer.exe");
        let backup = staging.join("vv-0.1.0-installer.exe.bak");
        let notes = staging.join("notes.txt");
        let unrelated_installer = unrelated_dir.join("vv-0.1.0-installer.exe");
        for path in [&installer, &backup, &notes, &unrelated_installer] {
            std::fs::write(path, b"test").unwrap();
        }

        cleanup_updater_staging_in(&root).unwrap();

        assert!(!installer.exists());
        assert!(backup.exists(), "only exact updater copies may be deleted");
        assert!(notes.exists(), "unrelated staging files must be kept");
        assert!(
            staging.exists(),
            "non-empty staging directories must be kept"
        );
        assert!(
            unrelated_installer.exists(),
            "other apps' files must be kept"
        );

        std::fs::remove_file(&backup).unwrap();
        std::fs::remove_file(&notes).unwrap();
        cleanup_updater_staging_in(&root).unwrap();
        assert!(!staging.exists(), "empty staging directories are removed");
        assert!(unrelated_installer.exists());

        std::fs::remove_dir_all(&root).unwrap();
        cleanup_updater_staging_in(&root).unwrap();
    }
}
