use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use chrono::{SecondsFormat, Utc};
use librqbit::{
    AddTorrent, AddTorrentOptions, AddTorrentResponse, ConnectionOptions, DhtSessionConfig,
    ListOnlyResponse, ListenerMode, ListenerOptions, PeerConnectionOptions, Session,
    SessionOptions,
};
use reqwest::header::CONTENT_TYPE;
use tauri::{AppHandle, Emitter, Manager};
use tokio::fs::{self, File, OpenOptions};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::sync::{oneshot, Mutex, RwLock};
use tokio::task::JoinHandle;
use uuid::Uuid;

use crate::models::{AppSettings, DownloadJob, DownloadRequest, MagnetContent, MagnetFile};
use crate::network::build_client;
use crate::resolver::parse_magnet;

pub const DOWNLOAD_EVENT: &str = "download://update";
const PROGRESS_INTERVAL: Duration = Duration::from_millis(240);
const PERSIST_INTERVAL: Duration = Duration::from_secs(1);
const HLS_DOWNLOAD_UNSUPPORTED: &str =
    "HLS 播放列表（.m3u8）不支持直接下载，请保留在线播放；VV 不会把分片自动合并为单文件。";
const MAGNET_METADATA_TIMEOUT: Duration = Duration::from_secs(60);
/// librqbit defaults to a 10 second peer read timeout. A slow seed can pause
/// between blocks for much longer, and reconnecting restarts the transfer of
/// a piece that has not been verified yet. Keep the connection alive longer.
const MAGNET_PEER_CONNECT_TIMEOUT: Duration = Duration::from_secs(20);
const MAGNET_PEER_READ_TIMEOUT: Duration = Duration::from_secs(180);
const MAGNET_PEER_KEEP_ALIVE_INTERVAL: Duration = Duration::from_secs(20);
/// librqbit defaults to 128 peers per torrent. On busy swarms the handshake
/// queue fills all of those slots, leaving only a handful of live connections.
/// Raising the cap turns many queued attempts into useful parallel transfers.
const MAGNET_PEER_LIMIT: usize = 256;
/// Allow a deeper per-peer request pipeline instead of the 128-chunk default.
const MAGNET_MAX_REQUEST_WINDOW: usize = 512;
/// Tracker responses commonly ask clients to wait 30 minutes before the next
/// announce. Refresh more often so peers that arrive later are still found.
const MAGNET_TRACKER_REFRESH_INTERVAL: Duration = Duration::from_secs(120);
/// Real IPv4 DHT bootstrap addresses. When macOS routes all traffic through
/// a VPN tunnel, the system resolver often returns fake tunnel addresses for
/// the bootstrap hostnames. Binding DHT to the physical interface and passing
/// these IPs lets the VPN-bound machine find peers again.
const VPN_DHT_BOOTSTRAP_ADDRS: &[&str] = &[
    "87.98.162.88:6881",
    "212.129.33.59:6881",
    "185.157.221.247:25401",
    "199.59.149.202:25401",
    "52.72.53.129:6881",
    "52.72.45.48:6881",
    "108.160.165.189:6881",
    "66.220.149.18:6881",
    "54.156.25.148:6881",
];
/// Public DHT routers beyond librqbit's two built-in bootstrap hosts. When no
/// VPN tunnel is active we can use these hostnames and let the system resolver
/// pick fresh addresses; the VPN path uses the fixed IP list above.
const PUBLIC_DHT_BOOTSTRAP_ADDRS: &[&str] = &[
    "dht.transmissionbt.com:6881",
    "dht.libtorrent.org:25401",
    "router.bittorrent.com:6881",
    "router.utorrent.com:6881",
    "dht.aelitis.com:6881",
];
/// Public trackers added to magnets that do not carry any tr= parameter.
/// DHT alone can be slow or blocked; tracker announcements only need the
/// info-hash, so they can supply peers before the metadata has been fetched.
const PUBLIC_MAGNET_TRACKERS: &[&str] = &[
    // UDP entries from ngosang/trackerslist's curated `trackers_best.txt`.
    // They cover a separate transport and often have much lower announce
    // latency than the HTTP/HTTPS trackers below.
    "udp://tracker.opentrackr.org:1337/announce",
    "udp://open.stealth.si:80/announce",
    "udp://tracker.torrent.eu.org:451/announce",
    "udp://open.demonii.com:1337/announce",
    "udp://exodus.desync.com:6969/announce",
    "udp://tracker.qu.ax:6969/announce",
    "udp://tracker.theoks.net:6969/announce",
    "udp://tracker-udp.gbitt.info:80/announce",
    "udp://tracker.startwork.cv:1337/announce",
    "udp://tracker.bittor.pw:1337/announce",
    "udp://tracker.corpscorp.online:80/announce",
    "udp://tracker2.dler.org:80/announce",
    "udp://tracker.dler.org:6969/announce",
    "udp://tracker.ixuexi.click:6969/announce",
    "udp://tracker.edkj.club:6969/announce",
    "udp://tracker.t-rb.org:6969/announce",
    "udp://explodie.org:6969/announce",
    "http://tracker.opentrackr.org:1337/announce",
    "http://open.tracker.cl:1337/announce",
    "http://tracker.qu.ax:6969/announce",
    "http://tracker2.dler.org:80/announce",
    "http://tracker.dler.org:6969/announce",
    "http://tracker.dler.com:6969/announce",
    "http://tracker.edkj.club:6969/announce",
    "http://tracker.renfei.net:8080/announce",
    "http://t.overflow.biz:6969/announce",
    "http://004430.xyz:80/announce",
    "http://tracker.mywaifu.best:6969/announce",
    "http://tracker.bittor.pw:1337/announce",
    "http://tracker.zhuqiy.dgj055.icu:80/announce",
    "http://tracker.okade.pro:1337/announce",
    "http://tracker.2550505.my:80/announce",
    "http://tracker.23794.top:6969/announce",
    "http://tr.nyacat.pw:80/announce",
    "http://tr.highstar.shop:80/announce",
    "http://opentracker.lain.moscow:6969/announce",
    "http://1337.abcvg.info:80/announce",
    "https://tracker.aburaya.live:443/announce",
    "https://track3r.site:443/announce",
    "https://t1.hloli.org:443/announce",
    "https://tracker.pmman.tech:443/announce",
    "https://ht.therarbg.to:443/announce",
    "https://tracker.nekomi.cn:443/announce",
    "https://004430.xyz:443/announce",
    "https://tracker.gcrenwp.top:443/announce",
    "https://tracker.7471.top:443/announce",
    "https://tracker.zhuqiy.com:443/announce",
    "https://open.ftorrent.com:443/announce",
    "https://tracker.foreverpirates.co:443/announce",
    "https://tr.nyacat.pw:443/announce",
    "https://t.213891.xyz:443/announce",
];

pub struct DownloadState {
    jobs: RwLock<HashMap<String, DownloadJob>>,
    tasks: Mutex<HashMap<String, JoinHandle<()>>>,
    last_persist: Mutex<Instant>,
    persist_guard: Mutex<()>,
    /// Serializes queue replacement with start/cancel/remove. Worker progress
    /// updates are guarded by `jobs` itself and do not take this lock.
    lifecycle: Mutex<()>,
}

impl DownloadState {
    /// Load the persisted queue. Work that was active when the previous
    /// process stopped cannot be resumed safely, so it is marked failed with
    /// an explicit retry hint and its reserved/temporary files are removed.
    pub fn load(app: &AppHandle) -> Self {
        let mut jobs: HashMap<String, DownloadJob> = HashMap::new();
        let mut changed = false;
        match crate::database_path(app).and_then(|path| crate::db::load_downloads(&path)) {
            Ok(list) => {
                for mut job in list {
                    if is_active(&job.status) {
                        cleanup_active_artifacts_for(&job);
                        job.status = "failed".into();
                        job.speed_bps = 0.0;
                        job.error = Some("应用重启，下载已中断，请重试。".into());
                        job.updated_at = now_iso();
                        changed = true;
                    }
                    jobs.insert(job.id.clone(), job);
                }
            }
            Err(error) => {
                eprintln!("[vv] failed to load download queue: {error}");
            }
        }
        if changed {
            if let Ok(path) = crate::database_path(app) {
                let mut list: Vec<DownloadJob> = jobs.values().cloned().collect();
                list.sort_by(|a, b| b.created_at.cmp(&a.created_at));
                if let Err(error) = crate::db::save_downloads(&path, &list) {
                    eprintln!("[vv] failed to persist queue after recovery: {error}");
                }
            }
        }
        Self {
            jobs: RwLock::new(jobs),
            tasks: Mutex::new(HashMap::new()),
            last_persist: Mutex::new(Instant::now() - PERSIST_INTERVAL),
            persist_guard: Mutex::new(()),
            lifecycle: Mutex::new(()),
        }
    }

    pub async fn list(&self) -> Vec<DownloadJob> {
        let mut list: Vec<DownloadJob> = self.jobs.read().await.values().cloned().collect();
        list.sort_by(|a, b| b.created_at.cmp(&a.created_at));
        list
    }

    /// The database cannot be replaced safely while a download is still writing
    /// to disk or keeping an in-flight task handle.
    pub async fn has_running_downloads(&self) -> bool {
        if !self.tasks.lock().await.is_empty() {
            return true;
        }
        self.jobs
            .read()
            .await
            .values()
            .any(|job| is_active(&job.status))
    }

    /// Reload the in-memory queue after the database was replaced by a SQL
    /// import or a backup restore. Interrupted entries follow the same recovery
    /// rules as a process restart.
    pub async fn reload_from_database(&self, app: &AppHandle) -> Result<(), String> {
        let _lifecycle = self.lifecycle.lock().await;
        let _guard = self.persist_guard.lock().await;
        if self.has_running_downloads().await {
            return Err("当前有下载任务正在进行，请等待完成或取消后再更换数据库。".into());
        }
        let path = crate::database_path(app)?;
        let load_path = path.clone();
        let list = tokio::task::spawn_blocking(move || crate::db::load_downloads(&load_path))
            .await
            .map_err(|error| format!("读取下载队列时任务异常：{error}"))??;
        let mut jobs: HashMap<String, DownloadJob> = HashMap::new();
        let mut changed = false;
        for mut job in list {
            if is_active(&job.status) {
                cleanup_active_artifacts_for(&job);
                job.status = "failed".into();
                job.speed_bps = 0.0;
                job.error = Some("数据库已恢复，下载已中断，请重试。".into());
                job.updated_at = now_iso();
                changed = true;
            }
            jobs.insert(job.id.clone(), job);
        }
        if changed {
            let mut list: Vec<DownloadJob> = jobs.values().cloned().collect();
            list.sort_by(|a, b| b.created_at.cmp(&a.created_at));
            let save_path = path.clone();
            let result =
                tokio::task::spawn_blocking(move || crate::db::save_downloads(&save_path, &list))
                    .await;
            match result {
                Ok(Ok(())) => {}
                Ok(Err(error)) => eprintln!("[vv] failed to persist recovered queue: {error}"),
                Err(error) => eprintln!("[vv] failed to persist recovered queue: {error}"),
            }
        }
        *self.jobs.write().await = jobs;
        *self.last_persist.lock().await = Instant::now() - PERSIST_INTERVAL;
        Ok(())
    }

    /// Validate, reserve a unique path, insert a queued job, emit it, and
    /// start the worker behind a oneshot gate so the task cannot finish
    /// before its JoinHandle is registered for cancellation.
    pub async fn start(
        &self,
        app: AppHandle,
        settings: AppSettings,
        request: DownloadRequest,
    ) -> Result<DownloadJob, String> {
        let _lifecycle = self.lifecycle.lock().await;
        let (kind, url) = normalize_download_request(&request.kind, &request.url)?;

        let source = if request.source.trim().is_empty() {
            if kind == "ytdlp" {
                "ytdlp".to_string()
            } else if kind == "telegram" {
                "telegram".to_string()
            } else {
                "web".to_string()
            }
        } else {
            request.source.trim().to_string()
        };
        let task_source = source.clone();
        let download_root = resolve_download_dir(&app, &settings).await?;
        let download_dir =
            resolve_download_folder(&download_root, request.folder_name.as_deref()).await?;
        let base_name = sanitize_file_name(&request.suggested_name, &kind, &url);
        let destination = reserve_destination(&download_dir, &base_name).await?;
        let suggested_name = destination
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or(&base_name)
            .to_string();
        let id = Uuid::new_v4().to_string();
        let now = now_iso();
        let job = DownloadJob {
            id: id.clone(),
            item_id: request
                .item_id
                .map(|value| value.trim().to_string())
                .filter(|value| !value.is_empty()),
            url: url.clone(),
            suggested_name,
            source,
            kind: kind.clone(),
            status: "queued".into(),
            bytes_downloaded: 0,
            total_bytes: None,
            speed_bps: 0.0,
            dest_path: Some(destination.to_string_lossy().into_owned()),
            error: None,
            created_at: now.clone(),
            updated_at: now,
        };

        {
            let mut jobs = self.jobs.write().await;
            jobs.insert(id.clone(), job.clone());
            // Emit under the write lock so later cancel/progress updates
            // cannot overtake this initial queued snapshot.
            let _ = app.emit(DOWNLOAD_EVENT, &job);
        }
        // Keep the lifecycle lock until the worker handle is registered, so a
        // database reload cannot observe an empty task map between these steps.
        persist_jobs_locked(&app).await;

        let (gate_tx, gate_rx) = oneshot::channel::<()>();
        let task_app = app.clone();
        let task_id = id.clone();
        let task_settings = settings;
        let task_url = url;
        let task_destination = destination;
        let task_kind = kind;
        let handle = tokio::spawn(async move {
            let _ = gate_rx.await;
            if task_kind == "magnet" {
                if let Err(error) =
                    run_magnet_task(&task_app, &task_id, &task_url, &task_destination).await
                {
                    fail_task(&task_app, &task_id, error).await;
                }
            } else if task_kind == "telegram" {
                if let Err(error) = run_telegram_task(
                    &task_app,
                    &task_id,
                    &task_settings,
                    &task_url,
                    &task_destination,
                )
                .await
                {
                    fail_task(&task_app, &task_id, error).await;
                }
            } else if task_kind == "ytdlp" {
                if let Err(error) = run_ytdlp_task(
                    &task_app,
                    &task_id,
                    &task_settings,
                    &task_source,
                    &task_url,
                    &task_destination,
                )
                .await
                {
                    fail_task(&task_app, &task_id, error).await;
                }
            } else if let Err(error) = run_http_task(
                &task_app,
                &task_id,
                task_settings,
                &task_url,
                &task_destination,
            )
            .await
            {
                fail_task(&task_app, &task_id, error).await;
            }
            task_app
                .state::<DownloadState>()
                .tasks
                .lock()
                .await
                .remove(&task_id);
        });
        self.tasks.lock().await.insert(id.clone(), handle);
        let _ = gate_tx.send(());

        Ok(job)
    }
}

/// Validate the requested kind and normalize its target before reserving a
/// destination file. Telegram links are kept as message links; their media is
/// re-read from the logged-in MTProto session when the task starts.
fn normalize_download_request(raw_kind: &str, raw_url: &str) -> Result<(String, String), String> {
    let kind = raw_kind.trim().to_ascii_lowercase();
    if kind != "http"
        && kind != "magnet"
        && kind != "ytdlp"
        && kind != "telegram"
        && kind != "gallery"
    {
        return Err(
            "不支持的下载类型，只支持 http(s)、项目原图、yt-dlp、Telegram 消息和磁力链接下载。"
                .into(),
        );
    }
    let mut url = raw_url.trim().to_string();
    if kind == "telegram" {
        crate::telegram::validate_message_url(&url)?;
    } else if kind == "magnet" {
        url = parse_magnet(&url)?.uri;
    } else {
        validate_http_download_url(&url)?;
    }
    Ok((kind, url))
}

pub async fn list_downloads(
    state: tauri::State<'_, DownloadState>,
) -> Result<Vec<DownloadJob>, String> {
    Ok(state.list().await)
}

pub async fn start_download(
    app: AppHandle,
    state: tauri::State<'_, DownloadState>,
    settings: AppSettings,
    request: DownloadRequest,
) -> Result<DownloadJob, String> {
    state.start(app, settings, request).await
}

pub async fn cancel_download(
    app: AppHandle,
    state: tauri::State<'_, DownloadState>,
    id: String,
) -> Result<(), String> {
    let _lifecycle = state.lifecycle.lock().await;
    let cancelled = {
        let mut jobs = state.jobs.write().await;
        let Some(job) = jobs.get_mut(&id) else {
            return Err("下载任务不存在或已被移除。".into());
        };
        if !is_active(&job.status) {
            return Ok(());
        }
        job.status = "cancelled".into();
        job.speed_bps = 0.0;
        job.updated_at = now_iso();
        let snapshot = job.clone();
        // Emit while holding the lock so the worker cannot publish a later
        // progress frame after this cancelled state.
        let _ = app.emit(DOWNLOAD_EVENT, &snapshot);
        Some(snapshot)
    };

    if let Some(job) = cancelled {
        abort_task(&app, &id).await;
        cleanup_active_artifacts_for(&job);
        persist_jobs_locked(&app).await;
    }
    Ok(())
}

pub async fn remove_download(
    app: AppHandle,
    state: tauri::State<'_, DownloadState>,
    id: String,
    delete_file: bool,
) -> Result<(), String> {
    let _lifecycle = state.lifecycle.lock().await;
    // Completed jobs are terminal: delete an explicitly requested local file
    // before forgetting the record. A permission error must leave both the
    // record and the frontend row intact so the user can retry or inspect it.
    // Missing files are fine (for example after clearing a failed task, which
    // already removed its empty reservation).
    // Classify and, for an active task, detach it while holding the same write
    // lock used by completion/cancellation. A read-then-write sequence could
    // see "active" here and then "completed" later, returning without removing
    // the row (which would make it reappear after restart).
    let (snapshot, was_active) = {
        let mut jobs = state.jobs.write().await;
        let Some(job) = jobs.get_mut(&id) else {
            return Ok(());
        };
        let was_active = is_active(&job.status);
        let snapshot = job.clone();
        if was_active {
            // Mark it terminal silently before aborting: the frontend removes
            // this row locally, and a late "cancelled" event must not revive it.
            job.status = "cancelled".into();
            job.speed_bps = 0.0;
            jobs.remove(&id);
        }
        (snapshot, was_active)
    };
    if !was_active {
        if delete_file {
            if let Some(dest_path) = snapshot
                .dest_path
                .as_deref()
                .filter(|value| !value.trim().is_empty())
            {
                let dest = PathBuf::from(dest_path);
                if let Err(error) = remove_local_path(&dest).await {
                    return Err(format!("无法删除本地文件 {}：{error}", dest.display()));
                }
            }
        }
        state.jobs.write().await.remove(&id);
        persist_jobs_locked(&app).await;
        return Ok(());
    }

    // An interrupted download only owns its .part file and empty reservation;
    // never delete a completed media file through this branch.
    abort_task(&app, &id).await;
    cleanup_active_artifacts_for(&snapshot);

    persist_jobs_locked(&app).await;
    Ok(())
}

/// Delete one completed local file on behalf of an item. Missing files are okay;
/// downloaded BitTorrent folders are removed recursively, while symlinks are
/// always rejected so a recorded path can never follow a link unexpectedly.
/// This keeps the old download record for the failure case so the user can
/// still see/retry the attachment.
pub async fn delete_local_file(path: String) -> Result<(), String> {
    let path = crate::expand_tilde(path.trim())?;
    if !path.is_absolute() {
        return Err("只能删除绝对路径的本地文件。".into());
    }
    remove_local_path(&path).await
}

/// Remove one download output without ever following symlinks. Ordinary files
/// and directories (multi-file BitTorrent downloads) are both supported.
async fn remove_local_path(path: &Path) -> Result<(), String> {
    let metadata = match fs::symlink_metadata(path).await {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(format!("无法访问 {}：{error}", path.display())),
    };
    if metadata.file_type().is_symlink() {
        return Err(format!(
            "出于安全考虑，不支持删除符号链接：{}",
            path.display()
        ));
    }
    let result = if metadata.is_dir() {
        fs::remove_dir_all(path).await
    } else if metadata.is_file() {
        fs::remove_file(path).await
    } else {
        return Err(format!("只能删除普通文件或文件夹：{}", path.display()));
    };
    match result {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(format!("无法删除 {}：{error}", path.display())),
    }
}

fn is_video_media_extension(extension: &str) -> bool {
    matches!(
        extension.to_ascii_lowercase().as_str(),
        "mp4" | "webm" | "mov" | "m4v" | "mkv" | "ogv" | "ts" | "avi" | "wmv" | "flv"
    )
}

/// Resolve an item's local download path to the media file that a player can
/// open. Single-file downloads are returned unchanged; multi-file BitTorrent
/// directories resolve to the largest video inside (audio-only files are a
/// fallback), without following any symlinks.
pub async fn resolve_local_media(path: String) -> Result<String, String> {
    let path = crate::expand_tilde(path.trim())?;
    if !path.is_absolute() {
        return Err("只能解析绝对路径的本地文件。".into());
    }
    let metadata = match fs::symlink_metadata(&path).await {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Err(format!("本地文件不存在：{}", path.display()));
        }
        Err(error) => return Err(format!("无法访问本地文件 {}：{error}", path.display())),
    };
    if metadata.file_type().is_symlink() {
        return Err(format!(
            "出于安全考虑，不会跟随符号链接：{}",
            path.display()
        ));
    }
    if metadata.is_file() {
        return Ok(path.to_string_lossy().into_owned());
    }
    if !metadata.is_dir() {
        return Err(format!("无法解析本地媒体路径：{}", path.display()));
    }
    let mut stack = vec![path.clone()];
    let mut best: Option<(u8, u64, PathBuf)> = None;
    while let Some(dir) = stack.pop() {
        let Ok(mut entries) = fs::read_dir(&dir).await else {
            continue;
        };
        while let Ok(Some(entry)) = entries.next_entry().await {
            let candidate = entry.path();
            let Ok(metadata) = fs::symlink_metadata(&candidate).await else {
                continue;
            };
            if metadata.file_type().is_symlink() {
                continue;
            }
            if metadata.is_dir() {
                stack.push(candidate);
                continue;
            }
            if !metadata.is_file() || metadata.len() == 0 {
                continue;
            }
            let extension = candidate
                .extension()
                .and_then(|value| value.to_str())
                .unwrap_or_default()
                .to_ascii_lowercase();
            let rank = if is_video_media_extension(&extension) {
                2
            } else if allowed_media_extension(&extension) {
                1
            } else {
                continue;
            };
            let key = (rank, metadata.len());
            let better = match &best {
                None => true,
                Some((best_rank, best_size, _)) => key > (*best_rank, *best_size),
            };
            if better {
                best = Some((key.0, key.1, candidate));
            }
        }
    }
    match best {
        Some((_, _, candidate)) => Ok(candidate.to_string_lossy().into_owned()),
        None => Err(format!(
            "下载文件夹中没有找到可播放的视频文件：{}",
            path.display()
        )),
    }
}

async fn abort_task(app: &AppHandle, id: &str) {
    let handle = app.state::<DownloadState>().tasks.lock().await.remove(id);
    if let Some(handle) = handle {
        handle.abort();
        let _ = handle.await;
    }
}

async fn run_http_task(
    app: &AppHandle,
    id: &str,
    settings: AppSettings,
    url: &str,
    destination: &Path,
) -> Result<(), String> {
    let job = current_job(app, id)
        .await
        .ok_or_else(|| "下载任务已被移除".to_string())?;
    let source = job.source.clone();
    let part = temporary_path(destination, id);

    let client = build_client(&settings, &source, None)?;
    let response = client
        .get(url)
        .header("Accept", "*/*")
        .header("Accept-Language", "zh-CN,zh;q=0.9,en;q=0.8")
        .send()
        .await
        .map_err(|error| format!("网络请求失败：{error}"))?;
    let status = response.status();
    if !status.is_success() {
        return Err(format!("来源站返回 HTTP {}", status.as_u16()));
    }
    let content_type = response
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|value| value.to_str().ok());
    if let Some(content_type) = content_type {
        let lower = content_type.to_ascii_lowercase();
        if lower.contains("mpegurl") {
            return Err(HLS_DOWNLOAD_UNSUPPORTED.into());
        }
        if lower.contains("text/html") || lower.contains("application/xhtml") {
            return Err("下载地址返回了网页而不是媒体文件（链接可能已过期或需要登录），请在详情中重新解析。".into());
        }
    }

    let total = response.content_length();
    if update_active_job(
        app,
        id,
        |job| {
            job.status = "downloading".into();
            job.error = None;
            if total.is_some() {
                job.total_bytes = total;
            }
        },
        true,
    )
    .await
    .is_none()
    {
        return Ok(());
    }

    let mut file = File::create(&part)
        .await
        .map_err(|error| format!("无法创建临时文件 {}：{error}", part.display()))?;
    let mut response = response;
    let mut downloaded: u64 = 0;
    let mut window_start = Instant::now();
    let mut window_bytes: u64 = 0;
    let mut last_emit = Instant::now();
    let mut initial_bytes = Vec::with_capacity(16);
    let mut checked_playlist = false;

    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|error| format!("下载中断：{error}"))?
    {
        if chunk.is_empty() {
            continue;
        }
        if !checked_playlist {
            let take = (16 - initial_bytes.len()).min(chunk.len());
            initial_bytes.extend_from_slice(&chunk[..take]);
            if initial_bytes.len() >= 7 {
                checked_playlist = true;
                if looks_like_hls_playlist(&initial_bytes) {
                    drop(file);
                    let _ = fs::remove_file(&part).await;
                    return Err(HLS_DOWNLOAD_UNSUPPORTED.into());
                }
            }
        }
        file.write_all(&chunk)
            .await
            .map_err(|error| format!("写入下载文件失败：{error}"))?;
        downloaded = downloaded.saturating_add(chunk.len() as u64);
        window_bytes = window_bytes.saturating_add(chunk.len() as u64);

        let elapsed = last_emit.elapsed();
        if elapsed >= PROGRESS_INTERVAL {
            let seconds = window_start.elapsed().as_secs_f64().max(0.001);
            let speed = window_bytes as f64 / seconds;
            let bytes_now = downloaded;
            update_active_job(
                app,
                id,
                |job| {
                    job.status = "downloading".into();
                    job.bytes_downloaded = bytes_now;
                    if let Some(total) = total {
                        job.total_bytes = Some(total);
                    }
                    job.speed_bps = speed;
                },
                false,
            )
            .await;
            last_emit = Instant::now();
            window_start = Instant::now();
            window_bytes = 0;
        }
    }

    ensure_complete_size(downloaded, total)?;

    file.flush()
        .await
        .map_err(|error| format!("刷新下载文件失败：{error}"))?;
    file.sync_all()
        .await
        .map_err(|error| format!("同步下载文件失败：{error}"))?;
    drop(file);

    let final_total = total.unwrap_or(downloaded);
    finish_task(app, id, &part, destination, |job| {
        job.status = "completed".into();
        job.bytes_downloaded = downloaded;
        job.total_bytes = Some(final_total);
        job.speed_bps = 0.0;
        job.dest_path = Some(destination.to_string_lossy().into_owned());
        job.error = None;
    })
    .await?;

    Ok(())
}

fn magnet_session_options(
    vpn_interface: Option<String>,
    vpn_tunnel_detected: bool,
) -> SessionOptions {
    let dht_bootstrap_addrs: Vec<String> = if vpn_tunnel_detected {
        VPN_DHT_BOOTSTRAP_ADDRS
            .iter()
            .map(|addr| (*addr).to_owned())
            .collect()
    } else {
        PUBLIC_DHT_BOOTSTRAP_ADDRS
            .iter()
            .map(|addr| (*addr).to_owned())
            .collect()
    };
    SessionOptions {
        dht: Some(DhtSessionConfig {
            bootstrap_addrs: Some(dht_bootstrap_addrs),
            port: None,
            persistence: None,
        }),
        bind_device_name: vpn_interface,
        // With a VPN tunnel owning the default route, tracker hostnames resolve
        // through the tunnel's fake DNS and cannot be reached on the physical
        // interface. DHT with real bootstrap addresses is the reliable path.
        disable_trackers: vpn_tunnel_detected,
        connect: Some(ConnectionOptions {
            peer_opts: Some(PeerConnectionOptions {
                connect_timeout: Some(MAGNET_PEER_CONNECT_TIMEOUT),
                read_write_timeout: Some(MAGNET_PEER_READ_TIMEOUT),
                keep_alive_interval: Some(MAGNET_PEER_KEEP_ALIVE_INTERVAL),
                max_request_window: Some(MAGNET_MAX_REQUEST_WINDOW),
            }),
            ..Default::default()
        }),
        listen: Some(ListenerOptions {
            mode: ListenerMode::TcpAndUtp,
            // IPv6 peers add a second path to seeds when no VPN owns the
            // default route. Keep the VPN path IPv4-only so traffic stays on
            // the physical interface that the VPN workaround binds.
            ipv4_only: vpn_tunnel_detected,
            // Ask the LAN gateway for an incoming-port mapping (UPnP) so local
            // peers can connect. The VPN path cannot accept those connections.
            enable_upnp_port_forwarding: !vpn_tunnel_detected,
            ..Default::default()
        }),
        // Keep the connect-timeout queue productive with more simultaneous
        // peer slots, including on fast links where 128 slots are all busy.
        peer_limit: Some(MAGNET_PEER_LIMIT),
        persistence: None,
        fastresume: false,
        disable_local_service_discovery: true,
        ipv4_only: vpn_tunnel_detected,
        ..Default::default()
    }
}

fn magnet_metadata_timeout_error() -> String {
    format!(
        "获取磁力元数据超时（{} 秒）：没有连接到可用的做种节点。请确认该磁力仍有做种，并检查网络或代理后重试。",
        MAGNET_METADATA_TIMEOUT.as_secs()
    )
}

fn magnet_content_from_list_only(response: &ListOnlyResponse) -> MagnetContent {
    magnet_content_from_parts(
        response.info.name().map(|name| name.into_owned()),
        response.info.iter_file_details().map(|file| {
            (
                file.filename.to_vec().join("/"),
                file.len,
                file.attrs().padding,
            )
        }),
    )
}

fn magnet_content_from_parts(
    name: Option<String>,
    files: impl IntoIterator<Item = (String, u64, bool)>,
) -> MagnetContent {
    let mut result = MagnetContent {
        name,
        ..Default::default()
    };
    for (path, size, padding) in files {
        // librqbit 会为分片对齐生成零长度的 padding 文件，它们不是用户内容。
        if padding {
            continue;
        }
        result.total_bytes = result.total_bytes.saturating_add(size);
        result.files.push(MagnetFile { path, size });
    }
    result
}

/// 只从 DHT/tracker 获取磁力的 BitTorrent 元数据并返回真实文件清单，
/// 不创建下载任务，也不写入任何文件内容。
pub async fn inspect_magnet(input: &str) -> Result<MagnetContent, String> {
    let vpn_interface = macos_vpn_physical_interface();
    let vpn_tunnel_detected = vpn_interface.is_some();
    inspect_magnet_with_network(input, vpn_interface, vpn_tunnel_detected).await
}

async fn inspect_magnet_with_network(
    input: &str,
    vpn_interface: Option<String>,
    vpn_tunnel_detected: bool,
) -> Result<MagnetContent, String> {
    let magnet = parse_magnet(input)?;
    let temp_dir = std::env::temp_dir().join(format!("vv-magnet-preview-{}", Uuid::new_v4()));
    fs::create_dir_all(&temp_dir)
        .await
        .map_err(|error| format!("无法创建磁力预览临时目录 {}：{error}", temp_dir.display()))?;
    let options = magnet_session_options(vpn_interface, vpn_tunnel_detected);
    let session = match Session::new_with_opts(temp_dir.clone(), options).await {
        Ok(session) => session,
        Err(error) => {
            let _ = fs::remove_dir_all(&temp_dir).await;
            return Err(format!("无法启动 BitTorrent 会话：{error:#}"));
        }
    };
    let result = async {
        let add_options = AddTorrentOptions {
            list_only: true,
            output_folder: Some(temp_dir.to_string_lossy().into_owned()),
            force_tracker_interval: if vpn_tunnel_detected {
                None
            } else {
                Some(MAGNET_TRACKER_REFRESH_INTERVAL)
            },
            ..Default::default()
        };
        let magnet_url = magnet_with_public_trackers(&magnet.uri);
        let mut add_future =
            Box::pin(session.add_torrent(AddTorrent::from_url(magnet_url), Some(add_options)));
        let response = match tokio::time::timeout(MAGNET_METADATA_TIMEOUT, &mut add_future).await {
            Ok(Ok(response)) => response,
            Ok(Err(error)) => return Err(format!("读取磁力元数据失败：{error:#}")),
            Err(_) => return Err(magnet_metadata_timeout_error()),
        };
        drop(add_future);
        match response {
            AddTorrentResponse::ListOnly(response) => Ok(magnet_content_from_list_only(&response)),
            _ => Err("读取磁力元数据失败：磁力会话没有返回文件清单。".to_string()),
        }
    }
    .await;
    session.stop().await;
    let _ = fs::remove_dir_all(&temp_dir).await;
    result
}

async fn run_magnet_task(
    app: &AppHandle,
    id: &str,
    url: &str,
    destination: &Path,
) -> Result<(), String> {
    let temp_dir = magnet_temp_dir(destination, id);
    if temp_dir.exists() {
        let _ = fs::remove_dir_all(&temp_dir).await;
    }
    fs::create_dir_all(&temp_dir)
        .await
        .map_err(|error| format!("无法创建磁力下载目录 {}：{error}", temp_dir.display()))?;

    update_active_job(
        app,
        id,
        |job| {
            job.status = "downloading".into();
            job.speed_bps = 0.0;
            job.error = None;
        },
        true,
    )
    .await;
    if !current_job(app, id)
        .await
        .is_some_and(|job| is_active(&job.status))
    {
        let _ = fs::remove_dir_all(&temp_dir).await;
        return Ok(());
    }

    let vpn_interface = macos_vpn_physical_interface();
    let vpn_tunnel_detected = vpn_interface.is_some();
    let options = magnet_session_options(vpn_interface, vpn_tunnel_detected);
    let session = Session::new_with_opts(temp_dir.clone(), options)
        .await
        .map_err(|error| format!("无法启动 BitTorrent 会话：{error:#}"))?;
    let add_options = AddTorrentOptions {
        overwrite: true,
        output_folder: Some(temp_dir.to_string_lossy().into_owned()),
        force_tracker_interval: if vpn_tunnel_detected {
            None
        } else {
            Some(MAGNET_TRACKER_REFRESH_INTERVAL)
        },
        ..Default::default()
    };
    let magnet_url = magnet_with_public_trackers(url);
    let mut add_future =
        Box::pin(session.add_torrent(AddTorrent::from_url(magnet_url), Some(add_options)));
    let metadata_deadline = Instant::now() + MAGNET_METADATA_TIMEOUT;
    let response = loop {
        tokio::select! {
            result = add_future.as_mut() => break result,
            _ = tokio::time::sleep(PROGRESS_INTERVAL) => {
                if !current_job(app, id)
                    .await
                    .is_some_and(|job| is_active(&job.status))
                {
                    drop(add_future);
                    let _ = session.stop().await;
                    return Ok(());
                }
                if Instant::now() >= metadata_deadline {
                    drop(add_future);
                    let _ = session.stop().await;
                    return Err(magnet_metadata_timeout_error());
                }
            }
        }
    };
    drop(add_future);
    let response = match response {
        Ok(response) => response,
        Err(error) => {
            let _ = session.stop().await;
            return Err(format!("无法添加磁力任务：{error:#}"));
        }
    };
    let Some(handle) = response.into_handle() else {
        let _ = session.stop().await;
        return Err("磁力任务没有产生可下载内容。".into());
    };

    let wait = handle.wait_until_completed();
    tokio::pin!(wait);
    loop {
        tokio::select! {
            result = &mut wait => {
                if let Err(error) = result {
                    let _ = session.stop().await;
                    return Err(format!("磁力下载失败：{error:#}"));
                }
                break;
            }
            _ = tokio::time::sleep(PROGRESS_INTERVAL) => {}
        }
        if !current_job(app, id)
            .await
            .is_some_and(|job| is_active(&job.status))
        {
            let _ = session.stop().await;
            return Ok(());
        }
        let stats = handle.stats();
        if let Some(error) = stats
            .error
            .as_deref()
            .filter(|error| !error.trim().is_empty())
        {
            let _ = session.stop().await;
            return Err(format!("磁力下载失败：{error}"));
        }
        let speed = stats
            .live
            .as_ref()
            .map(|live| live.download_speed.as_bytes() as f64)
            .unwrap_or(0.0);
        let progress = stats.progress_bytes;
        let total = stats.total_bytes;
        update_active_job(
            app,
            id,
            |job| {
                job.status = "downloading".into();
                job.bytes_downloaded = progress;
                if total > 0 {
                    job.total_bytes = Some(total);
                }
                job.speed_bps = speed;
                job.error = None;
            },
            false,
        )
        .await;
    }

    if !current_job(app, id)
        .await
        .is_some_and(|job| is_active(&job.status))
    {
        let _ = session.stop().await;
        return Ok(());
    }
    let final_stats = handle.stats();
    if let Some(error) = final_stats
        .error
        .as_deref()
        .filter(|error| !error.trim().is_empty())
    {
        let _ = session.stop().await;
        return Err(format!("磁力下载失败：{error}"));
    }
    // stop() pauses the torrent and waits for storage to close its file
    // handles, so the finished files can be moved out of the temp directory.
    session.stop().await;
    if !current_job(app, id)
        .await
        .is_some_and(|job| is_active(&job.status))
    {
        return Ok(());
    }

    let files = collect_torrent_files(&temp_dir);
    if files.is_empty() {
        return Err("磁力下载已完成，但没有找到可用的文件。".into());
    }
    let disk_size: u64 = files
        .iter()
        .filter_map(|path| std::fs::metadata(path).ok())
        .map(|metadata| metadata.len())
        .sum();
    let total_bytes = final_stats
        .total_bytes
        .max(final_stats.progress_bytes)
        .max(disk_size);

    if files.len() == 1 {
        let downloaded_path = &files[0];
        let extension = downloaded_path
            .extension()
            .and_then(|extension| extension.to_str())
            .unwrap_or("mp4")
            .to_ascii_lowercase();
        let same_extension = destination
            .extension()
            .and_then(|value| value.to_str())
            .is_some_and(|value| value.eq_ignore_ascii_case(&extension));
        let final_destination = if same_extension {
            destination.to_path_buf()
        } else {
            let candidate = destination_with_extension(destination, &extension);
            let _ = fs::remove_file(destination).await;
            candidate
        };
        finish_task(app, id, downloaded_path, &final_destination, |job| {
            job.status = "completed".into();
            job.bytes_downloaded = total_bytes;
            job.total_bytes = Some(total_bytes);
            job.speed_bps = 0.0;
            job.dest_path = Some(final_destination.to_string_lossy().into_owned());
            job.suggested_name = final_destination
                .file_name()
                .and_then(|name| name.to_str())
                .unwrap_or(&job.suggested_name)
                .to_string();
            job.error = None;
        })
        .await?;
        let _ = fs::remove_dir_all(&temp_dir).await;
        return Ok(());
    }

    let final_destination = torrent_output_directory(destination);
    let _ = fs::remove_file(destination).await;
    finish_task(app, id, &temp_dir, &final_destination, |job| {
        job.status = "completed".into();
        job.bytes_downloaded = total_bytes;
        job.total_bytes = Some(total_bytes);
        job.speed_bps = 0.0;
        job.dest_path = Some(final_destination.to_string_lossy().into_owned());
        job.suggested_name = final_destination
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or(&job.suggested_name)
            .to_string();
        job.error = None;
    })
    .await?;
    Ok(())
}

async fn fail_task(app: &AppHandle, id: &str, error: String) {
    let updated = update_active_job(
        app,
        id,
        |job| {
            job.status = "failed".into();
            job.speed_bps = 0.0;
            job.error = Some(error);
        },
        true,
    )
    .await;
    if let Some(job) = updated {
        cleanup_active_artifacts_for(&job);
    }
}

fn ytdlp_temp_dir(destination: &Path, id: &str) -> PathBuf {
    let name = destination
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("vv-download");
    destination.with_file_name(format!(".{name}.{id}.ytdlp"))
}

/// librqbit only merges AddTorrentOptions::trackers for torrent files, not for
/// magnet URLs. Append public trackers to the URL itself so a magnet without
/// any tracker can still discover peers before its metadata is downloaded.
fn magnet_with_public_trackers(url: &str) -> String {
    let existing_trackers: Vec<String> = url::Url::parse(url)
        .map(|parsed| {
            parsed
                .query_pairs()
                .filter(|(key, _)| key == "tr")
                .map(|(_, value)| value.into_owned())
                .collect()
        })
        .unwrap_or_default();
    let mut result = url.trim().to_owned();
    for tracker in PUBLIC_MAGNET_TRACKERS {
        if existing_trackers
            .iter()
            .any(|existing| existing.trim() == *tracker)
        {
            continue;
        }
        result.push_str(if result.contains('?') { "&tr=" } else { "?tr=" });
        result.extend(url::form_urlencoded::byte_serialize(tracker.as_bytes()));
    }
    result
}

fn is_vpn_tunnel_interface(name: &str) -> bool {
    ["utun", "ppp", "ipsec"]
        .iter()
        .any(|prefix| name.starts_with(prefix))
}

/// Pick an `enN` interface from the IPv4 default-route rows. macOS keeps the
/// physical LAN default route in the routing table while a VPN owns the
/// primary default route, so this remains usable for direct DHT traffic.
fn physical_default_interface_from_netstat(table: &str) -> Option<String> {
    table.lines().find_map(|line| {
        let mut fields = line.split_whitespace();
        if fields.next()? != "default" {
            return None;
        }
        fields
            .find(|token| {
                token.starts_with("en")
                    && token.len() > 2
                    && token[2..]
                        .chars()
                        .all(|character| character.is_ascii_digit())
            })
            .map(str::to_owned)
    })
}

#[cfg(target_os = "macos")]
fn macos_vpn_physical_interface() -> Option<String> {
    use std::process::Command;
    let route = Command::new("/sbin/route")
        .args(["-n", "get", "default"])
        .output()
        .ok()?;
    if !route.status.success() {
        return None;
    }
    let route_text = String::from_utf8_lossy(&route.stdout);
    let primary_interface = route_text
        .lines()
        .find_map(|line| line.trim().strip_prefix("interface:").map(str::trim))?;
    if !is_vpn_tunnel_interface(primary_interface) {
        return None;
    }
    let netstat = Command::new("/usr/sbin/netstat")
        .args(["-rn", "-f", "inet"])
        .output()
        .ok()?;
    if !netstat.status.success() {
        return None;
    }
    physical_default_interface_from_netstat(&String::from_utf8_lossy(&netstat.stdout))
}

#[cfg(not(target_os = "macos"))]
fn macos_vpn_physical_interface() -> Option<String> {
    None
}

fn magnet_temp_dir(destination: &Path, id: &str) -> PathBuf {
    let name = destination
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("vv-download");
    destination.with_file_name(format!(".{name}.{id}.magnet"))
}

fn telegram_temp_path(destination: &Path, id: &str) -> PathBuf {
    let name = destination
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("vv-download");
    destination.with_file_name(format!(".{name}.{id}.telegram"))
}

/// Download the media of the target Telegram message through the logged-in
/// MTProto session. Messages are re-read first because file references expire;
/// the download itself is streamed in chunks without holding the login lock.
async fn run_telegram_task(
    app: &AppHandle,
    id: &str,
    settings: &AppSettings,
    url: &str,
    destination: &Path,
) -> Result<(), String> {
    let client = crate::telegram::download_client(app, settings).await?;
    let source = crate::telegram::load_download_source(&client, url).await?;
    let part = telegram_temp_path(destination, id);
    if part.exists() {
        let _ = fs::remove_file(&part).await;
    }
    let total = source.total_bytes;
    update_active_job(
        app,
        id,
        |job| {
            job.status = "downloading".into();
            job.error = None;
            if let Some(total) = total {
                job.total_bytes = Some(total);
            }
        },
        true,
    )
    .await;

    let mut file = File::create(&part)
        .await
        .map_err(|error| format!("无法创建临时文件 {}：{error}", part.display()))?;
    let mut iterator = client.iter_download(&source.media).chunk_size(512 * 1024);
    let mut downloaded: u64 = 0;
    let mut last_emit = Instant::now();
    let mut window_bytes: u64 = 0;
    loop {
        let chunk = iterator.next().await.map_err(|error| {
            format!(
                "Telegram 下载中断：{}",
                crate::telegram::describe_error(&error)
            )
        })?;
        let Some(chunk) = chunk else { break };
        if chunk.is_empty() {
            continue;
        }
        let still_active = current_job(app, id)
            .await
            .is_some_and(|job| is_active(&job.status));
        if !still_active {
            return Ok(());
        }
        file.write_all(&chunk)
            .await
            .map_err(|error| format!("写入下载文件失败：{error}"))?;
        downloaded = downloaded.saturating_add(chunk.len() as u64);
        window_bytes = window_bytes.saturating_add(chunk.len() as u64);
        let elapsed = crate::telegram::progress_elapsed(last_emit);
        if elapsed >= PROGRESS_INTERVAL {
            let speed = window_bytes as f64 / elapsed.as_secs_f64().max(0.001);
            let bytes_now = downloaded;
            update_active_job(
                app,
                id,
                |job| {
                    job.status = "downloading".into();
                    job.bytes_downloaded = bytes_now;
                    if let Some(total) = total {
                        job.total_bytes = Some(total);
                    }
                    job.speed_bps = speed;
                },
                false,
            )
            .await;
            last_emit = Instant::now();
            window_bytes = 0;
        }
    }
    file.flush()
        .await
        .map_err(|error| format!("无法完成下载文件：{error}"))?;
    file.sync_all()
        .await
        .map_err(|error| format!("无法完成下载文件：{error}"))?;
    drop(file);
    if let Some(total) = total {
        if downloaded != total {
            return Err(format!(
                "下载文件不完整：预期 {total} 字节，实际收到 {downloaded} 字节，请重试。"
            ));
        }
    }
    finish_task(app, id, &part, destination, |job| {
        job.status = "completed".into();
        job.bytes_downloaded = downloaded;
        job.total_bytes = Some(total.unwrap_or(downloaded));
        job.speed_bps = 0.0;
        job.error = None;
    })
    .await
}

fn destination_with_extension(destination: &Path, extension: &str) -> PathBuf {
    let parent = destination.parent().unwrap_or(Path::new("."));
    let stem = destination
        .file_stem()
        .and_then(|stem| stem.to_str())
        .unwrap_or("vv-download");
    let mut candidate = parent.join(format!("{stem}.{extension}"));
    let mut counter = 2;
    while candidate.exists() {
        candidate = parent.join(format!("{stem} ({counter}).{extension}"));
        counter += 1;
    }
    candidate
}

/// Multi-file torrents live in a folder named after the destination without its
/// placeholder media extension. Pick the first free name so existing downloads
/// are never overwritten.
fn torrent_output_directory(destination: &Path) -> PathBuf {
    let parent = destination.parent().unwrap_or(Path::new("."));
    let stem = destination
        .file_stem()
        .and_then(|stem| stem.to_str())
        .unwrap_or("vv-download");
    let mut candidate = parent.join(stem);
    let mut counter = 2;
    while candidate.exists() {
        candidate = parent.join(format!("{stem} ({counter})"));
        counter += 1;
    }
    candidate
}

/// Collect every non-empty regular file produced by a torrent. Symlinks are
/// ignored so a malicious torrent cannot point our player outside its folder.
fn collect_torrent_files(root: &Path) -> Vec<PathBuf> {
    let mut files = Vec::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let Ok(metadata) = std::fs::symlink_metadata(&path) else {
                continue;
            };
            if metadata.file_type().is_symlink() {
                continue;
            }
            if metadata.is_dir() {
                stack.push(path);
            } else if metadata.is_file() && metadata.len() > 0 {
                files.push(path);
            }
        }
    }
    files
}

/// Download a yt-dlp-supported URL (which can use the source-specific saved
/// cookies and can merge separate video/audio streams with ffmpeg when one is
/// installed).
async fn run_ytdlp_task(
    app: &AppHandle,
    id: &str,
    settings: &AppSettings,
    source: &str,
    url: &str,
    destination: &Path,
) -> Result<(), String> {
    let exe = crate::x::find_ytdlp(settings).ok_or_else(|| {
        "未找到 yt-dlp；可在 设置 → X / Instagram 中下载或填写可执行文件路径。".to_string()
    })?;
    let has_ffmpeg = crate::x::find_ffmpeg(settings, Some(&exe)).is_some();
    let cookie_jar = crate::x::cookie_jars(app)
        .for_source(source)
        .map(Path::to_path_buf);
    // MissAV pages are not handled by any yt-dlp extractor. Resolve the page
    // to its HLS URL first and pass the page as Referer so yt-dlp can fetch the
    // CDN playlist and segments directly.
    let mut target = url.to_string();
    let mut referer: Option<String> = None;
    if source == "missav" {
        let hls = crate::missav::hls_for_download(url, settings).await?;
        target = hls.url;
        referer = Some(hls.referer);
    }
    let temp_dir = ytdlp_temp_dir(destination, id);
    if temp_dir.exists() {
        let _ = fs::remove_dir_all(&temp_dir).await;
    }
    fs::create_dir_all(&temp_dir)
        .await
        .map_err(|error| format!("无法创建 yt-dlp 临时目录：{error}"))?;

    let outcome = run_ytdlp_download(
        app,
        id,
        &exe,
        settings,
        source,
        cookie_jar.as_deref(),
        &target,
        referer.as_deref(),
        destination,
        &temp_dir,
        has_ffmpeg,
    )
    .await;
    let _ = fs::remove_dir_all(&temp_dir).await;
    outcome
}

#[allow(clippy::too_many_arguments)]
async fn run_ytdlp_download(
    app: &AppHandle,
    id: &str,
    exe: &Path,
    settings: &AppSettings,
    source: &str,
    cookie_jar: Option<&Path>,
    url: &str,
    referer: Option<&str>,
    destination: &Path,
    temp_dir: &Path,
    has_ffmpeg: bool,
) -> Result<(), String> {
    update_active_job(
        app,
        id,
        |job| {
            job.status = "downloading".into();
            job.speed_bps = 0.0;
            job.error = None;
        },
        true,
    )
    .await;

    let mut command = crate::x::build_download_command(
        exe,
        settings,
        crate::x::DownloadCommandOptions {
            cookie_jar,
            target: url,
            work_dir: temp_dir,
            has_ffmpeg,
            source,
            referer,
        },
    );
    let mut child = command
        .spawn()
        .map_err(|error| format!("无法启动 yt-dlp：{error}"))?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "无法读取 yt-dlp 的输出".to_string())?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| "无法读取 yt-dlp 的错误输出".to_string())?;

    let progress_app = app.clone();
    let progress_id = id.to_string();
    let stdout_reader = tokio::spawn(async move {
        let mut lines = BufReader::new(stdout).lines();
        let mut last_emit = Instant::now() - PROGRESS_INTERVAL;
        loop {
            match lines.next_line().await {
                Ok(Some(line)) => {
                    let Some(progress) = crate::x::parse_progress_line(&line) else {
                        continue;
                    };
                    if last_emit.elapsed() < PROGRESS_INTERVAL {
                        continue;
                    }
                    last_emit = Instant::now();
                    update_active_job(
                        &progress_app,
                        &progress_id,
                        |job| {
                            job.status = "downloading".into();
                            job.bytes_downloaded = progress.downloaded;
                            if let Some(total) = progress.total {
                                job.total_bytes = Some(total);
                            }
                            if let Some(speed) = progress.speed {
                                job.speed_bps = speed;
                            }
                            job.error = None;
                        },
                        false,
                    )
                    .await;
                }
                Ok(None) => break,
                Err(error) => {
                    eprintln!("[vv] failed to read yt-dlp progress: {error}");
                    break;
                }
            }
        }
    });

    let stderr_task = tokio::spawn(async move {
        let mut text = String::new();
        let mut reader = BufReader::new(stderr);
        let _ = reader.read_to_string(&mut text).await;
        text
    });

    let status = child
        .wait()
        .await
        .map_err(|error| format!("等待 yt-dlp 结束失败：{error}"))?;
    let _ = stdout_reader.await;
    let stderr_text = stderr_task.await.unwrap_or_default();
    if !status.success() {
        return Err(crate::x::clean_ytdlp_error(&stderr_text, source));
    }

    let mut candidates: Vec<(u64, PathBuf)> = Vec::new();
    let mut entries = fs::read_dir(temp_dir)
        .await
        .map_err(|error| format!("无法读取 yt-dlp 临时目录：{error}"))?;
    while let Some(entry) = entries
        .next_entry()
        .await
        .map_err(|error| format!("无法读取 yt-dlp 输出：{error}"))?
    {
        let path = entry.path();
        let Ok(metadata) = fs::metadata(&path).await else {
            continue;
        };
        if !metadata.is_file() || metadata.len() == 0 {
            continue;
        }
        let name = path
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or_default();
        if name.ends_with(".part") || name.ends_with(".ytdl") {
            continue;
        }
        candidates.push((metadata.len(), path));
    }
    let Some((size, downloaded_path)) = candidates.into_iter().max_by_key(|(size, _)| *size) else {
        return Err("yt-dlp 已结束，但没有生成可用的媒体文件。".to_string());
    };

    let extension = downloaded_path
        .extension()
        .and_then(|extension| extension.to_str())
        .unwrap_or("mp4")
        .to_ascii_lowercase();
    let same_extension = destination
        .extension()
        .and_then(|value| value.to_str())
        .is_some_and(|value| value.eq_ignore_ascii_case(&extension));
    let final_destination = if same_extension {
        destination.to_path_buf()
    } else {
        let candidate = destination_with_extension(destination, &extension);
        let _ = fs::remove_file(destination).await;
        candidate
    };

    finish_task(app, id, &downloaded_path, &final_destination, |job| {
        job.status = "completed".into();
        job.bytes_downloaded = size;
        job.total_bytes = Some(size);
        job.speed_bps = 0.0;
        job.dest_path = Some(final_destination.to_string_lossy().into_owned());
        job.suggested_name = final_destination
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or(&job.suggested_name)
            .to_string();
        job.error = None;
    })
    .await?;

    Ok(())
}

fn ensure_complete_size(downloaded: u64, expected: Option<u64>) -> Result<(), String> {
    match expected {
        Some(expected) if expected != downloaded => Err(format!(
            "下载文件不完整：预期 {expected} 字节，实际收到 {downloaded} 字节，请重试。"
        )),
        _ => Ok(()),
    }
}

/// Publish completion and move the finished `.part` file into place as one
/// non-cancellable critical section. If cancellation wins the lock first, no
/// rename happens; if completion wins, cancellation sees a terminal job. This
/// prevents an abort at the rename boundary from leaving a final file behind
/// for a job that the UI reports as cancelled.
async fn finish_task<F>(
    app: &AppHandle,
    id: &str,
    part: &Path,
    destination: &Path,
    mutate: F,
) -> Result<(), String>
where
    F: FnOnce(&mut DownloadJob),
{
    let state = app.state::<DownloadState>();
    let snapshot = {
        let mut jobs = state.jobs.write().await;
        finish_active_job(&mut jobs, id, part, destination, mutate)?
    };
    if let Some(snapshot) = snapshot {
        let _ = app.emit(DOWNLOAD_EVENT, &snapshot);
        persist_jobs(app).await;
    }
    Ok(())
}

fn finish_active_job<F>(
    jobs: &mut HashMap<String, DownloadJob>,
    id: &str,
    part: &Path,
    destination: &Path,
    mutate: F,
) -> Result<Option<DownloadJob>, String>
where
    F: FnOnce(&mut DownloadJob),
{
    let Some(job) = jobs.get_mut(id) else {
        return Ok(None);
    };
    if !is_active(&job.status) {
        return Ok(None);
    }
    replace_reserved_blocking(part, destination)?;
    mutate(job);
    job.updated_at = now_iso();
    Ok(Some(job.clone()))
}

/// Atomically update an active job and emit its snapshot while holding the
/// jobs lock. Terminal jobs are never modified or re-emitted.
async fn update_active_job<F>(
    app: &AppHandle,
    id: &str,
    mutate: F,
    force_persist: bool,
) -> Option<DownloadJob>
where
    F: FnOnce(&mut DownloadJob),
{
    let state = app.state::<DownloadState>();
    let snapshot = {
        let mut jobs = state.jobs.write().await;
        let job = jobs.get_mut(id)?;
        if !is_active(&job.status) {
            return None;
        }
        mutate(job);
        job.updated_at = now_iso();
        let snapshot = job.clone();
        let _ = app.emit(DOWNLOAD_EVENT, &snapshot);
        snapshot
    };

    let should_persist = if force_persist || !is_active(&snapshot.status) {
        true
    } else {
        let mut last = state.last_persist.lock().await;
        if last.elapsed() >= PERSIST_INTERVAL {
            *last = Instant::now();
            true
        } else {
            false
        }
    };
    if should_persist {
        persist_jobs(app).await;
    }
    Some(snapshot)
}

async fn current_job(app: &AppHandle, id: &str) -> Option<DownloadJob> {
    let state = app.state::<DownloadState>();
    let job = state.jobs.read().await.get(id).cloned();
    job
}

async fn persist_jobs(app: &AppHandle) {
    let state = app.state::<DownloadState>();
    // Serialize writers so an older snapshot can never overwrite a newer one.
    let _guard = state.persist_guard.lock().await;
    persist_jobs_locked(app).await;
}

/// Persist using the caller's `persist_guard`. Lifecycle operations hold it
/// to keep database replacement ordered with queue snapshots.
async fn persist_jobs_locked(app: &AppHandle) {
    let state = app.state::<DownloadState>();
    let path = match crate::database_path(app) {
        Ok(path) => path,
        Err(error) => {
            eprintln!("[vv] cannot resolve downloads path: {error}");
            return;
        }
    };
    let list: Vec<DownloadJob> = {
        let jobs = state.jobs.read().await;
        let mut list: Vec<DownloadJob> = jobs.values().cloned().collect();
        list.sort_by(|a, b| b.created_at.cmp(&a.created_at));
        list
    };
    match tokio::task::spawn_blocking(move || crate::db::save_downloads(&path, &list)).await {
        Ok(Ok(())) => {}
        Ok(Err(error)) => eprintln!("[vv] failed to persist download queue: {error}"),
        Err(error) => eprintln!("[vv] failed to persist download queue task: {error}"),
    }
}

fn now_iso() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}

fn is_active(status: &str) -> bool {
    status == "queued" || status == "downloading"
}

fn temporary_path(destination: &Path, id: &str) -> PathBuf {
    let name = destination
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("vv-download");
    destination.with_file_name(format!(".{name}.{id}.part"))
}

fn replace_reserved_blocking(part: &Path, destination: &Path) -> Result<(), String> {
    #[cfg(windows)]
    if destination.exists() {
        std::fs::remove_file(destination)
            .map_err(|error| format!("无法替换目标文件 {}：{error}", destination.display()))?;
    }
    std::fs::rename(part, destination)
        .map_err(|error| format!("无法保存下载到 {}：{error}", destination.display()))
}

fn cleanup_active_artifacts_for(job: &DownloadJob) {
    let Some(dest_path) = job
        .dest_path
        .as_deref()
        .filter(|value| !value.trim().is_empty())
    else {
        return;
    };
    let destination = PathBuf::from(dest_path);
    let part = temporary_path(&destination, &job.id);
    let _ = std::fs::remove_file(&part);
    let _ = std::fs::remove_file(telegram_temp_path(&destination, &job.id));
    let temp_dir = ytdlp_temp_dir(&destination, &job.id);
    let _ = std::fs::remove_dir_all(&temp_dir);
    let magnet_dir = magnet_temp_dir(&destination, &job.id);
    let _ = std::fs::remove_dir_all(&magnet_dir);
    // Only remove the destination if it is still our empty reservation.
    if let Ok(metadata) = std::fs::metadata(&destination) {
        if metadata.is_file() && metadata.len() == 0 {
            let _ = std::fs::remove_file(&destination);
        }
    }
}

async fn resolve_download_dir(app: &AppHandle, settings: &AppSettings) -> Result<PathBuf, String> {
    let raw = settings.download_dir.trim();
    let dir = if raw.is_empty() {
        app.path()
            .download_dir()
            .map_err(|error| format!("无法确定系统下载目录：{error}"))?
            .join("vv")
    } else if raw == "~" || raw.starts_with("~/") || raw.starts_with("~\\") {
        let home = app
            .path()
            .home_dir()
            .map_err(|error| format!("无法确定用户主目录：{error}"))?;
        let suffix = raw[1..].trim_start_matches(['/', '\\']);
        home.join(suffix)
    } else {
        let path = PathBuf::from(raw);
        if !path.is_absolute() {
            return Err(
                "下载目录需要填写绝对路径，例如 /Users/you/Downloads/vv 或 ~/Downloads/vv。".into(),
            );
        }
        path
    };
    fs::create_dir_all(&dir)
        .await
        .map_err(|error| format!("无法创建下载目录 {}：{error}", dir.display()))?;
    let metadata = fs::metadata(&dir)
        .await
        .map_err(|error| format!("无法访问下载目录 {}：{error}", dir.display()))?;
    if !metadata.is_dir() {
        return Err(format!("下载目录 {} 不是文件夹。", dir.display()));
    }
    Ok(dir)
}

/// Resolve the optional per-project folder beneath the download root. The
/// folder name is always a single sanitized path segment, never an arbitrary
/// user-supplied path. Reuse an existing folder so sequential gallery
/// downloads of the same item are grouped together.
async fn resolve_download_folder(
    download_root: &Path,
    folder_name: Option<&str>,
) -> Result<PathBuf, String> {
    let Some(raw_name) = folder_name.map(str::trim).filter(|name| !name.is_empty()) else {
        return Ok(download_root.to_path_buf());
    };
    let folder = download_root.join(sanitize_folder_name(raw_name));
    if let Ok(metadata) = fs::symlink_metadata(&folder).await {
        if metadata.file_type().is_symlink() || !metadata.is_dir() {
            return Err(format!(
                "项目下载文件夹 {} 已存在，但不是可写入的普通文件夹。",
                folder.display()
            ));
        }
    }
    fs::create_dir_all(&folder)
        .await
        .map_err(|error| format!("无法创建项目下载文件夹 {}：{error}", folder.display()))?;
    let metadata = fs::symlink_metadata(&folder)
        .await
        .map_err(|error| format!("无法访问项目下载文件夹 {}：{error}", folder.display()))?;
    if !metadata.is_dir() || metadata.file_type().is_symlink() {
        return Err(format!(
            "项目下载文件夹 {} 已存在，但不是可写入的普通文件夹。",
            folder.display()
        ));
    }
    Ok(folder)
}

fn allowed_media_extension(extension: &str) -> bool {
    matches!(
        extension.to_ascii_lowercase().as_str(),
        "mp4"
            | "webm"
            | "mov"
            | "m4v"
            | "mkv"
            | "ogv"
            | "ts"
            | "mp3"
            | "m4a"
            | "aac"
            | "wav"
            | "flac"
            | "jpg"
            | "jpeg"
            | "png"
            | "webp"
            | "gif"
            | "pdf"
            | "zip"
            | "7z"
            | "rar"
            | "srt"
            | "vtt"
    )
}

fn validate_http_download_url(raw: &str) -> Result<(), String> {
    let parsed = url::Url::parse(raw)
        .map_err(|_| "下载地址不是有效的 URL，请先在详情中重新解析来源。".to_string())?;
    if !matches!(parsed.scheme(), "http" | "https")
        || parsed.host_str().unwrap_or_default().is_empty()
    {
        return Err("下载地址只支持 http 或 https，且必须包含主机名。".into());
    }
    if parsed.path().to_ascii_lowercase().ends_with(".m3u8") {
        return Err(HLS_DOWNLOAD_UNSUPPORTED.into());
    }
    Ok(())
}

/// Playlist MIME headers are optional on static file hosts. Check the media
/// bytes before streaming too, otherwise `master?id=…` served as
/// application/octet-stream could masquerade as a downloadable video.
fn looks_like_hls_playlist(bytes: &[u8]) -> bool {
    let text = String::from_utf8_lossy(bytes);
    let text = text.trim_start_matches('\u{feff}').trim_start();
    text.strip_prefix("#EXTM3U")
        .and_then(|rest| rest.chars().next())
        .is_some_and(|next| next.is_ascii_whitespace())
        || text == "#EXTM3U"
}

fn split_valid_extension(name: &str) -> (&str, &str) {
    match name.rsplit_once('.') {
        Some((stem, extension))
            if !stem.is_empty()
                && !extension.is_empty()
                && extension.len() <= 10
                && extension.chars().all(|c| c.is_ascii_alphanumeric()) =>
        {
            (stem, extension)
        }
        _ => (name, ""),
    }
}

fn infer_extension_from_url(url: &str) -> Option<String> {
    let parsed = url::Url::parse(url).ok()?;
    let segment = parsed.path_segments()?.next_back()?;
    let (_, extension) = segment.rsplit_once('.')?;
    let extension = extension.to_ascii_lowercase();
    allowed_media_extension(&extension).then_some(extension)
}

pub(crate) fn sanitize_file_name(input: &str, kind: &str, url: &str) -> String {
    let mut cleaned: String = input
        .trim()
        .chars()
        .map(|c| {
            if c.is_control() || matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') {
                '_'
            } else {
                c
            }
        })
        .collect();
    cleaned = cleaned
        .trim_matches(|c: char| c == ' ' || c == '.' || c.is_whitespace())
        .to_string();
    if cleaned.is_empty() {
        cleaned = "vv-download".into();
    }

    let (stem, extension) = split_valid_extension(&cleaned);

    let placeholder_magnet_ext = kind == "magnet" && extension.eq_ignore_ascii_case("magnet");
    let (stem, extension) = if placeholder_magnet_ext {
        (
            stem.to_string(),
            infer_extension_from_url(url).unwrap_or_else(|| "mp4".into()),
        )
    } else if allowed_media_extension(extension) {
        (stem.to_string(), extension.to_ascii_lowercase())
    } else {
        let inferred = infer_extension_from_url(url).unwrap_or_else(|| "mp4".into());
        // Keep a dot in names like "Episode.1" before appending the real
        // media extension: "Episode.1.mp4".
        (cleaned.clone(), inferred)
    };
    let extension_suffix = format!(".{extension}");
    let max_stem_chars = 140usize.saturating_sub(extension_suffix.chars().count());
    let mut stem: String = stem.chars().take(max_stem_chars).collect();
    stem = stem.trim_end_matches([' ', '.']).to_string();
    if stem.is_empty() {
        stem = "vv-download".into();
    }
    format!("{stem}{extension_suffix}")
}

const MAX_FOLDER_NAME_BYTES: usize = 180;

/// Keep a project title usable as one directory name on macOS, Linux and
/// Windows. Path separators, control characters and other filesystem-reserved
/// characters become underscores; a blank or dot-only title gets a fallback.
pub(crate) fn sanitize_folder_name(input: &str) -> String {
    let cleaned: String = input
        .trim()
        .chars()
        .map(|c| {
            if c.is_control() || matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') {
                '_'
            } else {
                c
            }
        })
        .collect();
    let trimmed = cleaned.trim_matches(|c: char| c == ' ' || c == '.' || c.is_whitespace());
    let mut end = 0usize;
    for (index, character) in trimmed.char_indices() {
        let next = index + character.len_utf8();
        if next > MAX_FOLDER_NAME_BYTES {
            break;
        }
        end = next;
    }
    let shortened =
        trimmed[..end].trim_end_matches(|c: char| c == ' ' || c == '.' || c.is_whitespace());
    if shortened.is_empty() {
        "vv-download".into()
    } else {
        shortened.to_string()
    }
}

async fn reserve_destination(dir: &Path, name: &str) -> Result<PathBuf, String> {
    let (stem, extension) = split_valid_extension(name);
    for index in 1..=9999u32 {
        let candidate_name = if index == 1 {
            name.to_string()
        } else if extension.is_empty() {
            format!("{stem} ({index})")
        } else {
            format!("{stem} ({index}).{extension}")
        };
        let candidate = dir.join(candidate_name);
        match OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&candidate)
            .await
        {
            Ok(file) => {
                drop(file);
                return Ok(candidate);
            }
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(error) => {
                return Err(format!(
                    "无法在下载目录创建文件 {}：{error}",
                    candidate.display()
                ))
            }
        }
    }
    Err("下载目录里同名文件过多，无法为下载创建唯一文件名。".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitizes_paths_and_control_characters() {
        let name = sanitize_file_name(
            "../../My: Video?.mp4",
            "http",
            "https://cdn.example/fallback.mp4",
        );
        assert!(!name.contains('/'));
        assert!(!name.contains('\\'));
        assert!(name.ends_with(".mp4"));
    }

    #[test]
    fn sanitizes_project_folder_names_to_one_safe_segment() {
        assert_eq!(
            sanitize_folder_name("  My: Trip / Day?  "),
            "My_ Trip _ Day_"
        );
        assert_eq!(sanitize_folder_name("..."), "vv-download");
        assert_eq!(sanitize_folder_name("   "), "vv-download");
        let traversal = sanitize_folder_name("../../escape/..");
        assert!(!traversal.contains('/'));
        assert!(!traversal.contains('\\'));
        assert_eq!(Path::new(&traversal).components().count(), 1);
        let long = sanitize_folder_name(&"夜".repeat(100));
        assert_eq!(long.len(), 180);
        assert_eq!(long.chars().count(), 60);
    }

    #[test]
    fn download_request_folder_name_is_optional_and_camel_cased() {
        let legacy: DownloadRequest = serde_json::from_value(serde_json::json!({
            "url": "https://cdn.example/one.jpg",
            "source": "x",
            "kind": "http",
            "suggestedName": "one.jpg"
        }))
        .unwrap();
        assert!(legacy.folder_name.is_none());
        let grouped: DownloadRequest = serde_json::from_value(serde_json::json!({
            "url": "https://cdn.example/one.jpg",
            "source": "x",
            "kind": "http",
            "suggestedName": "one.jpg",
            "folderName": "Post title"
        }))
        .unwrap();
        assert_eq!(grouped.folder_name.as_deref(), Some("Post title"));
    }

    #[tokio::test]
    async fn project_folder_is_created_safely_and_reused_for_gallery_files() {
        let root = std::env::temp_dir().join(format!("vv-folder-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root).await.unwrap();
        let folder = resolve_download_folder(&root, Some("My: Trip / Day?"))
            .await
            .unwrap();
        assert_eq!(folder, root.join("My_ Trip _ Day_"));
        assert!(folder.is_dir());
        assert_eq!(
            resolve_download_folder(&root, Some("My: Trip / Day?"))
                .await
                .unwrap(),
            folder
        );
        let first = reserve_destination(&folder, "photo-01.jpg").await.unwrap();
        let second = reserve_destination(&folder, "photo-01.jpg").await.unwrap();
        assert_eq!(first.parent(), Some(folder.as_path()));
        assert_eq!(second.file_name().unwrap(), "photo-01 (2).jpg");
        assert_eq!(resolve_download_folder(&root, None).await.unwrap(), root);
        assert_eq!(
            resolve_download_folder(&root, Some("   ")).await.unwrap(),
            root
        );
        assert_eq!(
            resolve_download_folder(&root, Some("...")).await.unwrap(),
            root.join("vv-download")
        );
        fs::remove_dir_all(&root).await.unwrap();
    }

    #[tokio::test]
    async fn existing_file_blocks_a_project_folder_with_a_clear_error() {
        let root = std::env::temp_dir().join(format!("vv-folder-file-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root).await.unwrap();
        fs::write(root.join("Project"), b"not a directory")
            .await
            .unwrap();
        let error = resolve_download_folder(&root, Some("Project"))
            .await
            .unwrap_err();
        assert!(error.contains("普通文件夹"));
        assert!(root.join("Project").is_file());
        fs::remove_dir_all(&root).await.unwrap();
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn project_folder_rejects_symlinks_instead_of_following_them() {
        use std::os::unix::fs::symlink;

        let root = std::env::temp_dir().join(format!("vv-folder-link-{}", uuid::Uuid::new_v4()));
        let target =
            std::env::temp_dir().join(format!("vv-folder-target-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root).await.unwrap();
        fs::create_dir_all(&target).await.unwrap();
        symlink(&target, root.join("Linked Project")).unwrap();
        let error = resolve_download_folder(&root, Some("Linked Project"))
            .await
            .unwrap_err();
        assert!(error.contains("普通文件夹"));
        assert!(!first_file_in(&target));
        fs::remove_dir_all(&root).await.unwrap();
        fs::remove_dir_all(&target).await.unwrap();
    }

    fn first_file_in(dir: &Path) -> bool {
        std::fs::read_dir(dir)
            .map(|entries| entries.flatten().next().is_some())
            .unwrap_or(false)
    }

    #[test]
    fn keeps_known_http_extension_and_infers_missing_one() {
        assert_eq!(
            sanitize_file_name("Night Flight.webm", "http", "https://cdn.example/other.mp4"),
            "Night Flight.webm"
        );
        assert_eq!(
            sanitize_file_name(
                "Night Flight",
                "http",
                "https://cdn.example/clip.mp4?token=1"
            ),
            "Night Flight.mp4"
        );
        assert_eq!(
            sanitize_file_name("Episode.1", "http", "https://cdn.example/stream"),
            "Episode.1.mp4"
        );
    }

    #[test]
    fn magnet_name_uses_media_extension_for_real_downloads() {
        assert_eq!(
            sanitize_file_name(
                "After Hours Archive 02",
                "magnet",
                "magnet:?xt=urn:btih:abc"
            ),
            "After Hours Archive 02.mp4"
        );
        assert_eq!(
            sanitize_file_name("existing.MAGNET", "magnet", "magnet:?xt=urn:btih:abc"),
            "existing.mp4"
        );
        assert_eq!(
            sanitize_file_name(".magnet", "magnet", "magnet:?xt=urn:btih:abc"),
            "magnet.mp4"
        );
        assert_eq!(
            sanitize_file_name("...", "magnet", "magnet:?xt=urn:btih:abc"),
            "vv-download.mp4"
        );
        assert_eq!(
            sanitize_file_name("Episode.webm", "magnet", "magnet:?xt=urn:btih:abc"),
            "Episode.webm"
        );
    }

    #[test]
    fn long_chinese_names_truncate_without_losing_extension() {
        let title = "夜".repeat(200);
        let name = sanitize_file_name(&title, "http", "https://cdn.example/video.mp4");
        assert!(name.ends_with(".mp4"));
        assert_eq!(name.chars().count(), 140);
        assert!(name.chars().filter(|c| *c == '夜').count() <= 136);
    }

    #[test]
    fn temp_path_is_sibling_dotfile() {
        let dest = Path::new("/tmp/vv/Title.mp4");
        let part = temporary_path(dest, "task-1");
        assert_eq!(part, PathBuf::from("/tmp/vv/.Title.mp4.task-1.part"));
        assert_eq!(part.parent(), dest.parent());
        assert_eq!(
            telegram_temp_path(dest, "task-1"),
            PathBuf::from("/tmp/vv/.Title.mp4.task-1.telegram")
        );
        assert_eq!(
            magnet_temp_dir(dest, "task-1"),
            PathBuf::from("/tmp/vv/.Title.mp4.task-1.magnet")
        );
    }

    #[test]
    fn validates_telegram_download_kind_and_target() {
        assert_eq!(
            normalize_download_request(" Telegram ", " https://t.me/telegram/441?embed=1 ")
                .unwrap(),
            (
                "telegram".into(),
                "https://t.me/telegram/441?embed=1".into()
            )
        );
        assert!(normalize_download_request("telegram", "https://t.me/+invite").is_err());
        assert!(normalize_download_request("telegram", "https://x.com/user/status/1").is_err());
        assert!(normalize_download_request("ftp", "https://example.com/a")
            .unwrap_err()
            .contains("不支持的下载类型"));
        assert!(normalize_download_request("http", "https://cdn.example/live.m3u8").is_err());
        assert!(normalize_download_request("http", "https://cdn.example/clip.mp4").is_ok());
    }

    #[test]
    fn accepts_gallery_original_as_an_http_download() {
        assert_eq!(
            normalize_download_request("gallery", " https://cdn.example/gallery/one.jpg ").unwrap(),
            (
                "gallery".into(),
                "https://cdn.example/gallery/one.jpg".into(),
            )
        );
        assert!(
            normalize_download_request("gallery", "ftp://cdn.example/gallery/one.jpg").is_err()
        );
    }

    #[test]
    fn split_extension_handles_dots_and_no_extension() {
        assert_eq!(split_valid_extension("a.mp4"), ("a", "mp4"));
        assert_eq!(split_valid_extension("Episode.1"), ("Episode", "1"));
        assert_eq!(split_valid_extension("plain"), ("plain", ""));
        assert_eq!(split_valid_extension(".hidden"), (".hidden", ""));
    }

    #[test]
    fn rejects_incomplete_http_responses_and_allows_unknown_length() {
        assert!(ensure_complete_size(100, None).is_ok());
        assert!(ensure_complete_size(100, Some(100)).is_ok());
        let short = ensure_complete_size(99, Some(100)).unwrap_err();
        assert!(short.contains("预期 100 字节，实际收到 99 字节"));
        assert!(ensure_complete_size(101, Some(100)).is_err());
    }

    fn pending_job(id: &str, status: &str) -> DownloadJob {
        DownloadJob {
            id: id.into(),
            item_id: None,
            url: "https://cdn.example/video.mp4".into(),
            suggested_name: "video.mp4".into(),
            source: "web".into(),
            kind: "http".into(),
            status: status.into(),
            bytes_downloaded: 5,
            total_bytes: Some(5),
            speed_bps: 1.0,
            dest_path: None,
            error: None,
            created_at: now_iso(),
            updated_at: now_iso(),
        }
    }

    #[test]
    fn telegram_temp_path_is_cleaned_with_active_artifacts() {
        let dir = std::env::temp_dir().join(format!("vv-telegram-clean-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let destination = dir.join("clip.mp4");
        std::fs::write(&destination, b"").unwrap();
        let part = telegram_temp_path(&destination, "tg-task");
        std::fs::write(&part, b"partial").unwrap();
        let mut job = pending_job("tg-task", "cancelled");
        job.kind = "telegram".into();
        job.source = "telegram".into();
        job.dest_path = Some(destination.to_string_lossy().into_owned());

        cleanup_active_artifacts_for(&job);

        assert!(!part.exists());
        assert!(!destination.exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn completion_moves_the_reserved_file_and_marks_the_job() {
        let dir = std::env::temp_dir().join(format!("vv-finish-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let part = dir.join(".video.part");
        let destination = dir.join("video.mp4");
        std::fs::write(&part, b"video").unwrap();
        let mut jobs = HashMap::from([("done".to_string(), pending_job("done", "downloading"))]);

        let finished = finish_active_job(&mut jobs, "done", &part, &destination, |job| {
            job.status = "completed".into();
        })
        .unwrap();

        assert_eq!(finished.unwrap().status, "completed");
        assert!(!part.exists());
        assert_eq!(std::fs::read(&destination).unwrap(), b"video");
        assert_eq!(jobs["done"].status, "completed");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn cancelled_job_cannot_be_finished_or_rename_the_part_file() {
        let dir = std::env::temp_dir().join(format!("vv-cancel-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let part = dir.join(".video.part");
        let destination = dir.join("video.mp4");
        std::fs::write(&part, b"partial").unwrap();
        let mut jobs = HashMap::from([
            (
                "cancelled".to_string(),
                pending_job("cancelled", "cancelled"),
            ),
            ("failed".to_string(), pending_job("failed", "failed")),
            (
                "completed".to_string(),
                pending_job("completed", "completed"),
            ),
        ]);

        for id in ["cancelled", "failed", "completed", "removed"] {
            let finished = finish_active_job(&mut jobs, id, &part, &destination, |_| {
                panic!("must not mutate")
            })
            .unwrap();
            assert!(finished.is_none());
            assert!(part.exists());
            assert!(!destination.exists());
        }
        assert_eq!(jobs["cancelled"].status, "cancelled");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[tokio::test]
    async fn delete_local_file_removes_files_and_torrent_directories() {
        let dir = std::env::temp_dir().join(format!("vv-delete-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("video.mp4");
        std::fs::write(&file, b"video").unwrap();
        let file_arg = file.to_string_lossy().into_owned();
        let dir_arg = dir.to_string_lossy().into_owned();

        delete_local_file(file_arg.clone()).await.unwrap();
        assert!(!file.exists());
        // Repeating the request after the file vanished is harmless.
        delete_local_file(file_arg).await.unwrap();
        std::fs::create_dir_all(dir.join("Extras")).unwrap();
        std::fs::write(dir.join("movie.mkv"), b"movie").unwrap();
        std::fs::write(dir.join("Extras/clip.mp4"), b"clip").unwrap();

        delete_local_file(dir_arg).await.unwrap();
        assert!(!dir.exists());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn delete_local_file_rejects_symlinks_without_removing_their_target() {
        use std::os::unix::fs::symlink;

        let dir = std::env::temp_dir().join(format!("vv-symlink-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let target = dir.join("keep.mp4");
        let link = dir.join("link.mp4");
        std::fs::write(&target, b"keep").unwrap();
        symlink(&target, &link).unwrap();

        let error = delete_local_file(link.to_string_lossy().into_owned())
            .await
            .unwrap_err();
        assert!(error.contains("符号链接"));
        assert!(target.exists());
        assert!(link.symlink_metadata().is_ok());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[tokio::test]
    async fn delete_local_file_requires_an_absolute_path() {
        let error = delete_local_file("relative/video.mp4".into())
            .await
            .unwrap_err();
        assert!(error.contains("绝对路径"));
    }

    #[tokio::test]
    async fn resolve_local_media_picks_the_largest_video_from_a_torrent_folder() {
        let dir = std::env::temp_dir().join(format!("vv-media-{}", uuid::Uuid::new_v4()));
        let extras = dir.join("Extras");
        std::fs::create_dir_all(&extras).unwrap();
        let movie = dir.join("movie.mkv");
        std::fs::write(&movie, b"larger movie").unwrap();
        std::fs::write(extras.join("clip.mp4"), b"clip").unwrap();
        std::fs::write(dir.join("notes.txt"), b"notes").unwrap();
        std::fs::write(dir.join("empty.mp4"), b"").unwrap();

        let resolved = resolve_local_media(dir.to_string_lossy().into_owned())
            .await
            .unwrap();
        assert_eq!(PathBuf::from(resolved), movie);
        let unchanged = resolve_local_media(movie.to_string_lossy().into_owned())
            .await
            .unwrap();
        assert_eq!(PathBuf::from(unchanged), movie);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn torrent_helpers_collect_files_and_avoid_overwriting_output_folders() {
        let root = std::env::temp_dir().join(format!("vv-torrent-{}", uuid::Uuid::new_v4()));
        let dir = root.join("download");
        std::fs::create_dir_all(dir.join("Extras")).unwrap();
        let movie = dir.join("movie.mp4");
        let extra = dir.join("Extras/clip.mp4");
        std::fs::write(&movie, b"movie").unwrap();
        std::fs::write(&extra, b"clip").unwrap();
        std::fs::write(dir.join("empty.mp4"), b"").unwrap();
        let files = collect_torrent_files(&dir);
        assert_eq!(files.len(), 2);
        assert!(files.contains(&movie));
        assert!(files.contains(&extra));

        let destination = root.join("Title.mp4");
        std::fs::create_dir_all(root.join("Title")).unwrap();
        assert_eq!(
            torrent_output_directory(&destination),
            root.join("Title (2)")
        );
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn appends_public_trackers_to_magnet_urls_without_duplicates() {
        let original =
            "magnet:?xt=urn:btih:B3D&dn=Demo&tr=https%3A%2F%2Ftracker.example%2Fannounce";
        let result = magnet_with_public_trackers(original);
        assert!(result.starts_with(original));
        let parsed = url::Url::parse(&result).unwrap();
        let trackers: Vec<String> = parsed
            .query_pairs()
            .filter(|(key, _)| key == "tr")
            .map(|(_, value)| value.into_owned())
            .collect();
        assert_eq!(
            trackers
                .iter()
                .filter(|tracker| tracker.as_str() == "https://tracker.example/announce")
                .count(),
            1
        );
        assert!(trackers
            .iter()
            .any(|tracker| tracker == "http://tracker.opentrackr.org:1337/announce"));
        assert_eq!(trackers.len(), PUBLIC_MAGNET_TRACKERS.len() + 1);
        assert_eq!(magnet_with_public_trackers(&result), result);

        let existing_public =
            "magnet:?xt=urn:btih:B3D&tr=http%3A%2F%2Ftracker.opentrackr.org%3A1337%2Fannounce";
        let deduped = magnet_with_public_trackers(existing_public);
        let parsed = url::Url::parse(&deduped).unwrap();
        let trackers: Vec<String> = parsed
            .query_pairs()
            .filter(|(key, _)| key == "tr")
            .map(|(_, value)| value.into_owned())
            .collect();
        assert_eq!(
            trackers
                .iter()
                .filter(|tracker| tracker.as_str() == "http://tracker.opentrackr.org:1337/announce")
                .count(),
            1
        );
        assert_eq!(trackers.len(), PUBLIC_MAGNET_TRACKERS.len());
    }

    #[test]
    fn identifies_vpn_tunnel_and_physical_default_interface() {
        assert!(is_vpn_tunnel_interface("utun6"));
        assert!(is_vpn_tunnel_interface("ppp0"));
        assert!(!is_vpn_tunnel_interface("en0"));
        let table = "default 198.18.0.1 UGScg utun6\ndefault 172.20.10.1 UGScIg en0\n";
        assert_eq!(
            physical_default_interface_from_netstat(table).as_deref(),
            Some("en0")
        );
        assert_eq!(
            physical_default_interface_from_netstat("default 192.168.1.1 UGScg en7\n").as_deref(),
            Some("en7")
        );
        assert_eq!(
            physical_default_interface_from_netstat("default 198.18.0.1 UGScg utun3\n"),
            None
        );
        assert!(VPN_DHT_BOOTSTRAP_ADDRS.iter().all(|address| {
            address
                .rsplit_once(':')
                .is_some_and(|(_, port)| port.parse::<u16>().is_ok())
        }));
    }

    #[test]
    fn magnet_content_uses_torrent_paths_skips_padding_and_sums_real_files() {
        let content = magnet_content_from_parts(
            Some("Example Pack".into()),
            vec![
                ("Example Pack/episode-01.mp4".to_string(), 1_500_000, false),
                (".pad/512".to_string(), 512, true),
                ("Example Pack/extras/cover.jpg".to_string(), 512_000, false),
            ],
        );
        assert_eq!(content.name.as_deref(), Some("Example Pack"));
        assert_eq!(content.files.len(), 2);
        assert_eq!(content.files[0].path, "Example Pack/episode-01.mp4");
        assert_eq!(content.files[0].size, 1_500_000);
        assert_eq!(content.files[1].path, "Example Pack/extras/cover.jpg");
        assert_eq!(content.total_bytes, 2_012_000);

        let saturated = magnet_content_from_parts(
            None,
            [
                ("one".to_string(), u64::MAX, false),
                ("two".to_string(), 1, false),
            ],
        );
        assert_eq!(saturated.total_bytes, u64::MAX);
    }

    #[test]
    fn magnet_content_serializes_for_the_import_preview() {
        let content = magnet_content_from_parts(
            Some("Example Pack".into()),
            [("Example Pack/episode-01.mp4".to_string(), 2_012_000, false)],
        );
        let json = serde_json::to_value(&content).unwrap();
        assert_eq!(json["name"], "Example Pack");
        assert_eq!(json["totalBytes"], 2_012_000);
        assert_eq!(json["files"][0]["path"], "Example Pack/episode-01.mp4");
        assert_eq!(json["files"][0]["size"], 2_012_000);

        let unnamed = magnet_content_from_parts(None, []);
        assert_eq!(
            serde_json::to_value(&unnamed).unwrap(),
            serde_json::json!({ "files": [], "totalBytes": 0 })
        );
    }

    #[ignore = "loopback BitTorrent integration test; run explicitly with -- --ignored"]
    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn inspect_magnet_reads_metadata_from_a_local_seed() {
        use librqbit::CreateTorrentOptions;

        const FIXTURE_LEN: usize = 24_000;
        let root = std::env::temp_dir().join(format!("vv-inspect-magnet-{}", Uuid::new_v4()));
        fs::create_dir_all(&root).await.unwrap();
        let fixture = root.join("fixture.mp4");
        fs::write(&fixture, vec![0x5a_u8; FIXTURE_LEN])
            .await
            .unwrap();

        let tracker_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let tracker_addr = tracker_listener.local_addr().unwrap();
        let tracker_url = format!("http://{tracker_addr}/announce");

        let seed_options = SessionOptions {
            dht: None,
            listen: Some(ListenerOptions {
                mode: ListenerMode::TcpOnly,
                listen_addr: "127.0.0.1:0".parse().unwrap(),
                ipv4_only: true,
                ..Default::default()
            }),
            disable_local_service_discovery: true,
            ipv4_only: true,
            ..Default::default()
        };
        let seed_session = Session::new_with_opts(root.join("seed"), seed_options)
            .await
            .unwrap();
        let seed_port = seed_session.listen_addr().unwrap().port();

        let mut peers = vec![127_u8, 0, 0, 1];
        peers.extend_from_slice(&seed_port.to_be_bytes());
        let mut body = b"d8:intervali30e5:peers6:".to_vec();
        body.extend_from_slice(&peers);
        body.push(b'e');
        let headers = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            body.len()
        );
        let tracker_task = tokio::spawn(async move {
            loop {
                let (mut stream, _) = tracker_listener.accept().await.expect("tracker accept");
                let mut request = [0_u8; 2048];
                let _ = stream.read(&mut request).await;
                let _ = stream.write_all(headers.as_bytes()).await;
                let _ = stream.write_all(&body).await;
                let _ = stream.shutdown().await;
            }
        });

        let (created, _seed_handle) = seed_session
            .create_and_serve_torrent(
                &fixture,
                CreateTorrentOptions {
                    name: None,
                    trackers: vec![tracker_url.clone()],
                    piece_length: Some(32_768),
                },
            )
            .await
            .expect("seed the fixture torrent");
        let encoded_tracker: String =
            url::form_urlencoded::byte_serialize(tracker_url.as_bytes()).collect();
        let magnet = format!(
            "magnet:?xt=urn:btih:{}&dn=fixture.mp4&tr={encoded_tracker}",
            created.info_hash().as_string()
        );
        let result = tokio::time::timeout(
            Duration::from_secs(20),
            inspect_magnet_with_network(&magnet, None, false),
        )
        .await;
        seed_session.stop().await;
        tracker_task.abort();
        let _ = fs::remove_dir_all(&root).await;

        let content = result
            .expect("loopback metadata fetch must finish within 20 seconds")
            .expect("loopback magnet metadata must load");
        assert_eq!(content.name.as_deref(), Some("fixture.mp4"));
        assert_eq!(content.files.len(), 1);
        assert_eq!(content.files[0].path, "fixture.mp4");
        assert_eq!(content.files[0].size, FIXTURE_LEN as u64);
        assert_eq!(content.total_bytes, FIXTURE_LEN as u64);
    }
}

#[test]
fn http_download_rejects_hls_playlists_but_allows_single_files() {
    let hls_error = validate_http_download_url("https://cdn.example/live/index.M3U8?token=1")
        .expect_err("HLS playlist must not be downloaded as a fake video");
    assert!(hls_error.contains("HLS 播放列表"));
    assert!(validate_http_download_url("https://cdn.example/live/index.ts").is_ok());
    assert!(validate_http_download_url("https://cdn.example/clip.webm?token=1").is_ok());
    assert!(validate_http_download_url("https://cdn.example/redirect?file=index.m3u8").is_ok());
    assert!(validate_http_download_url("ftp://cdn.example/clip.mp4").is_err());
    assert!(validate_http_download_url("https://").is_err());
}

#[test]
fn identifies_hls_manifests_by_content_even_without_an_m3u8_path() {
    assert!(looks_like_hls_playlist(
        b"#EXTM3U\n#EXT-X-VERSION:3\n#EXTINF:4.0,\nsegment.ts\n"
    ));
    assert!(looks_like_hls_playlist(
        b"\xEF\xBB\xBF \n#EXTM3U\n#EXT-X-TARGETDURATION:6\n"
    ));
    assert!(!looks_like_hls_playlist(b"#EXTM3U-NOT-A-PLAYLIST"));
    assert!(!looks_like_hls_playlist(b"\x00\x00\x00\x18ftypmp42"));
}
