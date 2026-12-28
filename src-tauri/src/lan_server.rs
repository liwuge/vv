use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, SocketAddr, UdpSocket};
use std::path::Path;
use std::time::{Duration, Instant};

use percent_encoding::{percent_decode_str, utf8_percent_encode, NON_ALPHANUMERIC};
use ring::rand::{SecureRandom, SystemRandom};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{oneshot, Mutex};
use tokio::time::timeout;

use crate::models::MediaItem;

const SESSION_COOKIE: &str = "vv_lan_session";
const SESSION_TTL: Duration = Duration::from_secs(12 * 60 * 60);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(15);
const MAX_HEADER_BYTES: usize = 64 * 1024;
const MAX_BODY_BYTES: usize = 64 * 1024;
const MIN_PORT: u16 = 1024;
const MAX_LOGIN_FAILURES: u32 = 5;
const LOGIN_ATTEMPT_WINDOW: Duration = Duration::from_secs(15 * 60);
const LOGIN_BLOCK_BASE: Duration = Duration::from_secs(30);
const LOGIN_BLOCK_MAX: Duration = Duration::from_secs(5 * 60);
const MAX_TRACKED_LOGIN_CLIENTS: usize = 1024;

#[derive(Clone, Copy, Default)]
struct LoginAttempt {
    failures: u32,
    last_failure: Option<Instant>,
}

impl LoginAttempt {
    fn blocked_for(&self, now: Instant) -> Option<Duration> {
        if self.failures < MAX_LOGIN_FAILURES {
            return None;
        }
        let last_failure = self.last_failure?;
        if now.saturating_duration_since(last_failure) > LOGIN_ATTEMPT_WINDOW {
            return None;
        }
        let exponent = (self.failures - MAX_LOGIN_FAILURES).min(4);
        let wait = LOGIN_BLOCK_BASE
            .saturating_mul(1u32 << exponent)
            .min(LOGIN_BLOCK_MAX);
        let blocked_until = last_failure + wait;
        blocked_until
            .checked_duration_since(now)
            .filter(|remaining| !remaining.is_zero())
    }
}

struct RunningServer {
    port: u16,
    shutdown: oneshot::Sender<()>,
    done: oneshot::Receiver<()>,
}

/// Shared server state. Tauri owns one instance for the entire app lifetime, so
/// the LAN listener survives closing or hiding the desktop window.
#[derive(Default)]
pub struct LanServerState {
    runtime: Mutex<Option<RunningServer>>,
    sessions: Mutex<HashMap<String, Instant>>,
    last_error: Mutex<Option<String>>,
    login_gate: Mutex<()>,
    login_failures: Mutex<HashMap<IpAddr, LoginAttempt>>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LanAccessStatus {
    pub running: bool,
    pub port: u16,
    pub urls: Vec<String>,
    pub error: Option<String>,
}

impl LanServerState {
    async fn status(&self) -> LanAccessStatus {
        let mut runtime = self.runtime.lock().await;
        if runtime
            .as_ref()
            .is_some_and(|running| running.shutdown.is_closed())
        {
            *runtime = None;
        }
        let port = runtime.as_ref().map(|running| running.port);
        let urls = port
            .map(|port| {
                let mut urls = Vec::new();
                if let Some(ip) = lan_ipv4() {
                    urls.push(format!("http://{ip}:{port}"));
                }
                urls.push(format!("http://127.0.0.1:{port}"));
                urls
            })
            .unwrap_or_default();
        LanAccessStatus {
            running: port.is_some(),
            port: port.unwrap_or(0),
            urls,
            error: self.last_error.lock().await.clone(),
        }
    }

    async fn stop(&self) {
        let running = self.runtime.lock().await.take();
        if let Some(mut running) = running {
            let _ = running.shutdown.send(());
            // Wait until the old listener is dropped before a restart can bind the same port.
            let _ = timeout(Duration::from_secs(2), &mut running.done).await;
        }
    }

    pub async fn clear_sessions(&self) {
        self.sessions.lock().await.clear();
    }

    async fn new_session(&self) -> Option<String> {
        let mut bytes = [0u8; 32];
        SystemRandom::new().fill(&mut bytes).ok()?;
        let hex = b"0123456789abcdef";
        let mut token = String::with_capacity(64);
        for byte in bytes {
            token.push(hex[(byte >> 4) as usize] as char);
            token.push(hex[(byte & 0x0f) as usize] as char);
        }
        let now = Instant::now();
        let mut sessions = self.sessions.lock().await;
        sessions.retain(|_, expiry| *expiry > now);
        sessions.insert(token.clone(), now + SESSION_TTL);
        Some(token)
    }

    async fn valid_session(&self, token: &str) -> bool {
        let now = Instant::now();
        let mut sessions = self.sessions.lock().await;
        sessions.retain(|_, expiry| *expiry > now);
        sessions.contains_key(token)
    }

    async fn remove_session(&self, token: &str) {
        self.sessions.lock().await.remove(token);
    }

    async fn login_block_remaining(&self, client: IpAddr) -> Option<Duration> {
        let now = Instant::now();
        let mut attempts = self.login_failures.lock().await;
        attempts.retain(|_, attempt| {
            attempt
                .last_failure
                .is_some_and(|last| now.saturating_duration_since(last) <= LOGIN_ATTEMPT_WINDOW)
        });
        attempts
            .get(&client)
            .and_then(|attempt| attempt.blocked_for(now))
    }

    async fn record_login_failure(&self, client: IpAddr) {
        let now = Instant::now();
        let mut attempts = self.login_failures.lock().await;
        attempts.retain(|_, attempt| {
            attempt
                .last_failure
                .is_some_and(|last| now.saturating_duration_since(last) <= LOGIN_ATTEMPT_WINDOW)
        });
        if attempts.len() >= MAX_TRACKED_LOGIN_CLIENTS && !attempts.contains_key(&client) {
            if let Some(oldest) = attempts
                .iter()
                .min_by_key(|(_, attempt)| attempt.last_failure)
                .map(|(ip, _)| *ip)
            {
                attempts.remove(&oldest);
            }
        }
        let attempt = attempts.entry(client).or_default();
        attempt.failures = attempt.failures.saturating_add(1).min(32);
        attempt.last_failure = Some(now);
    }

    async fn clear_login_failures(&self, client: IpAddr) {
        self.login_failures.lock().await.remove(&client);
    }
}

fn lan_ipv4() -> Option<Ipv4Addr> {
    // A UDP connect performs route selection without sending a packet.
    let socket = UdpSocket::bind("0.0.0.0:0").ok()?;
    socket.connect("8.8.8.8:80").ok()?;
    match socket.local_addr().ok()?.ip() {
        std::net::IpAddr::V4(ip) if !ip.is_loopback() && !ip.is_unspecified() => Some(ip),
        _ => None,
    }
}

fn valid_port(port: u16) -> bool {
    port >= MIN_PORT
}

async fn access_password_exists(app: &AppHandle) -> Result<bool, String> {
    let path = crate::access_path(app)?;
    tokio::task::spawn_blocking(move || crate::access::has_password(&path))
        .await
        .map_err(|error| format!("检查访问密码时任务异常：{error}"))?
}

async fn launch(app: &AppHandle, state: &LanServerState, port: u16) -> Result<(), String> {
    let listener = TcpListener::bind(SocketAddr::from(([0, 0, 0, 0], port)))
        .await
        .map_err(|error| format!("无法监听局域网端口 {port}：{error}"))?;
    let (shutdown, receiver) = oneshot::channel();
    let (done, done_receiver) = oneshot::channel();
    {
        let mut runtime = state.runtime.lock().await;
        *runtime = Some(RunningServer {
            port,
            shutdown,
            done: done_receiver,
        });
        *state.last_error.lock().await = None;
    }
    let server_app = app.clone();
    tokio::spawn(async move {
        run_server(listener, receiver, done, server_app).await;
    });
    Ok(())
}

async fn run_server(
    listener: TcpListener,
    mut shutdown: oneshot::Receiver<()>,
    done: oneshot::Sender<()>,
    app: AppHandle,
) {
    loop {
        tokio::select! {
            _ = &mut shutdown => break,
            accepted = listener.accept() => match accepted {
                Ok((stream, _)) => {
                    let app = app.clone();
                    tokio::spawn(async move {
                        if let Err(error) = handle_connection(stream, app).await {
                            if error != "connection closed" {
                                eprintln!("[vv] LAN request failed: {error}");
                            }
                        }
                    });
                }
                Err(error) => {
                    eprintln!("[vv] LAN accept error: {error}");
                    if let Some(state) = app.try_state::<LanServerState>() {
                        *state.last_error.lock().await = Some(format!("局域网连接中断：{error}"));
                    }
                    tokio::time::sleep(Duration::from_millis(200)).await;
                }
            }
        }
    }
    let _ = done.send(());
}

async fn persist_enabled(app: &AppHandle, enabled: bool, port: u16) -> Result<(), String> {
    let mut settings = crate::read_settings(app).await?;
    settings.lan_server_enabled = enabled;
    settings.lan_server_port = port;
    crate::write_settings(app, &settings).await
}

/// Restore the listener after an app restart when it was left enabled.
pub async fn restore(app: &AppHandle) {
    let settings = match crate::read_settings(app).await {
        Ok(settings) => settings,
        Err(_) => return,
    };
    if !settings.lan_server_enabled {
        return;
    }
    let state = app.state::<LanServerState>();
    let port = settings.lan_server_port;
    if !valid_port(port) {
        *state.last_error.lock().await = Some("局域网端口必须在 1024 到 65535 之间".into());
        return;
    }
    match access_password_exists(app).await {
        Ok(true) => {}
        Ok(false) => {
            *state.last_error.lock().await = Some("请先设置访问密码，再开启局域网访问".into());
            return;
        }
        Err(error) => {
            *state.last_error.lock().await = Some(error);
            return;
        }
    }
    if let Err(error) = launch(app, state.inner(), port).await {
        *state.last_error.lock().await = Some(error);
    }
}

/// Stop the old listener and restart from the replaced database. Existing LAN
/// sessions are bound to the previous access password and must not survive.
pub async fn reload_after_database_change(app: &AppHandle) {
    {
        let state = app.state::<LanServerState>();
        state.stop().await;
        state.clear_sessions().await;
        *state.last_error.lock().await = None;
    }
    restore(app).await;
}

#[tauri::command]
pub async fn lan_access_status(
    state: tauri::State<'_, LanServerState>,
) -> Result<LanAccessStatus, String> {
    Ok(state.status().await)
}

#[tauri::command]
pub async fn lan_access_start(
    app: AppHandle,
    state: tauri::State<'_, LanServerState>,
    port: u16,
) -> Result<LanAccessStatus, String> {
    if !valid_port(port) {
        return Err("局域网端口必须在 1024 到 65535 之间".into());
    }
    if !access_password_exists(&app).await? {
        return Err("请先设置访问密码，再开启局域网访问".into());
    }
    state.stop().await;
    launch(&app, state.inner(), port).await?;
    if let Err(error) = persist_enabled(&app, true, port).await {
        state.stop().await;
        return Err(error);
    }
    Ok(state.status().await)
}

#[tauri::command]
pub async fn lan_access_stop(
    app: AppHandle,
    state: tauri::State<'_, LanServerState>,
) -> Result<LanAccessStatus, String> {
    state.stop().await;
    state.clear_sessions().await;
    let settings = crate::read_settings(&app).await?;
    persist_enabled(&app, false, settings.lan_server_port).await?;
    *state.last_error.lock().await = None;
    Ok(state.status().await)
}

struct HttpRequest {
    method: String,
    target: String,
    headers: HashMap<String, String>,
    body: Vec<u8>,
}

impl HttpRequest {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers.get(name).map(String::as_str)
    }
}

async fn read_request(stream: &mut TcpStream) -> Result<HttpRequest, String> {
    let mut buffer = Vec::new();
    let mut chunk = [0u8; 4096];
    let head_end = loop {
        if let Some(position) = buffer.windows(4).position(|window| window == b"\r\n\r\n") {
            break position;
        }
        if buffer.len() > MAX_HEADER_BYTES {
            return Err("request head too large".into());
        }
        let read = stream
            .read(&mut chunk)
            .await
            .map_err(|error| format!("reading request failed: {error}"))?;
        if read == 0 {
            return Err("connection closed".into());
        }
        buffer.extend_from_slice(&chunk[..read]);
    };
    if head_end > MAX_HEADER_BYTES {
        return Err("request head too large".into());
    }
    let head = String::from_utf8(buffer[..head_end].to_vec())
        .map_err(|_| "request headers are not UTF-8".to_string())?;
    let mut lines = head.split("\r\n");
    let mut request_line = lines.next().unwrap_or_default().split_whitespace();
    let method = request_line.next().ok_or("missing method")?.to_string();
    let target = request_line.next().ok_or("missing target")?.to_string();
    if !target.starts_with('/') {
        return Err("invalid request target".into());
    }
    let mut headers = HashMap::new();
    for line in lines {
        if let Some((name, value)) = line.split_once(':') {
            headers.insert(name.trim().to_ascii_lowercase(), value.trim().to_string());
        }
    }
    let content_length = headers
        .get("content-length")
        .map(|value| {
            value
                .parse::<usize>()
                .map_err(|_| "invalid content length".to_string())
        })
        .transpose()?
        .unwrap_or(0);
    if content_length > MAX_BODY_BYTES {
        return Err("request body too large".into());
    }
    let mut body = buffer[head_end + 4..].to_vec();
    body.truncate(content_length);
    while body.len() < content_length {
        let read = stream
            .read(&mut chunk)
            .await
            .map_err(|error| format!("reading request body failed: {error}"))?;
        if read == 0 {
            return Err("connection closed while reading body".into());
        }
        body.extend_from_slice(&chunk[..read.min(content_length - body.len())]);
    }
    Ok(HttpRequest {
        method,
        target,
        headers,
        body,
    })
}

fn split_target(target: &str) -> (&str, &str) {
    target.split_once('?').unwrap_or((target, ""))
}

fn cookie_token(request: &HttpRequest) -> Option<String> {
    let cookie = request.header("cookie")?;
    for part in cookie.split(';') {
        if let Some((name, value)) = part.trim().split_once('=') {
            if name == SESSION_COOKIE && !value.is_empty() {
                return Some(value.to_string());
            }
        }
    }
    None
}

fn valid_id_segment(value: &str) -> bool {
    !value.is_empty()
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

async fn handle_connection(mut stream: TcpStream, app: AppHandle) -> Result<(), String> {
    let client_ip = stream
        .peer_addr()
        .map(|address| address.ip())
        .unwrap_or(IpAddr::V4(Ipv4Addr::UNSPECIFIED));
    let request = match timeout(REQUEST_TIMEOUT, read_request(&mut stream)).await {
        Ok(Ok(request)) => request,
        Ok(Err(error)) => {
            if error != "connection closed" {
                let _ = send_text(&mut stream, 400, &error).await;
            }
            return Err(error);
        }
        Err(_) => return Err("connection closed".into()),
    };
    let method = request.method.as_str();
    let (path, _query) = split_target(&request.target);

    if method == "OPTIONS" {
        write_response_head(
            &mut stream,
            204,
            "text/plain; charset=utf-8",
            0,
            &[("Allow", "GET, HEAD, POST, OPTIONS".to_string())],
        )
        .await?;
        let _ = stream.shutdown().await;
        return Ok(());
    }

    if path == "/api/session" && method == "GET" {
        let authenticated = match cookie_token(&request) {
            Some(token) => app.state::<LanServerState>().valid_session(&token).await,
            None => false,
        };
        let body = serde_json::to_vec(&serde_json::json!({ "authenticated": authenticated }))
            .map_err(|error| error.to_string())?;
        return send_body(
            &mut stream,
            200,
            "application/json; charset=utf-8",
            &body,
            &[],
        )
        .await;
    }
    if path == "/api/login" && method == "POST" {
        return handle_login(&mut stream, &request, &app, client_ip).await;
    }

    let is_api = path.starts_with("/api/");
    if is_api && path != "/api/logout" {
        let token = cookie_token(&request);
        let authenticated = match token.as_deref() {
            Some(token) => app.state::<LanServerState>().valid_session(token).await,
            None => false,
        };
        if !authenticated {
            let body = serde_json::to_vec(&serde_json::json!({
                "error": "需要输入访问密码后继续使用",
                "code": "unauthorized"
            }))
            .map_err(|error| error.to_string())?;
            return send_body(
                &mut stream,
                401,
                "application/json; charset=utf-8",
                &body,
                &[],
            )
            .await;
        }
    }

    if path == "/api/logout" && method == "POST" {
        if let Some(token) = cookie_token(&request) {
            app.state::<LanServerState>().remove_session(&token).await;
        }
        let body = serde_json::to_vec(&serde_json::json!({ "authenticated": false }))
            .map_err(|error| error.to_string())?;
        return send_body(
            &mut stream,
            200,
            "application/json; charset=utf-8",
            &body,
            &[(
                "Set-Cookie",
                format!("{SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0"),
            )],
        )
        .await;
    }
    if path == "/api/meta" && method == "GET" {
        let body = serde_json::to_vec(&serde_json::json!({
            "version": app.package_info().version.to_string()
        }))
        .map_err(|error| error.to_string())?;
        return send_body(
            &mut stream,
            200,
            "application/json; charset=utf-8",
            &body,
            &[],
        )
        .await;
    }
    if path == "/api/library" && method == "GET" {
        return handle_library(&mut stream, &app).await;
    }
    if path == "/api/hls" && method == "POST" {
        return handle_hls_register(&mut stream, &request, &app).await;
    }
    if let Some(encoded_id) = path.strip_prefix("/api/media/") {
        if method != "GET" && method != "HEAD" {
            return send_text(&mut stream, 405, "仅支持读取已下载的本地文件").await;
        }
        return handle_local_media(&mut stream, &request, &app, encoded_id).await;
    }
    if let Some(sid) = path.strip_prefix("/api/hls/") {
        if method != "GET" {
            return send_text(&mut stream, 405, "仅支持读取 HLS 内容").await;
        }
        return relay_hls(&mut stream, &request, &app, sid).await;
    }
    if is_api {
        return send_json_error(&mut stream, 404, "未找到这个接口").await;
    }
    if method != "GET" && method != "HEAD" {
        return send_text(&mut stream, 405, "仅支持读取页面").await;
    }
    serve_static(&mut stream, &app, path, method == "HEAD").await
}

async fn handle_login(
    stream: &mut TcpStream,
    request: &HttpRequest,
    app: &AppHandle,
    client_ip: IpAddr,
) -> Result<(), String> {
    #[derive(Deserialize)]
    struct LoginBody {
        password: String,
    }
    let Ok(body) = serde_json::from_slice::<LoginBody>(&request.body) else {
        return send_json_error(stream, 400, "请输入访问密码").await;
    };
    if body.password.is_empty() {
        return send_json_error(stream, 400, "请输入访问密码").await;
    }
    let configured = match access_password_exists(app).await {
        Ok(configured) => configured,
        Err(error) => return send_json_error(stream, 500, &error).await,
    };
    if !configured {
        return send_json_error(stream, 503, "主机尚未设置访问密码，无法通过局域网访问").await;
    }
    let state = app.state::<LanServerState>();
    // Only one password verification may occupy the CPU at a time. Requests
    // queued behind it re-check the block state before spending Argon2 work.
    let login_guard = state.login_gate.lock().await;
    if let Some(remaining) = state.login_block_remaining(client_ip).await {
        let retry_after = remaining.as_secs().max(1);
        drop(login_guard);
        let body = serde_json::to_vec(&serde_json::json!({
            "error": format!("访问密码尝试次数过多，请在 {retry_after} 秒后重试")
        }))
        .map_err(|error| error.to_string())?;
        return send_body(
            stream,
            429,
            "application/json; charset=utf-8",
            &body,
            &[("Retry-After", retry_after.to_string())],
        )
        .await;
    }
    let path = crate::access_path(app)?;
    let password = body.password;
    let verified = tokio::task::spawn_blocking(move || crate::access::unlock(&path, &password))
        .await
        .map_err(|error| format!("验证访问密码时任务异常：{error}"))?;
    if verified.is_err() {
        state.record_login_failure(client_ip).await;
        drop(login_guard);
        tokio::time::sleep(Duration::from_millis(450)).await;
        return send_json_error(stream, 401, "访问密码不正确，请重试").await;
    }
    state.clear_login_failures(client_ip).await;
    drop(login_guard);
    let Some(token) = state.new_session().await else {
        return send_json_error(stream, 500, "无法创建局域网会话").await;
    };
    let body = serde_json::to_vec(&serde_json::json!({ "authenticated": true }))
        .map_err(|error| error.to_string())?;
    send_body(
        stream,
        200,
        "application/json; charset=utf-8",
        &body,
        &[
            (
                "Set-Cookie",
                format!(
                    "{SESSION_COOKIE}={token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=43200"
                ),
            ),
            ("Cache-Control", "no-store".to_string()),
        ],
    )
    .await
}

fn is_video_path(path: &str) -> bool {
    let extension = Path::new(path)
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    matches!(
        extension.as_str(),
        "mp4" | "m4v" | "mov" | "webm" | "ogv" | "mkv" | "avi" | "mp3" | "m4a" | "flac" | "wav"
    )
}

fn content_type_for_path(path: &Path) -> &'static str {
    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match extension.as_str() {
        "mp4" | "m4v" => "video/mp4",
        "webm" => "video/webm",
        "mov" => "video/quicktime",
        "ogv" => "video/ogg",
        "mkv" => "video/x-matroska",
        "avi" => "video/x-msvideo",
        "mp3" => "audio/mpeg",
        "m4a" => "audio/mp4",
        "flac" => "audio/flac",
        "wav" => "audio/wav",
        "jpg" | "jpeg" => "image/jpeg",
        "png" => "image/png",
        "webp" => "image/webp",
        "gif" => "image/gif",
        _ => "application/octet-stream",
    }
}

async fn handle_library(stream: &mut TcpStream, app: &AppHandle) -> Result<(), String> {
    let path = crate::database_path(app)?;
    let items = tokio::task::spawn_blocking(move || crate::db::load_library(&path))
        .await
        .map_err(|error| format!("读取媒体库时任务异常：{error}"))??
        .unwrap_or_default();
    let items: Vec<MediaItem> = items
        .into_iter()
        .map(|mut item| {
            if let Some(local_path) = item.local_path.take() {
                if is_video_path(&local_path) {
                    let encoded = utf8_percent_encode(&item.id, NON_ALPHANUMERIC).to_string();
                    item.playback_url = Some(format!("/api/media/{encoded}"));
                }
            }
            item.local_path = None;
            item
        })
        .collect();
    let body = serde_json::to_vec(&items).map_err(|error| error.to_string())?;
    send_body(stream, 200, "application/json; charset=utf-8", &body, &[]).await
}

async fn handle_local_media(
    stream: &mut TcpStream,
    request: &HttpRequest,
    app: &AppHandle,
    encoded_id: &str,
) -> Result<(), String> {
    let id = match percent_decode_str(encoded_id).decode_utf8() {
        Ok(value) => value.into_owned(),
        Err(_) => return send_json_error(stream, 400, "无效的项目编号").await,
    };
    let path = crate::database_path(app)?;
    let items = tokio::task::spawn_blocking(move || crate::db::load_library(&path))
        .await
        .map_err(|error| format!("读取媒体库时任务异常：{error}"))??
        .unwrap_or_default();
    let Some(path) = items
        .into_iter()
        .find(|item| item.id == id)
        .and_then(|item| item.local_path)
        .filter(|path| !path.trim().is_empty())
        .map(std::path::PathBuf::from)
    else {
        return send_json_error(stream, 404, "这个项目没有可在浏览器中播放的本地文件").await;
    };
    let metadata = match tokio::fs::metadata(&path).await {
        Ok(metadata) if metadata.is_file() => metadata,
        _ => return send_json_error(stream, 404, "本地文件不存在或已被移动").await,
    };
    let total = metadata.len();
    if total == 0 {
        write_response_head(
            stream,
            200,
            content_type_for_path(&path),
            0,
            &[("Accept-Ranges", "bytes".to_string())],
        )
        .await?;
        let _ = stream.shutdown().await;
        return Ok(());
    }
    let range_header = request.header("range");
    let (start, end, partial) = match parse_range(range_header, total) {
        ByteRange::Partial(start, end) => (start, end, true),
        ByteRange::Full => (0, total - 1, false),
        ByteRange::Unsatisfiable => {
            write_response_head(
                stream,
                416,
                "text/plain; charset=utf-8",
                0,
                &[("Content-Range", format!("bytes */{total}"))],
            )
            .await?;
            let _ = stream.shutdown().await;
            return Ok(());
        }
    };
    let length = end.saturating_sub(start) + 1;
    let content_type = content_type_for_path(&path);
    let extra = vec![
        ("Accept-Ranges", "bytes".to_string()),
        ("Content-Range", format!("bytes {start}-{end}/{total}")),
        ("Cache-Control", "private, no-store".to_string()),
    ];
    write_response_head(
        stream,
        if partial { 206 } else { 200 },
        content_type,
        length,
        &extra,
    )
    .await?;
    if request.method == "HEAD" {
        let _ = stream.shutdown().await;
        return Ok(());
    }
    let mut file = match tokio::fs::File::open(&path).await {
        Ok(file) => file,
        Err(_) => return Err("无法打开本地文件".into()),
    };
    file.seek(std::io::SeekFrom::Start(start))
        .await
        .map_err(|error| format!("无法定位本地文件：{error}"))?;
    let mut limited = file.take(length);
    tokio::io::copy(&mut limited, stream)
        .await
        .map_err(|error| format!("传输本地文件失败：{error}"))?;
    let _ = stream.shutdown().await;
    Ok(())
}

#[derive(Debug, PartialEq)]
enum ByteRange {
    Full,
    Partial(u64, u64),
    Unsatisfiable,
}

/// Invalid or multi-part Range values are ignored (RFC 9110), while a valid
/// single range outside the resource is reported as unsatisfiable.
fn parse_range(header: Option<&str>, total: u64) -> ByteRange {
    let Some(raw) = header else {
        return ByteRange::Full;
    };
    let trimmed = raw.trim();
    if !trimmed
        .get(..6)
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case("bytes="))
    {
        return ByteRange::Full;
    }
    let spec = &trimmed[6..];
    if spec.contains(',') {
        return ByteRange::Full;
    }
    let Some((start_text, end_text)) = spec.split_once('-') else {
        return ByteRange::Full;
    };
    if start_text.is_empty() {
        let Ok(suffix) = end_text.parse::<u64>() else {
            return ByteRange::Full;
        };
        if suffix == 0 {
            return ByteRange::Unsatisfiable;
        }
        let start = total.saturating_sub(suffix);
        return ByteRange::Partial(start, total - 1);
    }
    let Ok(start) = start_text.parse::<u64>() else {
        return ByteRange::Full;
    };
    if start >= total {
        return ByteRange::Unsatisfiable;
    }
    let end = if end_text.is_empty() {
        total - 1
    } else {
        let Ok(end) = end_text.parse::<u64>() else {
            return ByteRange::Full;
        };
        end.min(total - 1)
    };
    if end < start {
        return ByteRange::Full;
    }
    ByteRange::Partial(start, end)
}

async fn handle_hls_register(
    stream: &mut TcpStream,
    request: &HttpRequest,
    app: &AppHandle,
) -> Result<(), String> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct HlsBody {
        url: String,
        #[serde(default)]
        source: String,
        #[serde(default)]
        referer: String,
    }
    let body = match serde_json::from_slice::<HlsBody>(&request.body) {
        Ok(body) => body,
        Err(_) => return send_json_error(stream, 400, "HLS 请求格式无效").await,
    };
    match crate::hls_proxy::remote_proxy_url(
        app,
        &body.url,
        if body.source.is_empty() {
            "web"
        } else {
            &body.source
        },
        if body.referer.is_empty() {
            None
        } else {
            Some(&body.referer)
        },
    )
    .await
    {
        Ok(url) => {
            let body = serde_json::to_vec(&serde_json::json!({ "url": url }))
                .map_err(|error| error.to_string())?;
            send_body(stream, 200, "application/json; charset=utf-8", &body, &[]).await
        }
        Err(error) => send_json_error(stream, 502, &error).await,
    }
}

async fn relay_hls(
    stream: &mut TcpStream,
    request: &HttpRequest,
    app: &AppHandle,
    sid_and_query: &str,
) -> Result<(), String> {
    let sid = split_target(sid_and_query).0;
    if !valid_id_segment(sid) {
        return send_json_error(stream, 404, "未找到这个 HLS 会话").await;
    }
    let Some(port) = crate::hls_proxy::server_port() else {
        return send_json_error(stream, 503, "HLS 代理尚未启动").await;
    };
    let target = format!("/hls/{sid_and_query}");
    let _ = request;
    let _ = app;
    let mut upstream = match timeout(
        Duration::from_secs(10),
        TcpStream::connect(("127.0.0.1", port)),
    )
    .await
    {
        Ok(Ok(stream)) => stream,
        _ => return send_json_error(stream, 502, "无法连接本机 HLS 代理").await,
    };
    let mut head =
        format!("GET {target} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n");
    if let Some(range) = request.header("range") {
        head.push_str(&format!("Range: {range}\r\n"));
    }
    head.push_str("\r\n");
    upstream
        .write_all(head.as_bytes())
        .await
        .map_err(|error| format!("发送 HLS 请求失败：{error}"))?;
    tokio::io::copy(&mut upstream, stream)
        .await
        .map_err(|error| format!("传输 HLS 内容失败：{error}"))?;
    let _ = stream.shutdown().await;
    Ok(())
}

fn asset_mime_fallback(path: &str) -> &'static str {
    if path.ends_with(".js") {
        "text/javascript; charset=utf-8"
    } else if path.ends_with(".css") {
        "text/css; charset=utf-8"
    } else if path.ends_with(".html") {
        "text/html; charset=utf-8"
    } else if path.ends_with(".svg") {
        "image/svg+xml"
    } else if path.ends_with(".png") {
        "image/png"
    } else if path.ends_with(".webp") {
        "image/webp"
    } else if path.ends_with(".json") {
        "application/json"
    } else {
        "application/octet-stream"
    }
}

fn inject_lan_client(html: String) -> String {
    let script = "<script>window.__VV_LAN_CLIENT__=true</script>";
    if let Some(position) = html.find("</head>") {
        let mut injected = html;
        injected.insert_str(position, script);
        injected
    } else {
        format!("{script}{html}")
    }
}

async fn serve_static(
    stream: &mut TcpStream,
    app: &AppHandle,
    path: &str,
    head_only: bool,
) -> Result<(), String> {
    let raw_relative = path.trim_start_matches('/');
    let decoded = if raw_relative.is_empty() {
        "index.html".to_string()
    } else {
        match percent_decode_str(raw_relative).decode_utf8() {
            Ok(value) => value.into_owned(),
            Err(_) => return send_text(stream, 404, "未找到页面").await,
        }
    };
    if decoded.contains('\0')
        || decoded.contains('\\')
        || decoded.split('/').any(|part| part == "..")
    {
        return send_text(stream, 404, "未找到页面").await;
    }
    let asset_path = if decoded.is_empty() {
        "index.html".to_string()
    } else {
        decoded
    };
    let Some(asset) = app.asset_resolver().get(asset_path.clone()) else {
        return send_text(stream, 404, "未找到页面").await;
    };
    let mut mime = asset.mime_type;
    if mime.is_empty() {
        mime = asset_mime_fallback(&asset_path).to_string();
    }
    let mut bytes = asset.bytes;
    if asset_path == "index.html" {
        bytes = inject_lan_client(String::from_utf8_lossy(&bytes).into_owned()).into_bytes();
        mime = "text/html; charset=utf-8".into();
    }
    if head_only {
        write_response_head(
            stream,
            200,
            &mime,
            bytes.len() as u64,
            &[("Cache-Control", "no-store".to_string())],
        )
        .await?;
        let _ = stream.shutdown().await;
        return Ok(());
    }
    send_body_cached(stream, 200, &mime, &bytes).await
}

async fn send_body_cached(
    stream: &mut TcpStream,
    status: u16,
    content_type: &str,
    body: &[u8],
) -> Result<(), String> {
    send_body(
        stream,
        status,
        content_type,
        body,
        &[("Cache-Control", "no-store".to_string())],
    )
    .await
}

async fn send_json_error(stream: &mut TcpStream, status: u16, message: &str) -> Result<(), String> {
    let body = serde_json::to_vec(&serde_json::json!({ "error": message }))
        .map_err(|error| error.to_string())?;
    send_body(
        stream,
        status,
        "application/json; charset=utf-8",
        &body,
        &[],
    )
    .await
}

async fn send_text(stream: &mut TcpStream, status: u16, message: &str) -> Result<(), String> {
    send_body(
        stream,
        status,
        "text/plain; charset=utf-8",
        message.as_bytes(),
        &[],
    )
    .await
}

fn status_reason(status: u16) -> &'static str {
    match status {
        200 => "OK",
        204 => "No Content",
        206 => "Partial Content",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        413 => "Payload Too Large",
        416 => "Range Not Satisfiable",
        429 => "Too Many Requests",
        500 => "Internal Server Error",
        502 => "Bad Gateway",
        503 => "Service Unavailable",
        _ => "OK",
    }
}

fn response_head(
    status: u16,
    content_type: &str,
    length: u64,
    extra: &[(&str, String)],
) -> Vec<u8> {
    let mut head = format!(
        "HTTP/1.1 {status} {}\r\nContent-Type: {content_type}\r\nContent-Length: {length}\r\nX-Content-Type-Options: nosniff\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\n",
        status_reason(status)
    );
    let mut has_cache = false;
    for (name, value) in extra {
        if name.eq_ignore_ascii_case("cache-control") {
            has_cache = true;
        }
        head.push_str(&format!("{name}: {value}\r\n"));
    }
    if !has_cache {
        head.push_str("Cache-Control: no-store\r\n");
    }
    head.push_str("\r\n");
    head.into_bytes()
}

async fn write_response_head(
    stream: &mut TcpStream,
    status: u16,
    content_type: &str,
    length: u64,
    extra: &[(&str, String)],
) -> Result<(), String> {
    let head = response_head(status, content_type, length, extra);
    stream
        .write_all(&head)
        .await
        .map_err(|error| format!("writing response head failed: {error}"))
}

async fn send_body(
    stream: &mut TcpStream,
    status: u16,
    content_type: &str,
    body: &[u8],
    extra: &[(&str, String)],
) -> Result<(), String> {
    write_response_head(stream, status, content_type, body.len() as u64, extra).await?;
    if !body.is_empty() {
        stream
            .write_all(body)
            .await
            .map_err(|error| format!("writing response failed: {error}"))?;
    }
    let _ = stream.shutdown().await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_media_ranges_and_rejects_out_of_bounds() {
        assert_eq!(parse_range(None, 100), ByteRange::Full);
        assert_eq!(
            parse_range(Some("bytes=0-9"), 100),
            ByteRange::Partial(0, 9)
        );
        assert_eq!(
            parse_range(Some("BYTES=90-"), 100),
            ByteRange::Partial(90, 99)
        );
        assert_eq!(
            parse_range(Some("bytes=-10"), 100),
            ByteRange::Partial(90, 99)
        );
        assert_eq!(
            parse_range(Some("bytes=0-999"), 100),
            ByteRange::Partial(0, 99)
        );
        assert_eq!(
            parse_range(Some("bytes=200-"), 100),
            ByteRange::Unsatisfiable
        );
        assert_eq!(parse_range(Some("bytes=-0"), 100), ByteRange::Unsatisfiable);
        assert_eq!(parse_range(Some("bytes=20-10"), 100), ByteRange::Full);
        assert_eq!(parse_range(Some("bytes=0-1,3-4"), 100), ByteRange::Full);
        assert_eq!(parse_range(Some("nonsense"), 100), ByteRange::Full);
    }

    #[test]
    fn injects_client_marker_before_head_closes() {
        let html = "<!doctype html><html><head><script src=\"/assets/app.js\"></script></head><body></body></html>";
        let injected = inject_lan_client(html.to_string());
        let marker = injected.find("__VV_LAN_CLIENT__").unwrap();
        assert!(marker < injected.find("</head>").unwrap());
        assert!(injected.ends_with("</html>"));
    }

    #[tokio::test]
    async fn login_failures_back_off_and_success_clears_the_client_record() {
        let state = LanServerState::default();
        let client = IpAddr::V4(Ipv4Addr::new(192, 168, 1, 20));
        let other = IpAddr::V4(Ipv4Addr::new(192, 168, 1, 21));

        for _ in 0..MAX_LOGIN_FAILURES - 1 {
            state.record_login_failure(client).await;
        }
        assert!(state.login_block_remaining(client).await.is_none());
        state.record_login_failure(client).await;
        let wait = state.login_block_remaining(client).await.unwrap();
        assert!(
            wait <= LOGIN_BLOCK_BASE && wait > Duration::from_secs(LOGIN_BLOCK_BASE.as_secs() - 1)
        );
        assert!(state.login_block_remaining(other).await.is_none());

        state.record_login_failure(client).await;
        let longer = state.login_block_remaining(client).await.unwrap();
        assert!(longer > LOGIN_BLOCK_BASE);
        state.clear_login_failures(client).await;
        assert!(state.login_block_remaining(client).await.is_none());
    }

    #[test]
    fn login_backoff_is_capped_and_expires_after_the_failure_window() {
        let start = Instant::now();
        let attempt = LoginAttempt {
            failures: 20,
            last_failure: Some(start),
        };
        assert_eq!(attempt.blocked_for(start), Some(LOGIN_BLOCK_MAX));
        assert_eq!(
            attempt.blocked_for(start + LOGIN_BLOCK_MAX - Duration::from_secs(1)),
            Some(Duration::from_secs(1))
        );
        assert!(attempt.blocked_for(start + LOGIN_BLOCK_MAX).is_none());
        assert!(attempt
            .blocked_for(start + LOGIN_BLOCK_MAX + LOGIN_ATTEMPT_WINDOW)
            .is_none());
        assert!(LoginAttempt::default().blocked_for(start).is_none());
    }
}
