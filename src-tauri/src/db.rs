use std::collections::HashSet;
use std::fs::{self, File, OpenOptions};
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};
use std::time::Duration;

use chrono::{Local, SecondsFormat, Utc};
use rusqlite::backup::Progress;
use rusqlite::hooks::{AuthAction, AuthContext, Authorization};
use rusqlite::{params, Connection, DatabaseName, OpenFlags, OptionalExtension};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};

pub const DB_FILE: &str = "vv.db";
pub const STATE_ACCESS: &str = "access";
pub const STATE_HIDDEN_VAULT: &str = "hidden_vault";
pub const BACKUP_DIR: &str = "backups";

const SCHEMA_SQL: &str = r#"
CREATE TABLE IF NOT EXISTS library (
    position INTEGER NOT NULL,
    id TEXT NOT NULL,
    title TEXT NOT NULL,
    source TEXT NOT NULL,
    source_url TEXT NOT NULL,
    playback_url TEXT,
    download_url TEXT,
    cover_url TEXT,
    images TEXT NOT NULL,
    author TEXT,
    performers TEXT NOT NULL,
    tags TEXT NOT NULL,
    description TEXT,
    duration_sec REAL,
    year INTEGER,
    added_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    local_path TEXT,
    file_name TEXT,
    favorite INTEGER NOT NULL DEFAULT 0,
    last_viewed_at TEXT,
    telegram_media TEXT
);
CREATE TABLE IF NOT EXISTS settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    proxy_mode TEXT NOT NULL,
    proxy_url TEXT NOT NULL,
    proxy_rules TEXT NOT NULL,
    download_dir TEXT NOT NULL,
    resolver_url TEXT NOT NULL,
    x_ytdlp_path TEXT NOT NULL,
    x_ffmpeg_path TEXT NOT NULL,
    auto_resolve_on_import INTEGER NOT NULL,
    video_load_mode TEXT NOT NULL DEFAULT 'click',
    auto_check_updates INTEGER NOT NULL,
    auto_lock_minutes INTEGER NOT NULL,
    lan_server_enabled INTEGER NOT NULL,
    lan_server_port INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS downloads (
    id TEXT NOT NULL,
    item_id TEXT,
    url TEXT NOT NULL,
    suggested_name TEXT NOT NULL,
    source TEXT NOT NULL,
    kind TEXT NOT NULL,
    status TEXT NOT NULL,
    bytes_downloaded INTEGER NOT NULL,
    total_bytes INTEGER,
    speed_bps REAL NOT NULL,
    dest_path TEXT,
    error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS app_state (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
"#;

const LIBRARY_COLUMNS: &[&str] = &[
    "position",
    "id",
    "title",
    "source",
    "source_url",
    "playback_url",
    "download_url",
    "cover_url",
    "images",
    "author",
    "performers",
    "tags",
    "description",
    "duration_sec",
    "year",
    "added_at",
    "updated_at",
    "local_path",
    "file_name",
    "favorite",
    "last_viewed_at",
    "telegram_media",
];
const SETTINGS_COLUMNS: &[&str] = &[
    "id",
    "proxy_mode",
    "proxy_url",
    "proxy_rules",
    "download_dir",
    "resolver_url",
    "x_ytdlp_path",
    "x_ffmpeg_path",
    "auto_resolve_on_import",
    "video_load_mode",
    "auto_check_updates",
    "auto_lock_minutes",
    "lan_server_enabled",
    "lan_server_port",
];
const DOWNLOAD_COLUMNS: &[&str] = &[
    "id",
    "item_id",
    "url",
    "suggested_name",
    "source",
    "kind",
    "status",
    "bytes_downloaded",
    "total_bytes",
    "speed_bps",
    "dest_path",
    "error",
    "created_at",
    "updated_at",
];
const APP_STATE_COLUMNS: &[&str] = &["key", "value"];
const META_COLUMNS: &[&str] = &["key", "value"];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseInfo {
    pub path: String,
    pub size_bytes: u64,
    pub backup_dir: String,
    pub sqlite_version: String,
    pub library_count: i64,
    pub download_count: i64,
    pub hidden_vault_configured: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupInfo {
    pub name: String,
    pub size_bytes: u64,
    pub created_at: String,
    pub kind: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SqlExportResult {
    pub path: String,
    pub size_bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SqlImportResult {
    pub safety_backup_name: Option<String>,
    pub library_count: i64,
    pub download_count: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreResult {
    pub backup_name: String,
    pub safety_backup_name: Option<String>,
    pub library_count: i64,
    pub download_count: i64,
}

fn restrict_file(path: &Path) -> Result<(), String> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o600))
            .map_err(|error| format!("无法限制本地数据文件权限：{error}"))?;
    }
    #[cfg(not(unix))]
    let _ = path;
    Ok(())
}

fn restrict_dir(path: &Path) -> Result<(), String> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o700))
            .map_err(|error| format!("无法限制备份目录权限：{error}"))?;
    }
    #[cfg(not(unix))]
    let _ = path;
    Ok(())
}

fn create_private_file(path: &Path) -> Result<File, String> {
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let file = options
        .open(path)
        .map_err(|error| format!("无法创建 {}：{error}", path.display()))?;
    restrict_file(path)?;
    Ok(file)
}

fn sql_error(error: rusqlite::Error) -> String {
    format!("SQLite 操作失败：{error}")
}

/// Every operation uses a short-lived connection. The schema is created on
/// first use, and a freshly created database file is owner-only.
pub fn connect(path: &Path) -> Result<Connection, String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| format!("无法创建数据目录：{error}"))?;
    }
    if !path.exists() {
        let _ = create_private_file(path)?;
    }
    restrict_file(path)?;
    let conn = Connection::open(path).map_err(|error| format!("无法打开本地数据库：{error}"))?;
    conn.busy_timeout(Duration::from_secs(5))
        .map_err(sql_error)?;
    let journal: String = conn
        .query_row("PRAGMA journal_mode", [], |row| row.get(0))
        .map_err(sql_error)?;
    if !journal.eq_ignore_ascii_case("delete") {
        let _: String = conn
            .query_row("PRAGMA journal_mode=DELETE", [], |row| row.get(0))
            .map_err(sql_error)?;
    }
    ensure_schema(&conn)?;
    Ok(conn)
}

fn ensure_schema(conn: &Connection) -> Result<(), String> {
    let version: i64 = conn
        .query_row("PRAGMA user_version", [], |row| row.get(0))
        .map_err(sql_error)?;
    if version > 2 {
        return Err(format!("数据库版本过新（{version}），当前应用无法打开"));
    }
    if version == 0 {
        conn.execute_batch(SCHEMA_SQL).map_err(sql_error)?;
        conn.pragma_update(None, "user_version", 2)
            .map_err(sql_error)?;
    } else if version == 1 {
        if !table_has_column(conn, "library", "telegram_media")? {
            conn.execute("ALTER TABLE library ADD COLUMN telegram_media TEXT", [])
                .map_err(sql_error)?;
        }
        conn.pragma_update(None, "user_version", 2)
            .map_err(sql_error)?;
    }
    Ok(())
}

fn table_has_column(conn: &Connection, table: &str, column: &str) -> Result<bool, String> {
    let mut stmt = conn
        .prepare(&format!("PRAGMA table_info({})", quote_identifier(table)))
        .map_err(sql_error)?;
    let names = stmt
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(sql_error)?
        .collect::<rusqlite::Result<HashSet<String>>>()
        .map_err(sql_error)?;
    Ok(names.contains(column))
}

fn meta_get(conn: &Connection, key: &str) -> Result<Option<String>, String> {
    conn.query_row(
        "SELECT value FROM meta WHERE key = ?1",
        params![key],
        |row| row.get(0),
    )
    .optional()
    .map_err(sql_error)
}

fn meta_set(conn: &Connection, key: &str, value: &str) -> Result<(), String> {
    conn.execute(
        "INSERT INTO meta(key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![key, value],
    )
    .map(|_| ())
    .map_err(sql_error)
}

pub fn load_app_state<T: DeserializeOwned>(path: &Path, key: &str) -> Result<Option<T>, String> {
    let conn = connect(path)?;
    load_app_state_conn(&conn, key)
}

fn load_app_state_conn<T: DeserializeOwned>(
    conn: &Connection,
    key: &str,
) -> Result<Option<T>, String> {
    let raw: Option<String> = conn
        .query_row(
            "SELECT value FROM app_state WHERE key = ?1",
            params![key],
            |row| row.get(0),
        )
        .optional()
        .map_err(sql_error)?;
    match raw {
        None => Ok(None),
        Some(raw) => serde_json::from_str(&raw)
            .map(Some)
            .map_err(|error| format!("本地数据库中的 {key} 状态损坏：{error}")),
    }
}

pub fn save_app_state<T: Serialize>(path: &Path, key: &str, value: &T) -> Result<(), String> {
    let conn = connect(path)?;
    let raw = serde_json::to_string(value).map_err(|error| format!("序列化失败：{error}"))?;
    conn.execute(
        "INSERT INTO app_state(key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![key, raw],
    )
    .map(|_| ())
    .map_err(sql_error)
}

fn parse_string_list(raw: &str, field: &str) -> Result<Vec<String>, String> {
    serde_json::from_str(raw).map_err(|error| format!("媒体库字段 {field} 无法解析：{error}"))
}

fn load_library_conn(conn: &Connection) -> Result<Vec<crate::models::MediaItem>, String> {
    let with_telegram = table_has_column(conn, "library", "telegram_media")?;
    let query = if with_telegram {
        "SELECT id, title, source, source_url, playback_url, download_url, cover_url, images, author, performers, tags, description, duration_sec, year, added_at, updated_at, local_path, file_name, favorite, last_viewed_at, telegram_media FROM library ORDER BY position ASC"
    } else {
        "SELECT id, title, source, source_url, playback_url, download_url, cover_url, images, author, performers, tags, description, duration_sec, year, added_at, updated_at, local_path, file_name, favorite, last_viewed_at FROM library ORDER BY position ASC"
    };
    let mut stmt = conn.prepare(query).map_err(sql_error)?;
    let mut rows = stmt.query([]).map_err(sql_error)?;
    let mut items = Vec::new();
    while let Some(row) = rows.next().map_err(sql_error)? {
        let images_json: String = row.get(7).map_err(sql_error)?;
        let performers_json: String = row.get(9).map_err(sql_error)?;
        let tags_json: String = row.get(10).map_err(sql_error)?;
        let favorite: i64 = row.get(18).map_err(sql_error)?;
        let telegram_json: Option<String> = if with_telegram {
            row.get(20).map_err(sql_error)?
        } else {
            None
        };
        let telegram_media = match telegram_json {
            Some(raw) => Some(
                serde_json::from_str(&raw)
                    .map_err(|error| format!("媒体库字段 telegram_media 无法解析：{error}"))?,
            ),
            None => None,
        };
        items.push(crate::models::MediaItem {
            id: row.get(0).map_err(sql_error)?,
            title: row.get(1).map_err(sql_error)?,
            source: row.get(2).map_err(sql_error)?,
            source_url: row.get(3).map_err(sql_error)?,
            playback_url: row.get(4).map_err(sql_error)?,
            download_url: row.get(5).map_err(sql_error)?,
            cover_url: row.get(6).map_err(sql_error)?,
            images: parse_string_list(&images_json, "images")?,
            author: row.get(8).map_err(sql_error)?,
            performers: parse_string_list(&performers_json, "performers")?,
            tags: parse_string_list(&tags_json, "tags")?,
            description: row.get(11).map_err(sql_error)?,
            duration_sec: row.get(12).map_err(sql_error)?,
            year: row.get(13).map_err(sql_error)?,
            added_at: row.get(14).map_err(sql_error)?,
            updated_at: row.get(15).map_err(sql_error)?,
            local_path: row.get(16).map_err(sql_error)?,
            file_name: row.get(17).map_err(sql_error)?,
            favorite: favorite != 0,
            last_viewed_at: row.get(19).map_err(sql_error)?,
            telegram_media,
        });
    }
    Ok(items)
}

pub fn load_library(path: &Path) -> Result<Option<Vec<crate::models::MediaItem>>, String> {
    let conn = connect(path)?;
    let items = load_library_conn(&conn)?;
    if meta_get(&conn, "library_initialized")?.is_some() || !items.is_empty() {
        Ok(Some(items))
    } else {
        Ok(None)
    }
}

fn replace_library(conn: &Connection, items: &[crate::models::MediaItem]) -> Result<(), String> {
    conn.execute("DELETE FROM library", []).map_err(sql_error)?;
    let mut stmt = conn
        .prepare("INSERT INTO library (position, id, title, source, source_url, playback_url, download_url, cover_url, images, author, performers, tags, description, duration_sec, year, added_at, updated_at, local_path, file_name, favorite, last_viewed_at, telegram_media) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22)")
        .map_err(sql_error)?;
    for (position, item) in items.iter().enumerate() {
        let images = serde_json::to_string(&item.images).map_err(|error| error.to_string())?;
        let performers =
            serde_json::to_string(&item.performers).map_err(|error| error.to_string())?;
        let tags = serde_json::to_string(&item.tags).map_err(|error| error.to_string())?;
        let telegram_media = match &item.telegram_media {
            Some(value) => Some(serde_json::to_string(value).map_err(|error| error.to_string())?),
            None => None,
        };
        stmt.execute(params![
            position as i64,
            item.id,
            item.title,
            item.source,
            item.source_url,
            item.playback_url,
            item.download_url,
            item.cover_url,
            images,
            item.author,
            performers,
            tags,
            item.description,
            item.duration_sec,
            item.year,
            item.added_at,
            item.updated_at,
            item.local_path,
            item.file_name,
            if item.favorite { 1_i64 } else { 0_i64 },
            item.last_viewed_at,
            telegram_media,
        ])
        .map_err(sql_error)?;
    }
    Ok(())
}

pub fn save_library(path: &Path, items: &[crate::models::MediaItem]) -> Result<(), String> {
    let mut conn = connect(path)?;
    let tx = conn.transaction().map_err(sql_error)?;
    replace_library(&tx, items)?;
    meta_set(&tx, "library_initialized", "1")?;
    tx.commit().map_err(sql_error)
}

fn load_settings_conn(conn: &Connection) -> Result<crate::models::AppSettings, String> {
    let row = conn
        .query_row(
            "SELECT proxy_mode, proxy_url, proxy_rules, download_dir, resolver_url, x_ytdlp_path, x_ffmpeg_path, auto_resolve_on_import, video_load_mode, auto_check_updates, auto_lock_minutes, lan_server_enabled, lan_server_port FROM settings WHERE id = 1",
            [],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                    row.get::<_, String>(5)?,
                    row.get::<_, String>(6)?,
                    row.get::<_, i64>(7)?,
                    row.get::<_, String>(8)?,
                    row.get::<_, i64>(9)?,
                    row.get::<_, i64>(10)?,
                    row.get::<_, i64>(11)?,
                    row.get::<_, i64>(12)?,
                ))
            },
        )
        .optional()
        .map_err(sql_error)?;
    let Some((
        proxy_mode,
        proxy_url,
        proxy_rules,
        download_dir,
        resolver_url,
        x_ytdlp_path,
        x_ffmpeg_path,
        auto_resolve,
        video_load_mode,
        auto_updates,
        auto_lock_minutes,
        lan_enabled,
        lan_port,
    )) = row
    else {
        return Ok(crate::models::AppSettings::default());
    };
    let proxy_rules = serde_json::from_str(&proxy_rules)
        .map_err(|error| format!("设置的 proxyRules 无法解析：{error}"))?;
    Ok(crate::models::AppSettings {
        proxy_mode,
        proxy_url,
        proxy_rules,
        download_dir,
        resolver_url,
        x_ytdlp_path,
        x_ffmpeg_path,
        auto_resolve_on_import: auto_resolve != 0,
        video_load_mode,
        auto_check_updates: auto_updates != 0,
        auto_lock_minutes: auto_lock_minutes.max(0) as u32,
        lan_server_enabled: lan_enabled != 0,
        lan_server_port: lan_port.clamp(0, u16::MAX as i64) as u16,
    })
}

pub fn load_settings(path: &Path) -> Result<crate::models::AppSettings, String> {
    let conn = connect(path)?;
    load_settings_conn(&conn)
}

fn write_settings_conn(
    conn: &Connection,
    settings: &crate::models::AppSettings,
) -> Result<(), String> {
    let proxy_rules =
        serde_json::to_string(&settings.proxy_rules).map_err(|error| error.to_string())?;
    conn.execute(
        "INSERT OR REPLACE INTO settings (id, proxy_mode, proxy_url, proxy_rules, download_dir, resolver_url, x_ytdlp_path, x_ffmpeg_path, auto_resolve_on_import, video_load_mode, auto_check_updates, auto_lock_minutes, lan_server_enabled, lan_server_port) VALUES (1, ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
        params![settings.proxy_mode, settings.proxy_url, proxy_rules, settings.download_dir, settings.resolver_url, settings.x_ytdlp_path, settings.x_ffmpeg_path, if settings.auto_resolve_on_import {1_i64} else {0_i64}, settings.video_load_mode, if settings.auto_check_updates {1_i64} else {0_i64}, settings.auto_lock_minutes as i64, if settings.lan_server_enabled {1_i64} else {0_i64}, settings.lan_server_port as i64],
    ).map(|_| ()).map_err(sql_error)
}

pub fn save_settings(path: &Path, settings: &crate::models::AppSettings) -> Result<(), String> {
    let mut conn = connect(path)?;
    let tx = conn.transaction().map_err(sql_error)?;
    write_settings_conn(&tx, settings)?;
    tx.commit().map_err(sql_error)
}

fn load_downloads_conn(conn: &Connection) -> Result<Vec<crate::models::DownloadJob>, String> {
    let mut stmt = conn.prepare("SELECT id, item_id, url, suggested_name, source, kind, status, bytes_downloaded, total_bytes, speed_bps, dest_path, error, created_at, updated_at FROM downloads ORDER BY rowid ASC").map_err(sql_error)?;
    let mut rows = stmt.query([]).map_err(sql_error)?;
    let mut jobs = Vec::new();
    while let Some(row) = rows.next().map_err(sql_error)? {
        let bytes: i64 = row.get(7).map_err(sql_error)?;
        let total: Option<i64> = row.get(8).map_err(sql_error)?;
        jobs.push(crate::models::DownloadJob {
            id: row.get(0).map_err(sql_error)?,
            item_id: row.get(1).map_err(sql_error)?,
            url: row.get(2).map_err(sql_error)?,
            suggested_name: row.get(3).map_err(sql_error)?,
            source: row.get(4).map_err(sql_error)?,
            kind: row.get(5).map_err(sql_error)?,
            status: row.get(6).map_err(sql_error)?,
            bytes_downloaded: bytes.max(0) as u64,
            total_bytes: total.map(|value| value.max(0) as u64),
            speed_bps: row.get(9).map_err(sql_error)?,
            dest_path: row.get(10).map_err(sql_error)?,
            error: row.get(11).map_err(sql_error)?,
            created_at: row.get(12).map_err(sql_error)?,
            updated_at: row.get(13).map_err(sql_error)?,
        });
    }
    Ok(jobs)
}

pub fn load_downloads(path: &Path) -> Result<Vec<crate::models::DownloadJob>, String> {
    let conn = connect(path)?;
    load_downloads_conn(&conn)
}

fn replace_downloads(conn: &Connection, jobs: &[crate::models::DownloadJob]) -> Result<(), String> {
    conn.execute("DELETE FROM downloads", [])
        .map_err(sql_error)?;
    let mut stmt = conn.prepare("INSERT INTO downloads (id, item_id, url, suggested_name, source, kind, status, bytes_downloaded, total_bytes, speed_bps, dest_path, error, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)").map_err(sql_error)?;
    for job in jobs {
        stmt.execute(params![
            job.id,
            job.item_id,
            job.url,
            job.suggested_name,
            job.source,
            job.kind,
            job.status,
            job.bytes_downloaded as i64,
            job.total_bytes.map(|value| value as i64),
            job.speed_bps,
            job.dest_path,
            job.error,
            job.created_at,
            job.updated_at,
        ])
        .map_err(sql_error)?;
    }
    Ok(())
}

pub fn save_downloads(path: &Path, jobs: &[crate::models::DownloadJob]) -> Result<(), String> {
    let mut conn = connect(path)?;
    let tx = conn.transaction().map_err(sql_error)?;
    replace_downloads(&tx, jobs)?;
    tx.commit().map_err(sql_error)
}

/// One-time, transactional migration from the pre-SQLite JSON files. Old files
/// are deliberately left in place as an extra recovery copy.
pub fn migrate_legacy_json(db_path: &Path, data_dir: &Path) -> Result<bool, String> {
    let mut conn = connect(db_path)?;
    if meta_get(&conn, "legacy_imported")?.is_some() {
        return Ok(false);
    }
    let library_path = data_dir.join("library.json");
    let settings_path = data_dir.join("settings.json");
    let downloads_path = data_dir.join("downloads.json");
    let access_path = data_dir.join("access.json");
    let vault_path = data_dir.join("hidden_vault.json");
    let names = [
        "library.json",
        "settings.json",
        "downloads.json",
        "access.json",
        "hidden_vault.json",
    ];
    if !names.iter().any(|name| data_dir.join(name).exists()) {
        return Ok(false);
    }
    if meta_get(&conn, "library_initialized")?.is_some() {
        meta_set(&conn, "legacy_imported", "1")?;
        return Ok(false);
    }
    let library: Option<Vec<crate::models::MediaItem>> =
        crate::storage::read_json_sync(&library_path)
            .map_err(|error| format!("迁移旧版媒体库失败，原数据未改动：{error}"))?;
    let settings: Option<crate::models::AppSettings> =
        crate::storage::read_json_sync(&settings_path)
            .map_err(|error| format!("迁移旧版设置失败，原数据未改动：{error}"))?;
    let downloads: Option<Vec<crate::models::DownloadJob>> =
        crate::storage::read_json_sync(&downloads_path)
            .map_err(|error| format!("迁移旧版下载记录失败，原数据未改动：{error}"))?;
    let access: Option<serde_json::Value> = crate::storage::read_json_sync(&access_path)
        .map_err(|error| format!("迁移旧版访问密码失败，原数据未改动：{error}"))?;
    let vault: Option<serde_json::Value> = crate::storage::read_json_sync(&vault_path)
        .map_err(|error| format!("迁移旧版隐藏空间失败，原数据未改动：{error}"))?;
    let tx = conn.transaction().map_err(sql_error)?;
    if let Some(items) = &library {
        replace_library(&tx, items)?;
        meta_set(&tx, "library_initialized", "1")?;
    }
    if let Some(settings) = &settings {
        write_settings_conn(&tx, settings)?;
    }
    if let Some(jobs) = &downloads {
        replace_downloads(&tx, jobs)?;
    }
    if let Some(value) = &access {
        tx.execute("INSERT INTO app_state(key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value", params![STATE_ACCESS, serde_json::to_string(value).map_err(|error| error.to_string())?]).map_err(sql_error)?;
    }
    if let Some(value) = &vault {
        tx.execute("INSERT INTO app_state(key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value", params![STATE_HIDDEN_VAULT, serde_json::to_string(value).map_err(|error| error.to_string())?]).map_err(sql_error)?;
    }
    meta_set(&tx, "legacy_imported", "1")?;
    tx.commit().map_err(sql_error)?;
    Ok(true)
}

use rusqlite::TransactionBehavior;
use std::sync::atomic::{AtomicU64, Ordering};

static TEMP_SEQ: AtomicU64 = AtomicU64::new(0);

const TABLES: &[(&str, &[&str])] = &[
    ("library", LIBRARY_COLUMNS),
    ("settings", SETTINGS_COLUMNS),
    ("downloads", DOWNLOAD_COLUMNS),
    ("app_state", APP_STATE_COLUMNS),
    ("meta", META_COLUMNS),
];

fn is_known_table(name: &str) -> bool {
    TABLES.iter().any(|(table, _)| *table == name)
}

fn is_schema_table(name: &str) -> bool {
    matches!(name, "sqlite_master" | "sqlite_schema")
}

fn count_rows(conn: &Connection) -> Result<(i64, i64), String> {
    let library: i64 = conn
        .query_row("SELECT COUNT(*) FROM library", [], |row| row.get(0))
        .map_err(sql_error)?;
    let downloads: i64 = conn
        .query_row("SELECT COUNT(*) FROM downloads", [], |row| row.get(0))
        .map_err(sql_error)?;
    Ok((library, downloads))
}

pub fn database_info(db_path: &Path) -> Result<DatabaseInfo, String> {
    let conn = connect(db_path)?;
    let size_bytes = fs::metadata(db_path).map(|meta| meta.len()).unwrap_or(0);
    let sqlite_version: String = conn
        .query_row("SELECT sqlite_version()", [], |row| row.get(0))
        .map_err(sql_error)?;
    let (library_count, download_count) = count_rows(&conn)?;
    let hidden_vault_configured =
        load_app_state_conn::<serde_json::Value>(&conn, STATE_HIDDEN_VAULT)?.is_some();
    let backup_dir = db_path
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .join(BACKUP_DIR)
        .display()
        .to_string();
    Ok(DatabaseInfo {
        path: db_path.display().to_string(),
        size_bytes,
        backup_dir,
        sqlite_version,
        library_count,
        download_count,
        hidden_vault_configured,
    })
}

fn backup_directory(db_path: &Path) -> Result<PathBuf, String> {
    let dir = db_path
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .join(BACKUP_DIR);
    fs::create_dir_all(&dir).map_err(|error| format!("无法创建备份目录：{error}"))?;
    restrict_dir(&dir)?;
    Ok(dir)
}

fn backup_kind(name: &str) -> &'static str {
    if name.starts_with("vv-before-import-") {
        "before-import"
    } else if name.starts_with("vv-before-restore-") {
        "before-restore"
    } else {
        "manual"
    }
}

fn backup_mtime_iso(path: &Path) -> String {
    fs::metadata(path)
        .and_then(|meta| meta.modified())
        .map(|time| {
            let date: chrono::DateTime<Utc> = time.into();
            date.to_rfc3339_opts(SecondsFormat::Secs, true)
        })
        .unwrap_or_default()
}

pub fn list_backups(db_path: &Path) -> Result<Vec<BackupInfo>, String> {
    let dir = db_path
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .join(BACKUP_DIR);
    if !dir.exists() {
        return Ok(Vec::new());
    }
    let entries = fs::read_dir(&dir).map_err(|error| format!("无法读取备份目录：{error}"))?;
    let mut backups = Vec::new();
    for entry in entries {
        let entry = entry.map_err(|error| format!("无法读取备份目录：{error}"))?;
        let path = entry.path();
        let name = match path.file_name().and_then(|name| name.to_str()) {
            Some(name) if name.starts_with("vv-") && name.ends_with(".sqlite3") => name,
            _ => continue,
        };
        let metadata = match fs::metadata(&path) {
            Ok(metadata) if metadata.is_file() => metadata,
            _ => continue,
        };
        backups.push(BackupInfo {
            name: name.to_string(),
            size_bytes: metadata.len(),
            created_at: backup_mtime_iso(&path),
            kind: backup_kind(name).to_string(),
        });
    }
    backups.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    Ok(backups)
}

fn validate_backup_name(db_path: &Path, name: &str) -> Result<PathBuf, String> {
    if name.is_empty()
        || name.contains('/')
        || name.contains('\\')
        || name == "."
        || name == ".."
        || !name.starts_with("vv-")
        || !name.ends_with(".sqlite3")
    {
        return Err("备份文件名无效".into());
    }
    let dir = backup_directory(db_path)?;
    let backup_dir = fs::canonicalize(&dir).unwrap_or_else(|_| dir.clone());
    let path = dir.join(name);
    let candidate = fs::canonicalize(&path).map_err(|_| "备份文件不存在".to_string())?;
    if !candidate.starts_with(&backup_dir) {
        return Err("备份文件不在 VV 的备份目录中".into());
    }
    if !candidate.is_file() {
        return Err("备份文件不存在".into());
    }
    Ok(candidate)
}

fn unique_backup_name(dir: &Path, label: &str) -> String {
    let timestamp = Local::now().format("%Y%m%d-%H%M%S");
    let base = format!("vv-{label}-{timestamp}");
    let mut suffix = 0_u64;
    loop {
        let name = if suffix == 0 {
            format!("{base}.sqlite3")
        } else {
            format!("{base}-{suffix}.sqlite3")
        };
        if !dir.join(&name).exists() {
            return name;
        }
        suffix += 1;
    }
}

fn create_backup_with_label(db_path: &Path, label: &str) -> Result<BackupInfo, String> {
    if !matches!(label, "backup" | "before-import" | "before-restore") {
        return Err("备份类型无效".into());
    }
    let dir = backup_directory(db_path)?;
    let name = unique_backup_name(&dir, label);
    let path = dir.join(&name);
    let source = connect(db_path)?;
    // Pre-create the destination with owner-only permissions so the backup
    // never exists with the process umask's wider mode before restrict_file.
    let backup_file = create_private_file(&path)?;
    drop(backup_file);
    let result = source.backup(DatabaseName::Main, &path, None);
    if let Err(error) = result {
        let _ = fs::remove_file(&path);
        return Err(format!("创建 SQLite 备份失败：{error}"));
    }
    restrict_file(&path)?;
    let size_bytes = fs::metadata(&path).map(|meta| meta.len()).unwrap_or(0);
    let created_at = backup_mtime_iso(&path);
    let kind = backup_kind(&name).to_string();
    Ok(BackupInfo {
        name,
        size_bytes,
        created_at,
        kind,
    })
}

pub fn create_backup(db_path: &Path) -> Result<BackupInfo, String> {
    create_backup_with_label(db_path, "backup")
}

pub fn delete_backup(db_path: &Path, backup_name: &str) -> Result<(), String> {
    let path = validate_backup_name(db_path, backup_name)?;
    fs::remove_file(&path).map_err(|error| format!("删除备份失败：{error}"))
}

fn validate_database_conn(conn: &Connection) -> Result<(), String> {
    let version: i64 = conn
        .query_row("PRAGMA user_version", [], |row| row.get(0))
        .map_err(sql_error)?;
    // Version 1 databases and exports predate Telegram media metadata. They
    // contain the same tables without library.telegram_media and are accepted
    // as legacy input so local backups and SQL exports keep working.
    if !matches!(version, 1 | 2) {
        return Err(format!("数据库版本不受支持（{version}）"));
    }
    let check: String = conn
        .query_row("PRAGMA quick_check", [], |row| row.get(0))
        .map_err(sql_error)?;
    if !check.eq_ignore_ascii_case("ok") {
        return Err(format!("数据库完整性检查失败：{check}"));
    }
    let mut stmt = conn
        .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
        .map_err(sql_error)?;
    let names: Vec<String> = stmt
        .query_map([], |row| row.get(0))
        .map_err(sql_error)?
        .collect::<rusqlite::Result<Vec<String>>>()
        .map_err(sql_error)?;
    let tables: HashSet<&str> = names.iter().map(String::as_str).collect();
    for (table, _) in TABLES {
        if !tables.contains(table) {
            return Err(format!("缺少数据表 {table}"));
        }
    }
    for name in &names {
        if !is_known_table(name) {
            return Err(format!("包含无法识别的数据表 {name}"));
        }
    }
    for (table, columns) in TABLES {
        let mut stmt = conn
            .prepare(&format!("PRAGMA table_info(\"{table}\")"))
            .map_err(sql_error)?;
        let present: HashSet<String> = stmt
            .query_map([], |row| row.get::<_, String>(1))
            .map_err(sql_error)?
            .collect::<rusqlite::Result<Vec<String>>>()
            .map_err(sql_error)?
            .into_iter()
            .collect();
        for column in *columns {
            if version == 1 && *table == "library" && *column == "telegram_media" {
                continue;
            }
            if !present.contains(*column) {
                return Err(format!("数据表 {table} 缺少字段 {column}"));
            }
        }
    }
    load_library_conn(conn).map_err(|error| format!("媒体库数据无效：{error}"))?;
    load_settings_conn(conn).map_err(|error| format!("设置数据无效：{error}"))?;
    load_downloads_conn(conn).map_err(|error| format!("下载记录无效：{error}"))?;
    let mut stmt = conn
        .prepare("SELECT value FROM app_state WHERE key IN (?1, ?2)")
        .map_err(sql_error)?;
    let values: Vec<String> = stmt
        .query_map(params![STATE_ACCESS, STATE_HIDDEN_VAULT], |row| row.get(0))
        .map_err(sql_error)?
        .collect::<rusqlite::Result<Vec<String>>>()
        .map_err(sql_error)?;
    for raw in values {
        serde_json::from_str::<serde_json::Value>(&raw)
            .map_err(|error| format!("访问状态数据无效：{error}"))?;
    }
    Ok(())
}

fn validate_database_file(path: &Path) -> Result<(), String> {
    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|error| format!("无法读取数据库文件：{error}"))?;
    conn.busy_timeout(Duration::from_secs(5))
        .map_err(sql_error)?;
    validate_database_conn(&conn)
}

fn replace_database_from_file(db_path: &Path, source: &Path) -> Result<(), String> {
    let mut conn = connect(db_path)?;
    conn.restore(DatabaseName::Main, source, None::<fn(Progress)>)
        .map_err(|error| format!("替换 SQLite 数据库失败：{error}"))?;
    Ok(())
}

fn replace_and_validate_database(
    db_path: &Path,
    source: &Path,
    safety_backup_name: &str,
) -> Result<(i64, i64), String> {
    let attempt = (|| -> Result<(i64, i64), String> {
        replace_database_from_file(db_path, source)?;
        let conn = connect(db_path)?;
        validate_database_conn(&conn)?;
        count_rows(&conn)
    })();
    match attempt {
        Ok(counts) => Ok(counts),
        Err(error) => {
            let safety_path = backup_directory(db_path)?.join(safety_backup_name);
            match replace_database_from_file(db_path, &safety_path) {
                Ok(()) => Err(format!(
                    "{error}；已自动回滚到操作前的数据（安全备份：{safety_backup_name}）"
                )),
                Err(rollback_error) => Err(format!(
                    "{error}；自动回滚失败：{rollback_error}（安全备份：{safety_backup_name}）"
                )),
            }
        }
    }
}

pub fn restore_backup(db_path: &Path, backup_name: &str) -> Result<RestoreResult, String> {
    let backup_path = validate_backup_name(db_path, backup_name)?;
    validate_database_file(&backup_path).map_err(|error| format!("无法恢复备份：{error}"))?;
    let safety = create_backup_with_label(db_path, "before-restore")?;
    let (library_count, download_count) =
        replace_and_validate_database(db_path, &backup_path, &safety.name)?;
    Ok(RestoreResult {
        backup_name: backup_name.to_string(),
        safety_backup_name: Some(safety.name),
        library_count,
        download_count,
    })
}

fn quote_identifier(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

fn write_sql_snapshot(conn: &Connection, writer: &mut dyn Write) -> Result<(), String> {
    let write_error = |error: std::io::Error| format!("写入 SQL 文件失败：{error}");
    writeln!(writer, "-- VV SQLite database export").map_err(write_error)?;
    writeln!(writer, "PRAGMA foreign_keys = OFF;").map_err(write_error)?;
    writeln!(writer, "BEGIN TRANSACTION;").map_err(write_error)?;
    writeln!(writer, "PRAGMA user_version = 2;").map_err(write_error)?;
    writeln!(writer, "{}", SCHEMA_SQL.trim()).map_err(write_error)?;
    for (table, columns) in TABLES {
        let quoted_table = quote_identifier(table);
        let quoted_columns = columns
            .iter()
            .map(|column| quote_identifier(column))
            .collect::<Vec<_>>()
            .join(", ");
        let select_columns = columns
            .iter()
            .map(|column| format!("quote({})", quote_identifier(column)))
            .collect::<Vec<_>>()
            .join(", ");
        let mut stmt = conn
            .prepare(&format!(
                "SELECT {select_columns} FROM {quoted_table} ORDER BY rowid"
            ))
            .map_err(sql_error)?;
        let mut rows = stmt.query([]).map_err(sql_error)?;
        while let Some(row) = rows.next().map_err(sql_error)? {
            let mut values = Vec::with_capacity(columns.len());
            for index in 0..columns.len() {
                let value: String = row.get(index).map_err(sql_error)?;
                values.push(value);
            }
            writeln!(
                writer,
                "INSERT INTO {quoted_table} ({quoted_columns}) VALUES ({});",
                values.join(", ")
            )
            .map_err(write_error)?;
        }
    }
    writeln!(writer, "COMMIT;").map_err(write_error)?;
    writeln!(writer, "PRAGMA foreign_keys = ON;").map_err(write_error)?;
    Ok(())
}

fn temporary_sibling(target: &Path) -> PathBuf {
    let name = target
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("vv-export");
    let sequence = TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
    target.with_file_name(format!(".{name}.{}.{}.tmp", std::process::id(), sequence))
}

pub fn export_sql(db_path: &Path, target: &Path) -> Result<SqlExportResult, String> {
    if target
        .extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| !ext.eq_ignore_ascii_case("sql"))
        .unwrap_or(true)
    {
        return Err("SQL 导出文件必须使用 .sql 扩展名".into());
    }
    if let (Ok(source), Ok(destination)) = (fs::canonicalize(db_path), fs::canonicalize(target)) {
        if source == destination {
            return Err("不能将 SQL 文件导出到正在使用的数据库文件".into());
        }
    }
    if let Some(parent) = target.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|error| format!("无法创建导出目录：{error}"))?;
        }
    }
    let temp = temporary_sibling(target);
    let result = (|| -> Result<SqlExportResult, String> {
        let file = create_private_file(&temp)?;
        let mut writer = BufWriter::new(file);
        let mut conn = connect(db_path)?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Deferred)
            .map_err(sql_error)?;
        write_sql_snapshot(&tx, &mut writer)?;
        tx.rollback().map_err(sql_error)?;
        writer
            .flush()
            .map_err(|error| format!("写入 SQL 文件失败：{error}"))?;
        drop(writer);
        #[cfg(windows)]
        if target.exists() {
            fs::remove_file(target).map_err(|error| format!("无法替换目标 SQL 文件：{error}"))?;
        }
        fs::rename(&temp, target).map_err(|error| format!("无法保存 SQL 导出文件：{error}"))?;
        restrict_file(target)?;
        let size_bytes = fs::metadata(target).map(|meta| meta.len()).unwrap_or(0);
        Ok(SqlExportResult {
            path: target.display().to_string(),
            size_bytes,
        })
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result
}

fn import_authorizer(context: AuthContext<'_>) -> Authorization {
    match context.action {
        AuthAction::CreateTable { table_name }
        | AuthAction::DropTable { table_name }
        | AuthAction::Insert { table_name }
        | AuthAction::Delete { table_name } => {
            // SQLite internally writes sqlite_master during CREATE/DROP TABLE.
            // Allow that bookkeeping while still rejecting unknown tables;
            // writable_schema remains denied, so SQL cannot edit it directly.
            if is_known_table(table_name) || is_schema_table(table_name) {
                Authorization::Allow
            } else {
                Authorization::Deny
            }
        }
        AuthAction::CreateIndex { table_name, .. }
        | AuthAction::Update { table_name, .. }
        | AuthAction::Read { table_name, .. } => {
            if is_known_table(table_name) || is_schema_table(table_name) {
                Authorization::Allow
            } else {
                Authorization::Deny
            }
        }
        AuthAction::Select
        | AuthAction::Transaction { .. }
        | AuthAction::Savepoint { .. }
        | AuthAction::Recursive => Authorization::Allow,
        AuthAction::Pragma { pragma_name, .. } => {
            if matches!(pragma_name, "user_version" | "foreign_keys") {
                Authorization::Allow
            } else {
                Authorization::Deny
            }
        }
        _ => Authorization::Deny,
    }
}

fn import_temp_path(db_path: &Path) -> PathBuf {
    let directory = db_path.parent().unwrap_or_else(|| Path::new("."));
    let sequence = TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
    directory.join(format!(
        ".vv-import-{}-{}.sqlite3",
        std::process::id(),
        sequence
    ))
}

pub fn import_sql(db_path: &Path, sql_path: &Path) -> Result<SqlImportResult, String> {
    if let (Ok(database), Ok(source)) = (fs::canonicalize(db_path), fs::canonicalize(sql_path)) {
        if database == source {
            return Err("不能导入正在使用的数据库文件，请选择 VV 导出的 .sql 文件".into());
        }
    }
    let sql =
        fs::read_to_string(sql_path).map_err(|error| format!("无法读取 SQL 文件：{error}"))?;
    if sql.trim().is_empty() {
        return Err("SQL 文件为空".into());
    }
    let temp = import_temp_path(db_path);
    let result = (|| -> Result<SqlImportResult, String> {
        let file = create_private_file(&temp)?;
        drop(file);
        let conn = Connection::open(&temp).map_err(sql_error)?;
        conn.busy_timeout(Duration::from_secs(5))
            .map_err(sql_error)?;
        conn.authorizer(Some(import_authorizer));
        let execution = conn.execute_batch(&sql);
        conn.authorizer(None::<fn(AuthContext<'_>) -> Authorization>);
        execution.map_err(|error| format!("SQL 文件不是有效的 VV 备份：{error}"))?;
        validate_database_conn(&conn)
            .map_err(|error| format!("SQL 文件不是有效的 VV 备份：{error}"))?;
        drop(conn);
        let safety = create_backup_with_label(db_path, "before-import")?;
        let (library_count, download_count) =
            replace_and_validate_database(db_path, &temp, &safety.name)?;
        Ok(SqlImportResult {
            safety_backup_name: Some(safety.name),
            library_count,
            download_count,
        })
    })();
    let _ = fs::remove_file(&temp);
    result
}

#[cfg(test)]
#[path = "db_tests.rs"]
mod tests;
