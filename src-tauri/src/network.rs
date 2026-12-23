use std::collections::HashMap;
use std::net::IpAddr;
use std::process::Command;
use std::time::{Duration, Instant};

use reqwest::redirect::Policy;
use reqwest::{Client, Proxy};
use serde::{Deserialize, Serialize};

use crate::models::AppSettings;

pub const USER_AGENT: &str =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

/// Network reachability and IP geolocation, as shown in the download queue.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkInfo {
    pub reachable: bool,
    pub ip: Option<String>,
    pub region: Option<String>,
    pub latency_ms: Option<u64>,
    /// `direct` | `proxy` | `system`
    pub route: String,
    pub source: String,
    pub error: Option<String>,
}

const IP_LOOKUP_URL: &str = "https://myip.ipip.net/";
const IP_LOOKUP_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ProxyChoice {
    /// Let reqwest read the usual HTTP(S)_PROXY environment variables.
    Default,
    /// Explicitly bypass all proxies (off mode or detected direct system).
    Direct,
    /// Connect through this proxy URL.
    Explicit(String),
}

/// Per-source rules win over the global mode. A blank rule follows the global
/// mode; "off" means direct and never falls back to an environment proxy.
pub fn effective_proxy(settings: &AppSettings, source: &str) -> Result<ProxyChoice, String> {
    if let Some(rule) = settings
        .proxy_rules
        .get(source)
        .map(|value| value.trim())
        .filter(|value| !value.is_empty())
    {
        return Ok(ProxyChoice::Explicit(rule.to_string()));
    }

    match settings.proxy_mode.trim() {
        "custom" => {
            let url = settings.proxy_url.trim();
            if url.is_empty() {
                Err("已选择自定义代理，但全局代理地址为空。请到“设置 → 网络与代理”填写。".into())
            } else {
                Ok(ProxyChoice::Explicit(url.to_string()))
            }
        }
        "off" => Ok(ProxyChoice::Direct),
        // "system" and unknown legacy values: discover the OS proxy where
        // supported, otherwise let reqwest use environment proxy variables.
        _ => match detect_system_proxy() {
            Some(url) => Ok(ProxyChoice::Explicit(url)),
            None => Ok(ProxyChoice::Default),
        },
    }
}

/// Build an HTTP client for a source, applying mode and per-source rules.
pub fn build_client(
    settings: &AppSettings,
    source: &str,
    timeout: Option<Duration>,
) -> Result<Client, String> {
    let mut builder = Client::builder()
        .user_agent(USER_AGENT)
        .connect_timeout(Duration::from_secs(15))
        .redirect(Policy::limited(10));
    if let Some(limit) = timeout {
        builder = builder.timeout(limit);
    }

    builder = match effective_proxy(settings, source)? {
        ProxyChoice::Explicit(url) => builder.proxy(Proxy::all(&url).map_err(|error| {
            format!(
                "代理地址“{}”无效：{error}。支持 http、https、socks5、socks5h、socks4、socks4a。",
                url
            )
        })?),
        ProxyChoice::Direct => builder.no_proxy(),
        ProxyChoice::Default => builder,
    };

    builder
        .build()
        .map_err(|error| format!("无法初始化网络客户端：{error}"))
}

/// Probe connectivity and IP geolocation through the route used for `source`.
///
/// Configuration problems (for example an invalid proxy URL) are returned as
/// `Err`. Reachability and response-format problems are reported as an `Ok`
/// `NetworkInfo` with `reachable` and `error` set accordingly, so the queue
/// can display them without treating the probe as a command failure.
pub async fn probe_network(settings: &AppSettings, source: &str) -> Result<NetworkInfo, String> {
    let source = source.trim();
    let source = if source.is_empty() { "web" } else { source };

    let route = route_name(&effective_proxy(settings, source)?).to_string();
    let client = build_client(settings, source, Some(IP_LOOKUP_TIMEOUT))?;

    let started = Instant::now();
    let response = client
        .get(IP_LOOKUP_URL)
        .header(reqwest::header::ACCEPT, "text/plain")
        .send()
        .await;
    let response = match response {
        Ok(response) => response,
        Err(error) => {
            return Ok(unreachable_network_info(
                route,
                source,
                request_error_message(&error),
            ));
        }
    };

    let status = response.status();
    if !status.is_success() {
        return Ok(unreachable_network_info(
            route,
            source,
            format!("IP 归属地服务返回 HTTP {}。", status.as_u16()),
        ));
    }

    let body = match response.text().await {
        Ok(body) => body,
        Err(error) => {
            return Ok(unreachable_network_info(
                route,
                source,
                format!("读取 IP 归属地服务响应失败：{error}"),
            ));
        }
    };
    let latency_ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);

    match parse_ip_lookup(&body) {
        Some((ip, region)) => Ok(NetworkInfo {
            reachable: true,
            ip: Some(ip),
            region: Some(region),
            latency_ms: Some(latency_ms),
            route,
            source: source.to_string(),
            error: None,
        }),
        None => Ok(NetworkInfo {
            reachable: true,
            ip: None,
            region: None,
            latency_ms: Some(latency_ms),
            route,
            source: source.to_string(),
            error: Some("已连接，但无法解析 IP 归属地服务返回内容。".into()),
        }),
    }
}

fn route_name(choice: &ProxyChoice) -> &'static str {
    match choice {
        ProxyChoice::Explicit(_) => "proxy",
        ProxyChoice::Direct => "direct",
        ProxyChoice::Default => "system",
    }
}

fn unreachable_network_info(route: String, source: &str, error: String) -> NetworkInfo {
    NetworkInfo {
        reachable: false,
        ip: None,
        region: None,
        latency_ms: None,
        route,
        source: source.to_string(),
        error: Some(error),
    }
}

fn request_error_message(error: &reqwest::Error) -> String {
    if error.is_timeout() {
        format!("网络请求超时：{error}")
    } else {
        format!("网络请求失败：{error}")
    }
}

/// Parse the text/plain response from <https://myip.ipip.net/>.
///
/// The service returns a single line such as
/// `当前 IP：101.230.207.252  来自于：中国 上海 上海  电信`. Both the address
/// and region are required, so an unrecognized response returns `None`.
fn parse_ip_lookup(body: &str) -> Option<(String, String)> {
    let text = normalize_ip_lookup(body);
    let ip = find_ip_address(&text)?;
    let region = find_region(&text)?;
    Some((ip, region))
}

fn normalize_ip_lookup(body: &str) -> String {
    body.chars()
        .map(|character| match character {
            '：' => ':',
            '\u{3000}' | '\u{00a0}' | '\u{200b}' => ' ',
            _ => character,
        })
        .collect()
}

fn find_ip_address(text: &str) -> Option<String> {
    let lower = text.to_ascii_lowercase();
    let mut candidates: Vec<&str> = Vec::new();
    if let Some(index) = lower.find("ip") {
        candidates.push(text[index + 2..].trim_start());
    }
    candidates.extend(text.split_whitespace());

    for candidate in candidates {
        if let Some(ip) = first_ip_token(candidate) {
            return Some(ip.to_string());
        }
    }
    None
}

fn first_ip_token(text: &str) -> Option<&str> {
    let token = text.split_whitespace().next()?;
    let candidate = trim_ip_token(token);
    let candidate = candidate
        .strip_prefix(':')
        .map(str::trim_start)
        .unwrap_or(candidate);
    if candidate.parse::<IpAddr>().is_ok() {
        return Some(candidate);
    }
    // Some responses put a label (for example "IP地址：") before the value.
    for (index, _) in candidate.match_indices(':') {
        let tail = trim_ip_token(&candidate[index + 1..]);
        if tail.parse::<IpAddr>().is_ok() {
            return Some(tail);
        }
    }
    None
}

fn trim_ip_token(token: &str) -> &str {
    token.trim_matches(|character: char| {
        character.is_whitespace()
            || matches!(
                character,
                '[' | ']' | '(' | ')' | '（' | '）' | ',' | '，' | '。' | ';' | '；' | '"' | '\''
            )
    })
}

fn find_region(text: &str) -> Option<String> {
    for label in ["来自于", "來自於", "来自", "來自"] {
        let Some(index) = text.find(label) else {
            continue;
        };
        let after = text[index + label.len()..].trim_start();
        let after = after.strip_prefix(':').unwrap_or(after).trim_start();
        let line = after.lines().next().unwrap_or_default();
        let region = line.split_whitespace().collect::<Vec<_>>().join(" ");
        if !region.is_empty() {
            return Some(region);
        }
    }
    None
}

fn detect_system_proxy() -> Option<String> {
    #[cfg(target_os = "macos")]
    {
        let output = Command::new("/usr/sbin/scutil")
            .arg("--proxy")
            .output()
            .ok()?;
        if !output.status.success() {
            return None;
        }
        let text = String::from_utf8_lossy(&output.stdout);
        parse_scutil_proxy(&text)
    }
    #[cfg(not(target_os = "macos"))]
    {
        None
    }
}

/// Parse the stable `scutil --proxy` key/value listing emitted on macOS.
fn parse_scutil_proxy(text: &str) -> Option<String> {
    let mut values: HashMap<&str, &str> = HashMap::new();
    for line in text.lines() {
        if let Some((key, value)) = line.split_once(':') {
            values.insert(key.trim(), value.trim());
        }
    }
    let enabled = |key: &str| values.get(key).copied() == Some("1");
    let endpoint = |host_key: &str, port_key: &str| -> Option<String> {
        let host = values.get(host_key).copied()?;
        let port = values.get(port_key).copied()?;
        if host.is_empty() || port.is_empty() {
            return None;
        }
        let host = if host.contains(':') && !host.starts_with('[') {
            format!("[{host}]")
        } else {
            host.to_string()
        };
        Some(format!("{host}:{port}"))
    };

    if enabled("SOCKSEnable") {
        if let Some(endpoint) = endpoint("SOCKSProxy", "SOCKSPort") {
            return Some(format!("socks5h://{endpoint}"));
        }
    }
    // HTTPSEnable means HTTPS traffic is proxied; the configured proxy server
    // itself is still usually a plain HTTP CONNECT endpoint.
    if enabled("HTTPSEnable") {
        if let Some(endpoint) = endpoint("HTTPSProxy", "HTTPSPort") {
            return Some(format!("http://{endpoint}"));
        }
    }
    if enabled("HTTPEnable") {
        if let Some(endpoint) = endpoint("HTTPProxy", "HTTPPort") {
            return Some(format!("http://{endpoint}"));
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scutil_prefers_socks_then_https_then_http() {
        let text = "\nHTTPEnable : 1\nHTTPPort : 8080\nHTTPProxy : 127.0.0.1\nHTTPSEnable : 1\nHTTPSPort : 7890\nHTTPSProxy : 127.0.0.1\nSOCKSEnable : 1\nSOCKSPort : 1080\nSOCKSProxy : 127.0.0.1\n";
        assert_eq!(
            parse_scutil_proxy(text).as_deref(),
            Some("socks5h://127.0.0.1:1080")
        );
    }

    #[test]
    fn scutil_https_endpoint_is_http_proxy_url() {
        let text = "HTTPSEnable : 1\nHTTPSPort : 7890\nHTTPSProxy : 10.0.0.2\n";
        assert_eq!(
            parse_scutil_proxy(text).as_deref(),
            Some("http://10.0.0.2:7890")
        );
    }

    #[test]
    fn scutil_returns_none_when_disabled() {
        assert_eq!(
            parse_scutil_proxy("HTTPEnable : 0\nHTTPSEnable : 0\n"),
            None
        );
    }

    #[test]
    fn source_rule_overrides_global_off() {
        let mut settings = AppSettings {
            proxy_mode: "off".into(),
            ..Default::default()
        };
        settings
            .proxy_rules
            .insert("telegram".into(), "socks5h://127.0.0.1:9050".into());
        assert_eq!(
            effective_proxy(&settings, "telegram").unwrap(),
            ProxyChoice::Explicit("socks5h://127.0.0.1:9050".into())
        );
        assert_eq!(
            effective_proxy(&settings, "x").unwrap(),
            ProxyChoice::Direct
        );
    }

    #[test]
    fn parse_ip_lookup_reads_standard_response() {
        let body = "当前 IP：101.230.207.252  来自于：中国 上海 上海  电信\n";
        assert_eq!(
            parse_ip_lookup(body),
            Some((
                "101.230.207.252".to_string(),
                "中国 上海 上海 电信".to_string()
            ))
        );
    }

    #[test]
    fn parse_ip_lookup_tolerates_colon_and_whitespace_variants() {
        let body = "当前IP:    101.230.207.252\t\t来自:   中国  上海   上海  电信  \n";
        assert_eq!(
            parse_ip_lookup(body),
            Some((
                "101.230.207.252".to_string(),
                "中国 上海 上海 电信".to_string()
            ))
        );

        let full_width_spaces = "当前 IP\u{3000}: 101.230.207.252　来自于：中国　上海　上海　电信";
        assert_eq!(
            parse_ip_lookup(full_width_spaces),
            Some((
                "101.230.207.252".to_string(),
                "中国 上海 上海 电信".to_string()
            ))
        );
    }

    #[test]
    fn parse_ip_lookup_accepts_ipv6() {
        let body =
            "当前 IP：2409:8a1e:1234:5678:9abc:def0:1234:5678  来自于：中国 广东 深圳  移动\n";
        assert_eq!(
            parse_ip_lookup(body),
            Some((
                "2409:8a1e:1234:5678:9abc:def0:1234:5678".to_string(),
                "中国 广东 深圳 移动".to_string()
            ))
        );
    }

    #[test]
    fn parse_ip_lookup_returns_none_for_unrecognized_responses() {
        assert_eq!(parse_ip_lookup(""), None);
        assert_eq!(parse_ip_lookup("服务暂时不可用，请稍后再试\n"), None);
        assert_eq!(
            parse_ip_lookup("当前 IP：not-an-ip  来自于：中国 上海 上海 电信\n"),
            None
        );
        assert_eq!(parse_ip_lookup("当前 IP：101.230.207.252\n"), None);
    }

    #[test]
    fn network_routes_use_the_contract_names() {
        assert_eq!(
            route_name(&ProxyChoice::Explicit("http://127.0.0.1:7890".into())),
            "proxy"
        );
        assert_eq!(route_name(&ProxyChoice::Direct), "direct");
        assert_eq!(route_name(&ProxyChoice::Default), "system");
    }

    #[test]
    fn network_info_serializes_as_camel_case() {
        let info = NetworkInfo {
            reachable: true,
            ip: Some("101.230.207.252".into()),
            region: Some("中国 上海 上海 电信".into()),
            latency_ms: Some(123),
            route: "proxy".into(),
            source: "web".into(),
            error: None,
        };
        let value = serde_json::to_value(info).unwrap();
        assert_eq!(value["reachable"], true);
        assert_eq!(value["latencyMs"], 123);
        assert_eq!(value["route"], "proxy");
        assert!(value.get("latency_ms").is_none());
        assert!(value["error"].is_null());
    }

    #[tokio::test]
    #[ignore = "queries myip.ipip.net over the network"]
    async fn live_probe_reads_exit_ip_and_region() {
        let info = probe_network(&AppSettings::default(), "web").await.unwrap();
        eprintln!("live network probe: {info:?}");
        assert!(info.reachable, "probe failed: {:?}", info.error);
        assert!(info
            .ip
            .as_deref()
            .is_some_and(|ip| ip.parse::<IpAddr>().is_ok()));
        assert!(info
            .region
            .as_deref()
            .is_some_and(|region| !region.is_empty()));
        assert!(info.latency_ms.is_some());
        assert!(matches!(info.route.as_str(), "direct" | "proxy" | "system"));
    }
}
