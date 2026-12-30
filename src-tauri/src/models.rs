use std::collections::HashMap;

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct MediaItem {
    pub id: String,
    pub title: String,
    pub source: String,
    pub source_url: String,
    pub playback_url: Option<String>,
    pub download_url: Option<String>,
    pub cover_url: Option<String>,
    pub images: Vec<String>,
    pub author: Option<String>,
    pub performers: Vec<String>,
    pub tags: Vec<String>,
    pub description: Option<String>,
    pub duration_sec: Option<f64>,
    pub year: Option<i64>,
    pub added_at: String,
    pub updated_at: String,
    pub local_path: Option<String>,
    pub file_name: Option<String>,
    pub favorite: bool,
    pub last_viewed_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub telegram_media: Option<TelegramMedia>,
}

/// Media descriptor for a single Telegram message handled over MTProto.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TelegramMedia {
    /// video | photo | audio | file
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mime_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_sec: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub width: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub height: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AppSettings {
    pub proxy_mode: String,
    pub proxy_url: String,
    pub proxy_rules: HashMap<String, String>,
    pub download_dir: String,
    pub resolver_url: String,
    pub x_ytdlp_path: String,
    pub x_ffmpeg_path: String,
    pub auto_resolve_on_import: bool,
    /// 详情页内嵌视频加载时机：click（默认，点击后加载）或 detail（打开详情页即加载）。
    pub video_load_mode: String,
    pub auto_check_updates: bool,
    pub auto_lock_minutes: u32,
    pub lan_server_enabled: bool,
    pub lan_server_port: u16,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            proxy_mode: "system".into(),
            proxy_url: "http://127.0.0.1:7890".into(),
            proxy_rules: HashMap::new(),
            download_dir: String::new(),
            resolver_url: String::new(),
            x_ytdlp_path: String::new(),
            x_ffmpeg_path: String::new(),
            auto_resolve_on_import: true,
            video_load_mode: "click".into(),
            auto_check_updates: true,
            auto_lock_minutes: 30,
            lan_server_enabled: false,
            lan_server_port: 17890,
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ResolveResult {
    pub source: String,
    pub source_url: String,
    pub title: String,
    pub author: Option<String>,
    pub performers: Vec<String>,
    pub tags: Vec<String>,
    pub description: Option<String>,
    pub cover_url: Option<String>,
    pub images: Vec<String>,
    pub playback_url: Option<String>,
    pub download_url: Option<String>,
    pub duration_sec: Option<f64>,
    pub year: Option<i64>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub warnings: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub telegram_media: Option<TelegramMedia>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub magnet_content: Option<MagnetContent>,
}

/// BitTorrent 元数据里的真实文件清单（不包含生成的填充文件）。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct MagnetContent {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    pub files: Vec<MagnetFile>,
    pub total_bytes: u64,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct MagnetFile {
    pub path: String,
    pub size: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadRequest {
    #[serde(default)]
    pub item_id: Option<String>,
    pub url: String,
    #[serde(default)]
    pub suggested_name: String,
    pub source: String,
    pub kind: String,
    /// 可选：保存到下载目录内以该项目名称命名的单个子文件夹。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub folder_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadJob {
    pub id: String,
    #[serde(default)]
    pub item_id: Option<String>,
    pub url: String,
    pub suggested_name: String,
    pub source: String,
    pub kind: String,
    /// queued | downloading | completed | failed | cancelled
    pub status: String,
    pub bytes_downloaded: u64,
    #[serde(default)]
    pub total_bytes: Option<u64>,
    pub speed_bps: f64,
    #[serde(default)]
    pub dest_path: Option<String>,
    #[serde(default)]
    pub error: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_video_load_mode_is_click() {
        assert_eq!(AppSettings::default().video_load_mode, "click");
    }

    #[test]
    fn legacy_settings_without_video_load_mode_default_to_click() {
        let parsed: AppSettings = serde_json::from_value(serde_json::json!({
            "proxyMode": "direct",
            "downloadDir": "/tmp/vv-downloads"
        }))
        .expect("settings should deserialize");
        assert_eq!(parsed.proxy_mode, "direct");
        assert_eq!(parsed.download_dir, "/tmp/vv-downloads");
        assert_eq!(parsed.video_load_mode, "click");
    }

    #[test]
    fn video_load_mode_round_trips_as_camel_case() {
        let settings = AppSettings {
            video_load_mode: "detail".into(),
            ..AppSettings::default()
        };
        let value = serde_json::to_value(&settings).expect("settings should serialize");
        assert_eq!(
            value.get("videoLoadMode").and_then(|mode| mode.as_str()),
            Some("detail")
        );
        let parsed: AppSettings =
            serde_json::from_value(value).expect("settings should round trip");
        assert_eq!(parsed.video_load_mode, "detail");
    }
}
