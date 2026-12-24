//! The one command that the pages call: the channels of the app, each allowed only to the windows that may use it.

use std::sync::PoisonError;

use beekeeper_core::bar::HideReason;
use beekeeper_core::commands::awaits_answer;
use beekeeper_core::dictation::controller::Cancel;
use beekeeper_core::failure::{failure_from_window, log_scope};
use beekeeper_core::speech::{language, open_mic_settings, recording, speak_request};
use beekeeper_core::{ipc as contract, settings};
use beekeeper_platform::SystemPlatform;
use serde_json::{Value, json};
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{AppHandle, Manager, State, WebviewWindow};

use crate::ask;
use crate::desk::{self, Desk};
use crate::dictation;
use crate::glow;
use crate::shell::{self, Shell};
use crate::speech::{self, Speech};
use crate::studio;

#[tauri::command]
pub fn bridge_ready(app: AppHandle, window: WebviewWindow) {
    shell::page_ready(&app, window.label());
}

fn app_info(window: &WebviewWindow) -> Value {
    let role = window.label();
    let look = shell::appearance(window.app_handle());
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
        "theme": look["theme"],
        "accent": look["accent"],
        "appearanceSeq": look["seq"],
        "role": role,
        "osBuild": 0,
        "userDataPath": "",
    })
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
    let line = failure_from_window(message)
        .unwrap_or_else(|| "a message of the page, not written".to_string());
    eprintln!("[{role}:{}] {level}: {line}", log_scope(scope));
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

/// `speech:synthesize`: the voice's audio goes to the page as bytes, not as JSON.
#[tauri::command]
pub async fn speech_synthesize(
    app: AppHandle,
    window: WebviewWindow,
    input: Value,
) -> Result<Response, String> {
    allow(window.label(), "speech:synthesize")?;
    let request = speak_request(&input).ok_or("Invalid input for speech:synthesize")?;
    let audio = tauri::async_runtime::spawn_blocking(move || speech::synthesize(&app, &request))
        .await
        .map_err(|_| "The request did not finish".to_string())??;
    Ok(Response::new(audio))
}

/// The recording of a page: its bytes, or, where the webview cannot send them, a list of them.
fn samples_of(body: &InvokeBody) -> Option<Vec<f32>> {
    match body {
        InvokeBody::Raw(bytes) => recording(bytes),
        InvokeBody::Json(Value::Array(list)) => list
            .iter()
            .map(|byte| byte.as_u64().and_then(|b| u8::try_from(b).ok()))
            .collect::<Option<Vec<u8>>>()
            .and_then(|bytes| recording(&bytes)),
        InvokeBody::Json(_) => None,
    }
}

/// `dictation:submit`: what the pill recorded, heard and typed.
#[tauri::command]
pub async fn dictation_submit(
    app: AppHandle,
    window: WebviewWindow,
    request: Request<'_>,
) -> Result<Value, String> {
    allow(window.label(), "dictation:submit")?;
    let samples = samples_of(request.body()).ok_or("Invalid input for dictation:submit")?;
    tauri::async_runtime::spawn_blocking(move || dictation::submit(&app, &samples))
        .await
        .map_err(|_| "The request did not finish".to_string())
}

/// `speech:transcribe`: the recording comes as bytes (or, where the webview cannot send them, as a list of them), its
/// language in a header.
#[tauri::command]
pub async fn speech_transcribe(
    app: AppHandle,
    window: WebviewWindow,
    request: Request<'_>,
) -> Result<Value, String> {
    allow(window.label(), "speech:transcribe")?;
    let invalid = || "Invalid input for speech:transcribe".to_string();
    let samples = samples_of(request.body()).ok_or_else(invalid)?;
    let language = match request.headers().get("language") {
        None => None,
        Some(header) => Some(
            header
                .to_str()
                .ok()
                .and_then(|name| language(Some(&name.into())))
                .ok_or_else(invalid)?,
        ),
    };
    tauri::async_runtime::spawn_blocking(move || speech::transcribe(&app, &samples, language))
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
        "app:info" => app_info(&window),
        "app:log" => {
            log_from_page(role, &input)?;
            Value::Null
        }
        "settings:get" => settings::view_for(role, &shell.settings(), |_| false),
        "guardian:status" => json!({ "privateSession": false }),
        // Focus mode is not in Rust yet.
        "focus:status" => json!({ "active": false }),
        "speech:status" => app.state::<Speech>().status_for(role),
        "os:openMicSettings" => {
            let app = app.clone();
            // Off the main thread: opening them can take a few seconds.
            tauri::async_runtime::spawn_blocking(move || {
                let platform = app.state::<SystemPlatform>();
                if let Err(why) = open_mic_settings(platform.inner(), std::env::consts::OS) {
                    desk::notify(&app, "Microphone", &why);
                }
            });
            Value::Bool(true)
        }
        "speech:preload" => {
            app.state::<Speech>().preload(&input, &shell.settings());
            Value::Null
        }
        // Asked right before the page picks what hears: a bar that stayed open hears of new packs too.
        "voice:modelStatus" => {
            if let Some(state) = app.state::<Speech>().news_for(role) {
                shell::send(&app, role, "speech:state", state);
            }
            json!({ "state": "missing", "receivedBytes": 0, "totalBytes": 0,
                "bytesPerSecond": 0, "etaSeconds": null, "attempt": 0, "maxAttempts": 0 })
        }
        "hive:tasks" => json!([]),
        "assistant:awaitsAnswer" => {
            let desk = app.state::<Desk>();
            let turns = desk.turns.lock().unwrap_or_else(PoisonError::into_inner);
            Value::Bool(awaits_answer(&turns, chrono::Utc::now().timestamp_millis()))
        }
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
            // Esc is the user's "stop": it ends whatever still runs for them.
            if reason == HideReason::Escape {
                app.state::<Desk>().stop();
            }
            shell::hide(app.app_handle(), reason);
            Value::Null
        }
        "studio:getSession" | "studio:ready" | "studio:activity" | "studio:close" => {
            studio::quick(app.app_handle(), &channel, &input).unwrap_or(Value::Null)
        }
        "dictation:ready" => {
            dictation::ready(app.app_handle());
            Value::Null
        }
        "dictation:cancel" => {
            dictation::cancel(app.app_handle(), Cancel::User);
            Value::Null
        }
        "dictation:abort" => {
            let reason = input["reason"].as_str().unwrap_or_default().to_string();
            dictation::abort(app.app_handle(), reason);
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
