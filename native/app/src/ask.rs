//! Requests and the buttons of cards: they can take a while, so they run off the main thread.

use beekeeper_core::actions::{self, Machine, Platform};
use beekeeper_core::security::safe_url;
use beekeeper_platform::{SystemPlatform, copy_text, stopping};
use chrono::{Local, Utc};
use serde_json::{Value, json};
use tauri::{AppHandle, Manager};

use crate::desk::{self, Desk};
use crate::shell::Shell;

fn submit(app: &AppHandle, input: &Value) -> Result<Value, String> {
    let zone_name = iana_time_zone::get_timezone().unwrap_or_else(|_| "UTC".into());
    let platform = app.state::<SystemPlatform>();
    let desk = app.state::<Desk>();
    let new_id = || desk.new_id();
    let save = || desk.save();
    let shell = app.state::<Shell>();
    let read_only_now = || shell.read_only();
    // A newer request, Esc or "stop" ends this one.
    let ticket = desk.stops.request();
    let machine = Machine {
        now: Utc::now().timestamp_millis(),
        zone: &Local,
        zone_name: &zone_name,
        platform: platform.inner(),
        new_id: &new_id,
        weather: &desk.weather,
        timers: &desk.timers,
        notes: &desk.notes,
        turns: &desk.turns,
        save: &save,
        read_only_now: &read_only_now,
        confirms: &desk.confirms,
        ticket: &ticket,
    };
    desk.reread();
    let running = ticket.clone();
    let result = stopping(
        move || running.ended(),
        || actions::submit(input, &shell.settings(), &machine),
    );
    // The answer saved what it says it saved; the clock looks at the new times.
    desk.wake_clock();
    result
}

/// Opens an address that the app would open.
fn open(app: &AppHandle, url: Option<&str>) -> bool {
    url.and_then(safe_url)
        .is_some_and(|url| app.state::<SystemPlatform>().open_url(&url))
}

/// The channels of `ipc_slow`, already allowed for the window.
pub fn answer(app: &AppHandle, channel: &str, input: &Value) -> Result<Value, String> {
    Ok(match channel {
        "assistant:submit" => submit(app, input)?,
        "assistant:cancelTimer" => {
            let id = input["id"]
                .as_str()
                .ok_or("Invalid input for assistant:cancelTimer")?;
            let (cancelled, saved) = app.state::<Desk>().cancel(id);
            // The page shows it cancelled whatever this answers.
            if !saved {
                desk::notify(app, "Not saved yet", "I'll keep trying.");
            }
            json!(cancelled)
        }
        "assistant:confirm" => {
            let id = input["confirmId"]
                .as_str()
                .ok_or("Invalid input for assistant:confirm")?;
            let shell = app.state::<Shell>();
            let platform = app.state::<SystemPlatform>();
            app.state::<Desk>()
                .confirm(id, &|| shell.read_only(), platform.inner())
        }
        "assistant:cancelPending" => {
            let cancelled = app
                .state::<Desk>()
                .cancel_pending(input["confirmId"].as_str());
            json!({ "cancelled": cancelled })
        }
        "app:openExternal" => json!(open(app, input["url"].as_str())),
        // "command" buttons are submitted by the page; files come with screenshots.
        "assistant:cardAction" => {
            let action = &input["action"];
            json!(action["type"] == "url" && open(app, action["url"].as_str()))
        }
        "app:copyText" => {
            let text = input["text"]
                .as_str()
                .filter(|text| text.encode_utf16().count() <= 100_000)
                .ok_or("Invalid input for app:copyText")?;
            if !copy_text(text) {
                return Err("The text could not be copied".to_string());
            }
            Value::Null
        }
        _ => return Err(format!("Not in the Rust app yet: {channel}")),
    })
}
