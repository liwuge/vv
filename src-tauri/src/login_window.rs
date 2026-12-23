use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use tauri::webview::Cookie;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

use crate::x::{self, CookieSite, INSTAGRAM_COOKIE_SITE, X_COOKIE_SITE};

pub const LOGIN_STATE_EVENT: &str = "x://login-state";
const LOGIN_POLL_INTERVAL: Duration = Duration::from_millis(600);
const MAX_COOKIE_READ_ERRORS: u32 = 4;

static X_LOGIN_GENERATION: AtomicU64 = AtomicU64::new(0);
static INSTAGRAM_LOGIN_GENERATION: AtomicU64 = AtomicU64::new(0);
static LOGIN_WINDOW_OPEN_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum LoginSite {
    X,
    Instagram,
}

impl LoginSite {
    fn parse(raw: &str) -> Result<Self, String> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "x" | "twitter" => Ok(Self::X),
            "instagram" | "ig" => Ok(Self::Instagram),
            _ => Err(format!("不支持的登录站点：{raw}")),
        }
    }

    fn id(self) -> &'static str {
        match self {
            Self::X => "x",
            Self::Instagram => "instagram",
        }
    }

    fn display_name(self) -> &'static str {
        self.cookie_site().display_name()
    }

    fn cookie_site(self) -> CookieSite {
        match self {
            Self::X => X_COOKIE_SITE,
            Self::Instagram => INSTAGRAM_COOKIE_SITE,
        }
    }

    fn window_label(self) -> &'static str {
        match self {
            Self::X => "vv-login-x",
            Self::Instagram => "vv-login-instagram",
        }
    }

    fn window_title(self) -> &'static str {
        match self {
            Self::X => "登录 X · VV",
            Self::Instagram => "登录 Instagram · VV",
        }
    }

    fn login_url(self) -> &'static str {
        match self {
            Self::X => "https://x.com/i/flow/login",
            Self::Instagram => "https://www.instagram.com/accounts/login/",
        }
    }

    fn generation(self) -> &'static AtomicU64 {
        match self {
            Self::X => &X_LOGIN_GENERATION,
            Self::Instagram => &INSTAGRAM_LOGIN_GENERATION,
        }
    }

    fn begin_generation(self) -> u64 {
        self.generation().fetch_add(1, Ordering::SeqCst) + 1
    }

    fn is_current_generation(self, generation: u64) -> bool {
        self.generation().load(Ordering::SeqCst) == generation
    }

    fn success_message(self, count: usize) -> String {
        match self {
            Self::X => {
                format!("已从 X 登录窗口获取并保存 {count} 条 Cookie（含 auth_token 与 ct0）。")
            }
            Self::Instagram => {
                format!("已从 Instagram 登录窗口获取并保存 {count} 条 Cookie（含 sessionid）。")
            }
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
struct LoginStateEvent {
    site: String,
    state: String,
    message: Option<String>,
}

fn emit_login_state(
    app: &AppHandle,
    site: LoginSite,
    state: &'static str,
    message: Option<String>,
) {
    let _ = app.emit(
        LOGIN_STATE_EVENT,
        LoginStateEvent {
            site: site.id().to_string(),
            state: state.to_string(),
            message,
        },
    );
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct BrowserCookie {
    name: String,
    value: String,
    domain: String,
    path: String,
    secure: bool,
    http_only: bool,
    expires: Option<i64>,
}

fn now_unix() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs() as i64)
        .unwrap_or(0)
}

fn cookie_expiry_unix(cookie: &Cookie<'static>, now: i64) -> Option<i64> {
    if let Some(expires) = cookie.expires_datetime() {
        return Some(expires.unix_timestamp());
    }
    cookie
        .max_age()
        .map(|age| now.saturating_add(age.whole_seconds()))
}

impl BrowserCookie {
    fn from_webview_cookie(cookie: &Cookie<'static>, now: i64) -> Option<Self> {
        let name = cookie.name().trim().to_string();
        let value = cookie.value().trim().to_string();
        if name.is_empty() || value.is_empty() {
            return None;
        }
        // cookie::Cookie::domain() strips any leading dot, so the WebView
        // cookie loses its host-only flag. Treat all captured site cookies as
        // domain cookies; they are still restricted to the site's own domain
        // and subdomains by CookieSite::allows.
        let domain = cookie
            .domain()?
            .trim()
            .trim_start_matches("#HttpOnly_")
            .trim_start_matches('.')
            .to_ascii_lowercase();
        if domain.is_empty() {
            return None;
        }
        let path = cookie
            .path()
            .map(str::trim)
            .filter(|path| !path.is_empty())
            .unwrap_or("/")
            .to_string();
        let expires = cookie_expiry_unix(cookie, now);
        if expires.is_some_and(|expires| expires <= now) {
            return None;
        }
        Some(Self {
            name,
            value,
            domain,
            path,
            secure: cookie.secure().unwrap_or(false),
            http_only: cookie.http_only().unwrap_or(false),
            expires,
        })
    }

    fn to_editor_json(&self) -> serde_json::Value {
        serde_json::json!({
            "name": self.name,
            "value": self.value,
            "domain": format!(".{}", self.domain),
            "hostOnly": false,
            "path": self.path,
            "secure": self.secure,
            "httpOnly": self.http_only,
            "expirationDate": self.expires.unwrap_or(0),
            "session": self.expires.is_none(),
        })
    }
}

fn cookies_for_site(cookies: &[Cookie<'static>], site: LoginSite, now: i64) -> Vec<BrowserCookie> {
    let site_config = site.cookie_site();
    cookies
        .iter()
        .filter_map(|cookie| BrowserCookie::from_webview_cookie(cookie, now))
        .filter(|cookie| site_config.allows(&cookie.domain))
        .collect()
}

fn has_cookie(cookies: &[BrowserCookie], name: &str) -> bool {
    cookies
        .iter()
        .any(|cookie| cookie.name == name && !cookie.value.trim().is_empty())
}

fn is_logged_in(site: LoginSite, cookies: &[BrowserCookie]) -> bool {
    match site {
        LoginSite::X => has_cookie(cookies, "auth_token") && has_cookie(cookies, "ct0"),
        LoginSite::Instagram => has_cookie(cookies, "sessionid"),
    }
}

fn cookies_to_json(cookies: &[BrowserCookie]) -> String {
    let items: Vec<serde_json::Value> = cookies.iter().map(BrowserCookie::to_editor_json).collect();
    serde_json::to_string(&items).unwrap_or_else(|_| "[]".to_string())
}

fn save_login_cookies(app: &AppHandle, site: LoginSite, json: &str) -> Result<usize, String> {
    match site {
        LoginSite::X => x::save_cookies(&x::cookie_jar_path(app)?, json),
        LoginSite::Instagram => {
            x::save_instagram_cookies(&x::instagram_cookie_jar_path(app)?, json)
        }
    }
}

/// Open an in-app browser window for the given site and watch its WebView cookie
/// store. Once the login cookies appear, they are saved to the site's cookie jar
/// and the window closes itself.
pub async fn open_login_window(app: &AppHandle, raw_site: &str) -> Result<(), String> {
    let site = LoginSite::parse(raw_site)?;
    let _guard = LOGIN_WINDOW_OPEN_LOCK.lock().await;

    if let Some(window) = app.get_webview_window(site.window_label()) {
        let _ = window.show();
        let _ = window.set_focus();
        emit_login_state(app, site, "opened", None);
        return Ok(());
    }

    let url = url::Url::parse(site.login_url())
        .map_err(|error| format!("无法准备 {} 登录地址：{error}", site.display_name()))?;
    let window = WebviewWindowBuilder::new(app, site.window_label(), WebviewUrl::External(url))
        .title(site.window_title())
        .inner_size(540.0, 780.0)
        .center()
        .build()
        .map_err(|error| format!("无法打开 {} 登录窗口：{error}", site.display_name()))?;
    let _ = window.show();
    let _ = window.set_focus();

    let generation = site.begin_generation();
    emit_login_state(app, site, "opened", None);

    let handle = app.clone();
    tokio::spawn(async move {
        poll_login_window(handle, site, generation).await;
    });

    Ok(())
}

async fn poll_login_window(app: AppHandle, site: LoginSite, generation: u64) {
    let mut read_errors = 0u32;
    loop {
        tokio::time::sleep(LOGIN_POLL_INTERVAL).await;
        if !site.is_current_generation(generation) {
            return;
        }
        let Some(window) = app.get_webview_window(site.window_label()) else {
            emit_login_state(
                &app,
                site,
                "cancelled",
                Some(format!(
                    "已关闭 {} 登录窗口，未保存 Cookie。",
                    site.display_name()
                )),
            );
            return;
        };

        let cookies = match window.cookies() {
            Ok(cookies) => {
                read_errors = 0;
                cookies
            }
            Err(error) => {
                read_errors += 1;
                if read_errors >= MAX_COOKIE_READ_ERRORS {
                    emit_login_state(
                        &app,
                        site,
                        "error",
                        Some(format!(
                            "无法读取 {} 登录窗口的 Cookie：{error}",
                            site.display_name()
                        )),
                    );
                    let _ = window.close();
                    return;
                }
                continue;
            }
        };

        let site_cookies = cookies_for_site(&cookies, site, now_unix());
        if !is_logged_in(site, &site_cookies) {
            continue;
        }

        let json = cookies_to_json(&site_cookies);
        match save_login_cookies(&app, site, &json) {
            Ok(count) => {
                emit_login_state(&app, site, "done", Some(site.success_message(count)));
                let _ = window.close();
                return;
            }
            Err(error) => {
                emit_login_state(
                    &app,
                    site,
                    "error",
                    Some(format!(
                        "已登录，但保存 {} Cookie 失败：{error}",
                        site.display_name()
                    )),
                );
                let _ = window.close();
                return;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cookie(raw: &str) -> Cookie<'static> {
        Cookie::parse(raw.to_string()).expect("test cookie should parse")
    }

    fn browser_cookie(name: &str, domain: &str, value: &str) -> BrowserCookie {
        BrowserCookie {
            name: name.to_string(),
            value: value.to_string(),
            domain: domain.to_string(),
            path: "/".to_string(),
            secure: true,
            http_only: false,
            expires: None,
        }
    }

    #[test]
    fn login_sites_expose_labels_and_urls() {
        assert_eq!(LoginSite::parse(" X ").unwrap(), LoginSite::X);
        assert_eq!(LoginSite::parse("instagram").unwrap(), LoginSite::Instagram);
        assert_eq!(LoginSite::parse("ig").unwrap(), LoginSite::Instagram);
        assert!(LoginSite::parse("tiktok").is_err());
        assert_eq!(LoginSite::X.window_label(), "vv-login-x");
        assert_eq!(LoginSite::Instagram.window_label(), "vv-login-instagram");
        assert!(url::Url::parse(LoginSite::X.login_url()).is_ok());
        assert!(url::Url::parse(LoginSite::Instagram.login_url()).is_ok());
        assert_eq!(LoginSite::X.display_name(), "X");
        assert_eq!(LoginSite::Instagram.display_name(), "Instagram");
    }

    #[test]
    fn filters_to_the_site_domain_and_supported_cookie_names() {
        let cookies = vec![
            cookie("auth_token=abc; Domain=.x.com; Path=/; Secure; HttpOnly"),
            cookie("ct0=def; Domain=.x.com; Path=/; Secure"),
            cookie("ignored=1; Domain=example.com; Path=/; Secure"),
            cookie("other=2; Domain=instagram.com; Path=/; Secure"),
        ];
        let x_cookies = cookies_for_site(&cookies, LoginSite::X, 1_700_000_000);
        assert_eq!(x_cookies.len(), 2);
        assert_eq!(x_cookies[0].name, "auth_token");
        assert!(x_cookies[0].http_only);
        assert_eq!(x_cookies[0].domain, "x.com");

        let instagram_cookies = cookies_for_site(&cookies, LoginSite::Instagram, 1_700_000_000);
        assert_eq!(instagram_cookies.len(), 1);
        assert_eq!(instagram_cookies[0].name, "other");
    }

    #[test]
    fn drops_expired_cookies_and_keeps_session_cookies() {
        let cookies = vec![
            cookie("old=1; Domain=.x.com; Path=/; Expires=Wed, 21 Oct 2015 07:28:00 GMT"),
            cookie("auth_token=abc; Domain=.x.com; Path=/"),
            cookie("ct0=def; Domain=.x.com; Path=/; Max-Age=-10"),
        ];
        let kept = cookies_for_site(&cookies, LoginSite::X, 1_700_000_000);
        assert_eq!(kept.len(), 1);
        assert_eq!(kept[0].name, "auth_token");
        assert_eq!(kept[0].expires, None);
    }

    #[test]
    fn requires_x_auth_token_and_ct0_or_instagram_sessionid() {
        let auth = browser_cookie("auth_token", "x.com", "abc");
        let ct0 = browser_cookie("ct0", "x.com", "def");
        assert!(!is_logged_in(LoginSite::X, &[auth.clone()]));
        assert!(!is_logged_in(
            LoginSite::X,
            &[auth.clone(), browser_cookie("ct0", "x.com", " ")]
        ));
        assert!(is_logged_in(LoginSite::X, &[auth, ct0]));
        assert!(!is_logged_in(
            LoginSite::Instagram,
            &[browser_cookie("csrftoken", "instagram.com", "x")]
        ));
        assert!(is_logged_in(
            LoginSite::Instagram,
            &[browser_cookie("sessionid", "instagram.com", "session")]
        ));
    }

    #[test]
    fn serializes_editor_json_that_the_cookie_jar_accepts() {
        let raw = vec![
            cookie("auth_token=abc; Domain=.x.com; Path=/; Secure; HttpOnly"),
            cookie("ct0=def; Domain=.x.com; Path=/; Secure; Expires=Wed, 21 Oct 2035 07:28:00 GMT"),
        ];
        let kept = cookies_for_site(&raw, LoginSite::X, 1_700_000_000);
        let json = cookies_to_json(&kept);
        let parsed: serde_json::Value = serde_json::from_str(&json).unwrap();
        assert_eq!(parsed[0]["hostOnly"], false);
        assert_eq!(parsed[0]["httpOnly"], true);
        assert_eq!(parsed[0]["session"], true);
        assert_eq!(parsed[0]["expirationDate"], 0);
        assert_eq!(parsed[1]["session"], false);

        let path = std::env::temp_dir().join(format!(
            "vv-login-window-cookie-test-{}-{}.txt",
            std::process::id(),
            now_unix()
        ));
        let count = x::save_cookies(&path, &json).unwrap();
        assert_eq!(count, 2);
        let info = x::cookie_info(&path);
        assert_eq!(info.count, 2);
        assert!(info.has_auth_token);
        assert!(info.has_ct0);
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn login_event_uses_camel_case_fields() {
        let event = LoginStateEvent {
            site: "x".to_string(),
            state: "done".to_string(),
            message: Some("ok".to_string()),
        };
        let value = serde_json::to_value(event).unwrap();
        assert_eq!(value["site"], "x");
        assert_eq!(value["state"], "done");
        assert_eq!(value["message"], "ok");
        assert!(value.get("site").is_some());
    }
}
