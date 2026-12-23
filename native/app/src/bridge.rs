//! The one command that the pages call: the channels of the app, each allowed only to the windows that may use it.

use beekeeper_core::bar::{HideReason, accent_hex};
use beekeeper_core::failure::failure_from_window;
use beekeeper_core::{ipc as contract, settings};
use serde_json::{Value, json};
use tauri::{AppHandle, Manager, State, Theme, WebviewWindow};

use crate::ask;
use crate::desk::Desk;
use crate::glow;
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

/// A page's `app:log`, with the channel's own bounds. Only a line made of words the app lists is written (PRIVACY.md: a
/// window never sends a message or a stack).
fn log_from_page(role: &str, input: &Value) -> Result<(), String> {
    let fits = |text: &&str, max: usize| text.encode_utf16().count() <= max;
    let level = input["level"]
        .as_str()
        .filter(|level| ["debug", "info", "warn", "error"].contains(level));
    let scope = input["scope"].as_str().filter(|scope| fits(scope, 40));
    let message = input["message"].as_str().filter(|text| fits(text, 4000));
    let (Some(level), Some(scope), Some(message)) = (level, scope, message) else {
        return Err("Invalid input for app:log".to_string());
    };
    let plain = |c: char| c.is_ascii_alphanumeric() || "-_:".contains(c);
    let scope = if scope.chars().all(plain) {
        scope
    } else {
        "page"
    };
    let line = failure_from_window(message)
        .unwrap_or_else(|| "a message of the page, not written".to_string());
    eprintln!("[{role}:{scope}] {level}: {line}");
    Ok(())
}

/// The channels that can take a while (a PowerShell helper, the browser starting): off the main thread.
#[tauri::command]
pub async fn ipc_slow(
    app: AppHandle,
    window: WebviewWindow,
    channel: String,
    input: Option<Value>,
) -> Result<Value, String> {
    allow(window.label(), &channel)?;
    tauri::async_runtime::spawn_blocking(move || {
        ask::answer(&app, &channel, &input.unwrap_or(Value::Null))
    })
    .await
    .map_err(|_| "The request did not finish".to_string())?
}

fn allow(role: &str, channel: &str) -> Result<(), String> {
    if contract::can_invoke(role, channel) {
        Ok(())
    } else {
        Err(format!("IPC channel not permitted for {role}: {channel}"))
    }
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
    allow(role, &channel)?;
    let input = input.unwrap_or(Value::Null);
    Ok(match channel.as_str() {
        "app:info" => app_info(&window, &shell),
        "app:log" => {
            log_from_page(role, &input)?;
            Value::Null
        }
        "settings:get" => settings::view_for(role, &shell.settings(), |_| false),
        "guardian:status" => json!({ "privateSession": false }),
        // Focus mode is not in Rust yet.
        "focus:status" => json!({ "active": false }),
        "speech:status" => speech_state(),
        "voice:modelStatus" => json!({ "state": "missing", "receivedBytes": 0, "totalBytes": 0,
            "bytesPerSecond": 0, "etaSeconds": null, "attempt": 0, "maxAttempts": 0 }),
        "hive:tasks" => json!([]),
        "assistant:timers" => app.state::<Desk>().running(),
        "assistant:history" => json!({ "entries": [], "total": 0 }),
        "assistant:recall" | "suggestions:next" => Value::Null,
        "assistant:setPinned" => {
            shell.set_pinned(input["pinned"].as_bool().unwrap_or(false));
            Value::Null
        }
        "assistant:setSpeaking" | "voice:micActive" => Value::Null,
        "glow:set" => {
            glow::set(app.app_handle(), input["active"] == true);
            Value::Null
        }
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
        _ => {
            eprintln!("Not in the Rust app yet: {channel}");
            return Err(format!("Not in the Rust app yet: {channel}"));
        }
    })
}
