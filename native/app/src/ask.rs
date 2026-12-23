//! Requests and the buttons of cards: they can take a while, so they run off the main thread.

use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};

use beekeeper_core::actions::{self, Platform, Run, WeatherCache};
use beekeeper_core::commands::{self, Context};
use beekeeper_core::security::safe_url;
use beekeeper_core::text::js_trim;
use beekeeper_platform::{SystemPlatform, copy_text};
use chrono::{Local, Utc};
use serde_json::{Value, json};
use tauri::{AppHandle, Manager};

use crate::shell::Shell;

static NEXT: AtomicU64 = AtomicU64::new(1);

fn new_id() -> String {
    format!("r{}", NEXT.fetch_add(1, Ordering::Relaxed))
}

fn submit(app: &AppHandle, input: &Value) -> Result<Value, String> {
    let text = input["text"].as_str().map(js_trim).unwrap_or_default();
    let source = input["source"].as_str().unwrap_or_default();
    if text.is_empty()
        || text.encode_utf16().count() > 2000
        || !["text", "voice", "chip", "circle"].contains(&source)
    {
        return Err("Invalid input for assistant:submit".to_string());
    }
    let context = Context {
        now: Utc::now().timestamp_millis(),
        zone: &Local,
        heard: source == "voice",
        turns: &[],
    };
    let intent = commands::parse(text, &context);
    let zone_name = iana_time_zone::get_timezone().unwrap_or_else(|_| "UTC".into());
    let settings = app.state::<Shell>().settings();
    let platform = app.state::<SystemPlatform>();
    let weather = app.state::<Mutex<WeatherCache>>();
    let run = Run {
        context: &context,
        zone_name: &zone_name,
        read_only: settings["guardian"]["readOnly"] == true,
        platform: platform.inner(),
        new_id: &new_id,
        general: &settings["general"],
        weather: weather.inner(),
    };
    Ok(actions::answer(text, intent.as_ref(), &run).into_submit_result(&new_id()))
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
