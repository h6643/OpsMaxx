//! Credentials, sealed by the OS and stored as ciphertext.
//!
//! Ported from `src/main/services/secrets.ts`. The rule there is the rule here:
//! plaintext never touches disk, and if the OS secure store is unavailable the
//! write is REFUSED rather than downgraded to plaintext. A password file in the
//! clear is worse than a missing password, because only one of the two lies
//! about itself.
//!
//! On Windows the secure store is DPAPI (`CryptProtectData`), which is exactly
//! what Electron's `safeStorage` calls underneath — so the ciphertext this
//! produces is of the same kind, and is readable only by the same user on the
//! same machine. There is no key to manage, which is also why losing the
//! Windows profile loses the secrets: that is the design, not an oversight.
//!
//! The two builds keep their files in different directories
//! (`%APPDATA%/OpsMaxx` vs `%APPDATA%/com.opsmaxx.app`), so neither can read
//! the other's secrets and neither writes over the other's file.

use base64::Engine as _;
use serde_json::{json, Map, Value};
use std::path::PathBuf;

const SECRETS_FILE: &str = "opsmaxx-secrets.json";
const GRANTS_FILE: &str = "opsmaxx-secret-grants.json";

fn secrets_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    use tauri::Manager as _;
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|e| format!("no app data directory: {e}"))?
        .join(SECRETS_FILE))
}

fn grants_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    use tauri::Manager as _;
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|e| format!("no app data directory: {e}"))?
        .join(GRANTS_FILE))
}

/// Whether a credential can be stored at all on this machine.
///
/// Windows answers `true` unconditionally: DPAPI is part of the OS and needs no
/// service to be running. The other platforms would need their own keychain
/// call, which is not ported yet, so they answer `false` — and the UI then
/// refuses to offer to remember a password, which is the honest outcome.
pub fn available() -> bool {
    cfg!(windows)
}

#[cfg(windows)]
fn protect(plain: &[u8]) -> Option<Vec<u8>> {
    use windows::Win32::Foundation::LocalFree;
    use windows::Win32::Security::Cryptography::{
        CryptProtectData, CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN,
    };

    unsafe {
        let input = CRYPT_INTEGER_BLOB {
            cbData: plain.len() as u32,
            pbData: plain.as_ptr() as *mut u8,
        };
        let mut out = CRYPT_INTEGER_BLOB::default();
        // No description, no entropy, no prompt: the same defaults `safeStorage`
        // uses. `UI_FORBIDDEN` keeps it from raising a dialog out of a save.
        CryptProtectData(
            &input,
            windows::core::PCWSTR::null(),
            None,
            None,
            None,
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut out,
        )
        .ok()?;
        if out.pbData.is_null() {
            return None;
        }
        let bytes = std::slice::from_raw_parts(out.pbData, out.cbData as usize).to_vec();
        let _ = LocalFree(Some(windows::Win32::Foundation::HLOCAL(out.pbData as _)));
        Some(bytes)
    }
}

#[cfg(windows)]
fn unprotect(sealed: &[u8]) -> Option<Vec<u8>> {
    use windows::Win32::Foundation::LocalFree;
    use windows::Win32::Security::Cryptography::{
        CryptUnprotectData, CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN,
    };

    unsafe {
        let input = CRYPT_INTEGER_BLOB {
            cbData: sealed.len() as u32,
            pbData: sealed.as_ptr() as *mut u8,
        };
        let mut out = CRYPT_INTEGER_BLOB::default();
        CryptUnprotectData(&input, None, None, None, None, CRYPTPROTECT_UI_FORBIDDEN, &mut out)
            .ok()?;
        if out.pbData.is_null() {
            return None;
        }
        let bytes = std::slice::from_raw_parts(out.pbData, out.cbData as usize).to_vec();
        let _ = LocalFree(Some(windows::Win32::Foundation::HLOCAL(out.pbData as _)));
        Some(bytes)
    }
}

#[cfg(not(windows))]
fn protect(_plain: &[u8]) -> Option<Vec<u8>> {
    None
}

#[cfg(not(windows))]
fn unprotect(_sealed: &[u8]) -> Option<Vec<u8>> {
    None
}

type SecretMap = Map<String, Value>;

fn read_map(path: &PathBuf) -> SecretMap {
    let Ok(bytes) = std::fs::read(path) else {
        return Map::new();
    };
    match serde_json::from_slice::<Value>(&bytes) {
        Ok(Value::Object(m)) => m,
        _ => Map::new(),
    }
}

fn write_map(path: &PathBuf, map: &SecretMap) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("create {}: {e}", dir.display()))?;
    }
    let body = serde_json::to_vec(&Value::Object(map.clone()))
        .map_err(|e| format!("serialise secrets: {e}"))?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, &body).map_err(|e| format!("write secrets: {e}"))?;
    std::fs::rename(&tmp, path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("replace secrets: {e}")
    })
}

/// Store one credential. `false` means it was NOT stored.
///
/// Answering `false` rather than writing plaintext is the whole point of this
/// module; the panel turns that into "this machine refused to store it" and the
/// user can decide whether to type it each time instead.
pub fn set(app: &tauri::AppHandle, id: &str, value: &str) -> Result<bool, String> {
    if !available() {
        return Ok(false);
    }
    let Some(sealed) = protect(value.as_bytes()) else {
        return Ok(false);
    };
    let path = secrets_path(app)?;
    let mut map = read_map(&path);
    map.insert(
        id.to_string(),
        Value::String(base64::engine::general_purpose::STANDARD.encode(sealed)),
    );
    write_map(&path, &map)?;
    Ok(true)
}

pub fn delete(app: &tauri::AppHandle, id: &str) -> Result<(), String> {
    let path = secrets_path(app)?;
    let mut map = read_map(&path);
    if map.remove(id).is_some() {
        write_map(&path, &map)?;
    }
    Ok(())
}

/// The decrypted credential, for the handlers that need one.
///
/// Deliberately NOT exposed as an IPC channel: nothing in the renderer is
/// allowed to read a credential back. It exists so `ssh:test` and the vault
/// work can resolve what `secrets:set` stored.
#[allow(dead_code)]
pub fn get(app: &tauri::AppHandle, id: &str) -> Result<Option<String>, String> {
    let path = secrets_path(app)?;
    let map = read_map(&path);
    let Some(Value::String(b64)) = map.get(id) else {
        return Ok(None);
    };
    let Ok(sealed) = base64::engine::general_purpose::STANDARD.decode(b64) else {
        return Ok(None);
    };
    let Some(plain) = unprotect(&sealed) else {
        return Ok(None);
    };
    Ok(String::from_utf8(plain).ok())
}

/// Which machine-only credentials have a standing grant, and since when.
///
/// Ids and dates only — the shape in `src/shared/machineGrants.ts` carries no
/// value, and a channel that returned the value would make the whole "machine
/// only" idea unenforceable.
pub fn machine_grants(app: &tauri::AppHandle) -> Result<Value, String> {
    let map = read_map(&grants_path(app)?);
    let out: Vec<Value> = map
        .iter()
        .map(|(id, since)| json!({ "id": id, "since": since }))
        .collect();
    Ok(Value::Array(out))
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    /// The round trip is the only thing that proves the DPAPI call is wired
    /// correctly; a `set` that wrote an unreadable blob would still pass a
    /// "file is not empty" check.
    #[test]
    fn dpapi_round_trips() {
        let plain = b"correct horse battery staple";
        let sealed = protect(plain).expect("protect");
        assert_ne!(sealed, plain.to_vec(), "ciphertext must differ from plaintext");
        let back = unprotect(&sealed).expect("unprotect");
        assert_eq!(back, plain.to_vec());
    }

    #[test]
    fn garbage_does_not_unprotect() {
        assert!(unprotect(b"not ciphertext").is_none());
    }
}
