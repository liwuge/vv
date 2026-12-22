use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use serde::de::DeserializeOwned;
use serde::Serialize;
use tauri::{AppHandle, Manager};

static TMP_SEQUENCE: AtomicU64 = AtomicU64::new(0);

/// Resolve and create the application data directory (`.../com.vv.library`).
pub fn data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|error| format!("无法确定应用数据目录：{error}"))?;
    std::fs::create_dir_all(&dir).map_err(|error| format!("无法创建应用数据目录：{error}"))?;
    Ok(dir)
}

/// Read a JSON document. A missing file is `None`; malformed content is a
/// visible error rather than silently replacing the user's data with samples.
pub async fn read_json<T: DeserializeOwned>(path: &Path) -> Result<Option<T>, String> {
    let bytes = match tokio::fs::read(path).await {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(format!("读取 {} 失败：{error}", path.display())),
    };
    if bytes.is_empty() {
        return Ok(None);
    }
    serde_json::from_slice(&bytes)
        .map(Some)
        .map_err(|error| format!("{} 内容不是有效的 JSON：{error}", path.display()))
}

pub fn read_json_sync<T: DeserializeOwned>(path: &Path) -> Result<Option<T>, String> {
    let bytes = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(format!("读取 {} 失败：{error}", path.display())),
    };
    if bytes.is_empty() {
        return Ok(None);
    }
    serde_json::from_slice(&bytes)
        .map(Some)
        .map_err(|error| format!("{} 内容不是有效的 JSON：{error}", path.display()))
}

pub fn write_json_sync<T: Serialize>(path: &Path, value: &T) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|error| format!("无法创建目录：{error}"))?;
    }
    let bytes = serde_json::to_vec_pretty(value).map_err(|error| format!("序列化失败：{error}"))?;
    let tmp = temporary_path(path);
    std::fs::write(&tmp, bytes).map_err(|error| format!("写入临时文件失败：{error}"))?;
    if let Err(error) = restrict_permissions_sync(&tmp) {
        let _ = std::fs::remove_file(&tmp);
        return Err(error);
    }
    replace_file(&tmp, path).map_err(|error| format!("保存 {} 失败：{error}", path.display()))
}

/// Serialize to a sibling temp file, then rename, so readers never observe a
/// half-written library or settings document.
pub async fn write_json<T: Serialize>(path: &Path, value: &T) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        tokio::fs::create_dir_all(parent)
            .await
            .map_err(|error| format!("无法创建目录：{error}"))?;
    }
    let bytes = serde_json::to_vec_pretty(value).map_err(|error| format!("序列化失败：{error}"))?;
    let tmp = temporary_path(path);
    tokio::fs::write(&tmp, bytes)
        .await
        .map_err(|error| format!("写入临时文件失败：{error}"))?;
    if let Err(error) = restrict_permissions_async(&tmp).await {
        let _ = tokio::fs::remove_file(&tmp).await;
        return Err(error);
    }
    replace_file_async(&tmp, path)
        .await
        .map_err(|error| format!("保存 {} 失败：{error}", path.display()))
}

/// Restrict state and credential documents before the atomic rename, so there
/// is no interval in which another local account can read a newly written file.
fn restrict_permissions_sync(path: &Path) -> Result<(), String> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))
            .map_err(|error| format!("无法限制本地数据文件权限：{error}"))?;
    }
    #[cfg(not(unix))]
    let _ = path;
    Ok(())
}

async fn restrict_permissions_async(path: &Path) -> Result<(), String> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        tokio::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))
            .await
            .map_err(|error| format!("无法限制本地数据文件权限：{error}"))?;
    }
    #[cfg(not(unix))]
    let _ = path;
    Ok(())
}

fn temporary_path(path: &Path) -> PathBuf {
    let sequence = TMP_SEQUENCE.fetch_add(1, Ordering::Relaxed);
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("vv");
    path.with_file_name(format!(".{name}.{}.{}.tmp", std::process::id(), sequence))
}

fn replace_file(tmp: &Path, target: &Path) -> std::io::Result<()> {
    #[cfg(windows)]
    if target.exists() {
        std::fs::remove_file(target)?;
    }
    std::fs::rename(tmp, target).inspect_err(|_| {
        let _ = std::fs::remove_file(tmp);
    })
}

async fn replace_file_async(tmp: &Path, target: &Path) -> std::io::Result<()> {
    #[cfg(windows)]
    if tokio::fs::try_exists(target).await.unwrap_or(false) {
        tokio::fs::remove_file(target).await?;
    }
    let result = tokio::fs::rename(tmp, target).await;
    if result.is_err() {
        let _ = tokio::fs::remove_file(tmp).await;
    }
    result
}
