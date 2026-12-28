//! Encrypted hidden project vault.
//!
//! Hidden `MediaItem`s live only in the encrypted vault record in the SQLite
//! database, never in the visible library table.
//! A random data-encryption key (DEK) wraps the items; the DEK itself is wrapped
//! once with an Argon2id-derived password key and once with an Argon2id-derived
//! recovery-code key. The plaintext DEK and items exist only in memory while the
//! vault is unlocked.

use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use argon2::Argon2;
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine as _;
use rand_core::{OsRng, RngCore};
use ring::aead::{self, Aad, LessSafeKey, Nonce, UnboundKey};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::db;
use crate::models::MediaItem;

const VAULT_VERSION: u32 = 1;
const MIN_PASSWORD_CHARS: usize = 6;
const MAX_PASSWORD_CHARS: usize = 128;
const KEY_LEN: usize = 32;
const SALT_LEN: usize = 16;
const NONCE_LEN: usize = 12;
const TAG_LEN: usize = 16;
const RECOVERY_CODE_BYTES: usize = 32;
const RECOVERY_GROUPS: usize = 8;

const LOCKED_ERROR: &str = "隐藏空间已锁定，请先解锁";
const WRONG_PASSWORD_ERROR: &str = "隐藏密码不正确";
const WRONG_RECOVERY_ERROR: &str = "恢复码不正确";
const ALREADY_CONFIGURED_ERROR: &str = "隐藏密码已设置，不能修改；如忘记请使用恢复码重置";
const CONFIRMATION_ERROR: &str = "两次输入的隐藏密码不一致";
const NOT_CONFIGURED_ERROR: &str = "尚未设置隐藏密码";

// Domain separation: the same key material is never reused for another purpose.
const PASSWORD_AAD: &[u8] = b"vv.hidden-vault.v1.password";
const RECOVERY_AAD: &[u8] = b"vv.hidden-vault.v1.recovery";
const PAYLOAD_AAD: &[u8] = b"vv.hidden-vault.v1.items";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HiddenVaultStatus {
    pub configured: bool,
    pub unlocked: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HiddenVaultView {
    pub items: Vec<MediaItem>,
    pub status: HiddenVaultStatus,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HiddenVaultSetupResult {
    pub recovery_code: String,
    pub status: HiddenVaultStatus,
}

/// One half of the vault key material, encrypted under an Argon2id-derived key.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct EncryptedWrap {
    salt: String,
    nonce: String,
    wrapped_key: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct EncryptedPayload {
    nonce: String,
    ciphertext: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct HiddenVaultRecord {
    version: u32,
    password: EncryptedWrap,
    recovery: EncryptedWrap,
    payload: EncryptedPayload,
}

struct DecodedWrap {
    salt: [u8; SALT_LEN],
    nonce: [u8; NONCE_LEN],
    wrapped_key: Vec<u8>,
}

struct DecodedPayload {
    nonce: [u8; NONCE_LEN],
    ciphertext: Vec<u8>,
}

struct DecodedRecord {
    password: DecodedWrap,
    recovery: DecodedWrap,
    payload: DecodedPayload,
}

struct HiddenSession {
    dek: [u8; KEY_LEN],
    items: Vec<MediaItem>,
}

impl Drop for HiddenSession {
    fn drop(&mut self) {
        self.dek.fill(0);
        self.items.clear();
    }
}

/// In-memory unlock state. It is intentionally not serializable: a restart
/// always comes back locked and the DEK never leaves memory.
#[derive(Default)]
pub struct HiddenVaultState {
    session: Mutex<Option<HiddenSession>>,
}

impl HiddenVaultState {
    fn session_guard(&self) -> Result<MutexGuard<'_, Option<HiddenSession>>, String> {
        self.session
            .lock()
            .map_err(|_| "隐藏空间状态异常，请重启应用".to_string())
    }

    /// Drop decrypted content after the database is replaced by an import or
    /// backup restore. The next unlock must use the restored vault.
    pub fn clear_session(&self) {
        let mut guard = match self.session.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        *guard = None;
    }

    fn view(session: &HiddenSession) -> HiddenVaultView {
        HiddenVaultView {
            items: session.items.clone(),
            status: HiddenVaultStatus {
                configured: true,
                unlocked: true,
            },
        }
    }

    pub fn status(&self, path: &Path) -> Result<HiddenVaultStatus, String> {
        let configured = load_record(path)?.is_some();
        let unlocked = self.session_guard()?.is_some();
        Ok(HiddenVaultStatus {
            configured,
            unlocked,
        })
    }

    pub fn setup(
        &self,
        path: &Path,
        password: &str,
        confirmation: &str,
    ) -> Result<HiddenVaultSetupResult, String> {
        validate_new_password(password)?;
        validate_confirmation(password, confirmation)?;

        let mut guard = self.session_guard()?;
        if load_record(path)?.is_some() {
            return Err(ALREADY_CONFIGURED_ERROR.to_string());
        }

        let dek: [u8; KEY_LEN] = random_bytes()?;
        let password_wrap = wrap_key(password.as_bytes(), &dek, PASSWORD_AAD)?;
        let recovery_bytes: [u8; RECOVERY_CODE_BYTES] = random_bytes()?;
        let recovery_code = format_recovery_code(&recovery_bytes);
        let recovery_secret = normalize_recovery_code(&recovery_code)?;
        let recovery_wrap = wrap_key(recovery_secret.as_bytes(), &dek, RECOVERY_AAD)?;
        let payload = encrypt_items(&dek, &[])?;

        let record = HiddenVaultRecord {
            version: VAULT_VERSION,
            password: password_wrap,
            recovery: recovery_wrap,
            payload,
        };
        db::save_app_state(path, db::STATE_HIDDEN_VAULT, &record)?;
        *guard = Some(HiddenSession {
            dek,
            items: Vec::new(),
        });
        Ok(HiddenVaultSetupResult {
            recovery_code,
            status: HiddenVaultStatus {
                configured: true,
                unlocked: true,
            },
        })
    }

    pub fn unlock(&self, path: &Path, password: &str) -> Result<HiddenVaultView, String> {
        // Hold the session lock across load/decrypt/save so a concurrent add or
        // recover cannot be overwritten by this snapshot.
        let mut guard = self.session_guard()?;
        let Some(record) = load_record(path)? else {
            return Err(NOT_CONFIGURED_ERROR.to_string());
        };
        let decoded = record.decoded()?;
        let Some(dek) = unwrap_key(&decoded.password, password.as_bytes(), PASSWORD_AAD)? else {
            return Err(WRONG_PASSWORD_ERROR.to_string());
        };
        let items = decrypt_items(&dek, &decoded.payload)?;

        *guard = Some(HiddenSession {
            dek,
            items: items.clone(),
        });
        Ok(HiddenVaultView {
            items,
            status: HiddenVaultStatus {
                configured: true,
                unlocked: true,
            },
        })
    }

    pub fn list(&self, _path: &Path) -> Result<HiddenVaultView, String> {
        let guard = self.session_guard()?;
        let Some(session) = guard.as_ref() else {
            return Err(LOCKED_ERROR.to_string());
        };
        Ok(Self::view(session))
    }

    pub fn lock(&self, path: &Path) -> Result<HiddenVaultStatus, String> {
        let mut guard = self.session_guard()?;
        *guard = None;
        let configured = load_record(path)?.is_some();
        Ok(HiddenVaultStatus {
            configured,
            unlocked: false,
        })
    }

    pub fn add(&self, path: &Path, item: MediaItem) -> Result<HiddenVaultView, String> {
        let mut guard = self.session_guard()?;
        let Some(session) = guard.as_mut() else {
            return Err(LOCKED_ERROR.to_string());
        };
        let mut items = session.items.clone();
        // A repeated id replaces the old entry (and moves it to the front).
        items.retain(|existing| existing.id != item.id);
        items.insert(0, item);

        let mut record = load_record(path)?.ok_or_else(|| NOT_CONFIGURED_ERROR.to_string())?;
        record.payload = encrypt_items(&session.dek, &items)?;
        db::save_app_state(path, db::STATE_HIDDEN_VAULT, &record)?;
        session.items = items;
        Ok(Self::view(session))
    }

    pub fn remove(&self, path: &Path, id: &str) -> Result<HiddenVaultView, String> {
        let mut guard = self.session_guard()?;
        let Some(session) = guard.as_mut() else {
            return Err(LOCKED_ERROR.to_string());
        };
        let mut items = session.items.clone();
        items.retain(|existing| existing.id != id);

        let mut record = load_record(path)?.ok_or_else(|| NOT_CONFIGURED_ERROR.to_string())?;
        record.payload = encrypt_items(&session.dek, &items)?;
        db::save_app_state(path, db::STATE_HIDDEN_VAULT, &record)?;
        session.items = items;
        Ok(Self::view(session))
    }

    pub fn recover(
        &self,
        path: &Path,
        recovery_code: &str,
        new_password: &str,
        confirmation: &str,
    ) -> Result<HiddenVaultView, String> {
        validate_new_password(new_password)?;
        validate_confirmation(new_password, confirmation)?;
        // Serialize recovery with add/remove/unlock as well: the old snapshot
        // must neither race a write nor replace a newer session afterwards.
        let mut guard = self.session_guard()?;
        let Some(record) = load_record(path)? else {
            return Err(NOT_CONFIGURED_ERROR.to_string());
        };
        let decoded = record.decoded()?;
        let normalized = normalize_recovery_code(recovery_code)?;
        let Some(dek) = unwrap_key(&decoded.recovery, normalized.as_bytes(), RECOVERY_AAD)? else {
            return Err(WRONG_RECOVERY_ERROR.to_string());
        };
        let items = decrypt_items(&dek, &decoded.payload)?;

        // Only the password wrap changes. The recovery salt/wrap stays intact,
        // so the same recovery code continues to work after a reset.
        let mut updated = record;
        updated.password = wrap_key(new_password.as_bytes(), &dek, PASSWORD_AAD)?;
        db::save_app_state(path, db::STATE_HIDDEN_VAULT, &updated)?;

        *guard = Some(HiddenSession {
            dek,
            items: items.clone(),
        });
        Ok(HiddenVaultView {
            items,
            status: HiddenVaultStatus {
                configured: true,
                unlocked: true,
            },
        })
    }
}

impl HiddenVaultRecord {
    fn decoded(&self) -> Result<DecodedRecord, String> {
        if self.version != VAULT_VERSION {
            return Err(format!("隐藏空间文件版本不受支持：{}", self.version));
        }
        let password = decode_wrap(&self.password, "password")?;
        let recovery = decode_wrap(&self.recovery, "recovery")?;
        let nonce = fixed_bytes::<NONCE_LEN>(
            decode_base64(&self.payload.nonce, "payload.nonce")?,
            "payload.nonce",
        )?;
        let ciphertext = decode_base64(&self.payload.ciphertext, "payload.ciphertext")?;
        if ciphertext.len() < TAG_LEN {
            return Err("隐藏空间文件损坏：payload.ciphertext 长度无效".to_string());
        }
        Ok(DecodedRecord {
            password,
            recovery,
            payload: DecodedPayload { nonce, ciphertext },
        })
    }
}

fn decode_wrap(wrap: &EncryptedWrap, label: &str) -> Result<DecodedWrap, String> {
    let salt = fixed_bytes::<SALT_LEN>(
        decode_base64(&wrap.salt, &format!("{label}.salt"))?,
        &format!("{label}.salt"),
    )?;
    let nonce = fixed_bytes::<NONCE_LEN>(
        decode_base64(&wrap.nonce, &format!("{label}.nonce"))?,
        &format!("{label}.nonce"),
    )?;
    let wrapped_key = decode_base64(&wrap.wrapped_key, &format!("{label}.wrappedKey"))?;
    if wrapped_key.len() != KEY_LEN + TAG_LEN {
        return Err(format!("隐藏空间文件损坏：{label}.wrappedKey 长度无效"));
    }
    Ok(DecodedWrap {
        salt,
        nonce,
        wrapped_key,
    })
}

fn load_record(path: &Path) -> Result<Option<HiddenVaultRecord>, String> {
    let record: Option<HiddenVaultRecord> = db::load_app_state(path, db::STATE_HIDDEN_VAULT)
        .map_err(|error| format!("隐藏空间文件损坏或无法读取：{error}"))?;
    if let Some(record) = &record {
        // Validate the envelope now so status/unlock report corruption early.
        record.decoded()?;
    }
    Ok(record)
}

fn validate_new_password(password: &str) -> Result<(), String> {
    let length = password.chars().count();
    if length < MIN_PASSWORD_CHARS {
        return Err(format!("隐藏密码至少需要 {MIN_PASSWORD_CHARS} 个字符"));
    }
    if length > MAX_PASSWORD_CHARS {
        return Err(format!("隐藏密码不能超过 {MAX_PASSWORD_CHARS} 个字符"));
    }
    Ok(())
}

fn validate_confirmation(password: &str, confirmation: &str) -> Result<(), String> {
    if password != confirmation {
        return Err(CONFIRMATION_ERROR.to_string());
    }
    Ok(())
}

fn random_bytes<const N: usize>() -> Result<[u8; N], String> {
    let mut bytes = [0u8; N];
    let mut rng = OsRng;
    rng.try_fill_bytes(&mut bytes)
        .map_err(|error| format!("无法生成隐藏空间随机数据：{error}"))?;
    Ok(bytes)
}

fn derive_key(secret: &[u8], salt: &[u8; SALT_LEN]) -> Result<[u8; KEY_LEN], String> {
    let mut key = [0u8; KEY_LEN];
    Argon2::default()
        .hash_password_into(secret, salt, &mut key)
        .map_err(|error| format!("无法派生隐藏空间密钥：{error}"))?;
    Ok(key)
}

fn seal(
    key: &[u8; KEY_LEN],
    nonce: &[u8; NONCE_LEN],
    aad: &[u8],
    plaintext: &[u8],
) -> Result<Vec<u8>, String> {
    let unbound = UnboundKey::new(&aead::CHACHA20_POLY1305, key)
        .map_err(|_| "无法初始化隐藏空间加密算法".to_string())?;
    let key = LessSafeKey::new(unbound);
    let mut in_out = plaintext.to_vec();
    key.seal_in_place_append_tag(
        Nonce::assume_unique_for_key(*nonce),
        Aad::from(aad),
        &mut in_out,
    )
    .map_err(|_| "隐藏空间加密失败".to_string())?;
    Ok(in_out)
}

fn open(
    key: &[u8; KEY_LEN],
    nonce: &[u8; NONCE_LEN],
    aad: &[u8],
    ciphertext: &[u8],
) -> Option<Vec<u8>> {
    let unbound = UnboundKey::new(&aead::CHACHA20_POLY1305, key).ok()?;
    let key = LessSafeKey::new(unbound);
    let mut in_out = ciphertext.to_vec();
    key.open_in_place(
        Nonce::assume_unique_for_key(*nonce),
        Aad::from(aad),
        &mut in_out,
    )
    .ok()
    .map(|plaintext| plaintext.to_vec())
}

fn wrap_key(secret: &[u8], dek: &[u8; KEY_LEN], aad: &[u8]) -> Result<EncryptedWrap, String> {
    let salt: [u8; SALT_LEN] = random_bytes()?;
    let nonce: [u8; NONCE_LEN] = random_bytes()?;
    let kek = derive_key(secret, &salt)?;
    let wrapped = seal(&kek, &nonce, aad, dek)?;
    Ok(EncryptedWrap {
        salt: BASE64.encode(salt),
        nonce: BASE64.encode(nonce),
        wrapped_key: BASE64.encode(wrapped),
    })
}

fn unwrap_key(
    wrap: &DecodedWrap,
    secret: &[u8],
    aad: &[u8],
) -> Result<Option<[u8; KEY_LEN]>, String> {
    let kek = derive_key(secret, &wrap.salt)?;
    let Some(bytes) = open(&kek, &wrap.nonce, aad, &wrap.wrapped_key) else {
        return Ok(None);
    };
    let dek = fixed_bytes::<KEY_LEN>(bytes, "wrappedKey")?;
    Ok(Some(dek))
}

fn encrypt_items(dek: &[u8; KEY_LEN], items: &[MediaItem]) -> Result<EncryptedPayload, String> {
    let nonce: [u8; NONCE_LEN] = random_bytes()?;
    let plaintext =
        serde_json::to_vec(items).map_err(|error| format!("无法序列化隐藏项目：{error}"))?;
    let ciphertext = seal(dek, &nonce, PAYLOAD_AAD, &plaintext)?;
    Ok(EncryptedPayload {
        nonce: BASE64.encode(nonce),
        ciphertext: BASE64.encode(ciphertext),
    })
}

fn decrypt_items(dek: &[u8; KEY_LEN], payload: &DecodedPayload) -> Result<Vec<MediaItem>, String> {
    let plaintext = open(dek, &payload.nonce, PAYLOAD_AAD, &payload.ciphertext)
        .ok_or_else(|| "隐藏空间数据已损坏，无法解密".to_string())?;
    serde_json::from_slice(&plaintext).map_err(|error| format!("隐藏空间数据已损坏：{error}"))
}

fn decode_base64(value: &str, label: &str) -> Result<Vec<u8>, String> {
    BASE64
        .decode(value)
        .map_err(|_| format!("隐藏空间文件损坏：{label} 不是有效的 base64 数据"))
}

fn fixed_bytes<const N: usize>(bytes: Vec<u8>, label: &str) -> Result<[u8; N], String> {
    let length = bytes.len();
    <[u8; N]>::try_from(bytes)
        .map_err(|_| format!("隐藏空间文件损坏：{label} 长度无效（{length} 字节）"))
}

fn hex_upper(bytes: &[u8]) -> String {
    const DIGITS: &[u8; 16] = b"0123456789ABCDEF";
    let mut out = String::with_capacity(bytes.len() * 2);
    for &byte in bytes {
        out.push(DIGITS[(byte >> 4) as usize] as char);
        out.push(DIGITS[(byte & 0x0f) as usize] as char);
    }
    out
}

fn format_recovery_code(bytes: &[u8; RECOVERY_CODE_BYTES]) -> String {
    let hex = hex_upper(bytes);
    let group_len = hex.len() / RECOVERY_GROUPS;
    hex.as_bytes()
        .chunks(group_len)
        .map(|chunk| std::str::from_utf8(chunk).unwrap_or_default())
        .collect::<Vec<_>>()
        .join("-")
}

/// Accepts the display form, lowercase, missing dashes, or extra whitespace.
fn normalize_recovery_code(input: &str) -> Result<String, String> {
    let cleaned: String = input
        .chars()
        .filter(|character| !character.is_whitespace() && *character != '-')
        .collect();
    if cleaned.len() != RECOVERY_CODE_BYTES * 2
        || !cleaned.bytes().all(|byte| byte.is_ascii_hexdigit())
    {
        return Err(WRONG_RECOVERY_ERROR.to_string());
    }
    Ok(cleaned.to_ascii_lowercase())
}

fn hidden_vault_path(app: &AppHandle) -> Result<PathBuf, String> {
    crate::database_path(app)
}

#[tauri::command]
pub async fn hidden_vault_status(app: AppHandle) -> Result<HiddenVaultStatus, String> {
    let path = hidden_vault_path(&app)?;
    app.state::<HiddenVaultState>().status(&path)
}

#[tauri::command]
pub async fn hidden_vault_setup(
    app: AppHandle,
    password: String,
    confirmation: String,
) -> Result<HiddenVaultSetupResult, String> {
    let path = hidden_vault_path(&app)?;
    let handle = app.clone();
    tokio::task::spawn_blocking(move || {
        handle
            .state::<HiddenVaultState>()
            .setup(&path, &password, &confirmation)
    })
    .await
    .map_err(|error| format!("设置隐藏密码时任务异常：{error}"))?
}

#[tauri::command]
pub async fn hidden_vault_unlock(
    app: AppHandle,
    password: String,
) -> Result<HiddenVaultView, String> {
    let path = hidden_vault_path(&app)?;
    let handle = app.clone();
    tokio::task::spawn_blocking(move || handle.state::<HiddenVaultState>().unlock(&path, &password))
        .await
        .map_err(|error| format!("解锁隐藏空间时任务异常：{error}"))?
}

#[tauri::command]
pub async fn hidden_vault_list(app: AppHandle) -> Result<HiddenVaultView, String> {
    let path = hidden_vault_path(&app)?;
    app.state::<HiddenVaultState>().list(&path)
}

#[tauri::command]
pub async fn hidden_vault_lock(app: AppHandle) -> Result<HiddenVaultStatus, String> {
    let path = hidden_vault_path(&app)?;
    app.state::<HiddenVaultState>().lock(&path)
}

#[tauri::command]
pub async fn hidden_vault_add(app: AppHandle, item: MediaItem) -> Result<HiddenVaultView, String> {
    let path = hidden_vault_path(&app)?;
    app.state::<HiddenVaultState>().add(&path, item)
}

#[tauri::command]
pub async fn hidden_vault_remove(app: AppHandle, id: String) -> Result<HiddenVaultView, String> {
    let path = hidden_vault_path(&app)?;
    app.state::<HiddenVaultState>().remove(&path, &id)
}

#[tauri::command]
pub async fn hidden_vault_recover(
    app: AppHandle,
    recovery_code: String,
    new_password: String,
    confirmation: String,
) -> Result<HiddenVaultView, String> {
    let path = hidden_vault_path(&app)?;
    let handle = app.clone();
    tokio::task::spawn_blocking(move || {
        handle.state::<HiddenVaultState>().recover(
            &path,
            &recovery_code,
            &new_password,
            &confirmation,
        )
    })
    .await
    .map_err(|error| format!("使用恢复码重置隐藏密码时任务异常：{error}"))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    fn temp_path(name: &str) -> PathBuf {
        std::env::temp_dir().join(format!(
            "vv-hidden-vault-{name}-{}.json",
            uuid::Uuid::new_v4()
        ))
    }

    fn sample_item(id: &str, title: &str) -> MediaItem {
        MediaItem {
            id: id.to_string(),
            title: title.to_string(),
            source: "test-source".to_string(),
            source_url: format!("https://example.test/watch/{id}"),
            playback_url: Some(format!("https://example.test/play/{id}")),
            download_url: Some(format!("https://example.test/download/{id}")),
            cover_url: Some(format!("https://example.test/cover/{id}.jpg")),
            images: vec![format!("https://example.test/image/{id}.jpg")],
            author: Some("tester".to_string()),
            performers: vec!["performer-a".to_string()],
            tags: vec!["tag-a".to_string()],
            description: Some("a private description".to_string()),
            duration_sec: Some(123.5),
            year: Some(2025),
            added_at: "2026-01-01T00:00:00Z".to_string(),
            updated_at: "2026-01-02T00:00:00Z".to_string(),
            local_path: Some(format!("/tmp/{id}.mp4")),
            file_name: Some(format!("{id}.mp4")),
            favorite: false,
            last_viewed_at: None,
            telegram_media: None,
        }
    }

    fn cleanup(path: &Path) {
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn full_lifecycle_setup_add_lock_unlock_remove_recover() {
        let path = temp_path("lifecycle");
        let state = HiddenVaultState::default();

        let initial = state.status(&path).unwrap();
        assert!(!initial.configured);
        assert!(!initial.unlocked);
        assert_eq!(state.list(&path).unwrap_err(), LOCKED_ERROR);

        let setup = state.setup(&path, "first-pass", "first-pass").unwrap();
        assert!(setup.status.configured);
        assert!(setup.status.unlocked);
        let status = state.status(&path).unwrap();
        assert!(status.configured);
        assert!(status.unlocked);
        assert!(state.list(&path).unwrap().items.is_empty());

        // 64 hex chars in 8 groups of 8, with real entropy.
        let groups: Vec<&str> = setup.recovery_code.split('-').collect();
        assert_eq!(groups.len(), 8);
        assert!(groups.iter().all(|group| group.len() == 8));
        let joined: String = groups.concat();
        assert_eq!(joined.len(), 64);
        assert!(joined.bytes().all(|byte| byte.is_ascii_hexdigit()));
        let unique: HashSet<char> = joined.chars().collect();
        assert!(unique.len() > 10);

        let first = sample_item("item-1", "Secret title one");
        let expected_first = serde_json::to_value(&first).unwrap();
        let view = state.add(&path, first).unwrap();
        assert_eq!(view.items.len(), 1);
        assert_eq!(
            serde_json::to_value(&view.items[0]).unwrap(),
            expected_first
        );

        let view = state
            .add(&path, sample_item("item-2", "Secret title two"))
            .unwrap();
        assert_eq!(view.items.len(), 2);
        assert_eq!(view.items[0].id, "item-2");
        assert_eq!(view.items[1].id, "item-1");

        // The same id replaces instead of duplicating, and moves to the front.
        let view = state
            .add(&path, sample_item("item-1", "Replaced secret title"))
            .unwrap();
        assert_eq!(view.items.len(), 2);
        assert_eq!(view.items[0].id, "item-1");
        assert_eq!(view.items[0].title, "Replaced secret title");
        assert_eq!(view.items[1].id, "item-2");

        // Unlock state is memory-only: a fresh state (an app restart) is locked.
        let restarted = HiddenVaultState::default();
        let restarted_status = restarted.status(&path).unwrap();
        assert!(restarted_status.configured);
        assert!(!restarted_status.unlocked);
        assert_eq!(restarted.list(&path).unwrap_err(), LOCKED_ERROR);

        let locked = state.lock(&path).unwrap();
        assert!(locked.configured);
        assert!(!locked.unlocked);
        assert_eq!(state.list(&path).unwrap_err(), LOCKED_ERROR);
        assert_eq!(
            state
                .add(&path, sample_item("item-3", "locked"))
                .unwrap_err(),
            LOCKED_ERROR
        );
        assert_eq!(state.remove(&path, "item-1").unwrap_err(), LOCKED_ERROR);

        assert_eq!(
            state.unlock(&path, "wrong-pass").unwrap_err(),
            WRONG_PASSWORD_ERROR
        );
        assert!(!state.status(&path).unwrap().unlocked);

        let view = state.unlock(&path, "first-pass").unwrap();
        assert!(view.status.unlocked);
        assert_eq!(view.items.len(), 2);
        assert_eq!(view.items[0].title, "Replaced secret title");

        let view = state.remove(&path, "item-2").unwrap();
        assert_eq!(view.items.len(), 1);
        assert_eq!(view.items[0].id, "item-1");

        state.lock(&path).unwrap();
        let wrong_code = "0".repeat(64);
        assert_eq!(
            state
                .recover(&path, &wrong_code, "second-pass", "second-pass")
                .unwrap_err(),
            WRONG_RECOVERY_ERROR
        );
        assert_eq!(
            state
                .recover(&path, "not-a-recovery-code", "second-pass", "second-pass")
                .unwrap_err(),
            WRONG_RECOVERY_ERROR
        );
        assert!(!state.status(&path).unwrap().unlocked);

        let view = state
            .recover(&path, &setup.recovery_code, "second-pass", "second-pass")
            .unwrap();
        assert!(view.status.unlocked);
        assert_eq!(view.items.len(), 1);
        assert_eq!(view.items[0].id, "item-1");
        assert_eq!(view.items[0].title, "Replaced secret title");

        let locked = state.lock(&path).unwrap();
        assert!(!locked.unlocked);
        assert_eq!(
            state.unlock(&path, "first-pass").unwrap_err(),
            WRONG_PASSWORD_ERROR
        );
        let view = state.unlock(&path, "second-pass").unwrap();
        assert_eq!(view.items.len(), 1);
        assert_eq!(view.items[0].id, "item-1");
        assert_eq!(view.items[0].title, "Replaced secret title");

        // The same recovery code still works after a reset, and input
        // normalization accepts lowercase, spaces and missing dashes.
        state.lock(&path).unwrap();
        let variant = format!(" {} ", setup.recovery_code.to_lowercase().replace('-', " "));
        let view = state
            .recover(&path, &variant, "third-pass", "third-pass")
            .unwrap();
        assert_eq!(view.items.len(), 1);
        assert_eq!(view.items[0].id, "item-1");

        cleanup(&path);
    }

    #[test]
    fn setup_validates_password_confirmation_and_refuses_second_setup() {
        let path = temp_path("setup-guards");
        let state = HiddenVaultState::default();

        let error = state.setup(&path, "short", "short").unwrap_err();
        assert!(error.contains("至少需要 6 个字符"), "{error}");
        assert!(!path.exists());
        assert!(state.setup(&path, "password-1", "password-2").is_err());
        assert!(!path.exists());
        let long = "a".repeat(129);
        assert!(state.setup(&path, &long, &long).is_err());
        assert!(!path.exists());

        // Password length counts characters, not bytes.
        let setup = state.setup(&path, "密码密码密码", "密码密码密码").unwrap();
        assert_eq!(setup.recovery_code.split('-').count(), 8);

        assert_eq!(
            state
                .setup(&path, "another-pass", "another-pass")
                .unwrap_err(),
            ALREADY_CONFIGURED_ERROR
        );
        assert_eq!(
            state
                .setup(&path, "密码密码密码", "密码密码密码")
                .unwrap_err(),
            ALREADY_CONFIGURED_ERROR
        );
        // The rejected setup did not touch the original password.
        state.lock(&path).unwrap();
        assert!(state.unlock(&path, "密码密码密码").is_ok());

        cleanup(&path);
    }

    #[test]
    fn vault_file_is_encrypted_and_owner_only() {
        let path = temp_path("encrypted");
        let state = HiddenVaultState::default();
        let setup = state.setup(&path, "password-1", "password-1").unwrap();
        state
            .add(&path, sample_item("secret-id-123", "TOP-SECRET-TITLE-abc"))
            .unwrap();

        let bytes = std::fs::read(&path).unwrap();
        let raw = String::from_utf8_lossy(&bytes);
        assert!(!raw.contains("TOP-SECRET-TITLE-abc"));
        assert!(!raw.contains("secret-id-123"));
        assert!(!raw.contains("password-1"));
        assert!(!raw.contains(&setup.recovery_code));
        assert!(!raw.contains(&setup.recovery_code.replace('-', "")));
        let json: serde_json::Value = db::load_app_state(&path, db::STATE_HIDDEN_VAULT)
            .unwrap()
            .unwrap();
        assert_eq!(json["version"], 1);

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }
        cleanup(&path);
    }

    #[test]
    fn corrupt_vault_file_reports_readable_errors() {
        let path = temp_path("corrupt-json");
        let state = HiddenVaultState::default();
        std::fs::write(&path, b"{not json").unwrap();
        let error = state.status(&path).unwrap_err();
        assert!(error.contains("隐藏空间文件损坏"), "{error}");
        assert!(state.setup(&path, "password-1", "password-1").is_err());
        assert!(state.unlock(&path, "password-1").is_err());
        cleanup(&path);

        let path = temp_path("corrupt-ciphertext");
        let state = HiddenVaultState::default();
        state.setup(&path, "password-1", "password-1").unwrap();
        state.add(&path, sample_item("item-1", "Secret")).unwrap();
        let mut record: serde_json::Value = db::load_app_state(&path, db::STATE_HIDDEN_VAULT)
            .unwrap()
            .unwrap();

        record["version"] = serde_json::json!(2);
        db::save_app_state(&path, db::STATE_HIDDEN_VAULT, &record).unwrap();
        let error = state.status(&path).unwrap_err();
        assert!(error.contains("版本不受支持"), "{error}");

        record["version"] = serde_json::json!(1);
        record["payload"]["ciphertext"] = serde_json::Value::String(BASE64.encode(vec![0u8; 96]));
        db::save_app_state(&path, db::STATE_HIDDEN_VAULT, &record).unwrap();
        state.lock(&path).unwrap();
        let error = state.unlock(&path, "password-1").unwrap_err();
        assert!(error.contains("隐藏空间数据已损坏"), "{error}");
        cleanup(&path);
    }
}
