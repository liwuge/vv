use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use base64::Engine as _;
use chrono::Datelike;
use grammers_client::client::{LoginToken, PasswordToken, SignInError};
use grammers_client::media::{Downloadable, Media, PhotoSize};
use grammers_client::message::Message;
use grammers_client::peer::Peer;
use grammers_client::sender::{ConnectionParams, NoRetries, SenderPoolFatHandle};
use grammers_client::session::storages::SqliteSession;
use grammers_client::{Client, InvocationError, SenderPool};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};
use tokio::sync::Mutex;

use crate::models::{AppSettings, ResolveResult, TelegramMedia};
use crate::network::ProxyChoice;

const ACCOUNT_FILE: &str = "account.json";
const SESSION_FILE: &str = "session.sqlite3";
const THUMB_LIMIT: usize = 256 * 1024;
const THUMB_CHUNK: i32 = 64 * 1024;

/// Process-local Telegram state. Login tokens deliberately never leave memory;
/// the session database and account metadata live only in the app data dir.
#[derive(Default)]
pub struct TelegramState {
    inner: Mutex<TelegramInner>,
}

#[derive(Default)]
struct TelegramInner {
    runtime: Option<TelegramRuntime>,
    pending: Option<PendingLogin>,
}

struct TelegramRuntime {
    api_id: i32,
    proxy_key: String,
    client: Client,
    handle: SenderPoolFatHandle,
    task: tokio::task::JoinHandle<()>,
}

impl TelegramRuntime {
    async fn stop(self) {
        self.handle.quit();
        let _ = self.task.await;
    }
}

enum PendingLogin {
    Code { token: LoginToken, phone: String },
    Password { token: PasswordToken },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TelegramAccount {
    api_id: i32,
    api_hash: String,
    phone: String,
    #[serde(default)]
    username: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TelegramStatus {
    pub configured: bool,
    pub has_session: bool,
    pub authorized: bool,
    /// idle | code | password
    pub stage: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub phone_masked: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub username: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub password_hint: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

impl TelegramStatus {
    fn empty(stage: &str) -> Self {
        Self {
            configured: false,
            has_session: false,
            authorized: false,
            stage: stage.to_string(),
            phone_masked: None,
            username: None,
            password_hint: None,
            error: None,
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TelegramRequestCodeInput {
    pub api_id: i64,
    pub api_hash: String,
    pub phone: String,
}

#[derive(Debug, Deserialize)]
pub struct TelegramCodeInput {
    pub code: String,
}

#[derive(Debug, Deserialize)]
pub struct TelegramPasswordInput {
    pub password: String,
}

pub(crate) enum TelegramLookup {
    NotConfigured,
    NotAuthorized,
    Resolved(Box<ResolveResult>),
    Failed(String),
}

enum ClientAccessError {
    NotReady,
    Failed(String),
}

struct TelegramPaths {
    dir: PathBuf,
    account: PathBuf,
    session: PathBuf,
}

fn telegram_paths(app: &AppHandle) -> Result<TelegramPaths, String> {
    let dir = crate::storage::data_dir(app)?.join("telegram");
    Ok(TelegramPaths {
        account: dir.join(ACCOUNT_FILE),
        session: dir.join(SESSION_FILE),
        dir,
    })
}

async fn ensure_private_dir(dir: &Path) -> Result<(), String> {
    tokio::fs::create_dir_all(dir)
        .await
        .map_err(|error| format!("无法创建 Telegram 数据目录：{error}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mut permissions = tokio::fs::metadata(dir)
            .await
            .map_err(|error| format!("无法读取 Telegram 数据目录权限：{error}"))?
            .permissions();
        permissions.set_mode(0o700);
        let _ = tokio::fs::set_permissions(dir, permissions).await;
    }
    Ok(())
}

async fn set_private_file(path: &Path) -> Result<(), String> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mut permissions = tokio::fs::metadata(path)
            .await
            .map_err(|error| format!("无法读取 Telegram 会话文件权限：{error}"))?
            .permissions();
        permissions.set_mode(0o600);
        tokio::fs::set_permissions(path, permissions)
            .await
            .map_err(|error| format!("无法设置 Telegram 会话文件权限：{error}"))?;
    }
    #[cfg(not(unix))]
    let _ = path;
    Ok(())
}

async fn load_account_at(path: &Path) -> Result<Option<TelegramAccount>, String> {
    let bytes = match tokio::fs::read(path).await {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(format!("读取 Telegram 账号信息失败：{error}")),
    };
    serde_json::from_slice::<TelegramAccount>(&bytes)
        .map(Some)
        .map_err(|error| {
            format!(
                "Telegram 账号信息损坏（{error}）；可在 设置 → Telegram 清除本地登录后重新登录。"
            )
        })
}

async fn write_account_at(path: &Path, account: &TelegramAccount) -> Result<(), String> {
    let dir = path
        .parent()
        .ok_or_else(|| "Telegram 账号文件路径无效。".to_string())?;
    ensure_private_dir(dir).await?;
    let serialized = serde_json::to_vec(account)
        .map_err(|error| format!("无法序列化 Telegram 账号信息：{error}"))?;
    let temp = dir.join(format!(".account.{}.tmp", uuid::Uuid::new_v4()));
    tokio::fs::write(&temp, &serialized)
        .await
        .map_err(|error| format!("无法写入 Telegram 账号信息：{error}"))?;
    set_private_file(&temp).await?;
    let result = match tokio::fs::rename(&temp, path).await {
        Ok(()) => Ok(()),
        Err(error) => {
            #[cfg(windows)]
            {
                let _ = tokio::fs::remove_file(path).await;
                tokio::fs::rename(&temp, path).await.map_err(|_| error)
            }
            #[cfg(not(windows))]
            {
                let _ = tokio::fs::remove_file(&temp).await;
                Err(error)
            }
        }
    };
    result.map_err(|error| format!("无法保存 Telegram 账号信息：{error}"))
}

fn mask_phone(phone: &str) -> String {
    let digits: Vec<char> = phone.chars().filter(|c| c.is_ascii_digit()).collect();
    if digits.len() <= 6 {
        return "••••••".to_string();
    }
    let prefix: String = digits.iter().take(4).collect();
    let suffix: String = digits.iter().skip(digits.len() - 2).collect();
    format!("{prefix}••••••{suffix}")
}

fn validate_api_id(raw: i64) -> Result<i32, String> {
    if raw <= 0 || raw > i32::MAX as i64 {
        return Err("api_id 必须是正整数（从 my.telegram.org 获取）。".into());
    }
    Ok(raw as i32)
}

fn validate_api_hash(raw: &str) -> Result<String, String> {
    let value = raw.trim().to_ascii_lowercase();
    if value.len() != 32 || !value.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err("api_hash 应为 32 位十六进制字符串（从 my.telegram.org 获取）。".into());
    }
    Ok(value)
}

fn normalize_phone(raw: &str) -> Result<String, String> {
    let value: String = raw
        .trim()
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '-')
        .collect();
    if !value.starts_with('+')
        || value.len() < 8
        || value.len() > 16
        || !value[1..].chars().all(|c| c.is_ascii_digit())
    {
        return Err("请输入带国家码的手机号，例如 +8613800138000。".into());
    }
    Ok(value)
}

fn normalize_code(raw: &str) -> Result<String, String> {
    let value: String = raw.chars().filter(|c| !c.is_whitespace()).collect();
    if !(4..=8).contains(&value.len()) || !value.chars().all(|c| c.is_ascii_digit()) {
        return Err("请输入 Telegram 发送的数字验证码。".into());
    }
    Ok(value)
}

fn normalize_proxy_url(raw: &str) -> Result<String, String> {
    let value = raw.trim();
    let parsed = url::Url::parse(value).map_err(|_| {
        "Telegram 代理地址无效。请在 设置 → 网络与代理 中为 telegram 配置 socks5:// 或 socks5h:// 代理。".to_string()
    })?;
    let scheme = parsed.scheme();
    if !matches!(scheme, "socks5" | "socks5h") {
        return Err("Telegram 仅支持 SOCKS5 代理（socks5:// 或 socks5h://）。请在 设置 → 网络与代理 中为 telegram 配置 SOCKS5 代理。".into());
    }
    if parsed.host_str().is_none() || parsed.port().is_none() {
        return Err("Telegram 代理地址需要包含主机名与端口，例如 socks5://127.0.0.1:7890。".into());
    }
    if scheme == "socks5h" {
        let rest = value
            .split_once("://")
            .map(|(_, rest)| rest)
            .unwrap_or_default();
        return Ok(format!("socks5://{rest}"));
    }
    Ok(value.to_string())
}

fn telegram_proxy(settings: &AppSettings) -> Result<(Option<String>, String), String> {
    match crate::network::effective_proxy(settings, "telegram")
        .map_err(|error| redact_userinfo(&error))?
    {
        ProxyChoice::Explicit(raw) => {
            let proxy = normalize_proxy_url(&raw).map_err(|error| redact_userinfo(&error))?;
            let key = format!("explicit:{proxy}");
            Ok((Some(proxy), key))
        }
        ProxyChoice::Default | ProxyChoice::Direct => Ok((None, "direct".to_string())),
    }
}

fn redact_userinfo(text: &str) -> String {
    let mut output = String::new();
    let mut rest = text;
    while let Some(index) = rest.find("://") {
        output.push_str(&rest[..index + 3]);
        let after = &rest[index + 3..];
        let authority_end = after.find(['/', ' ', ')', ',']).unwrap_or(after.len());
        let authority = &after[..authority_end];
        if let Some(at) = authority.rfind('@') {
            output.push_str("***@");
            output.push_str(&authority[at + 1..]);
        } else {
            output.push_str(authority);
        }
        rest = &after[authority_end..];
    }
    output.push_str(rest);
    output
}

/// Map Grammers errors to concise Chinese messages. Never includes proxy
/// credentials even if a transport error happens to contain the proxy URL.
pub(crate) fn describe_error(error: &InvocationError) -> String {
    if let InvocationError::Rpc(rpc) = error {
        let secs = rpc.value.unwrap_or(0);
        return match rpc.name.as_str() {
            "FLOOD_WAIT" | "FLOOD_PREMIUM_WAIT" | "FLOOD_WAIT_X" => {
                if secs > 0 {
                    format!("操作过于频繁，Telegram 要求等待约 {secs} 秒后再试。")
                } else {
                    "操作过于频繁，请稍后再试。".to_string()
                }
            }
            "CHANNEL_PRIVATE" | "CHANNEL_INVALID" | "CHANNEL_BANNED" => {
                "无法访问该频道：频道可能是私有的、被封禁，或当前 Telegram 账号不在频道内。请先在 Telegram 客户端加入频道后再试。".into()
            }
            "USER_BANNED_IN_CHANNEL" => "当前 Telegram 账号已被该频道封禁，无法读取或下载该频道内容。".into(),
            "USER_NOT_PARTICIPANT" => "当前 Telegram 账号不是该频道的成员，请先在 Telegram 客户端加入频道后再试。".into(),
            "USERNAME_NOT_OCCUPIED" | "USERNAME_INVALID" => "找不到该频道：频道用户名不存在。".into(),
            "MESSAGE_ID_INVALID" | "MSG_ID_INVALID" => "该消息不存在，或已被删除。".into(),
            "AUTH_KEY_UNREGISTERED" | "AUTH_KEY_INVALID" | "SESSION_REVOKED" | "SESSION_EXPIRED" | "USER_DEACTIVATED" | "USER_DEACTIVATED_BAN" => {
                "Telegram 登录会话已失效，请在 设置 → Telegram 退出后重新登录。".into()
            }
            "SESSION_PASSWORD_NEEDED" => "该账号启用了两步验证，请输入两步验证密码。".into(),
            "PHONE_CODE_INVALID" => "验证码不正确，请检查后重试。".into(),
            "PHONE_CODE_EXPIRED" => "验证码已过期，请重新发送验证码。".into(),
            "PASSWORD_HASH_INVALID" => "两步验证密码不正确，请重新输入。".into(),
            "API_ID_INVALID" | "API_ID_PUBLISHED_FLOOD" => "Telegram API ID 无效，请检查 my.telegram.org 中的 API 凭据。".into(),
            "AUTH_RESTART" => "登录流程已失效，请重新发送验证码。".into(),
            _ => format!("Telegram 返回错误 {}（{}）。", rpc.code, rpc.name),
        };
    }
    match error {
        InvocationError::Rpc(_) => unreachable!(),
        InvocationError::Session(_) => "无法读取 Telegram 本地登录会话。请重试；若仍失败，请在设置中退出后重新登录。".into(),
        InvocationError::Io(_) => "连接 Telegram 失败。请检查网络，或在 设置 → 网络与代理 中为 telegram 配置可用的 SOCKS5 代理。".into(),
        InvocationError::Transport(_) => "连接 Telegram 失败。请检查网络，或在 设置 → 网络与代理 中为 telegram 配置可用的 SOCKS5 代理。".into(),
        InvocationError::Dropped(_) => "Telegram 连接已中断，请重试。".into(),
        InvocationError::InvalidDc => "Telegram 数据节点无效，请重试；若仍失败，请重新登录。".into(),
        InvocationError::Authentication(_) => "Telegram 连接认证失败。请检查网络或代理后重试；若仍失败，请重新登录。".into(),
        InvocationError::Deserialize(_) => "Telegram 返回了无法解析的响应，请重试。".into(),
    }
}

impl TelegramInner {
    async fn runtime_for(
        &mut self,
        app: &AppHandle,
        settings: &AppSettings,
        api_id: i32,
    ) -> Result<&TelegramRuntime, String> {
        let (proxy_url, proxy_key) = telegram_proxy(settings)?;
        let reusable = self
            .runtime
            .as_ref()
            .map(|runtime| {
                runtime.api_id == api_id
                    && runtime.proxy_key == proxy_key
                    && !runtime.task.is_finished()
            })
            .unwrap_or(false);
        if reusable {
            return Ok(self.runtime.as_ref().expect("checked above"));
        }
        if let Some(old) = self.runtime.take() {
            old.stop().await;
        }
        let paths = telegram_paths(app)?;
        ensure_private_dir(&paths.dir).await?;
        let session = SqliteSession::open(&paths.session)
            .await
            .map_err(|error| format!("打开 Telegram 本地会话失败：{error}"))?;
        let _ = set_private_file(&paths.session).await;
        let session = Arc::new(session);
        let params = ConnectionParams {
            proxy_url,
            retry_policy: Box::new(NoRetries),
            ..Default::default()
        };
        let SenderPool {
            runner,
            updates: _,
            handle,
        } = SenderPool::with_configuration(session, api_id, params);
        let client = Client::new(handle.clone());
        let task = tokio::spawn(runner.run());
        self.runtime = Some(TelegramRuntime {
            api_id,
            proxy_key,
            client,
            handle,
            task,
        });
        Ok(self.runtime.as_ref().expect("runtime just created"))
    }
}

async fn authorized_runtime_for(
    app: &AppHandle,
    state: &TelegramState,
    settings: &AppSettings,
    account: &TelegramAccount,
) -> Result<Client, ClientAccessError> {
    let paths = telegram_paths(app).map_err(ClientAccessError::Failed)?;
    let has_session = tokio::fs::try_exists(&paths.session).await.unwrap_or(false);
    if !has_session {
        return Err(ClientAccessError::NotReady);
    }
    let client = {
        let mut inner = state.inner.lock().await;
        inner
            .runtime_for(app, settings, account.api_id)
            .await
            .map(|runtime| runtime.client.clone())
            .map_err(ClientAccessError::Failed)?
    };
    match client.is_authorized().await {
        Ok(true) => Ok(client),
        Ok(false) => Err(ClientAccessError::NotReady),
        Err(error) => Err(ClientAccessError::Failed(describe_error(&error))),
    }
}

async fn current_status(
    app: &AppHandle,
    state: &TelegramState,
    settings: &AppSettings,
) -> Result<TelegramStatus, String> {
    let paths = telegram_paths(app)?;
    let account = match load_account_at(&paths.account).await {
        Ok(account) => account,
        Err(error) => {
            let mut result = TelegramStatus::empty("idle");
            result.has_session = tokio::fs::try_exists(&paths.session).await.unwrap_or(false);
            result.error = Some(error);
            return Ok(result);
        }
    };
    let mut result = TelegramStatus::empty("idle");
    let pending = {
        let inner = state.inner.lock().await;
        match &inner.pending {
            Some(PendingLogin::Code { phone, .. }) => {
                Some(("code".to_string(), Some(phone.clone()), None))
            }
            Some(PendingLogin::Password { token }) => Some((
                "password".to_string(),
                None,
                token.hint().map(str::to_string),
            )),
            None => None,
        }
    };
    if let Some((stage, phone, hint)) = &pending {
        result.stage = stage.clone();
        result.phone_masked = phone.as_deref().map(mask_phone);
        result.password_hint = hint.clone();
    }
    let has_session = tokio::fs::try_exists(&paths.session).await.unwrap_or(false);
    let Some(account) = account else {
        result.has_session = has_session;
        return Ok(result);
    };
    result.configured = true;
    result.has_session = has_session;
    result.username = account.username.clone();
    if result.phone_masked.is_none() {
        result.phone_masked = Some(mask_phone(&account.phone));
    }
    if !has_session {
        return Ok(result);
    }
    let client = {
        let mut inner = state.inner.lock().await;
        match inner.runtime_for(app, settings, account.api_id).await {
            Ok(runtime) => Ok(runtime.client.clone()),
            Err(error) => Err(error),
        }
    };
    let client = match client {
        Ok(client) => client,
        Err(error) => {
            result.error = Some(error);
            return Ok(result);
        }
    };
    match client.is_authorized().await {
        Ok(authorized) => {
            result.authorized = authorized;
            if !authorized && result.stage == "idle" && result.username.is_none() {
                result.username = None;
            }
        }
        Err(error) => {
            result.error = Some(describe_error(&error));
        }
    }
    Ok(result)
}

pub async fn telegram_status(
    app: &AppHandle,
    state: &TelegramState,
    settings: &AppSettings,
) -> Result<TelegramStatus, String> {
    current_status(app, state, settings).await
}

pub async fn telegram_request_code(
    app: &AppHandle,
    state: &TelegramState,
    settings: &AppSettings,
    input: TelegramRequestCodeInput,
) -> Result<TelegramStatus, String> {
    let api_id = validate_api_id(input.api_id)?;
    let api_hash = validate_api_hash(&input.api_hash)?;
    let phone = normalize_phone(&input.phone)?;
    let paths = telegram_paths(app)?;
    ensure_private_dir(&paths.dir).await?;
    let account = load_account_at(&paths.account).await?;
    let mut inner = state.inner.lock().await;
    if let Some(existing) = account.as_ref() {
        if tokio::fs::try_exists(&paths.session).await.unwrap_or(false) {
            let runtime = inner.runtime_for(app, settings, existing.api_id).await?;
            match runtime.client.is_authorized().await {
                Ok(true) => return Err("Telegram 已登录。如需更换账号，请先退出当前登录。".into()),
                Ok(false) => {}
                Err(error) => {
                    return Err(format!(
                        "无法确认当前 Telegram 登录状态：{}",
                        describe_error(&error)
                    ))
                }
            }
        }
    }
    let runtime = inner.runtime_for(app, settings, api_id).await?;
    let client = runtime.client.clone();
    let token = client
        .request_login_code(&phone, &api_hash)
        .await
        .map_err(|error| describe_error(&error))?;
    let account = TelegramAccount {
        api_id,
        api_hash,
        phone: phone.clone(),
        username: None,
    };
    write_account_at(&paths.account, &account).await?;
    inner.pending = Some(PendingLogin::Code { token, phone });
    drop(inner);
    current_status(app, state, settings).await
}

pub async fn telegram_submit_code(
    app: &AppHandle,
    state: &TelegramState,
    settings: &AppSettings,
    input: TelegramCodeInput,
) -> Result<TelegramStatus, String> {
    let code = normalize_code(&input.code)?;
    let paths = telegram_paths(app)?;
    let account = load_account_at(&paths.account)
        .await?
        .ok_or_else(|| "请先填写 API 凭据并发送验证码。".to_string())?;
    let mut inner = state.inner.lock().await;
    // Resolve the runtime before consuming the pending token: a proxy or
    // SQLite failure must not force the user to restart the login flow.
    let client = inner
        .runtime_for(app, settings, account.api_id)
        .await?
        .client
        .clone();
    let (token, phone) = match inner.pending.take() {
        Some(PendingLogin::Code { token, phone }) => (token, phone),
        Some(pending @ PendingLogin::Password { .. }) => {
            inner.pending = Some(pending);
            return Err("当前需要输入两步验证密码。".into());
        }
        None => return Err("请先发送验证码。".into()),
    };
    match client.sign_in(&token, &code).await {
        Ok(user) => {
            let username = user.username().map(str::to_string);
            inner.pending = None;
            drop(inner);
            if let Some(username) = username {
                let mut updated = account.clone();
                updated.username = Some(username);
                let _ = write_account_at(&paths.account, &updated).await;
            }
            current_status(app, state, settings).await
        }
        Err(SignInError::PasswordRequired(token)) => {
            inner.pending = Some(PendingLogin::Password { token });
            drop(inner);
            current_status(app, state, settings).await
        }
        Err(SignInError::InvalidCode) => {
            inner.pending = Some(PendingLogin::Code { token, phone });
            Err("验证码不正确或已失效，请检查后重试；也可重新发送验证码。".into())
        }
        Err(SignInError::SignUpRequired) => {
            inner.pending = None;
            Err(
                "该手机号尚未注册 Telegram。请先在官方 Telegram 客户端注册，VV 不会注册账号。"
                    .into(),
            )
        }
        Err(SignInError::InvalidPassword(token)) => {
            inner.pending = Some(PendingLogin::Password { token });
            Err("验证码流程需要两步验证密码，请输入两步验证密码。".into())
        }
        Err(SignInError::Other(error)) => {
            inner.pending = Some(PendingLogin::Code { token, phone });
            Err(describe_error(&error))
        }
    }
}

pub async fn telegram_submit_password(
    app: &AppHandle,
    state: &TelegramState,
    settings: &AppSettings,
    input: TelegramPasswordInput,
) -> Result<TelegramStatus, String> {
    if input.password.is_empty() {
        return Err("请输入 Telegram 两步验证密码。".into());
    }
    let paths = telegram_paths(app)?;
    let account = load_account_at(&paths.account)
        .await?
        .ok_or_else(|| "请先发送验证码。".to_string())?;
    let mut inner = state.inner.lock().await;
    // Keep the pending password token when runtime setup fails.
    let client = inner
        .runtime_for(app, settings, account.api_id)
        .await?
        .client
        .clone();
    let token = match inner.pending.take() {
        Some(PendingLogin::Password { token }) => token,
        Some(pending @ PendingLogin::Code { .. }) => {
            inner.pending = Some(pending);
            return Err("请先输入 Telegram 验证码。".into());
        }
        None => return Err("请先发送验证码并输入收到的验证码。".into()),
    };
    match client
        .check_password(token, input.password.as_bytes())
        .await
    {
        Ok(user) => {
            let username = user.username().map(str::to_string);
            inner.pending = None;
            drop(inner);
            if let Some(username) = username {
                let mut updated = account.clone();
                updated.username = Some(username);
                let _ = write_account_at(&paths.account, &updated).await;
            }
            current_status(app, state, settings).await
        }
        Err(SignInError::InvalidPassword(token)) => {
            inner.pending = Some(PendingLogin::Password { token });
            Err("两步验证密码不正确，请重新输入。".into())
        }
        Err(SignInError::PasswordRequired(token)) => {
            inner.pending = Some(PendingLogin::Password { token });
            Err("仍需要两步验证密码，请重新输入。".into())
        }
        Err(SignInError::Other(error)) => {
            inner.pending = None;
            Err(format!(
                "两步验证失败：{}。请重新发送验证码后再试。",
                describe_error(&error)
            ))
        }
        Err(other) => {
            inner.pending = None;
            Err(format!(
                "Telegram 登录失败：{}. 请重新发送验证码后再试。",
                describe_sign_in_error(&other)
            ))
        }
    }
}

fn describe_sign_in_error(error: &SignInError) -> String {
    match error {
        SignInError::SignUpRequired => "该手机号尚未注册 Telegram，请先在官方客户端注册。".into(),
        SignInError::InvalidCode => "验证码不正确或已失效，请重新发送验证码。".into(),
        SignInError::PasswordRequired(_) | SignInError::InvalidPassword(_) => {
            "请输入正确的两步验证密码。".into()
        }
        SignInError::Other(error) => describe_error(error),
    }
}

pub async fn telegram_logout(
    app: &AppHandle,
    state: &TelegramState,
    settings: &AppSettings,
) -> Result<TelegramStatus, String> {
    let paths = telegram_paths(app)?;
    let mut inner = state.inner.lock().await;
    let mut warning: Option<String> = None;
    if let Some(runtime) = inner.runtime.take() {
        let authorized = runtime.client.is_authorized().await;
        match authorized {
            Ok(true) => {
                if let Err(error) = runtime.client.sign_out().await {
                    warning = Some(format!(
                        "已清除本地 Telegram 登录，但远程退出未完成：{}",
                        describe_error(&error)
                    ));
                }
            }
            Ok(false) => {}
            Err(error) => {
                warning = Some(format!(
                    "已清除本地 Telegram 登录，但无法确认远程退出：{}",
                    describe_error(&error)
                ));
            }
        }
        runtime.stop().await;
    }
    inner.pending = None;
    let mut remove_error: Option<String> = None;
    for name in [
        ACCOUNT_FILE,
        SESSION_FILE,
        "session.sqlite3-wal",
        "session.sqlite3-shm",
        "session.sqlite3-journal",
    ] {
        let path = paths.dir.join(name);
        match tokio::fs::remove_file(&path).await {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => {
                remove_error
                    .get_or_insert_with(|| format!("清除本地 Telegram 登录文件失败：{error}"));
            }
        }
    }
    // Keep the lock until the old session files are removed: a concurrent
    // login must not create files that this logout then deletes.
    drop(inner);
    let mut result = current_status(app, state, settings).await?;
    result.error = match (remove_error, warning) {
        (Some(remove), Some(remote)) => Some(format!("{remove}；{remote}")),
        (Some(remove), None) => Some(remove),
        (None, Some(remote)) => Some(remote),
        (None, None) => None,
    };
    Ok(result)
}

/// Split a Telegram message link into (channel username, numeric message id).
/// Supported forms: https://t.me/<channel>/<id>, https://t.me/s/<channel>/<id>,
/// plus the alternate t.me host names and any query string.
pub(crate) fn parse_message_link(input: &str) -> Option<(String, i32)> {
    let url = url::Url::parse(input.trim()).ok()?;
    if !matches!(url.scheme(), "http" | "https") {
        return None;
    }
    let host = url
        .host_str()?
        .trim_start_matches("www.")
        .to_ascii_lowercase();
    if !["t.me", "telegram.me", "telegram.dog"]
        .iter()
        .any(|base| host == *base || host.ends_with(&format!(".{base}")))
    {
        return None;
    }
    let segments: Vec<&str> = url
        .path_segments()?
        .filter(|segment| !segment.is_empty())
        .collect();
    let (channel, id) = match segments.as_slice() {
        ["s", channel, id] | [channel, id] => (*channel, *id),
        _ => return None,
    };
    if channel.is_empty()
        || channel.eq_ignore_ascii_case("s")
        || channel.chars().all(|c| c.is_ascii_digit())
        || !(1..=20).contains(&id.len())
        || !id.chars().all(|c| c.is_ascii_digit())
    {
        return None;
    }
    let id = id.parse::<i32>().ok().filter(|id| *id > 0)?;
    Some((channel.to_string(), id))
}

/// Validate the shared Telegram download URL. Downloads re-check this after
/// deserializing the persisted DownloadRequest, so it is not only a UI rule.
pub(crate) fn validate_message_url(input: &str) -> Result<(String, i32), String> {
    parse_message_link(input).ok_or_else(|| {
        "不是有效的 Telegram 消息链接，需要形如 https://t.me/频道/消息ID 或 https://t.me/s/频道/消息ID。".to_string()
    })
}

pub(crate) async fn lookup_message(
    app: &AppHandle,
    state: &TelegramState,
    settings: &AppSettings,
    input: &str,
) -> TelegramLookup {
    let paths = match telegram_paths(app) {
        Ok(paths) => paths,
        Err(error) => return TelegramLookup::Failed(error),
    };
    let account = match load_account_at(&paths.account).await {
        Ok(Some(account)) => account,
        Ok(None) => return TelegramLookup::NotConfigured,
        Err(error) => return TelegramLookup::Failed(error),
    };
    let client = match authorized_runtime_for(app, state, settings, &account).await {
        Ok(client) => client,
        Err(ClientAccessError::NotReady) => return TelegramLookup::NotAuthorized,
        Err(ClientAccessError::Failed(error)) => return TelegramLookup::Failed(error),
    };
    match fetch_message_result(&client, input).await {
        Ok(result) => TelegramLookup::Resolved(Box::new(result)),
        Err(error) => TelegramLookup::Failed(error),
    }
}

async fn fetch_message_result(client: &Client, input: &str) -> Result<ResolveResult, String> {
    let (channel, message_id) = validate_message_url(input)?;
    let peer = client
        .resolve_username(&channel)
        .await
        .map_err(|error| describe_error(&error))?
        .ok_or_else(|| format!("找不到频道 @{channel}：频道用户名不存在。"))?;
    let peer_ref = peer
        .to_ref()
        .await
        .map_err(|error| format!("无法读取频道 @{channel} 的访问信息：{error}"))?
        .ok_or_else(|| {
            format!(
                "当前 Telegram 账号无权访问频道 @{channel}。请确认已在 Telegram 客户端加入该频道。"
            )
        })?;
    let mut messages = client
        .get_messages_by_id(peer_ref, &[message_id])
        .await
        .map_err(|error| describe_error(&error))?;
    let message = messages
        .drain(..)
        .next()
        .flatten()
        .ok_or_else(|| "该消息不存在、已被删除，或当前 Telegram 账号无权查看。".to_string())?;
    build_message_result(client, &message, input, &channel, &peer).await
}

fn media_descriptor(media: &Media) -> (Option<TelegramMedia>, Option<String>) {
    match media {
        Media::Photo(photo) => {
            let size = photo.size().and_then(|value| u64::try_from(value).ok());
            (
                Some(TelegramMedia {
                    kind: "photo".into(),
                    file_name: None,
                    mime_type: Some("image/jpeg".into()),
                    size,
                    duration_sec: None,
                    width: None,
                    height: None,
                }),
                None,
            )
        }
        Media::Document(document) => {
            let mime = document
                .mime_type()
                .unwrap_or_default()
                .to_ascii_lowercase();
            let kind = if mime.starts_with("video/") {
                "video"
            } else if mime.starts_with("image/") {
                "photo"
            } else if mime.starts_with("audio/") {
                "audio"
            } else {
                "file"
            };
            let duration = document
                .duration()
                .filter(|value| value.is_finite() && *value > 0.0);
            let (width, height) = document
                .resolution()
                .map(|(w, h)| (u32::try_from(w).ok(), u32::try_from(h).ok()))
                .unwrap_or((None, None));
            let (width, height) = (width.filter(|v| *v > 0), height.filter(|v| *v > 0));
            (
                Some(TelegramMedia {
                    kind: kind.into(),
                    file_name: document.name().map(str::to_string),
                    mime_type: if mime.is_empty() { None } else { Some(mime) },
                    size: document.size().and_then(|value| u64::try_from(value).ok()),
                    duration_sec: duration,
                    width,
                    height,
                }),
                None,
            )
        }
        Media::WebPage(_) => (None, None),
        _ => (
            None,
            Some("该 Telegram 消息的媒体类型暂不支持下载，仅保留消息文字信息。".to_string()),
        ),
    }
}

fn image_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.len() >= 8 && bytes[..8] == [0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a] {
        Some("image/png")
    } else if bytes.len() >= 3 && bytes[..3] == [0xff, 0xd8, 0xff] {
        Some("image/jpeg")
    } else if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        Some("image/webp")
    } else if bytes.len() >= 6 && (&bytes[..6] == b"GIF87a" || &bytes[..6] == b"GIF89a") {
        Some("image/gif")
    } else {
        None
    }
}

async fn small_thumb_bytes(client: &Client, thumb: &PhotoSize) -> Option<Vec<u8>> {
    if let Some(bytes) = thumb.to_data() {
        return if bytes.is_empty() || bytes.len() > THUMB_LIMIT {
            None
        } else {
            Some(bytes)
        };
    }
    let mut iterator = client.iter_download(thumb).chunk_size(THUMB_CHUNK);
    let mut result = Vec::new();
    loop {
        match iterator.next().await {
            Ok(Some(chunk)) => {
                if result.len().saturating_add(chunk.len()) > THUMB_LIMIT {
                    return None;
                }
                result.extend_from_slice(&chunk);
            }
            Ok(None) => break,
            Err(_) => return None,
        }
    }
    if result.is_empty() {
        None
    } else {
        Some(result)
    }
}

async fn cover_data_url(client: &Client, media: &Media) -> Option<String> {
    let thumbs = match media {
        Media::Photo(photo) => photo.thumbs(),
        Media::Document(document) => document.thumbs(),
        _ => return None,
    };
    let mut candidates: Vec<PhotoSize> = thumbs
        .into_iter()
        .filter(|thumb| {
            let size = thumb.size();
            size > 0
                && size <= THUMB_LIMIT
                && !matches!(thumb, PhotoSize::Empty(_) | PhotoSize::Path(_))
        })
        .collect();
    candidates.sort_by_key(|thumb| std::cmp::Reverse(thumb.size()));
    for thumb in candidates.into_iter().take(5) {
        let Some(bytes) = small_thumb_bytes(client, &thumb).await else {
            continue;
        };
        if bytes.len() > THUMB_LIMIT {
            continue;
        }
        if let Some(mime) = image_mime(&bytes) {
            let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
            return Some(format!("data:{mime};base64,{encoded}"));
        }
    }
    None
}

async fn build_message_result(
    client: &Client,
    message: &Message,
    input: &str,
    channel: &str,
    peer: &Peer,
) -> Result<ResolveResult, String> {
    let text = crate::resolver::clean_text(message.text());
    let fallback = format!("@{channel} · 消息 #{}", message.id());
    let title = crate::resolver::x_title(&text, &fallback);
    let author = match (peer.name(), peer.username()) {
        (Some(name), Some(username)) if !name.trim().is_empty() => {
            Some(format!("{name} (@{username})"))
        }
        (Some(name), _) if !name.trim().is_empty() => Some(name.to_string()),
        (_, Some(username)) => Some(format!("@{username}")),
        _ => Some(format!("@{channel}")),
    };
    let description = if text.is_empty() || text == title {
        None
    } else {
        Some(crate::resolver::truncate_chars(&text, 2000))
    };
    let year = chrono::DateTime::<chrono::Utc>::from_timestamp(message.date().as_second(), 0)
        .map(|date| date.year() as i64);
    let (descriptor, warning) = match message.media() {
        Some(media) => {
            let described = media_descriptor(&media);
            (described.0, described.1)
        }
        None => (None, None),
    };
    let duration_sec = descriptor.as_ref().and_then(|value| value.duration_sec);
    let cover_url = match message.media() {
        Some(media) => cover_data_url(client, &media).await,
        None => None,
    };
    let mut tag_candidates = Vec::new();
    if let Some(media) = descriptor.as_ref() {
        tag_candidates.push(
            match media.kind.as_str() {
                "video" => "视频",
                "photo" => "图片",
                "audio" => "音频",
                _ => "文件",
            }
            .to_string(),
        );
    }
    tag_candidates.extend(crate::resolver::extract_hashtags(&text));
    let tags = crate::resolver::dedupe_tags(tag_candidates);
    let mut warnings = Vec::new();
    if let Some(warning) = warning {
        warnings.push(warning);
    }
    Ok(ResolveResult {
        source: "telegram".into(),
        source_url: input.to_string(),
        title,
        author,
        description,
        cover_url,
        tags,
        duration_sec,
        year,
        telegram_media: descriptor,
        warnings,
        ..Default::default()
    })
}

pub(crate) async fn download_client(
    app: &AppHandle,
    settings: &AppSettings,
) -> Result<Client, String> {
    let paths = telegram_paths(app)?;
    let account = load_account_at(&paths.account)
        .await?
        .ok_or_else(|| "请先在 设置 → Telegram 登录账号后再下载。".to_string())?;
    let state = app.state::<TelegramState>();
    match authorized_runtime_for(app, &state, settings, &account).await {
        Ok(client) => Ok(client),
        Err(ClientAccessError::NotReady) => {
            Err("Telegram 登录失效或尚未完成，请到 设置 → Telegram 登录账号后再下载。".into())
        }
        Err(ClientAccessError::Failed(error)) => Err(error),
    }
}

pub(crate) struct TelegramDownloadSource {
    pub media: Media,
    pub total_bytes: Option<u64>,
}

pub(crate) async fn load_download_source(
    client: &Client,
    input: &str,
) -> Result<TelegramDownloadSource, String> {
    let (channel, message_id) = validate_message_url(input)?;
    let peer = client
        .resolve_username(&channel)
        .await
        .map_err(|error| describe_error(&error))?
        .ok_or_else(|| format!("找不到频道 @{channel}：频道用户名不存在。"))?;
    let peer_ref = peer
        .to_ref()
        .await
        .map_err(|error| format!("无法读取频道 @{channel} 的访问信息：{error}"))?
        .ok_or_else(|| {
            format!(
                "当前 Telegram 账号无权访问频道 @{channel}。请确认已在 Telegram 客户端加入该频道。"
            )
        })?;
    let mut messages = client
        .get_messages_by_id(peer_ref, &[message_id])
        .await
        .map_err(|error| describe_error(&error))?;
    let message = messages
        .drain(..)
        .next()
        .flatten()
        .ok_or_else(|| "该消息不存在、已被删除，或当前 Telegram 账号无权查看。".to_string())?;
    let media = message
        .media()
        .ok_or_else(|| "该 Telegram 消息没有可下载的媒体。".to_string())?;
    let total_bytes = match &media {
        Media::Photo(photo) => photo.size().and_then(|value| u64::try_from(value).ok()),
        Media::Document(document) => document.size().and_then(|value| u64::try_from(value).ok()),
        _ => return Err("该 Telegram 消息的媒体类型暂不支持下载。".into()),
    };
    Ok(TelegramDownloadSource { media, total_bytes })
}

/// Monotonic progress clock for per-chunk updates on a Telegram download.
pub(crate) fn progress_elapsed(start: Instant) -> Duration {
    match Instant::now().checked_duration_since(start) {
        Some(value) => value,
        None => Duration::ZERO,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use grammers_client::sender::RpcError;

    fn rpc(name: &str, value: Option<u32>) -> InvocationError {
        InvocationError::Rpc(RpcError {
            code: 420,
            name: name.into(),
            value,
            caused_by: None,
        })
    }

    #[test]
    fn validates_inputs_for_login() {
        assert_eq!(validate_api_id(123456).unwrap(), 123456);
        assert!(validate_api_id(0).is_err());
        assert!(validate_api_hash("abc").is_err());
        assert_eq!(
            validate_api_hash("ABCDEF0123456789abcdef0123456789").unwrap(),
            "abcdef0123456789abcdef0123456789"
        );
        assert_eq!(
            normalize_phone("+86 138-0013-8000").unwrap(),
            "+8613800138000"
        );
        assert!(normalize_phone("13800138000").is_err());
        assert_eq!(normalize_code("123 45").unwrap(), "12345");
        assert!(normalize_code("abc").is_err());
    }

    #[test]
    fn proxy_rules_are_socks_only_and_normalized() {
        assert_eq!(
            normalize_proxy_url("socks5://127.0.0.1:7890").unwrap(),
            "socks5://127.0.0.1:7890"
        );
        assert_eq!(
            normalize_proxy_url("socks5h://127.0.0.1:7890").unwrap(),
            "socks5://127.0.0.1:7890"
        );
        assert!(normalize_proxy_url("http://127.0.0.1:7890").is_err());
        assert!(normalize_proxy_url("socks5://127.0.0.1").is_err());
        let mut settings = AppSettings {
            proxy_mode: "off".into(),
            ..Default::default()
        };
        assert_eq!(telegram_proxy(&settings).unwrap().0, None);
        settings
            .proxy_rules
            .insert("telegram".into(), "socks5://127.0.0.1:7890".into());
        assert_eq!(
            telegram_proxy(&settings).unwrap().0.as_deref(),
            Some("socks5://127.0.0.1:7890")
        );
    }

    #[test]
    fn rpc_errors_include_flood_seconds_and_auth_guidance() {
        assert!(describe_error(&rpc("FLOOD_WAIT", Some(90))).contains("90 秒"));
        assert!(describe_error(&rpc("CHANNEL_PRIVATE", None)).contains("加入频道"));
        assert!(describe_error(&rpc("AUTH_KEY_UNREGISTERED", None)).contains("重新登录"));
        assert!(describe_error(&rpc("SURPRISE_ERROR", None)).contains("SURPRISE_ERROR"));
    }

    #[test]
    fn redacts_proxy_credentials_from_transport_text() {
        assert_eq!(
            redact_userinfo("failed socks5://user:pass@127.0.0.1:7890"),
            "failed socks5://***@127.0.0.1:7890"
        );
    }

    #[test]
    fn parses_telegram_message_links_and_rejects_non_messages() {
        assert_eq!(
            parse_message_link("https://t.me/telegram/441?embed=1"),
            Some(("telegram".into(), 441))
        );
        assert_eq!(
            parse_message_link("https://t.me/s/bondagesm123/5803"),
            Some(("bondagesm123".into(), 5803))
        );
        assert_eq!(
            parse_message_link("https://www.telegram.me/example/9"),
            Some(("example".into(), 9))
        );
        assert_eq!(
            parse_message_link("https://t.me/example/12345678901234567890"),
            None
        );
        assert_eq!(parse_message_link("https://t.me/+invite"), None);
        assert_eq!(parse_message_link("https://t.me/example"), None);
        assert_eq!(parse_message_link("https://t.me/s/example/0"), None);
        assert!(validate_message_url("https://x.com/a/status/1").is_err());
    }

    #[test]
    fn masks_phone_numbers() {
        assert_eq!(mask_phone("+8613800138000"), "8613••••••00");
        assert_eq!(mask_phone("1234"), "••••••");
    }

    #[test]
    fn detects_image_magic_bytes() {
        assert_eq!(image_mime(&[0xff, 0xd8, 0xff, 0x00]), Some("image/jpeg"));
        assert_eq!(image_mime(b"RIFF0000WEBP"), Some("image/webp"));
        assert_eq!(image_mime(b"GIF89a"), Some("image/gif"));
        assert_eq!(image_mime(b"not an image"), None);
    }
}
