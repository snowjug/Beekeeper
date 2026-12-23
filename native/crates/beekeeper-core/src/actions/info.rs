//! The time, the date and the battery (`commands/info`).

use std::collections::HashMap;
use std::sync::LazyLock;

use chrono::{DateTime, NaiveDateTime};
use chrono_tz::Tz;
use icu_normalizer::DecomposingNormalizerBorrowed;
use icu_properties::CodePointMapData;
use icu_properties::props::{GeneralCategory, GeneralCategoryGroup};
use serde::Deserialize;
use serde_json::{Value, json};

use super::web::encode_component;
use super::{Outcome, Run};
use crate::commands::Zone;

#[derive(Deserialize)]
struct Place {
    zone: String,
    label: String,
}

/// `lib/timezones.ts`, generated.
static PLACES: LazyLock<HashMap<String, Place>> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../generated/time-zones.json"))
        .expect("generated/time-zones.json is written by gen/generate.mjs")
});

/// The app's `toKey`: lower case, no accents, no full stops or apostrophes.
fn key(text: &str) -> String {
    let marks = CodePointMapData::<GeneralCategory>::new();
    let plain: String = DecomposingNormalizerBorrowed::new_nfd()
        .normalize(text)
        .chars()
        .filter(|&c| !GeneralCategoryGroup::Mark.contains(marks.get(c)))
        .collect::<String>()
        .to_lowercase()
        .replace(['.', '\''], "");
    plain.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn resolve(place: &str) -> Option<&'static Place> {
    let first = key(place.split(',').next().unwrap_or_default());
    let name = first.strip_prefix("the ").unwrap_or(&first);
    let name = [" time", " time zone", " timezone"]
        .iter()
        .find_map(|suffix| name.strip_suffix(suffix))
        .unwrap_or(name);
    PLACES.get(name)
}

pub(super) fn title_case(text: &str) -> String {
    let mut capital = true;
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        if capital && c.is_alphabetic() {
            out.extend(c.to_uppercase());
        } else {
            out.push(c);
        }
        capital = c.is_whitespace() || c == '-';
    }
    out
}

fn unknown_place(place: &str, run: &Run) -> Outcome {
    let name = title_case(place);
    let url = format!(
        "https://www.bing.com/search?q={}",
        encode_component(&format!("time in {place}"))
    );
    let card = run.card(
        "status",
        json!({
            "tone": "warning",
            "icon": "clock",
            "title": format!("I don't know the time zone for {name}"),
            "detail": "Try a major city, like Tokyo or London.",
            "actions": [{ "type": "url", "label": "Search the web", "url": url }],
        }),
    );
    Outcome {
        cards: vec![card],
        speech: Some(format!("I don't know the time zone for {name}.")),
        ..Outcome::default()
    }
}

pub(super) fn datetime(slots: &Value, run: &Run) -> Outcome {
    let focus = slots["focus"].as_str().unwrap_or("time");
    let asked = slots["place"].as_str();
    let place = match asked {
        Some(asked) => match resolve(asked) {
            Some(place) => Some(place),
            None => return unknown_place(asked, run),
        },
        None => None,
    };
    let now = run.context.now;
    let zone = place.map_or(run.zone_name, |place| place.zone.as_str());
    let local: NaiveDateTime = match place {
        Some(place) => place.zone.parse::<Tz>().unwrap_or(Tz::UTC).local(now),
        None => run.context.zone.local(now),
    };
    let time = local.format("%-I:%M %p").to_string();
    let date = local.format("%A, %B %-d, %Y").to_string();
    let weekday = local.format("%A").to_string();
    let iso = DateTime::from_timestamp_millis(now)
        .unwrap_or_default()
        .format("%Y-%m-%dT%H:%M:%S%.3fZ")
        .to_string();
    let within = place.map_or(String::new(), |place| format!(" in {}", place.label));
    let (value, speech) = match focus {
        "date" if place.is_some() => (&date, format!("It's {date}{within}.")),
        "date" => (&date, format!("Today is {date}.")),
        "day" => (&weekday, format!("It's {weekday}{within}.")),
        _ => (&time, format!("It's {time}{within}.")),
    };
    let card = run.card(
        "time",
        json!({
            "iso": iso,
            "timeText": time,
            "dateText": date,
            "weekday": weekday,
            "zone": zone,
            "focus": focus,
            "copyText": format!("{value}{within}"),
        }),
    );
    Outcome {
        cards: vec![card],
        speech: Some(speech),
        ..Outcome::default()
    }
}

/// `describeDuration`: "3 days and 4 hours", "45 minutes", "less than a minute".
fn describe_duration(seconds: u64) -> String {
    if seconds < 60 {
        return "less than a minute".into();
    }
    let mut left = seconds;
    let mut parts = Vec::new();
    for (name, size) in [("day", 86_400), ("hour", 3600), ("minute", 60)] {
        let count = left / size;
        left -= count * size;
        if count > 0 {
            parts.push(format!(
                "{count} {name}{}",
                if count == 1 { "" } else { "s" }
            ));
        }
    }
    parts.truncate(2);
    parts.join(" and ")
}

pub(super) fn battery(slots: &Value, run: &Run) -> Outcome {
    let battery = match run.platform.battery() {
        Ok(battery) => battery,
        Err(_) => {
            return Outcome {
                cards: vec![run.status(
                    "error",
                    "battery",
                    "I couldn't read the battery status",
                    Some(if cfg!(windows) {
                        "Windows did not answer."
                    } else {
                        "The system did not answer."
                    }),
                )],
                speech: Some("Sorry, I couldn't read the battery status.".into()),
                ..Outcome::default()
            };
        }
    };
    let (charging, on_ac) = (battery.charging, battery.on_ac);
    let percent = battery.percent.filter(|_| battery.has_battery);
    let copy_text = match percent {
        Some(percent) => {
            let state = if charging {
                "charging"
            } else if on_ac {
                "plugged in"
            } else {
                "on battery"
            };
            format!("Battery: {percent}% ({state})")
        }
        None => "This PC doesn't have a battery".into(),
    };
    let speech = match percent {
        None => "This PC has no battery.".to_string(),
        Some(percent) if slots["focus"] == "charging" => {
            if charging {
                format!("Yes, it's charging, at {percent} percent.")
            } else if on_ac {
                format!("No, it's plugged in but not charging, at {percent} percent.")
            } else {
                format!("No, your PC is running on battery power at {percent} percent.")
            }
        }
        Some(percent) => {
            let status = if charging {
                " and charging"
            } else if on_ac {
                " and plugged in"
            } else {
                ""
            };
            let left = battery
                .minutes_remaining
                .filter(|&minutes| !on_ac && minutes > 0)
                .map_or(String::new(), |minutes| {
                    format!(
                        ", about {} left",
                        describe_duration(u64::from(minutes) * 60)
                    )
                });
            format!("Your battery is at {percent} percent{status}{left}.")
        }
    };
    let card = run.card(
        "battery",
        json!({
            "hasBattery": battery.has_battery,
            "percent": battery.percent,
            "charging": charging,
            "onAc": on_ac,
            "minutesRemaining": battery.minutes_remaining,
            "copyText": copy_text,
        }),
    );
    Outcome {
        cards: vec![card],
        speech: Some(speech),
        ..Outcome::default()
    }
}
