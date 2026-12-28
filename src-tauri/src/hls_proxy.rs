use std::collections::HashMap;
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
use regex::Regex;
use tauri::AppHandle;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{Mutex, OnceCell};
use url::Host;
use url::Url;

const HLS_CLIENT_TIMEOUT: Duration = Duration::from_secs(120);
const REQUEST_HEAD_TIMEOUT: Duration = Duration::from_secs(10);
const MAX_REQUEST_HEAD_BYTES: usize = 64 * 1024;
const SESSION_TTL: Duration = Duration::from_secs(6 * 60 * 60);
const MAX_SESSIONS: usize = 512;
const MAX_UPSTREAM_REDIRECTS: usize = 10;

#[derive(Debug, Clone)]
struct HlsSession {
    url: String,
    source: String,
    referer: Option<String>,
    origin: Option<String>,
    remote: bool,
    created_at: Instant,
}

static PORT: OnceCell<u16> = OnceCell::const_new();
static SESSIONS: OnceLock<Mutex<HashMap<String, HlsSession>>> = OnceLock::new();

fn sessions() -> &'static Mutex<HashMap<String, HlsSession>> {
    SESSIONS.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Register an HLS playlist URL and return a localhost URL that hls.js or
/// the system video element can request without CORS/Referer failures. The
/// local server fetches upstream with browser emulation, the configured proxy
/// and the page Referer, then rewrites every playlist URI to go through it.
pub async fn proxy_url(
    app: &AppHandle,
    url: &str,
    source: &str,
    referer: Option<&str>,
) -> Result<String, String> {
    let (sid, port) = register_session(app, url, source, referer, false).await?;
    Ok(format!("http://127.0.0.1:{port}/hls/{sid}"))
}

/// Register a session for the cookie-protected LAN API. Playlists point to
/// same-origin `/api/hls/...` URLs so the browser keeps its auth cookie.
pub async fn remote_proxy_url(
    app: &AppHandle,
    url: &str,
    source: &str,
    referer: Option<&str>,
) -> Result<String, String> {
    let (sid, _) = register_session(app, url, source, referer, true).await?;
    Ok(format!("/api/hls/{sid}"))
}

pub fn server_port() -> Option<u16> {
    PORT.get().copied()
}

async fn register_session(
    app: &AppHandle,
    url: &str,
    source: &str,
    referer: Option<&str>,
    remote: bool,
) -> Result<(String, u16), String> {
    let url = url.trim();
    let parsed = Url::parse(url).map_err(|_| "HLS 地址无效".to_string())?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("仅支持 http(s) 的 HLS 地址".into());
    }
    if remote {
        ensure_public_remote_url(&parsed).await?;
    }
    let port = *PORT
        .get_or_try_init(|| async { start_server(app.clone()).await })
        .await?;
    let sid = uuid::Uuid::new_v4().simple().to_string();
    let referer = referer
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string);
    let origin = referer
        .as_deref()
        .and_then(|value| Url::parse(value).ok())
        .map(|parsed| parsed.origin().ascii_serialization());
    let session = HlsSession {
        url: url.to_string(),
        source: source.to_string(),
        referer,
        origin,
        remote,
        created_at: Instant::now(),
    };
    let mut registry = sessions().lock().await;
    registry.retain(|_, existing| existing.created_at.elapsed() < SESSION_TTL);
    registry.insert(sid.clone(), session);
    while registry.len() > MAX_SESSIONS {
        let oldest = registry
            .iter()
            .min_by_key(|(_, existing)| existing.created_at)
            .map(|(id, _)| id.clone());
        let Some(oldest) = oldest else { break };
        registry.remove(&oldest);
    }
    Ok((sid, port))
}

async fn start_server(app: AppHandle) -> Result<u16, String> {
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|error| format!("无法启动本地 HLS 代理：{error}"))?;
    let port = listener
        .local_addr()
        .map_err(|error| format!("无法获取本地 HLS 代理端口：{error}"))?
        .port();
    tokio::spawn(async move {
        loop {
            match listener.accept().await {
                Ok((stream, _)) => {
                    let app = app.clone();
                    tokio::spawn(async move {
                        if let Err(error) = handle_connection(stream, app, port).await {
                            eprintln!("[vv] HLS proxy request failed: {error}");
                        }
                    });
                }
                Err(error) => {
                    eprintln!("[vv] HLS proxy accept error: {error}");
                    tokio::time::sleep(Duration::from_millis(50)).await;
                }
            }
        }
    });
    Ok(port)
}

async fn handle_connection(mut stream: TcpStream, app: AppHandle, port: u16) -> Result<(), String> {
    let head =
        match tokio::time::timeout(REQUEST_HEAD_TIMEOUT, read_request_head(&mut stream)).await {
            Ok(Ok(head)) => head,
            Ok(Err(error)) => return Err(error),
            Err(_) => return Ok(()),
        };
    let mut lines = head.split("\r\n");
    let request_line = lines.next().unwrap_or_default();
    let mut parts = request_line.split_whitespace();
    let Some(method) = parts.next() else {
        write_http_response(
            &mut stream,
            400,
            "text/plain; charset=utf-8",
            None,
            b"bad request",
        )
        .await;
        return Ok(());
    };
    let Some(target) = parts.next() else {
        write_http_response(
            &mut stream,
            400,
            "text/plain; charset=utf-8",
            None,
            b"bad request",
        )
        .await;
        return Ok(());
    };
    if method == "OPTIONS" {
        write_http_response(&mut stream, 204, "text/plain", None, b"").await;
        return Ok(());
    }
    if method != "GET" {
        write_http_response(
            &mut stream,
            405,
            "text/plain; charset=utf-8",
            None,
            b"method not allowed",
        )
        .await;
        return Ok(());
    }
    let mut range: Option<String> = None;
    for line in lines {
        if let Some((name, value)) = line.split_once(':') {
            if name.trim().eq_ignore_ascii_case("range") {
                range = Some(value.trim().to_string());
            }
        }
    }
    let Ok(request_url) = Url::parse(&format!("http://127.0.0.1{target}")) else {
        write_http_response(
            &mut stream,
            400,
            "text/plain; charset=utf-8",
            None,
            b"bad request",
        )
        .await;
        return Ok(());
    };
    let path_parts: Vec<&str> = request_url
        .path()
        .split('/')
        .filter(|part| !part.is_empty())
        .collect();
    if path_parts.len() != 2 || path_parts[0] != "hls" {
        write_http_response(
            &mut stream,
            404,
            "text/plain; charset=utf-8",
            None,
            b"not found",
        )
        .await;
        return Ok(());
    }
    let sid = path_parts[1].to_string();
    let session = sessions().lock().await.get(&sid).cloned();
    let Some(session) = session else {
        write_http_response(
            &mut stream,
            404,
            "text/plain; charset=utf-8",
            None,
            b"session expired",
        )
        .await;
        return Ok(());
    };
    if session.created_at.elapsed() >= SESSION_TTL {
        write_http_response(
            &mut stream,
            404,
            "text/plain; charset=utf-8",
            None,
            b"session expired",
        )
        .await;
        return Ok(());
    }
    let requested = request_url
        .query_pairs()
        .find(|(key, _)| key == "u")
        .map(|(_, value)| value.into_owned())
        .unwrap_or_else(|| session.url.clone());
    let Ok(upstream) = Url::parse(&requested) else {
        write_http_response(
            &mut stream,
            400,
            "text/plain; charset=utf-8",
            None,
            b"bad upstream url",
        )
        .await;
        return Ok(());
    };
    if !matches!(upstream.scheme(), "http" | "https")
        || !same_origin(&session.url, upstream.as_str())
    {
        write_http_response(
            &mut stream,
            403,
            "text/plain; charset=utf-8",
            None,
            b"upstream host not allowed",
        )
        .await;
        return Ok(());
    }
    if session.remote {
        if let Err(error) = ensure_public_remote_url(&upstream).await {
            write_http_response(
                &mut stream,
                403,
                "text/plain; charset=utf-8",
                None,
                error.as_bytes(),
            )
            .await;
            return Ok(());
        }
    }
    let settings = match crate::read_settings(&app).await {
        Ok(settings) => settings,
        Err(error) => {
            write_http_response(
                &mut stream,
                500,
                "text/plain; charset=utf-8",
                None,
                error.as_bytes(),
            )
            .await;
            return Ok(());
        }
    };
    let client = match crate::missav::build_client(&settings, &session.source, HLS_CLIENT_TIMEOUT) {
        Ok(client) => client,
        Err(error) => {
            write_http_response(
                &mut stream,
                502,
                "text/plain; charset=utf-8",
                None,
                error.as_bytes(),
            )
            .await;
            return Ok(());
        }
    };
    let allowed_origin = upstream.origin().ascii_serialization();
    let redirect_policy = wreq::redirect::Policy::custom(move |attempt| {
        if attempt.previous.len() > MAX_UPSTREAM_REDIRECTS {
            attempt.error("too many upstream redirects")
        } else {
            let Ok(next) = Url::parse(&attempt.uri.to_string()) else {
                return attempt.stop();
            };
            if matches!(next.scheme(), "http" | "https")
                && next.origin().ascii_serialization() == allowed_origin
            {
                attempt.follow()
            } else {
                attempt.stop()
            }
        }
    });
    let mut request = client.get(upstream.as_str()).redirect(redirect_policy);
    if let Some(referer) = &session.referer {
        request = request.header("Referer", referer.as_str());
    }
    if let Some(origin) = &session.origin {
        request = request.header("Origin", origin.as_str());
    }
    if let Some(range) = &range {
        request = request.header("Range", range.as_str());
    }
    let response = match request.send().await {
        Ok(response) => response,
        Err(error) => {
            write_http_response(
                &mut stream,
                502,
                "text/plain; charset=utf-8",
                None,
                format!("upstream request failed: {error}").as_bytes(),
            )
            .await;
            return Ok(());
        }
    };
    let status = response.status();
    let final_url = response.uri().to_string();
    let upstream_headers = response.headers().clone();
    let content_type = upstream_headers
        .get("content-type")
        .and_then(|value| value.to_str().ok())
        .unwrap_or("application/octet-stream")
        .to_string();
    let content_range = upstream_headers
        .get("content-range")
        .and_then(|value| value.to_str().ok())
        .map(str::to_string);
    if status.is_redirection() {
        write_http_response(
            &mut stream,
            502,
            "text/plain; charset=utf-8",
            None,
            format!(
                "upstream redirected out of allowed origin: HTTP {}",
                status.as_u16()
            )
            .as_bytes(),
        )
        .await;
        return Ok(());
    }
    if !status.is_success() && status.as_u16() != 304 {
        let body = match response.bytes().await {
            Ok(body) => body,
            Err(error) => {
                write_http_response(
                    &mut stream,
                    502,
                    "text/plain; charset=utf-8",
                    None,
                    format!("reading upstream error response failed: {error}").as_bytes(),
                )
                .await;
                return Ok(());
            }
        };
        write_http_response(
            &mut stream,
            status.as_u16(),
            &content_type,
            content_range.as_deref(),
            &body,
        )
        .await;
        return Ok(());
    }
    if status.as_u16() == 304 {
        write_http_response(
            &mut stream,
            304,
            &content_type,
            content_range.as_deref(),
            b"",
        )
        .await;
        return Ok(());
    }
    let is_playlist = upstream.path().to_ascii_lowercase().ends_with(".m3u8")
        || content_type.to_ascii_lowercase().contains("mpegurl");
    if is_playlist {
        let text = match response.text().await {
            Ok(text) => text,
            Err(error) => {
                write_http_response(
                    &mut stream,
                    502,
                    "text/plain; charset=utf-8",
                    None,
                    format!("reading playlist failed: {error}").as_bytes(),
                )
                .await;
                return Ok(());
            }
        };
        let rewritten = rewrite_playlist(&text, &final_url, port, &sid, session.remote);
        write_http_response(
            &mut stream,
            200,
            "application/vnd.apple.mpegurl",
            None,
            rewritten.as_bytes(),
        )
        .await;
        return Ok(());
    }
    let body = match response.bytes().await {
        Ok(body) => body,
        Err(error) => {
            write_http_response(
                &mut stream,
                502,
                "text/plain; charset=utf-8",
                None,
                format!("reading media failed: {error}").as_bytes(),
            )
            .await;
            return Ok(());
        }
    };
    write_http_response(
        &mut stream,
        status.as_u16(),
        &content_type,
        content_range.as_deref(),
        &body,
    )
    .await;
    Ok(())
}

fn same_origin(session_url: &str, candidate: &str) -> bool {
    let base = Url::parse(session_url).ok();
    let candidate = Url::parse(candidate).ok();
    match (
        base.filter(|url| matches!(url.scheme(), "http" | "https")),
        candidate.filter(|url| matches!(url.scheme(), "http" | "https")),
    ) {
        (Some(left), Some(right)) => {
            left.origin().ascii_serialization() == right.origin().ascii_serialization()
        }
        _ => false,
    }
}

fn is_public_ip(ip: std::net::IpAddr) -> bool {
    match ip {
        std::net::IpAddr::V4(ip) => {
            let octets = ip.octets();
            let blocked = octets[0] == 0
                || octets[0] == 10
                || octets[0] == 127
                || octets[0] >= 224
                || (octets[0] == 100 && (64..128).contains(&octets[1]))
                || (octets[0] == 169 && octets[1] == 254)
                || (octets[0] == 172 && (16..32).contains(&octets[1]))
                || (octets[0] == 192 && octets[1] == 168)
                || (octets[0] == 198 && (octets[1] == 18 || octets[1] == 19));
            !blocked
        }
        std::net::IpAddr::V6(ip) => {
            if let Some(ipv4) = ip.to_ipv4_mapped() {
                return is_public_ip(std::net::IpAddr::V4(ipv4));
            }
            let segments = ip.segments();
            let blocked = segments[0] == 0
                || (segments[0] & 0xfe00) == 0xfc00
                || (segments[0] & 0xffc0) == 0xfe80
                || (segments[0] & 0xff00) == 0xff00;
            !blocked
        }
    }
}

fn ensure_public_literal(url: &Url) -> Result<(), String> {
    if !matches!(url.scheme(), "http" | "https") {
        return Err("仅支持 http(s) 的 HLS 地址".into());
    }
    match url.host() {
        Some(Host::Ipv4(ip)) if !is_public_ip(std::net::IpAddr::V4(ip)) => {
            Err("HLS 代理不允许访问回环或内网地址".into())
        }
        Some(Host::Ipv6(ip)) if !is_public_ip(std::net::IpAddr::V6(ip)) => {
            Err("HLS 代理不允许访问回环或内网地址".into())
        }
        Some(Host::Domain(name)) => {
            let lower = name.trim_end_matches('.').to_ascii_lowercase();
            if lower == "localhost" || lower.ends_with(".localhost") || lower.ends_with(".local") {
                Err("HLS 代理不允许访问本机或局域网主机名".into())
            } else {
                Ok(())
            }
        }
        Some(_) => Ok(()),
        None => Err("HLS 地址缺少主机名".into()),
    }
}

async fn ensure_public_remote_url(url: &Url) -> Result<(), String> {
    ensure_public_literal(url)?;
    let Some(Host::Domain(domain)) = url.host() else {
        return Ok(());
    };
    let port = url
        .port_or_known_default()
        .ok_or_else(|| "HLS 地址缺少端口".to_string())?;
    let addresses = tokio::net::lookup_host((domain, port))
        .await
        .map_err(|_| "无法解析 HLS 上游主机".to_string())?;
    let mut resolved = false;
    for address in addresses {
        resolved = true;
        if !is_public_ip(address.ip()) {
            return Err("HLS 代理不允许访问解析到回环或内网的地址".into());
        }
    }
    if !resolved {
        return Err("HLS 上游主机没有可用地址".into());
    }
    Ok(())
}

async fn read_request_head(stream: &mut TcpStream) -> Result<String, String> {
    let mut buffer = Vec::new();
    let mut chunk = [0u8; 4096];
    loop {
        if buffer.windows(4).any(|window| window == b"\r\n\r\n") {
            break;
        }
        if buffer.len() > MAX_REQUEST_HEAD_BYTES {
            return Err("request head too large".into());
        }
        let read = stream
            .read(&mut chunk)
            .await
            .map_err(|error| format!("reading request failed: {error}"))?;
        if read == 0 {
            return Err("connection closed before request head".into());
        }
        buffer.extend_from_slice(&chunk[..read]);
    }
    Ok(String::from_utf8_lossy(&buffer).into_owned())
}

fn proxied_url(base: Option<&Url>, raw: &str, port: u16, sid: &str, remote: bool) -> String {
    let parsed = match Url::parse(raw) {
        Ok(url) => url,
        Err(_) => match base.and_then(|base| base.join(raw).ok()) {
            Some(url) => url,
            None => return raw.to_string(),
        },
    };
    let encoded = utf8_percent_encode(parsed.as_str(), NON_ALPHANUMERIC).to_string();
    if remote {
        format!("/api/hls/{sid}?u={encoded}")
    } else {
        format!("http://127.0.0.1:{port}/hls/{sid}?u={encoded}")
    }
}

#[cfg(test)]
fn local_url(base: Option<&Url>, raw: &str, port: u16, sid: &str) -> String {
    proxied_url(base, raw, port, sid, false)
}

fn rewrite_playlist(text: &str, base_url: &str, port: u16, sid: &str, remote: bool) -> String {
    let base = Url::parse(base_url).ok();
    let uri_re = Regex::new(r#"URI="([^"]+)""#).expect("URI attribute regex is valid");
    let mut out = String::with_capacity(text.len() + text.len() / 2);
    for line in text.lines() {
        let line = line.trim_end_matches('\r');
        if line.trim().is_empty() {
            out.push('\n');
            continue;
        }
        if line.trim_start().starts_with('#') {
            let mut rewritten = String::new();
            let mut last = 0;
            for captures in uri_re.captures_iter(line) {
                let whole = captures.get(0).expect("whole match exists");
                let raw = captures.get(1).expect("URI value exists").as_str();
                rewritten.push_str(&line[last..whole.start()]);
                rewritten.push_str(&format!(
                    "URI=\"{}\"",
                    proxied_url(base.as_ref(), raw, port, sid, remote)
                ));
                last = whole.end();
            }
            rewritten.push_str(&line[last..]);
            out.push_str(&rewritten);
            out.push('\n');
        } else {
            out.push_str(&proxied_url(base.as_ref(), line.trim(), port, sid, remote));
            out.push('\n');
        }
    }
    out
}

async fn write_http_response(
    stream: &mut TcpStream,
    status: u16,
    content_type: &str,
    content_range: Option<&str>,
    body: &[u8],
) {
    let reason = match status {
        200 => "OK",
        204 => "No Content",
        206 => "Partial Content",
        304 => "Not Modified",
        400 => "Bad Request",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        416 => "Range Not Satisfiable",
        500 => "Internal Server Error",
        502 => "Bad Gateway",
        _ => "OK",
    };
    let mut head = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Headers: Range\r\nAccess-Control-Allow-Methods: GET, HEAD, OPTIONS\r\nAccess-Control-Expose-Headers: Content-Length, Content-Range, Accept-Ranges\r\nAccept-Ranges: bytes\r\nCache-Control: no-store\r\nConnection: close\r\n",
        body.len()
    );
    if let Some(content_range) = content_range {
        head.push_str(&format!("Content-Range: {content_range}\r\n"));
    }
    head.push_str("\r\n");
    let _ = stream.write_all(head.as_bytes()).await;
    if !body.is_empty() {
        let _ = stream.write_all(body).await;
    }
    let _ = stream.shutdown().await;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rewrites_master_playlist_relative_uris_and_keeps_token() {
        let master = "#EXTM3U\n#EXT-X-TOKEN:abc123\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1280x720\n720p/video.m3u8\n";
        let out = rewrite_playlist(
            master,
            "https://c.surrit.com/uuid/playlist.m3u8",
            4567,
            "sid",
            false,
        );
        assert!(out.contains("#EXT-X-TOKEN:abc123"));
        let expected = format!(
            "http://127.0.0.1:4567/hls/sid?u={}",
            utf8_percent_encode(
                "https://c.surrit.com/uuid/720p/video.m3u8",
                NON_ALPHANUMERIC
            )
        );
        assert!(out.contains(&expected));
    }

    #[test]
    fn rewrites_media_playlist_segments_and_uri_attributes() {
        let media =
            "#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI=\"key.bin\"\n#EXTINF:4.000000,\nvideo0.jpeg\n";
        let out = rewrite_playlist(
            media,
            "https://c.surrit.com/uuid/720p/video.m3u8",
            4567,
            "sid",
            false,
        );
        assert!(out.contains("URI=\"http://127.0.0.1:4567/hls/sid?u="));
        assert!(out.contains("http://127.0.0.1:4567/hls/sid?u="));
        let expected = format!(
            "http://127.0.0.1:4567/hls/sid?u={}",
            utf8_percent_encode(
                "https://c.surrit.com/uuid/720p/video0.jpeg",
                NON_ALPHANUMERIC
            )
        );
        assert!(out.contains(&expected));
    }

    #[test]
    fn only_same_upstream_origin_is_allowed() {
        assert!(same_origin(
            "https://c.surrit.com/uuid/playlist.m3u8",
            "https://c.surrit.com/uuid/720p/video.m3u8"
        ));
        assert!(same_origin(
            "https://c.surrit.com:443/playlist.m3u8",
            "https://c.surrit.com/segment.ts"
        ));
        assert!(!same_origin(
            "https://c.surrit.com/uuid/playlist.m3u8",
            "https://evil.example/leak"
        ));
        assert!(!same_origin(
            "https://c.surrit.com/playlist.m3u8",
            "http://c.surrit.com/segment.ts"
        ));
        assert!(!same_origin(
            "https://c.surrit.com/playlist.m3u8",
            "https://c.surrit.com:8443/segment.ts"
        ));
        assert!(!same_origin("not a url", "https://c.surrit.com/x"));
        assert!(!same_origin(
            "https://c.surrit.com/playlist.m3u8",
            "file:///etc/passwd"
        ));
    }

    #[test]
    fn remote_proxy_rejects_loopback_private_and_local_hosts() {
        for raw in [
            "http://127.0.0.1/playlist.m3u8",
            "http://127.1/playlist.m3u8",
            "http://[::1]/playlist.m3u8",
            "http://10.0.0.2/playlist.m3u8",
            "http://172.16.0.1/playlist.m3u8",
            "http://192.168.1.1/playlist.m3u8",
            "http://169.254.169.254/latest/meta-data",
            "http://[fe80::1]/playlist.m3u8",
            "http://[fd00::1]/playlist.m3u8",
            "http://[::ffff:127.0.0.1]/playlist.m3u8",
            "http://localhost/playlist.m3u8",
            "http://printer.local/playlist.m3u8",
        ] {
            let url = Url::parse(raw).expect("valid URL fixture");
            assert!(ensure_public_literal(&url).is_err(), "must reject {raw}");
        }
        for raw in [
            "https://cdn.example/playlist.m3u8",
            "https://8.8.8.8/playlist.m3u8",
            "https://[2001:4860:4860::8888]/playlist.m3u8",
        ] {
            let url = Url::parse(raw).expect("valid URL fixture");
            assert!(ensure_public_literal(&url).is_ok(), "must accept {raw}");
        }
    }

    #[test]
    fn resolves_absolute_and_root_relative_uris() {
        let base = Url::parse("https://c.surrit.com/uuid/720p/video.m3u8").unwrap();
        let absolute = local_url(Some(&base), "https://c.surrit.com/a/seg.ts", 1234, "s");
        let expected_absolute = format!(
            "http://127.0.0.1:1234/hls/s?u={}",
            utf8_percent_encode("https://c.surrit.com/a/seg.ts", NON_ALPHANUMERIC)
        );
        assert_eq!(absolute, expected_absolute);
        let relative = local_url(Some(&base), "/root/seg.ts", 1234, "s");
        let expected_relative = format!(
            "http://127.0.0.1:1234/hls/s?u={}",
            utf8_percent_encode("https://c.surrit.com/root/seg.ts", NON_ALPHANUMERIC)
        );
        assert_eq!(relative, expected_relative);
    }

    #[test]
    fn remote_playlists_keep_requests_on_the_lan_origin() {
        let playlist = "#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI=\"key.bin\"\n#EXTINF:4.0,\nseg.ts\n";
        let out = rewrite_playlist(
            playlist,
            "https://c.surrit.com/uuid/720p/video.m3u8",
            4567,
            "sid",
            true,
        );
        assert!(out.contains("URI=\"/api/hls/sid?u="));
        assert!(out.lines().any(|line| line.starts_with("/api/hls/sid?u=")));
        assert!(!out.contains("127.0.0.1"));
    }
}
