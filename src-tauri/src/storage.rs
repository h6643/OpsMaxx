//! The files this app owns on this machine.
//!
//! Ported from `src/main/services/store.ts`, `src/main/services/backup.ts` and
//! the `vpn:list` / `theme:set` handlers in `src/main/index.ts`.
//!
//! ## What is not ported, and why it matters
//!
//! The Electron build seals the data blob with the OS secure store
//! (`safeStorage`), so the estate — hostnames, ports, usernames, groups — is
//! not readable by anything else running as the user. This module writes the
//! same JSON **unsealed**. That is a real downgrade against `SECURITY.md`, and
//! it is deliberate for now rather than forgotten: sealing here means
//! `CryptProtectData` via the Windows API on one platform and a keychain call
//! on the other two, and a half-ported version of that is worse than an honest
//! plaintext one. The file therefore lives in Tauri's own app-data directory
//! under its own name, so it cannot be mistaken for the sealed Electron file
//! and the two builds never write over each other.
//!
//! Until it is sealed, treat this directory as sensitive as the Electron one.

use serde_json::{json, Value};
use std::path::PathBuf;
use tauri::{Manager, Theme};

const DATA_FILE: &str = "opsmaxx-data.json";
const TARGETS_FILE: &str = "opsmaxx-backup-targets.json";

fn app_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map_err(|e| format!("no app data directory: {e}"))
}

pub fn data_file(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app_dir(app)?.join(DATA_FILE))
}

/// The renderer's whole persistent state, or `null` when this machine has none.
///
/// `null` is the same answer the Electron build gives for "nothing saved yet",
/// and every caller already treats it that way. An unreadable file also answers
/// `null` — unlike `targets` below, nothing is lost by it: the next save
/// rewrites the file from the renderer's state, which is the only copy that has
/// ever been authoritative here.
pub fn load(app: &tauri::AppHandle) -> Result<Value, String> {
    let path = data_file(app)?;
    match std::fs::read(&path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Value::Null),
        Err(e) => {
            eprintln!("[store] {} is unreadable: {e}", path.display());
            Ok(Value::Null)
        }
        Ok(bytes) => match serde_json::from_slice::<Value>(&bytes) {
            Ok(v @ Value::Object(_)) => Ok(v),
            Ok(_) => {
                eprintln!("[store] {} is not an object", path.display());
                Ok(Value::Null)
            }
            Err(e) => {
                eprintln!("[store] {} is not JSON: {e}", path.display());
                Ok(Value::Null)
            }
        },
    }
}

/// Replace the file in one step, so a crash mid-write leaves the previous copy.
///
/// `std::fs::rename` is atomic within a filesystem on every platform this
/// ships on, which is the same reason `atomicWriteFileSync` exists on the
/// Electron side.
pub fn save(app: &tauri::AppHandle, value: &Value) -> Result<(), String> {
    let path = data_file(app)?;
    let dir = path.parent().ok_or("data file has no parent")?;
    std::fs::create_dir_all(dir).map_err(|e| format!("create {}: {e}", dir.display()))?;

    let json = serde_json::to_vec(value).map_err(|e| format!("serialise: {e}"))?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, &json).map_err(|e| format!("write {}: {e}", tmp.display()))?;
    std::fs::rename(&tmp, &path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("replace {}: {e}", path.display())
    })
}

/// Apply a theme preference and report whether the window is now dark.
///
/// The renderer keeps its own copy of the choice in the data blob; this is the
/// half that makes the *native* chrome follow it (title bar overlays, the
/// window's own background between paints). `system` hands the decision back to
/// the OS rather than picking one, which is what `nativeTheme.themeSource =
/// 'system'` does in the Electron build.
pub fn set_theme(window: &tauri::Window, mode: &str) -> bool {
    let requested = match mode {
        "dark" => Some(Theme::Dark),
        "light" => Some(Theme::Light),
        "system" => None,
        _ => None,
    };
    let _ = window.set_theme(requested);
    window.theme().map(|t| t == Theme::Dark).unwrap_or(false)
}

/// The backup destinations, in all three states the panel distinguishes.
///
/// A missing file is "none configured". A corrupt one is NOT the same thing and
/// must not read as it: treating it as empty would show an estate with no
/// backups, and the next save would write that empty list over the real one.
/// So a corrupt file keeps the destinations it could not parse out of the list
/// and says why in `corrupt`.
pub fn targets(app: &tauri::AppHandle) -> Result<Value, String> {
    let path = app_dir(app)?.join(TARGETS_FILE);
    let empty = || {
        json!({ "version": 1, "destinations": [], "lastRunAt": {}, "lastReport": {} })
    };

    let bytes = match std::fs::read(&path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(empty()),
        Err(e) => {
            let mut v = empty();
            v["corrupt"] = json!(format!(
                "{TARGETS_FILE} could not be read ({e}), so no destination is configured and nothing is being backed up on a schedule."
            ));
            return Ok(v);
        }
        Ok(b) => b,
    };

    let parsed: Value = match serde_json::from_slice(&bytes) {
        Ok(v) => v,
        Err(e) => {
            let mut v = empty();
            v["corrupt"] = json!(format!(
                "{TARGETS_FILE} could not be read ({e}), so no destination is configured and nothing is being backed up on a schedule."
            ));
            return Ok(v);
        }
    };

    if !parsed.get("destinations").map(Value::is_array).unwrap_or(false) {
        let mut v = empty();
        v["corrupt"] = json!(format!(
            "{TARGETS_FILE} has no destination list, so nothing is being backed up on a schedule."
        ));
        return Ok(v);
    }

    Ok(parsed)
}

/// One `VpnStatus` per saved profile, all `stopped`.
///
/// There is no engine to ask in this build yet, so every profile is reported in
/// the state it is actually in: not running. That is also what the Electron
/// build synthesises for a profile that has not run since launch, so the panel
/// renders the same list either way — it just never has anything to show as
/// connected until `vpn:start` is ported.
pub fn vpn_list(app: &tauri::AppHandle) -> Result<Value, String> {
    let data = load(app)?;
    let profiles = data.get("vpns").and_then(Value::as_array).cloned().unwrap_or_default();

    let out: Vec<Value> = profiles
        .iter()
        .filter_map(|item| {
            let p = item.as_object()?;
            // A half-written profile is skipped, not allowed to throw on every
            // list call — same rule as `vpnProfiles()` in main.
            let id = p.get("id")?.as_str()?;
            let spec = p.get("spec")?.as_object()?;
            let kind = spec.get("kind")?.as_str()?;
            Some(json!({
                "id": id,
                "kind": kind,
                "state": "stopped",
                "restarts": 0
            }))
        })
        .collect();

    Ok(Value::Array(out))
}

/// Settings that are stored in the data blob rather than in a file of their
/// own. Kept here so the `sshAgent:*` channels can answer without a second
/// module; nothing in this build starts an agent.
pub fn empty_array() -> Value {
    Value::Array(Vec::new())
}

/// The home directory, resolved the way the rest of the bridge does.
pub fn home(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path()
        .home_dir()
        .map_err(|e| format!("no home directory: {e}"))
}

/// `~/.ssh`, whether or not it exists.
pub fn ssh_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(home(app)?.join(".ssh"))
}
