use std::path::{Path, PathBuf};

use serde::de::DeserializeOwned;
use tauri::{AppHandle, Manager};

/// Resolve and create the application data directory (`.../com.vv.library`).
pub fn data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|error| format!("无法确定应用数据目录：{error}"))?;
    std::fs::create_dir_all(&dir).map_err(|error| format!("无法创建应用数据目录：{error}"))?;
    Ok(dir)
}

/// Read one legacy JSON document once during the one-time SQLite migration.
/// A missing file is `None`; malformed content is a visible error rather than
/// silently replacing the user's data with defaults.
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
