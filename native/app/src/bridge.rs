//! The one command that the pages call: the channels of the app, each allowed only to the windows that may use it.

use beekeeper_core::bar::{HideReason, accent_hex};
use beekeeper_core::{ipc as contract, settings};
use serde_json::{Value, json};
use tauri::{AppHandle, Manager, State, Theme, WebviewWindow};

use crate::shell::{self, Shell};

#[tauri::command]
pub fn bridge_ready(app: AppHandle, window: WebviewWindow) {
    shell::page_ready(&app, window.label());
}

fn app_info(window: &WebviewWindow, shell: &Shell) -> Value {
    let role = window.label();
    let general = &shell.settings()["general"];
    let theme = match general["theme"].as_str() {
        Some("light") => "light",
        Some("dark") => "dark",
        _ if matches!(window.theme(), Ok(Theme::Dark)) => "dark",
        _ => "light",
    };
    let platform = match std::env::consts::OS {
        "windows" => "win32",
        "macos" => "darwin",
        other => other,
    };
    json!({
        "name": "Beekeeper",
        "version": env!("CARGO_PKG_VERSION"),
        "platform": platform,
        "electron": "",
        "chrome": "",
        "isPackaged": !cfg!(debug_assertions),
        "isDev": cfg!(debug_assertions),
        "portable": false,
        "material": "none",
        "theme": theme,
        "accent": accent_hex(
            general["accent"].as_str().unwrap_or_default(),
            general["accentCustom"].as_str().unwrap_or_default(),
        ),
        "appearanceSeq": 1,
        "role": role,
        "osBuild": 0,
        "userDataPath": "",
    })
}

/// Speech is not in Rust yet: every pack is said to be missing.
fn speech_state() -> Value {
    let packs: serde_json::Map<String, Value> = ["supertonic-3", "whisper-small", "whisper-base"]
        .into_iter()
        .map(|id| {
            let pack = json!({ "id": id, "state": "missing", "receivedBytes": 0, "totalBytes": 0,
                "bytesPerSecond": 0, "etaSeconds": null });
            (id.to_string(), pack)
        })
        .collect();
    json!({ "packs": packs, "engine": "idle", "loaded": { "tts": false, "stt": null } })
}

#[tauri::command]
pub fn ipc(
    app: AppHandle,
    window: WebviewWindow,
    shell: State<'_, Shell>,
    channel: String,
    input: Option<Value>,
) -> Result<Value, String> {
    let role = window.label();
    if !contract::can_invoke(role, &channel) {
        return Err(format!("IPC channel not permitted for {role}: {channel}"));
    }
    let input = input.unwrap_or(Value::Null);
    Ok(match channel.as_str() {
        "app:info" => app_info(&window, &shell),
        "app:log" => {
            eprintln!("[page] {input}");
            Value::Null
        }
        "settings:get" => settings::view_for(role, &shell.settings(), |_| false),
        "guardian:status" => json!({ "privateSession": false }),
        // Focus mode is not in Rust yet.
        "focus:status" => json!({ "active": false }),
        "speech:status" => speech_state(),
        "voice:modelStatus" => json!({ "state": "missing", "receivedBytes": 0, "totalBytes": 0,
            "bytesPerSecond": 0, "etaSeconds": null, "attempt": 0, "maxAttempts": 0 }),
        "hive:tasks" | "assistant:timers" => json!([]),
        "assistant:history" => json!({ "entries": [], "total": 0 }),
        "assistant:recall" | "suggestions:next" => Value::Null,
        "assistant:setPinned" => {
            shell.set_pinned(input["pinned"].as_bool().unwrap_or(false));
            Value::Null
        }
        "assistant:setSpeaking" | "glow:set" | "voice:micActive" => Value::Null,
        "assistant:close" => {
            let reason = match input["reason"].as_str() {
                Some("escape") => HideReason::Escape,
                Some("blur") => HideReason::Blur,
                _ => HideReason::Api,
            };
            shell::hide(app.app_handle(), reason);
            Value::Null
        }
        "assistant:hidden" => {
            shell::finish_hide(app.app_handle());
            Value::Null
        }
        // The command engine is the next step (PARITY.md).
        "assistant:submit" => json!({ "turnId": "0", "cards": [] }),
        _ => {
            eprintln!("Not in the Rust app yet: {channel}");
            return Err(format!("Not in the Rust app yet: {channel}"));
        }
    })
}
