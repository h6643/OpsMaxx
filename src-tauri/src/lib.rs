//! OpsMaxx Tauri backend.
//!
//! Stage 0 skeleton: the existing React renderer is reused unchanged. The
//! `opsmaxx` IPC surface is huge (60+ namespaces in the Electron preload), so
//! the bridge command is a single generic entry point that the renderer shim
//! calls with the same channel names. Backend handlers are ported to Rust one
//! namespace at a time; unported channels return a typed error instead of
//! hanging, so the UI can load and be measured before the port is complete.

use serde_json::{json, Value};

/// Generic IPC bridge. Mirrors `ipcRenderer.invoke(channel, ...args)`.
///
/// `channel` is the Electron channel name (e.g. `app:platform`), `args` is the
/// argument list. Returns JSON; unported channels return an error object the
/// renderer shim turns into a rejected promise.
#[tauri::command]
fn bridge(channel: String, args: Vec<Value>) -> Result<Value, String> {
    match channel.as_str() {
        // --- Stage 0: the handful of calls made during app bootstrap -------
        "app:platform" => Ok(Value::String(std::env::consts::OS.to_string())),
        "app:hostname" => Ok(Value::String(
            hostname().unwrap_or_else(|| "unknown".to_string()),
        )),
        "app:version" => Ok(Value::String(env!("CARGO_PKG_VERSION").to_string())),
        // Renderer boots through this one call before first paint.
        "i18n:boot" => Ok(json!({ "system": "en-US", "locale": "en" })),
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
                builder.disable_drag_drop_handler().build()?;
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running OpsMaxx");
}
