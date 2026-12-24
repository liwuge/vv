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
