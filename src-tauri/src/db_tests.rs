use super::*;

use crate::models::{AppSettings, DownloadJob, MediaItem, TelegramMedia};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

struct TempDir(PathBuf);

impl TempDir {
    fn new(label: &str) -> Self {
        static SEQ: AtomicU64 = AtomicU64::new(0);
        let path = std::env::temp_dir().join(format!(
            "vv-db-test-{label}-{}-{}",
            std::process::id(),
            SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).unwrap();
        Self(path)
    }

    fn database(&self) -> PathBuf {
        self.0.join("vv.db")
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn json_value<T: serde::Serialize>(value: &T) -> Value {
    serde_json::to_value(value).unwrap()
}

fn write_json_file<T: serde::Serialize>(path: &Path, value: &T) {
    fs::write(path, serde_json::to_vec_pretty(value).unwrap()).unwrap();
}

fn has_meta(db: &Path, key: &str) -> bool {
    let conn = connect(db).unwrap();
    meta_get(&conn, key).unwrap().is_some()
}

fn sample_item(id: &str) -> MediaItem {
    MediaItem {
        id: id.into(),
        title: format!("标题 {id} — O'Reilly \"引号\"; 第二行\n😀"),
        source: "example".into(),
        source_url: format!("https://example.test/v/{id}?a=1&b=2"),
        playback_url: Some(format!("https://media.example.test/{id}.m3u8")),
        download_url: Some(format!("https://media.example.test/{id}.mp4")),
        cover_url: Some(format!("https://img.example.test/{id}.jpg")),
        images: vec![
            format!("https://img.example.test/{id}/1.jpg"),
            "https://img.example.test/2.jpg".into(),
        ],
        author: Some(format!("作者 {id}")),
        performers: vec!["演员甲".into(), format!("Actor {id}")],
        tags: vec!["标签".into(), "tag ' one".into()],
        description: Some(format!("简介：{id}。\n第二行 \"引号\"")),
        duration_sec: Some(123.456),
        year: Some(2024),
        added_at: "2026-12-01T00:00:00.000Z".into(),
        updated_at: "2026-12-02T00:00:00.000Z".into(),
        local_path: Some(format!("/tmp/媒体/{id}.mp4")),
        file_name: Some(format!("{id}.mp4")),
        favorite: id.ends_with("one"),
        last_viewed_at: Some("2026-12-03T00:00:00.000Z".into()),
        telegram_media: None,
    }
}

fn minimal_item(id: &str) -> MediaItem {
    let mut item = sample_item(id);
    item.playback_url = None;
    item.download_url = None;
    item.cover_url = None;
    item.images.clear();
    item.author = None;
    item.performers.clear();
    item.tags.clear();
    item.description = None;
    item.duration_sec = None;
    item.year = None;
    item.local_path = None;
    item.file_name = None;
    item.favorite = false;
    item.last_viewed_at = None;
    item
}

fn sample_settings() -> AppSettings {
    AppSettings {
        proxy_mode: "manual".into(),
        proxy_url: "http://127.0.0.1:8080".into(),
        proxy_rules: HashMap::from([("youtube".to_string(), "http://127.0.0.1:8081".to_string())]),
        download_dir: "/tmp/vv 下载".into(),
        resolver_url: "https://resolver.example.test/".into(),
        x_ytdlp_path: "/opt/yt-dlp".into(),
        x_ffmpeg_path: "/opt/ffmpeg".into(),
        auto_resolve_on_import: false,
        video_load_mode: "detail".into(),
        auto_check_updates: false,
        auto_lock_minutes: 0,
        lan_server_enabled: true,
        lan_server_port: 65535,
    }
}

fn sample_download(id: &str) -> DownloadJob {
    DownloadJob {
        id: id.into(),
        item_id: Some(format!("item-{id}")),
        url: "https://example.test/video?id=1&part=2".into(),
        suggested_name: "我的 视频.mp4".into(),
        source: "example".into(),
        kind: "video".into(),
        status: "completed".into(),
        bytes_downloaded: 1024,
        total_bytes: Some(2048),
        speed_bps: 12.5,
        dest_path: Some("/tmp/我的 视频.mp4".into()),
        error: Some("第一行\n'quoted'".into()),
        created_at: "2026-12-04T00:00:00.000Z".into(),
        updated_at: "2026-12-05T00:00:00.000Z".into(),
    }
}

fn access_state() -> Value {
    json!({
        "version": 1,
        "passwordHash": "$argon2id$v=19$m=19456,t=2,p=1$c2FsdA$hash"
    })
}

fn vault_state() -> Value {
    json!({
        "version": 1,
        "password": {"salt": "salt==", "nonce": "nonce==", "wrappedKey": "wrapped=="},
        "recovery": {"salt": "salt2==", "nonce": "nonce2==", "wrappedKey": "wrapped2=="},
        "payload": {"nonce": "payloadnonce", "ciphertext": "ciphertext=="}
    })
}

#[test]
fn library_settings_and_downloads_roundtrip() {
    let tmp = TempDir::new("roundtrip");
    let db = tmp.database();
    assert!(load_library(&db).unwrap().is_none());
    assert_eq!(
        json_value(&load_settings(&db).unwrap()),
        json_value(&AppSettings::default())
    );
    assert!(load_downloads(&db).unwrap().is_empty());
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(
            fs::metadata(&db).unwrap().permissions().mode() & 0o777,
            0o600
        );
    }

    let mut items = vec![sample_item("one"), minimal_item("two")];
    items[0].telegram_media = Some(TelegramMedia {
        kind: "video".into(),
        file_name: Some("clip.mp4".into()),
        mime_type: Some("video/mp4".into()),
        size: Some(4096),
        duration_sec: Some(12.5),
        width: Some(1280),
        height: Some(720),
    });
    save_library(&db, &items).unwrap();
    let loaded = load_library(&db).unwrap().unwrap();
    assert_eq!(json_value(&loaded), json_value(&items));
    assert!(loaded[0].favorite);
    assert!(loaded[1].last_viewed_at.is_none());

    let settings = sample_settings();
    save_settings(&db, &settings).unwrap();
    assert_eq!(
        json_value(&load_settings(&db).unwrap()),
        json_value(&settings)
    );

    let jobs = vec![sample_download("first"), sample_download("second")];
    save_downloads(&db, &jobs).unwrap();
    let loaded = load_downloads(&db).unwrap();
    assert_eq!(json_value(&loaded), json_value(&jobs));
    assert_eq!(loaded[0].bytes_downloaded, 1024);
    assert_eq!(loaded[0].total_bytes, Some(2048));
    assert_eq!(loaded[0].speed_bps, 12.5);

    save_settings(&db, &AppSettings::default()).unwrap();
    save_downloads(&db, &[]).unwrap();
    assert_eq!(
        json_value(&load_settings(&db).unwrap()),
        json_value(&AppSettings::default())
    );
    assert!(load_downloads(&db).unwrap().is_empty());

    // An explicitly saved empty library is initialized; it must not fall back
    // to the first-run demo content.
    save_library(&db, &[]).unwrap();
    assert!(load_library(&db).unwrap().unwrap().is_empty());
}

#[test]
fn version_one_database_adds_telegram_media_without_losing_items() {
    let tmp = TempDir::new("v1-schema");
    let db = tmp.database();
    let original = sample_item("legacy-one");
    save_library(&db, std::slice::from_ref(&original)).unwrap();
    {
        let conn = rusqlite::Connection::open(&db).unwrap();
        conn.execute_batch(
            "ALTER TABLE library DROP COLUMN telegram_media; PRAGMA user_version = 1;",
        )
        .unwrap();
    }

    let conn = connect(&db).unwrap();
    let version: u32 = conn
        .query_row("PRAGMA user_version", [], |row| row.get(0))
        .unwrap();
    assert_eq!(version, 2);
    assert!(table_has_column(&conn, "library", "telegram_media").unwrap());
    assert_eq!(
        json_value(&load_library(&db).unwrap().unwrap()),
        json_value(&[original])
    );
}

#[test]
fn app_state_roundtrip_and_overwrite() {
    let tmp = TempDir::new("app-state");
    let db = tmp.database();
    assert!(load_app_state::<Value>(&db, STATE_ACCESS)
        .unwrap()
        .is_none());
    assert!(load_app_state::<Value>(&db, STATE_HIDDEN_VAULT)
        .unwrap()
        .is_none());

    let access = access_state();
    let vault = vault_state();
    save_app_state(&db, STATE_ACCESS, &access).unwrap();
    save_app_state(&db, STATE_HIDDEN_VAULT, &vault).unwrap();
    assert_eq!(
        json_value(&load_app_state::<Value>(&db, STATE_ACCESS).unwrap().unwrap()),
        access
    );
    assert_eq!(
        json_value(
            &load_app_state::<Value>(&db, STATE_HIDDEN_VAULT)
                .unwrap()
                .unwrap()
        ),
        vault
    );

    let replacement = json!({"version": 1, "passwordHash": "replacement"});
    save_app_state(&db, STATE_ACCESS, &replacement).unwrap();
    assert_eq!(
        json_value(&load_app_state::<Value>(&db, STATE_ACCESS).unwrap().unwrap()),
        replacement
    );
    assert_eq!(
        json_value(
            &load_app_state::<Value>(&db, STATE_HIDDEN_VAULT)
                .unwrap()
                .unwrap()
        ),
        vault
    );

    let conn = connect(&db).unwrap();
    conn.execute(
        "UPDATE app_state SET value = 'not json' WHERE key = ?1",
        [STATE_ACCESS],
    )
    .unwrap();
    let error = load_app_state::<Value>(&db, STATE_ACCESS).unwrap_err();
    assert!(error.contains("本地数据库中的 access 状态损坏"));
}

fn write_legacy_media_library(path: &Path, items: &[MediaItem]) -> Vec<Value> {
    // Data written by the pre-SQLite app did not contain the favorite/viewed
    // fields; serde defaults must keep those files readable during migration.
    let mut legacy = json_value(&items);
    for item in legacy.as_array_mut().unwrap() {
        let object = item.as_object_mut().unwrap();
        object.remove("favorite");
        object.remove("lastViewedAt");
    }
    write_json_file(path, &legacy);
    legacy.as_array().unwrap().clone()
}

#[test]
fn legacy_json_migration_imports_everything_once() {
    let tmp = TempDir::new("legacy-migration");
    let db = tmp.database();
    let data_dir = &tmp.0;
    let items = vec![sample_item("legacy-one"), sample_item("legacy-two")];
    let legacy_library = write_legacy_media_library(&data_dir.join("library.json"), &items);
    let expected_items: Vec<MediaItem> =
        serde_json::from_value(Value::Array(legacy_library)).unwrap();
    assert!(expected_items
        .iter()
        .all(|item| !item.favorite && item.last_viewed_at.is_none()));

    let settings = sample_settings();
    let jobs = vec![sample_download("legacy-download")];
    let access = access_state();
    let vault = vault_state();
    write_json_file(&data_dir.join("settings.json"), &settings);
    write_json_file(&data_dir.join("downloads.json"), &jobs);
    write_json_file(&data_dir.join("access.json"), &access);
    write_json_file(&data_dir.join("hidden_vault.json"), &vault);
    let original_library_bytes = fs::read(data_dir.join("library.json")).unwrap();

    assert!(migrate_legacy_json(&db, data_dir).unwrap());
    assert_eq!(
        json_value(&load_library(&db).unwrap().unwrap()),
        json_value(&expected_items)
    );
    assert_eq!(
        json_value(&load_settings(&db).unwrap()),
        json_value(&settings)
    );
    assert_eq!(json_value(&load_downloads(&db).unwrap()), json_value(&jobs));
    assert_eq!(
        json_value(&load_app_state::<Value>(&db, STATE_ACCESS).unwrap().unwrap()),
        access
    );
    assert_eq!(
        json_value(
            &load_app_state::<Value>(&db, STATE_HIDDEN_VAULT)
                .unwrap()
                .unwrap()
        ),
        vault
    );
    assert!(has_meta(&db, "legacy_imported"));
    assert!(has_meta(&db, "library_initialized"));
    assert_eq!(
        fs::read(data_dir.join("library.json")).unwrap(),
        original_library_bytes
    );
    for name in [
        "library.json",
        "settings.json",
        "downloads.json",
        "access.json",
        "hidden_vault.json",
    ] {
        assert!(data_dir.join(name).is_file(), "{name} should be retained");
    }

    // The migration is one-shot. Later saves and restarts must not re-import
    // the old snapshot over fresh SQLite data.
    assert!(!migrate_legacy_json(&db, data_dir).unwrap());
    save_library(&db, &[]).unwrap();
    assert!(!migrate_legacy_json(&db, data_dir).unwrap());
    assert!(load_library(&db).unwrap().unwrap().is_empty());
}

#[test]
fn corrupt_legacy_file_does_not_partially_migrate_and_is_retryable() {
    let tmp = TempDir::new("legacy-corrupt");
    let db = tmp.database();
    let data_dir = &tmp.0;
    let items = vec![sample_item("one")];
    write_json_file(&data_dir.join("library.json"), &items);
    fs::write(data_dir.join("settings.json"), b"not json").unwrap();

    let error = migrate_legacy_json(&db, data_dir).unwrap_err();
    assert!(error.contains("迁移旧版设置失败，原数据未改动"));
    assert!(load_library(&db).unwrap().is_none());
    assert!(!has_meta(&db, "legacy_imported"));
    assert!(!has_meta(&db, "library_initialized"));
    assert_eq!(
        fs::read(data_dir.join("settings.json")).unwrap(),
        b"not json"
    );
    assert!(data_dir.join("library.json").is_file());

    let settings = sample_settings();
    write_json_file(&data_dir.join("settings.json"), &settings);
    assert!(migrate_legacy_json(&db, data_dir).unwrap());
    assert_eq!(
        json_value(&load_library(&db).unwrap().unwrap()),
        json_value(&items)
    );
    assert_eq!(
        json_value(&load_settings(&db).unwrap()),
        json_value(&settings)
    );
}

#[test]
fn legacy_migration_never_overwrites_an_initialized_database() {
    let tmp = TempDir::new("legacy-initialized");
    let db = tmp.database();
    let data_dir = &tmp.0;
    let current = vec![sample_item("current")];
    save_library(&db, &current).unwrap();
    let old_items = vec![sample_item("old")];
    write_json_file(&data_dir.join("library.json"), &old_items);
    let old_settings = sample_settings();
    write_json_file(&data_dir.join("settings.json"), &old_settings);
    write_json_file(&data_dir.join("downloads.json"), &[sample_download("old")]);

    assert!(!migrate_legacy_json(&db, data_dir).unwrap());
    assert_eq!(
        json_value(&load_library(&db).unwrap().unwrap()),
        json_value(&current)
    );
    assert_eq!(
        json_value(&load_settings(&db).unwrap()),
        json_value(&AppSettings::default())
    );
    assert!(load_downloads(&db).unwrap().is_empty());
    assert!(has_meta(&db, "legacy_imported"));
    assert!(data_dir.join("library.json").is_file());
}

#[test]
fn legacy_migration_without_legacy_files_is_a_noop() {
    let tmp = TempDir::new("legacy-none");
    let db = tmp.database();
    assert!(!migrate_legacy_json(&db, &tmp.0).unwrap());
    assert!(load_library(&db).unwrap().is_none());
    assert!(!has_meta(&db, "legacy_imported"));
}

#[test]
fn backup_restore_and_delete_roundtrip() {
    let tmp = TempDir::new("backup");
    let db = tmp.database();
    let mut items = vec![sample_item("one"), minimal_item("two")];
    items[0].telegram_media = Some(TelegramMedia {
        kind: "photo".into(),
        file_name: Some("image.jpg".into()),
        mime_type: Some("image/jpeg".into()),
        size: Some(2048),
        duration_sec: None,
        width: Some(1280),
        height: Some(1280),
    });
    let jobs = vec![sample_download("job")];
    save_library(&db, &items).unwrap();
    save_downloads(&db, &jobs).unwrap();

    let first = create_backup(&db).unwrap();
    assert!(first.name.starts_with("vv-backup-"));
    assert!(first.name.ends_with(".sqlite3"));
    assert_eq!(first.kind, "manual");
    let first_path = tmp.0.join(BACKUP_DIR).join(&first.name);
    assert!(first_path.is_file());
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(
            fs::metadata(&first_path).unwrap().permissions().mode() & 0o777,
            0o600
        );
        assert_eq!(
            fs::metadata(tmp.0.join(BACKUP_DIR))
                .unwrap()
                .permissions()
                .mode()
                & 0o777,
            0o700
        );
    }
    let second = create_backup(&db).unwrap();
    assert_ne!(first.name, second.name);
    let backups = list_backups(&db).unwrap();
    assert_eq!(backups.len(), 2);
    assert!(backups.iter().any(|backup| backup.name == first.name));
    assert!(backups.iter().any(|backup| backup.name == second.name));
    assert!(backups.iter().all(|backup| backup.kind == "manual"));

    save_library(&db, &[]).unwrap();
    let restored = restore_backup(&db, &first.name).unwrap();
    assert_eq!(restored.backup_name, first.name);
    assert_eq!(restored.library_count, 2);
    assert_eq!(restored.download_count, 1);
    assert_eq!(
        json_value(&load_library(&db).unwrap().unwrap()),
        json_value(&items)
    );
    assert_eq!(json_value(&load_downloads(&db).unwrap()), json_value(&jobs));

    let safety_name = restored.safety_backup_name.expect("safety backup name");
    assert!(safety_name.starts_with("vv-before-restore-"));
    let safety_path = tmp.0.join(BACKUP_DIR).join(&safety_name);
    assert!(safety_path.is_file());
    assert!(load_library(&safety_path).unwrap().unwrap().is_empty());
    let backups = list_backups(&db).unwrap();
    assert!(backups
        .iter()
        .any(|backup| backup.name == safety_name && backup.kind == "before-restore"));

    delete_backup(&db, &second.name).unwrap();
    assert!(!second.name.is_empty());
    assert!(list_backups(&db)
        .unwrap()
        .iter()
        .all(|b| b.name != second.name));
    for name in [
        "",
        "../vv-backup-outside.sqlite3",
        "vv-backup.txt",
        "vv-backup-other",
    ] {
        assert!(
            delete_backup(&db, name).is_err(),
            "{name} should be rejected"
        );
    }
    assert!(delete_backup(&db, &first.name).is_ok());
    assert!(list_backups(&db)
        .unwrap()
        .iter()
        .all(|b| b.name != first.name));
}

#[test]
fn restoring_an_invalid_backup_does_not_touch_the_database() {
    let tmp = TempDir::new("bad-backup");
    let db = tmp.database();
    let items = vec![sample_item("keep")];
    save_library(&db, &items).unwrap();
    let backups = tmp.0.join(BACKUP_DIR);
    fs::create_dir_all(&backups).unwrap();
    fs::write(
        backups.join("vv-backup-broken.sqlite3"),
        b"this is not sqlite",
    )
    .unwrap();

    let error = restore_backup(&db, "vv-backup-broken.sqlite3").unwrap_err();
    assert!(error.contains("无法恢复备份"));
    assert_eq!(
        json_value(&load_library(&db).unwrap().unwrap()),
        json_value(&items)
    );
    assert_eq!(list_backups(&db).unwrap().len(), 1);
    assert!(restore_backup(&db, "../outside.sqlite3").is_err());
}

#[test]
fn sql_export_import_roundtrip_quotes_text_and_preserves_all_tables() {
    let tmp = TempDir::new("sql-roundtrip");
    let db = tmp.database();
    let mut items = vec![sample_item("one"), minimal_item("two")];
    items[0].telegram_media = Some(TelegramMedia {
        kind: "audio".into(),
        file_name: Some("voice.ogg".into()),
        mime_type: Some("audio/ogg".into()),
        size: Some(8192),
        duration_sec: Some(32.0),
        width: None,
        height: None,
    });
    let settings = sample_settings();
    let jobs = vec![sample_download("job")];
    let access = access_state();
    let vault = vault_state();
    save_library(&db, &items).unwrap();
    save_settings(&db, &settings).unwrap();
    save_downloads(&db, &jobs).unwrap();
    save_app_state(&db, STATE_ACCESS, &access).unwrap();
    save_app_state(&db, STATE_HIDDEN_VAULT, &vault).unwrap();

    let sql_path = tmp.0.join("导出 文件夹").join("vv export.sql");
    let exported = export_sql(&db, &sql_path).unwrap();
    assert_eq!(Path::new(&exported.path), sql_path.as_path());
    assert_eq!(exported.size_bytes, fs::metadata(&sql_path).unwrap().len());
    let text = fs::read_to_string(&sql_path).unwrap();
    assert!(text.starts_with("-- VV SQLite database export\n"));
    for needle in [
        "PRAGMA foreign_keys = OFF;",
        "BEGIN TRANSACTION;",
        "PRAGMA user_version = 2;",
        "CREATE TABLE IF NOT EXISTS library",
        "INSERT INTO \"library\"",
        "INSERT INTO \"settings\"",
        "INSERT INTO \"downloads\"",
        "INSERT INTO \"app_state\"",
        "COMMIT;",
    ] {
        assert!(text.contains(needle), "export is missing {needle}");
    }
    assert!(text.contains("O''Reilly"));
    assert!(text.contains("标题 one"));
    assert!(text.contains("另一行") || text.contains("我的 视频"));
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(
            fs::metadata(&sql_path).unwrap().permissions().mode() & 0o777,
            0o600
        );
    }

    // Change every table before importing, so the assertions prove the import
    // replaced the whole database rather than leaving current rows behind.
    save_library(&db, &[]).unwrap();
    save_settings(&db, &AppSettings::default()).unwrap();
    save_downloads(&db, &[]).unwrap();
    save_app_state(
        &db,
        STATE_ACCESS,
        &json!({"version": 1, "passwordHash": "changed"}),
    )
    .unwrap();
    save_app_state(
        &db,
        STATE_HIDDEN_VAULT,
        &json!({"version": 1, "payload": "changed"}),
    )
    .unwrap();

    let imported = import_sql(&db, &sql_path).unwrap();
    assert_eq!(imported.library_count, 2);
    assert_eq!(imported.download_count, 1);
    assert_eq!(
        json_value(&load_library(&db).unwrap().unwrap()),
        json_value(&items)
    );
    assert_eq!(
        json_value(&load_settings(&db).unwrap()),
        json_value(&settings)
    );
    assert_eq!(json_value(&load_downloads(&db).unwrap()), json_value(&jobs));
    assert_eq!(
        json_value(&load_app_state::<Value>(&db, STATE_ACCESS).unwrap().unwrap()),
        access
    );
    assert_eq!(
        json_value(
            &load_app_state::<Value>(&db, STATE_HIDDEN_VAULT)
                .unwrap()
                .unwrap()
        ),
        vault
    );

    let safety_name = imported.safety_backup_name.expect("safety backup name");
    assert!(safety_name.starts_with("vv-before-import-"));
    let safety_path = tmp.0.join(BACKUP_DIR).join(&safety_name);
    assert!(safety_path.is_file());
    assert!(load_library(&safety_path).unwrap().unwrap().is_empty());
    assert_eq!(
        json_value(&load_settings(&safety_path).unwrap()),
        json_value(&AppSettings::default())
    );
    assert_eq!(
        load_app_state::<Value>(&safety_path, STATE_ACCESS)
            .unwrap()
            .unwrap(),
        json!({"version": 1, "passwordHash": "changed"})
    );
    assert!(list_backups(&db)
        .unwrap()
        .iter()
        .any(|backup| backup.name == safety_name && backup.kind == "before-import"));

    // Importing the same standard SQL dump again is harmless and valid.
    let again = import_sql(&db, &sql_path).unwrap();
    assert_eq!(again.library_count, 2);
    assert_eq!(again.download_count, 1);
    assert_ne!(
        again.safety_backup_name.as_deref(),
        Some(safety_name.as_str())
    );
}

#[test]
fn export_requires_sql_extension_and_does_not_leave_a_file_on_error() {
    let tmp = TempDir::new("sql-extension");
    let db = tmp.database();
    save_library(&db, &[sample_item("one")]).unwrap();
    let target = tmp.0.join("dump.txt");
    let error = export_sql(&db, &target).unwrap_err();
    assert!(error.contains("必须使用 .sql 扩展名"));
    assert!(!target.exists());

    let upper = tmp.0.join("dump.SQL");
    assert!(export_sql(&db, &upper).is_ok());
    assert!(upper.is_file());
}

#[test]
fn invalid_or_unsafe_sql_is_rejected_without_replacing_current_data() {
    let tmp = TempDir::new("sql-invalid");
    let db = tmp.database();
    let items = vec![sample_item("current")];
    let settings = sample_settings();
    let jobs = vec![sample_download("current")];
    save_library(&db, &items).unwrap();
    save_settings(&db, &settings).unwrap();
    save_downloads(&db, &jobs).unwrap();
    save_app_state(&db, STATE_ACCESS, &access_state()).unwrap();
    let sql_path = tmp.0.join("bad.sql");
    let assert_current = |label: &str| {
        assert_eq!(
            json_value(&load_library(&db).unwrap().unwrap()),
            json_value(&items),
            "{label}: library changed"
        );
        assert_eq!(
            json_value(&load_settings(&db).unwrap()),
            json_value(&settings),
            "{label}: settings changed"
        );
        assert_eq!(
            json_value(&load_downloads(&db).unwrap()),
            json_value(&jobs),
            "{label}: downloads changed"
        );
        assert_eq!(
            load_app_state::<Value>(&db, STATE_ACCESS).unwrap().unwrap(),
            access_state(),
            "{label}: access state changed"
        );
    };

    fs::write(&sql_path, " \n\t").unwrap();
    let error = import_sql(&db, &sql_path).unwrap_err();
    assert!(error.contains("SQL 文件为空"));
    assert_current("empty");

    fs::write(&sql_path, "this is not a SQLite dump;").unwrap();
    let error = import_sql(&db, &sql_path).unwrap_err();
    assert!(error.contains("不是有效的 VV 备份"));
    assert_current("garbage");

    let unsupported = format!("PRAGMA user_version = 3;\n{SCHEMA_SQL}");
    fs::write(&sql_path, unsupported).unwrap();
    let error = import_sql(&db, &sql_path).unwrap_err();
    assert!(error.contains("版本不受支持（3）"));
    assert_current("version");

    let missing_fields = "PRAGMA user_version = 1;\nCREATE TABLE library (id TEXT);\n";
    fs::write(&sql_path, missing_fields).unwrap();
    let error = import_sql(&db, &sql_path).unwrap_err();
    assert!(error.contains("缺少数据表") || error.contains("缺少字段"));
    assert_current("missing tables");

    let bad_state = format!(
        "PRAGMA user_version = 1;\n{SCHEMA_SQL}\nINSERT INTO app_state (key, value) VALUES ('access', 'not json');"
    );
    fs::write(&sql_path, bad_state).unwrap();
    let error = import_sql(&db, &sql_path).unwrap_err();
    assert!(error.contains("访问状态数据无效"));
    assert_current("bad state");

    let evil = tmp.0.join("evil.sqlite3");
    let attach = format!(
        "ATTACH DATABASE '{}' AS evil;\nCREATE TABLE evil.pwned (x TEXT);",
        evil.to_string_lossy().replace('\'', "''")
    );
    fs::write(&sql_path, attach).unwrap();
    let error = import_sql(&db, &sql_path).unwrap_err();
    assert!(error.contains("不是有效的 VV 备份"));
    assert!(!evil.exists());
    assert_current("attach");

    // Every rejection happened before a safety backup was created and before
    // the live database was replaced.
    assert!(list_backups(&db).unwrap().is_empty());
    let leftovers: Vec<String> = fs::read_dir(&tmp.0)
        .unwrap()
        .filter_map(|entry| entry.ok())
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .filter(|name| name.starts_with(".vv-import-"))
        .collect();
    assert!(
        leftovers.is_empty(),
        "temporary import files left behind: {leftovers:?}"
    );
}

#[test]
fn failed_live_database_replacement_restores_the_safety_backup() {
    let tmp = TempDir::new("restore-rollback");
    let db = tmp.database();
    let items = vec![sample_item("before")];
    save_library(&db, &items).unwrap();
    let safety = create_backup_with_label(&db, "before-restore").unwrap();
    // Make a second change after the safety snapshot so the rollback is
    // observable, then attempt a replacement from a corrupt source file.
    save_library(&db, &[sample_item("after-safety")]).unwrap();
    let corrupt = tmp.0.join("corrupt.sqlite3");
    fs::write(&corrupt, b"not a sqlite database").unwrap();
    let error = replace_and_validate_database(&db, &corrupt, &safety.name).unwrap_err();
    assert!(error.contains("已自动回滚到操作前的数据"), "{error}");
    assert!(error.contains(&safety.name), "{error}");
    assert_eq!(
        json_value(&load_library(&db).unwrap().unwrap()),
        json_value(&items)
    );
}
