use std::path::Path;

use argon2::password_hash::{PasswordHash, PasswordHasher, PasswordVerifier, SaltString};
use argon2::Argon2;
use rand_core::OsRng;
use serde::{Deserialize, Serialize};

use crate::storage::{read_json_sync, write_json_sync};

pub const ACCESS_FILE: &str = "access.json";
pub const MIN_PASSWORD_CHARS: usize = 6;
pub const MAX_PASSWORD_CHARS: usize = 128;
#[cfg(test)]
const DEFAULT_AUTO_LOCK_MINUTES: u32 = 30;
pub const MIN_AUTO_LOCK_MINUTES: u32 = 1;
pub const MAX_AUTO_LOCK_MINUTES: u32 = 1440;

#[derive(Debug, Clone, Serialize, Deserialize)]
struct AccessRecord {
    version: u32,
    password_hash: String,
}

pub fn validate_new_password(password: &str) -> Result<(), String> {
    let length = password.chars().count();
    if length < MIN_PASSWORD_CHARS {
        return Err(format!("访问密码至少需要 {MIN_PASSWORD_CHARS} 个字符"));
    }
    if length > MAX_PASSWORD_CHARS {
        return Err(format!("访问密码不能超过 {MAX_PASSWORD_CHARS} 个字符"));
    }
    Ok(())
}

pub fn normalize_auto_lock_minutes(value: u32) -> u32 {
    value.clamp(MIN_AUTO_LOCK_MINUTES, MAX_AUTO_LOCK_MINUTES)
}

fn hash_password(password: &str) -> Result<String, String> {
    let salt = SaltString::generate(&mut OsRng);
    Argon2::default()
        .hash_password(password.as_bytes(), &salt)
        .map(|hash| hash.to_string())
        .map_err(|_| "无法生成访问密码的本地校验信息".to_string())
}

fn verify_password(password: &str, encoded: &str) -> bool {
    let Ok(parsed) = PasswordHash::new(encoded) else {
        return false;
    };
    Argon2::default()
        .verify_password(password.as_bytes(), &parsed)
        .is_ok()
}

fn load_record(path: &Path) -> Result<Option<AccessRecord>, String> {
    let record: Option<AccessRecord> = read_json_sync(path)?;
    if let Some(record) = &record {
        if record.version != 1 || record.password_hash.is_empty() {
            return Err("访问密码文件格式不受支持，请先备份后处理该文件。".into());
        }
    }
    Ok(record)
}

fn save_record(path: &Path, record: &AccessRecord) -> Result<(), String> {
    // storage::write_json_sync applies owner-only permissions to its sibling
    // temp file before renaming, so the hash never appears with default mode.
    write_json_sync(path, record)
}

pub fn has_password(path: &Path) -> Result<bool, String> {
    Ok(load_record(path)?.is_some())
}

pub fn setup(path: &Path, password: &str) -> Result<(), String> {
    validate_new_password(password)?;
    if load_record(path)?.is_some() {
        return Err("访问密码已经设置，请输入当前密码后修改。".into());
    }
    let record = AccessRecord {
        version: 1,
        password_hash: hash_password(password)?,
    };
    save_record(path, &record)
}

pub fn unlock(path: &Path, password: &str) -> Result<(), String> {
    let Some(record) = load_record(path)? else {
        return Err("尚未设置访问密码。".into());
    };
    if verify_password(password, &record.password_hash) {
        Ok(())
    } else {
        Err("密码不正确，请再试一次".into())
    }
}

pub fn change_password(path: &Path, current: &str, next: &str) -> Result<(), String> {
    let Some(record) = load_record(path)? else {
        return Err("尚未设置访问密码。".into());
    };
    if !verify_password(current, &record.password_hash) {
        return Err("当前密码不正确".into());
    }
    validate_new_password(next)?;
    if next == current {
        return Err("新密码不能与当前密码相同".into());
    }
    save_record(
        path,
        &AccessRecord {
            version: 1,
            password_hash: hash_password(next)?,
        },
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_path(name: &str) -> std::path::PathBuf {
        std::env::temp_dir().join(format!("vv-access-{name}-{}.json", uuid::Uuid::new_v4()))
    }

    #[test]
    fn setup_unlock_and_change_password() {
        let path = temp_path("roundtrip");
        assert!(!has_password(&path).unwrap());
        assert!(setup(&path, "123").is_err());
        setup(&path, "first-pass").unwrap();
        assert!(has_password(&path).unwrap());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                std::fs::metadata(&path).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
        assert!(unlock(&path, "wrong-pass").is_err());
        unlock(&path, "first-pass").unwrap();
        assert!(setup(&path, "again-pass").is_err());
        assert!(change_password(&path, "wrong", "next-pass").is_err());
        assert!(change_password(&path, "first-pass", "first-pass").is_err());
        change_password(&path, "first-pass", "next-pass").unwrap();
        assert!(unlock(&path, "first-pass").is_err());
        unlock(&path, "next-pass").unwrap();
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn malformed_record_is_a_visible_error() {
        let path = temp_path("malformed");
        std::fs::write(&path, b"not json").unwrap();
        assert!(has_password(&path).is_err());
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn password_length_uses_characters_not_bytes() {
        assert!(validate_new_password("密码密码").is_err());
        assert!(validate_new_password("密码密码密码").is_ok());
        assert!(validate_new_password(&"a".repeat(129)).is_err());
        assert_eq!(normalize_auto_lock_minutes(0), 1);
        assert_eq!(normalize_auto_lock_minutes(5000), 1440);
        assert_eq!(DEFAULT_AUTO_LOCK_MINUTES, 30);
    }
}
