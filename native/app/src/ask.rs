//! Requests and the buttons of cards: they can take a while, so they run off the main thread.

use std::time::Duration;

use beekeeper_core::actions::{self, Machine, Platform, Ticket};
use beekeeper_core::security::safe_url;
use beekeeper_platform::{SystemPlatform, copy_text, stopping};
use chrono::{Local, Utc};
use serde_json::{Value, json};
use tauri::{AppHandle, Manager};

use crate::desk::{self, Desk};
use crate::shell::{self, ASSISTANT, Shell};
use crate::studio;

/// Answers with the app's machine; `ticket` ends what runs, its helpers too.
fn with_machine<T>(app: &AppHandle, ticket: &Ticket, answer: impl FnOnce(&Machine) -> T) -> T {
    let zone_name = iana_time_zone::get_timezone().unwrap_or_else(|_| "UTC".into());
    let platform = app.state::<SystemPlatform>();
    let desk = app.state::<Desk>();
    let new_id = || desk.new_id();
    let save = || desk.save();
    let shell = app.state::<Shell>();
    let read_only_now = || shell.read_only();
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
        last_answer: &desk.last_answer,
        save: &save,
        read_only_now: &read_only_now,
        confirms: &desk.confirms,
        ticket,
    };
    desk.reread();
    let running = ticket.clone();
    let result = stopping(move || running.ended(), || answer(&machine));
    // The answer saved what it says it saved; the clock looks at the new times.
    desk.wake_clock();
    result
}

fn submit(app: &AppHandle, input: &Value) -> Result<Value, String> {
    // A newer request, Esc or "stop" ends this one.
    let ticket = app.state::<Desk>().stops.request();
    with_machine(app, &ticket, |machine| {
        actions::submit(input, &app.state::<Shell>().settings(), machine)
    })
}

/// Does what was agreed to when its countdown ends, unless it was cancelled meanwhile, and puts what came of it in the
/// countdown's place.
fn count_down(app: &AppHandle, id: String, card: &Value, ticket: Ticket) {
    let at = |name: &str| card[name].as_i64().unwrap_or_default();
    let wait = Duration::from_millis(at("endsAt").saturating_sub(at("startedAt")).max(0) as u64);
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        std::thread::sleep(wait);
        let replacement =
            with_machine(&app, &ticket, |machine| actions::counted_down(&id, machine));
        let update = json!({ "confirmId": id, "replacement": replacement });
        shell::send(&app, ASSISTANT, "assistant:cardUpdate", update);
    });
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
            // The yes to a question: only a stop ends it.
            let ticket = app.state::<Desk>().stops.confirmed();
            let answer = with_machine(app, &ticket, |machine| actions::confirm(id, machine));
            if answer["status"] == "countdown" {
                count_down(app, id.to_string(), &answer["card"], ticket);
            }
            answer
        }
        "assistant:cancelPending" => {
            let cancelled = app
                .state::<Desk>()
                .cancel_pending(input["confirmId"].as_str());
            json!({ "cancelled": cancelled })
        }
        "app:openExternal" => json!(open(app, input["url"].as_str())),
        channel if channel.starts_with("studio:") || channel == "capture:start" => {
            studio::answer(app, channel, input)?
        }
        // "command" buttons are submitted by the page; "path" ones open or show a picture that was taken.
        "assistant:cardAction" => {
            let action = &input["action"];
            json!(match action["type"].as_str() {
                Some("url") => open(app, action["url"].as_str()),
                Some("path") => action["path"].as_str().is_some_and(|path| {
                    app.state::<SystemPlatform>()
                        .show_picture(path, action["mode"] == "reveal")
                }),
                _ => false,
            })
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
