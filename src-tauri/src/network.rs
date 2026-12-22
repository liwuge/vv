use std::collections::HashMap;
use std::process::Command;
use std::time::Duration;

use reqwest::redirect::Policy;
use reqwest::{Client, Proxy};

use crate::models::AppSettings;

pub const USER_AGENT: &str =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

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
}
