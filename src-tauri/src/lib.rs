//! OpsMaxx Tauri backend.
//!
//! Stage 0 skeleton: the existing React renderer is reused unchanged. The
//! `opsmaxx` IPC surface is huge (60+ namespaces in the Electron preload), so
//! the bridge command is a single generic entry point that the renderer shim
//! calls with the same channel names. Backend handlers are ported to Rust one
//! namespace at a time; unported channels return a typed error instead of
//! hanging, so the UI can load and be measured before the port is complete.

mod secrets;
mod ssh;
mod storage;

use serde_json::{json, Value};
use tauri::{Emitter, Manager};

/// Generic IPC bridge. Mirrors `ipcRenderer.invoke(channel, ...args)`.
///
/// `channel` is the Electron channel name (e.g. `app:platform`), `args` is the
/// argument list. Returns JSON; unported channels return an error object the
/// renderer shim turns into a rejected promise.
#[tauri::command]
fn bridge(window: tauri::Window, channel: String, args: Vec<Value>) -> Result<Value, String> {
    match channel.as_str() {
        // --- Stage 0: the handful of calls made during app bootstrap -------
        "app:platform" => Ok(Value::String(std::env::consts::OS.to_string())),
        "app:hostname" => Ok(Value::String(
            hostname().unwrap_or_else(|| "unknown".to_string()),
        )),
        "app:version" => Ok(Value::String(env!("CARGO_PKG_VERSION").to_string())),
        // Renderer boots through this one call before first paint. Simplified
        // Chinese is the only language this product ships (src/shared/i18n.ts),
        // so there is no system locale to honour: `system` is reported as the
        // same tag, and the renderer's `resolveLocale` maps it to `zh-CN`.
        "i18n:boot" => Ok(json!({ "system": "zh-CN", "locale": "zh-CN" })),
        // --- Window chrome --------------------------------------------------
        // tauri.conf.json sets decorations: false so the renderer's own
        // title bar (src/renderer/src/components/layout/TitleBar.tsx) is the
        // only bar — the Electron window is frameless the same way
        // (titleBarStyle: 'hidden' in src/main/index.ts).
        "window:isMaximized" => Ok(Value::Bool(window.is_maximized().unwrap_or(false))),
        "window:control" => {
            let action = args.first().and_then(Value::as_str).unwrap_or("");
            let result = match action {
                "minimize" => window.minimize(),
                "toggle-maximize" => {
                    if window.is_maximized().unwrap_or(false) {
                        window.unmaximize()
                    } else {
                        window.maximize()
                    }
                }
                "close" => window.close(),
                _ => return Err(format!("NOT_IMPLEMENTED: window:control({action})")),
            };
            result.map_err(|e| e.to_string()).map(|_| Value::Null)
        }
        // --- Persistent state -----------------------------------------------
        // The renderer's whole blob: workspaces, folders, servers, settings.
        // Credentials are not in it (those never leave the OS keychain).
        "data:load" => storage::load(window.app_handle()),
        "data:save" => {
            let value = args.first().cloned().unwrap_or(Value::Null);
            storage::save(window.app_handle(), &value).map(|_| Value::Null)
        }
        // Applies the NATIVE chrome's theme; the renderer paints itself from
        // the copy it keeps in the data blob. Answers whether the window is now
        // dark, which is the same boolean `nativeTheme.shouldUseDarkColors` is.
        "theme:set" => {
            let mode = args.first().and_then(Value::as_str).unwrap_or("system");
            Ok(Value::Bool(storage::set_theme(&window, mode)))
        }
        // All three states the panel distinguishes: absent, readable, corrupt.
        "backup:destinations" => storage::targets(window.app_handle()),
        // A profile list, never a live status: this build has no VPN engine to
        // ask, so every profile is honestly reported as stopped.
        "vpn:list" => storage::vpn_list(window.app_handle()),
        // Nothing in this build starts an SSH agent, so no prompt is ever
        // outstanding. Answering `[]` rather than erroring keeps the badge
        // silent instead of red.
        "sshAgent:pending" => Ok(storage::empty_array()),
        // --- ~/.ssh, read-only ----------------------------------------------
        // Lower-case `config`: that is the channel the preload actually
        // invokes (`sshconfig:read`), and the shim's `<ns>:<method>` derivation
        // would otherwise send `sshConfig:read`.
        "sshconfig:read" => ssh::read_config(window.app_handle()),
        "ssh:defaultKeys" => ssh::default_keys(window.app_handle()),
        // --- Workspace locks -------------------------------------------------
        // A lock protects a workspace with a password the Electron build keeps
        // in the vault, which this build does not have. So: no workspace is
        // locked (an honest `[]`, not a guess), and setting one says so rather
        // than silently doing nothing. A UI that offered the switch and then
        // forgot it would be worse than one that refuses.
        "wslock:ids" => Ok(json!([])),
        "wslock:verify" => Ok(Value::Bool(false)),
        "wslock:set" | "wslock:remove" => Ok(json!({
            "ok": false,
            "error": "此版本尚不支持工作区锁定。"
        })),
        "wslock:delete" => Ok(Value::Null),
        // --- Credentials ------------------------------------------------------
        // Sealed by DPAPI and stored as ciphertext; see src/secrets.rs. `false`
        // from `set` means "refused, and nothing was written" — never a silent
        // plaintext fallback.
        "secrets:available" => Ok(Value::Bool(secrets::available())),
        "secrets:set" => {
            let id = args.first().and_then(Value::as_str).unwrap_or("");
            let value = args.get(1).and_then(Value::as_str).unwrap_or("");
            if id.is_empty() {
                Ok(Value::Bool(false))
            } else {
                secrets::set(window.app_handle(), id, value).map(Value::Bool)
            }
        }
        "secrets:delete" => {
            let id = args.first().and_then(Value::as_str).unwrap_or("");
            secrets::delete(window.app_handle(), id).map(|_| Value::Null)
        }
        "secrets:machineGrants" => secrets::machine_grants(window.app_handle()),
        // --- Not ported yet, answered honestly -------------------------------
        // `ssh:test` needs a full SSH client in Rust (dial, key exchange, host
        // key verification, password / key / agent auth). Returning an error
        // the panel can show is the honest answer; returning `{ok:true}` would
        // have the user believing a server is reachable when nothing was
        // dialled.
        "ssh:test" => Ok(json!({
            "ok": false,
            "error": "此版本尚不支持测试连接。"
        })),
        // Mounts are a view over an open SSH session, which this build cannot
        // open. An empty view is what "no connection, no shares" looks like.
        "mounts:view" => Ok(json!({ "connected": false, "shares": [], "mounts": [] })),
        // --- Settings the renderer pushes to main ---------------------------
        // Each of these tells main about a switch the user flicked, so that a
        // long-lived service can read the value per call. This build has no
        // connection pool, no detached job executor and no global clipboard
        // shortcuts, so there is nothing to tell: the renderer still keeps the
        // setting in its own blob, and these are accepted and dropped rather
        // than rejected. An unhandled rejection here is a red console for a
        // switch that has no consumer — noise, not a signal.
        //
        // `ssh:pool-idle` reports the minutes back, which is what the Electron
        // handler returns (`setPoolIdle`), so a caller reading the reply sees
        // the value it just set either way.
        "ssh:pool-idle" => Ok(args.first().cloned().unwrap_or(Value::Null)),
        "jobs:setDetached" => Ok(Value::Null),
        // Nothing is held: there is no account and no shortcut registration in
        // this build. `attached: false` is what says so, per the shape in
        // src/shared/addy.ts.
        "addy:setClipboardShortcuts" => Ok(json!({
            "held": false,
            "blocked": [],
            "attached": false
        })),
        _ => Err(format!("NOT_IMPLEMENTED: {channel} ({} args)", args.len())),
    }
}

fn hostname() -> Option<String> {
    #[cfg(windows)]
    {
        std::process::Command::new("hostname")
            .output()
            .ok()
            .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
    }
    #[cfg(not(windows))]
    {
        std::fs::read_to_string("/etc/hostname")
            .ok()
            .map(|s| s.trim().to_string())
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![bridge])
        .setup(|app| {
            // Build the main window manually, mirroring Helix exactly. Config
            // has "create": false. `disable_drag_drop_handler()` is part of
            // Helix's builder chain.
            for window_config in app.config().app.windows.iter() {
                let builder =
                    tauri::WebviewWindowBuilder::from_config(app.handle(), window_config)?;
                let window = builder.disable_drag_drop_handler().build()?;
                // The custom title bar's maximize/restore glyph tracks the
                // window state. The OS can flip it without going through
                // `window:control` (Win+Up, double-click on the drag region),
                // so re-read it on every window event and emit only on
                // transitions — matching the Electron `window:maximized` event
                // the preload's onMaximizedChange subscribes to.
                let last = std::cell::Cell::new(window.is_maximized().unwrap_or(false));
                // Separate clone for the closure: the receiver borrow of the
                // call below and the closure's owned handle cannot share one.
                let watcher = window.clone();
                window.on_window_event(move |_event| {
                    let current = watcher.is_maximized().unwrap_or(false);
                    if last.get() != current {
                        last.set(current);
                        let _ = watcher.emit("window:maximized", current);
                    }
                });
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running OpsMaxx");
}
